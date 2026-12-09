/**
 * 状態遷移 OrderStatus の、遷移として動かす入口 (OrderStatusTransitions) の Module。AppModule が import する。
 * 遷移に出てくる処理フロー (shipment-dispatch) の Module を import する。
 * store は OrderStatusStoreModule に分けてある (処理フローの Module もそれを import するので、ここに入れると循環する)。
 */
import { Module } from '@nestjs/common';
import { ShipmentDispatchModule } from '../../shipment-dispatch.module';
import { OrderStatusStoreModule } from './order-status-store.module';
import { OrderStatusTransitions } from './order-status.transitions';

@Module({
  imports: [OrderStatusStoreModule, ShipmentDispatchModule],
  providers: [OrderStatusTransitions],
  exports: [OrderStatusTransitions],
})
export class OrderStatusModule {}
