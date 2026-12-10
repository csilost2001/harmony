// 見本の Module を NestJS で実際に起動し、step-05 (外部呼び出し) → step-08 (出来事の発行) → act-002 (受け手) がつながることを確かめる (#1630)。
// 流し方 (NestJS の依存がある所で): tsc で JavaScript にしてから node --test (tsx は decorator の型の情報を出さないので、NestJS の DI が動かない)。
//   依存: @nestjs/common@11 @nestjs/core@11 @nestjs/event-emitter@3 reflect-metadata rxjs
import 'reflect-metadata';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConflictException, Global, Logger, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ShipmentDispatchModule } from '../shipment-dispatch.module';
import { ShipmentDispatchService, ShipmentOrderStore } from '../shipment-dispatch.service';

test('配送指示 → 出来事 → 受け手 (NestJS で起動。偽のキャリア API に向ける)', async () => {
  let status = 201;
  let carrierCalls = 0;
  const server = http.createServer((req, res) => {
    carrierCalls++;
    req.resume();
    req.on('end', () => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify({ trackingNumber: 'T-777', estimatedDelivery: '2026-12-12' })); });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  process.env.CARRIER_API_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.CARRIER_API_KEY = 'test-key';

  const shipped: number[] = [];
  class FakeStore extends ShipmentOrderStore {
    async findDispatchable(id: number) { return id === 1 || id === 2 ? { id, orderNumber: `ORD-${id}`, shippingAddress: id === 1 ? '東京都新宿区' : '' } : null; }
    // 実物は OrderStatusStore.assertCanTransition(id, 'shipped')。注文 2 は届け先が空なので、条件の式が偽 (409)
    async assertCanShip(id: number) { if (id === 2) throw new ConflictException({ code: 'TRANSITION_GUARD_FAILED' }); }
    async markShipped(id: number) { shipped.push(id); return 1; }
  }
  @Global() @Module({ providers: [{ provide: ShipmentOrderStore, useClass: FakeStore }], exports: [ShipmentOrderStore] })
  class FakeStoreModule {}
  // eventPublish / eventSubscribe があるので EventEmitterModule.forRoot() を足す (EXTERNAL_SYSTEM.md の「EventEmitter の有無」)
  @Module({ imports: [EventEmitterModule.forRoot(), FakeStoreModule, ShipmentDispatchModule] })
  class AppModule {}

  const logs: unknown[] = [];
  const restore = Logger.prototype.log;
  Logger.prototype.log = function (m: unknown) { logs.push(m); };
  const app = await NestFactory.createApplicationContext(AppModule, { logger: false });
  try {
    const svc = app.get(ShipmentDispatchService);
    const r = await svc.execute({ orderId: 1, carrierId: 'yamato' });
    assert.equal(r.trackingNumber, 'T-777');
    assert.deepEqual(shipped, [1]);
    await new Promise((ok) => setTimeout(ok, 50)); // 受け手は async
    assert.ok(logs.some((m) => (m as { audit?: string; orderId?: number })?.audit === 'order.shipment.notified' && (m as { orderId?: number }).orderId === 1), '受け手 (act-002) が呼ばれた');

    // 先の判定 (#1677 の M1): 条件の式が偽なら、外のキャリアを呼ばずに 409。状態も変えない
    const before = carrierCalls;
    await assert.rejects(() => svc.execute({ orderId: 2, carrierId: 'yamato' }), (e: { getStatus(): number; getResponse(): { code: string } }) => e.getStatus() === 409 && e.getResponse().code === 'TRANSITION_GUARD_FAILED');
    assert.equal(carrierCalls, before, 'キャリアは呼ばれない');
    assert.ok(!logs.some((m) => (m as { audit?: string; orderId?: number })?.audit === 'order.dispatch' && (m as { orderId?: number }).orderId === 2), '監査 (step-04) にも残らない (#1677 v2 の 4)');
    assert.deepEqual(shipped, [1]);

    status = 503; // 失敗 (再試行のあとも 503) → step-06 で 502。status は変えない
    await assert.rejects(() => svc.execute({ orderId: 1, carrierId: 'yamato' }), (e: { getStatus(): number; getResponse(): { code: string } }) => e.getStatus() === 502 && e.getResponse().code === 'CARRIER_API_FAILED');
    assert.deepEqual(shipped, [1]);
  } finally {
    Logger.prototype.log = restore;
    await app.close();
    server.closeAllConnections();
    server.close();
  }
});
