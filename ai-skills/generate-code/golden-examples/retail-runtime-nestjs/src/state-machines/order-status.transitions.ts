/**
 * 注文の状態を「遷移として」動かす入口 (画面のカンバンの移動・別の処理からの呼び出し)。
 * - 遷移に処理フロー (processFlowId) があれば、その処理フローのアクションを呼ぶ (状態の更新は、その処理フローの UPDATE が OrderStatusStore で行う)
 * - 無ければ、OrderStatusStore で状態だけを変える
 * どちらも、先に遷移の表で行けるかを確かめる (行けなければ、処理フローを呼ばずに 409)。
 */
import { Injectable } from '@nestjs/common';
import { ShipmentDispatchService } from '../../shipment-dispatch.service';
import type { ShipmentDispatchRequestDto } from '../../dto/shipment-dispatch-request.dto';
import { assertOrderStatusTransition, type OrderStatus, type OrderStatusTransition } from './order-status.machine';
import { OrderStatusStore } from './order-status.store';

/** 処理フローを持つ遷移に渡す、処理フローの入力 (processFlowId ごと) */
export interface OrderStatusFlowInputs {
  'shipment-dispatch'?: Omit<ShipmentDispatchRequestDto, 'orderId'>;
}

@Injectable()
export class OrderStatusTransitions {
  constructor(
    private readonly store: OrderStatusStore,
    private readonly shipmentDispatch: ShipmentDispatchService,
  ) {}

  async perform(orderId: bigint, from: string, to: OrderStatus, inputs: OrderStatusFlowInputs = {}): Promise<OrderStatusTransition> {
    const transition = assertOrderStatusTransition(from, to);
    switch (transition.processFlowId) {
      case 'shipment-dispatch': {
        const input = inputs['shipment-dispatch'];
        if (!input) throw new TypeError('配送を指示する遷移には、配送指示の入力 (carrierId など) が要ります');
        await this.shipmentDispatch.execute({ ...input, orderId: Number(orderId) } as ShipmentDispatchRequestDto);
        return transition;
      }
      default:
        return this.store.transition(orderId, to);
    }
  }
}
