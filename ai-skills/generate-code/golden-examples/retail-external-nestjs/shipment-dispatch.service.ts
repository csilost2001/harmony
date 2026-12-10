// 配送指示 (ProcessFlow shipment-dispatch / act-001 POST /api/retail/orders/:orderId/dispatch) の Service。
// 生成元: examples/retail/harmony/process-flows/shipment-dispatch.json
// 写し方: templates/backend/typescript-nestjs/SERVICE.md (工程の基本・置き場所・execute) と EXTERNAL_SYSTEM.md (step-05 の外部呼び出し・step-08 の出来事) (#1630)
//
// この見本の焦点は step-05 (externalSystem) の結果の分かれと、step-08 (eventPublish) → act-002 (eventSubscribe) のつながり。
// DB の工程は、ShipmentOrderStore にまとめて短くした。実物は:
//   step-02 (注文の取得) は SERVICE.md の写し方 (Prisma)
//   step-07 (orders.status を shipped に) は状態のカラムの更新なので、STATE_MACHINE.md のとおり OrderStatusStore.transition(orderId, 'shipped') を通す
//   (retail には状態遷移 OrderStatus があり、状態のカラムの更新は 1 か所に集める決まり。Prisma の update を直接書かない)
//   先の判定 (#1677 の M1): 遷移 → shipped には条件の式 (届け先がある) があり、step-05 で外のキャリアに指示を出す。外への指示は戻せないので、
//   export:state-machine の flowInputs[].precheck (beforeStepId: step-04・toLiteral: shipped) のとおり、step-04 (監査。監査も副作用) の前で
//   OrderStatusStore.assertCanTransition(orderId, 'shipped', undefined, { identity, inputs: dto }) を呼ぶ (assertCanShip)。step-07 の store の判定は最後の守りとして残る
import { BadGatewayException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { CarrierApiClient, type CarrierShipmentResult } from './src/external/carrier-api.client';
import type { ShipmentDispatchRequestDto } from './dto/shipment-dispatch-request.dto';

export interface DispatchableOrder {
  id: number;
  orderNumber: string;
  shippingAddress: string;
}

/** step-02 と step-07 の DB の工程 (上のコメント) */
export abstract class ShipmentOrderStore {
  abstract findDispatchable(orderId: number): Promise<DispatchableOrder | null>;
  /** 実物は OrderStatusStore.assertCanTransition(orderId, 'shipped')。行けない遷移・条件の式が偽なら 409 (状態は変えない) */
  abstract assertCanShip(orderId: number): Promise<void>;
  /** 実物は OrderStatusStore.transition(orderId, 'shipped')。行けない遷移・0 行は例外 */
  abstract markShipped(orderId: number): Promise<number>;
}

/** step-08 の出来事 retail.shipment.dispatched の中身 (context.catalogs.events の payload の形) */
export interface ShipmentDispatchedEvent {
  orderId: number;
  orderNumber: string;
  trackingNumber: string;
  carrierId: string;
}

@Injectable()
export class ShipmentDispatchService {
  private readonly logger = new Logger(ShipmentDispatchService.name);

  constructor(
    private readonly store: ShipmentOrderStore,
    private readonly carrierApi: CarrierApiClient,
    private readonly eventEmitter: EventEmitter2, // eventPublish の工程があるので注入する (SERVICE.md の「eventPublish の有無で変わるもの」)
  ) {}

  async execute(dto: ShipmentDispatchRequestDto) {
    // step-02 / step-03: 注文を取得し、無ければ 404 (step-03-a-01 の bodyExpression)
    const order = await this.store.findDispatchable(dto.orderId);
    if (!order) {
      throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: `注文 ID ${dto.orderId} は存在しないか、配送指示対象外のステータスです。` });
    }

    // 先の判定 (precheck: step-04 の前): 遷移 → shipped の条件の式を、監査と外への指示の前に確かめる (偽なら 409。監査に残さず、キャリアは呼ばない)
    await this.store.assertCanShip(dto.orderId);

    // step-04: 監査ログ (SERVICE.md の audit の写し方)
    this.logger.log({ audit: 'order.dispatch', orderId: order.id });

    // [kind=externalSystem] step-05: 外部キャリア API に配送指示を送る
    // errorHandling.outcomes: success → continue (結果を入れる) / failure → continue (null にする) / timeout → sameAs failure
    const outcome = await this.carrierApi.dispatchShipment(
      {
        carrierId: dto.carrierId,
        orderNumber: order.orderNumber,
        shippingAddress: order.shippingAddress,
        preferredDate: dto.preferredDate,
        timeSlot: dto.timeSlot,
      },
      order.orderNumber, // idempotencyKey: @order.orderNumber
    );
    let dispatchResult: CarrierShipmentResult | null;
    switch (outcome.kind) {
      case 'success':
        dispatchResult = outcome.body;
        break;
      case 'failure':
      case 'timeout': // timeout は sameAs: failure
        // failure.action = continue: sideEffects は無い。結果の変数を null にして続ける (分岐は step-06 が受け持つ)
        dispatchResult = null;
        break;
    }

    // step-06: 結果に応じて分岐 (@dispatchResult == null || @dispatchResult.trackingNumber == null)
    if (dispatchResult == null || dispatchResult.trackingNumber == null) {
      this.logger.warn({ audit: 'order.dispatch.failed', orderId: dto.orderId, result: 'failure' }); // step-06-a-01 (補償の監査ログ)
      // step-06-a-02 (structuredData: orderId・carrierId・dispatchResult)
      this.logger.error({ message: '配送指示失敗: キャリア API が無効な応答を返しました。', category: 'order.dispatch', orderId: dto.orderId, carrierId: dto.carrierId, dispatchResult });
      throw new BadGatewayException({ code: 'CARRIER_API_FAILED', message: '配送キャリア API との通信に失敗しました。しばらく経ってから再試行してください。' }); // step-06-a-03
    }

    // step-07: status を shipped に (上のコメント。affectedRowsCheck = 1。0 件なら ORDER_NOT_FOUND)
    if ((await this.store.markShipped(dto.orderId)) !== 1) {
      throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: '指定の注文が見つかりません。' });
    }

    // [kind=eventPublish] step-08: 同じアプリの中の出来事として出す。受け手は act-002 (ShipmentDispatchAct002Listener)
    const event: ShipmentDispatchedEvent = {
      orderId: order.id,
      orderNumber: order.orderNumber,
      trackingNumber: dispatchResult.trackingNumber,
      carrierId: dto.carrierId,
    };
    this.eventEmitter.emit('retail.shipment.dispatched', event);

    // step-10: 200
    return {
      orderId: order.id,
      orderNumber: order.orderNumber,
      trackingNumber: dispatchResult.trackingNumber,
      carrierId: dto.carrierId,
      estimatedDelivery: dispatchResult.estimatedDelivery,
    };
  }
}
