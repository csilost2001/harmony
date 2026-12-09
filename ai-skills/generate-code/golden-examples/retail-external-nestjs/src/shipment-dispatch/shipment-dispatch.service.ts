// 配送指示 (ProcessFlow shipment-dispatch / act-001 POST /api/retail/orders/:orderId/dispatch) の Service。
// 生成元: examples/retail/harmony/process-flows/shipment-dispatch.json
// 写し方: templates/backend/typescript-nestjs/SERVICE.md (工程の基本) と EXTERNAL_SYSTEM.md (step-05 の外部呼び出し・step-08 の出来事) (#1630)
//
// この見本の焦点は step-05 (externalSystem) の結果の分かれと、step-08 (eventPublish) → act-002 (eventSubscribe) のつながり。
// DB の工程 (step-02・step-07) は SERVICE.md の写し方 (Prisma) で書く所を、ここでは ShipmentOrderStore にまとめて短くした。
import { BadGatewayException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { CarrierApiClient, type DispatchShipmentResult } from '../external/carrier-api.client';

export interface DispatchInput {
  orderId: number;
  carrierId: string;
  preferredDate?: string;
  timeSlot?: string;
}

export interface DispatchableOrder {
  id: number;
  orderNumber: string;
  shippingAddress: string;
}

/** step-02 (注文の取得) と step-07 (status を shipped に) の DB の工程。実物は Prisma で SERVICE.md のとおりに書く */
export abstract class ShipmentOrderStore {
  abstract findDispatchable(orderId: number): Promise<DispatchableOrder | null>;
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
    private readonly eventEmitter: EventEmitter2, // eventPublish の工程があるので注入する (EXTERNAL_SYSTEM.md の「EventEmitter の有無」)
  ) {}

  async dispatch(input: DispatchInput) {
    // step-02 / step-03: 注文を取得し、無ければ 404
    const order = await this.store.findDispatchable(input.orderId);
    if (!order) throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: '指定の注文が見つかりません。' });

    // step-04: 監査ログ (SERVICE.md の audit の写し方)
    this.logger.log({ audit: 'order.dispatch', orderId: order.id });

    // [kind=externalSystem] step-05: 外部キャリア API に配送指示を送る
    // errorHandling.outcomes: success → continue (結果を入れる) / failure → continue (null にする) / timeout → sameAs failure
    const outcome = await this.carrierApi.dispatchShipment(
      {
        carrierId: input.carrierId,
        orderNumber: order.orderNumber,
        shippingAddress: order.shippingAddress,
        preferredDate: input.preferredDate,
        timeSlot: input.timeSlot,
      },
      order.orderNumber, // idempotencyKey: @order.orderNumber
    );
    let dispatchResult: DispatchShipmentResult | null;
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
      this.logger.warn({ audit: 'order.dispatch.failed', orderId: input.orderId }); // step-06-a-01 (補償の監査ログ)
      this.logger.error({ message: '配送指示失敗: キャリア API が無効な応答を返しました。', orderId: input.orderId, carrierId: input.carrierId, outcome: outcome.kind }); // step-06-a-02
      throw new BadGatewayException({ code: 'CARRIER_API_FAILED', message: '配送キャリア API との通信に失敗しました。しばらく経ってから再試行してください。' }); // step-06-a-03
    }

    // step-07: status を shipped に (affectedRowsCheck = 1。0 件なら ORDER_NOT_FOUND)
    if ((await this.store.markShipped(input.orderId)) !== 1) {
      throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: '指定の注文が見つかりません。' });
    }

    // [kind=eventPublish] step-08: 同じアプリの中の出来事として出す。受け手は act-002 (ShipmentNotifiedListener)
    const event: ShipmentDispatchedEvent = {
      orderId: order.id,
      orderNumber: order.orderNumber,
      trackingNumber: dispatchResult.trackingNumber,
      carrierId: input.carrierId,
    };
    this.eventEmitter.emit('retail.shipment.dispatched', event);

    // step-10: 200
    return {
      orderId: order.id,
      orderNumber: order.orderNumber,
      trackingNumber: dispatchResult.trackingNumber,
      carrierId: input.carrierId,
      estimatedDelivery: dispatchResult.estimatedDelivery,
    };
  }
}
