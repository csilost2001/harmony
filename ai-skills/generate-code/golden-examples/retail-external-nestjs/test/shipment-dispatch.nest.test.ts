// 見本の Module を NestJS で実際に起動し、step-05 (外部呼び出し) → step-08 (出来事の発行) → act-002 (受け手) がつながることを確かめる (#1630)。
// 流し方 (NestJS の依存がある所で): tsc で JavaScript にしてから node --test (tsx は decorator の型の情報を出さないので、NestJS の DI が動かない)。
//   依存: @nestjs/common@11 @nestjs/core@11 @nestjs/event-emitter@3 reflect-metadata rxjs
import 'reflect-metadata';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Global, Logger, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ShipmentDispatchModule } from '../src/shipment-dispatch/shipment-dispatch.module';
import { ShipmentDispatchService, ShipmentOrderStore } from '../src/shipment-dispatch/shipment-dispatch.service';

test('配送指示 → 出来事 → 受け手 (NestJS で起動。偽のキャリア API に向ける)', async () => {
  let status = 201;
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify({ trackingNumber: 'T-777', estimatedDelivery: '2026-12-12' })); });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  process.env.CARRIER_API_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.CARRIER_API_KEY = 'test-key';

  const shipped: number[] = [];
  class FakeStore extends ShipmentOrderStore {
    async findDispatchable(id: number) { return id === 1 ? { id: 1, orderNumber: 'ORD-1', shippingAddress: '東京都新宿区' } : null; }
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
    const r = await svc.dispatch({ orderId: 1, carrierId: 'yamato' });
    assert.equal(r.trackingNumber, 'T-777');
    assert.deepEqual(shipped, [1]);
    await new Promise((ok) => setTimeout(ok, 50)); // 受け手は async
    assert.ok(logs.some((m) => (m as { audit?: string; orderId?: number })?.audit === 'order.shipment.notified' && (m as { orderId?: number }).orderId === 1), '受け手 (act-002) が呼ばれた');

    status = 503; // 失敗 (再試行のあとも 503) → step-06 で 502。status は変えない
    await assert.rejects(() => svc.dispatch({ orderId: 1, carrierId: 'yamato' }), (e: { getStatus(): number; getResponse(): { code: string } }) => e.getStatus() === 502 && e.getResponse().code === 'CARRIER_API_FAILED');
    assert.deepEqual(shipped, [1]);
  } finally {
    Logger.prototype.log = restore;
    await app.close();
    server.closeAllConnections();
    server.close();
  }
});
