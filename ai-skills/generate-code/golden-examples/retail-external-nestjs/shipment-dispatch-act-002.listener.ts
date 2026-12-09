// 出荷の知らせを受け取る (ProcessFlow shipment-dispatch / act-002)。
// 生成元: examples/retail/harmony/process-flows/shipment-dispatch.json の act-002
//   最初の工程 step-21 が kind=eventSubscribe (topic: retail.shipment.dispatched・outputBinding: dispatched) なので、
//   このアクションは HTTP の口ではなく、出来事の受け手 (@OnEvent) になる
// 写し方: templates/backend/typescript-nestjs/EXTERNAL_SYSTEM.md の「出来事の発行と購読」(#1630)。置き場所と名前: <処理フロー>-<アクション id>.listener.ts (Service と同じ所)
import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import type { ShipmentDispatchedEvent } from './shipment-dispatch.service';

@Injectable()
export class ShipmentDispatchAct002Listener {
  private readonly logger = new Logger(ShipmentDispatchAct002Listener.name);

  // [kind=eventSubscribe] step-21: 中身を dispatched に入れる。filter は無い
  // async: 発行した側 (step-08) を待たせない。受け手で失敗しても、発行した側の応答は変わらない
  @OnEvent('retail.shipment.dispatched', { async: true })
  async handle(dispatched: ShipmentDispatchedEvent): Promise<void> {
    try {
      // step-22: 監査ログ (order.shipment.notified・resource order/@dispatched.orderId・success)
      this.logger.log({ audit: 'order.shipment.notified', orderId: dispatched.orderId, result: 'success' });
      // step-23: ログ (info)
      this.logger.log({ message: '出荷の知らせを受け取りました。', category: 'order.dispatch', orderNumber: dispatched.orderNumber, trackingNumber: dispatched.trackingNumber });
    } catch (e) {
      // 受け手の失敗は、ログに残して止める (同じプロセスの出来事には、出し直す仕組みが無い)
      this.logger.error({ message: '出荷の知らせの処理に失敗しました。', orderId: dispatched.orderId, error: e instanceof Error ? e.message : String(e) });
    }
  }
}
