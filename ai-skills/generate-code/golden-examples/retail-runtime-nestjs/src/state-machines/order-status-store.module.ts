/**
 * 注文の状態のカラムを変える部品 (OrderStatusStore) だけの Module。
 * 状態のカラムを UPDATE する処理フローの Module (shipment-dispatch) がこれを import する。
 * OrderStatusModule (遷移の入口) は処理フローの Module を import するので、store を同じ Module に入れると循環する。そのため分ける。
 */
import { Module } from '@nestjs/common';
import { OrderStatusStore } from './order-status.store';

@Module({
  providers: [OrderStatusStore],
  exports: [OrderStatusStore],
})
export class OrderStatusStoreModule {}
