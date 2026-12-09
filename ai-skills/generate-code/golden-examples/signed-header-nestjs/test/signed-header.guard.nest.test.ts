// Guard を NestJS (HTTP) で実際に起動し、印の無い要求は 401・権限の足りない要求は 403・正しい要求は通ることを確かめる (#1634)。
// 流し方 (NestJS の依存がある所で): tsc で JavaScript にしてから node --test (tsx は decorator の型の情報を出さないので、NestJS の DI が動かない)。
//   依存: @nestjs/common@11 @nestjs/core@11 @nestjs/platform-express@11 reflect-metadata rxjs
import 'reflect-metadata';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Controller, Get, Module, Post, Req, UseGuards } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DevIdentity } from '../src/auth/dev-identity';
import { JwksSource, SignedHeaderVerifier, type Principal } from '../src/auth/signed-header';
import { expandRoles } from '../src/auth/permissions';
import { RequiredPermissions, SIGNED_HEADER_OPTIONS, SignedHeaderGuard } from '../src/auth/signed-header.guard';

test('Guard (NestJS で起動): 印の無い要求は 401・権限の足りない要求は 403・正しい要求は通る', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'guard-'));
  const idp = new DevIdentity('k1');
  idp.writeJwks(join(dir, 'jwks.json'));

  @Controller('api/cards')
  @UseGuards(SignedHeaderGuard)
  class CardsController {
    @Get()
    @RequiredPermissions('cards:view')
    list(@Req() req: { principal: Principal }) { return { sub: req.principal.sub, kind: req.principal.kind }; }

    @Post()
    @RequiredPermissions('cards:edit')
    create() { return { ok: true }; }
  }

  @Module({
    controllers: [CardsController],
    providers: [
      { provide: SignedHeaderVerifier, useFactory: () => new SignedHeaderVerifier({ jwks: new JwksSource(join(dir, 'jwks.json')), audience: 'harbor-api' }) },
      { provide: SIGNED_HEADER_OPTIONS, useValue: { headerName: 'Tsunagi-Identity', rolePermissions: expandRoles({ member: { permissions: ['cards:view'] }, lead: { inherits: ['member'], permissions: ['cards:edit'] } }) } },
      SignedHeaderGuard,
    ],
  })
  class AppModule {}

  const app = await NestFactory.create(AppModule, { logger: false });
  await app.listen(0, '127.0.0.1');
  const url = await app.getUrl();
  const call = (method: string, path: string, claims?: Record<string, unknown>) =>
    fetch(`${url}${path}`, { method, headers: claims ? { 'Tsunagi-Identity': idp.issue({ aud: 'harbor-api', method, path: path.split('?')[0], sub: 'u_alice', ...claims }) } : {} });
  try {
    assert.equal((await call('GET', '/api/cards')).status, 401);
    const ok = await call('GET', '/api/cards?page=2', { app_role: 'member' });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { sub: 'u_alice', kind: 'human' });
    assert.equal((await call('POST', '/api/cards', { app_role: 'member' })).status, 403);
    assert.equal((await call('POST', '/api/cards', { app_role: 'lead' })).status, 201);
    assert.equal((await call('POST', '/api/cards', { sub: 'app:runner', scopes: ['cards:edit'] })).status, 201);
    assert.equal((await call('GET', '/api/cards', { aud: 'other' })).status, 401);
    const body = await (await call('GET', '/api/cards', { aud: 'other' })).json();
    assert.deepEqual(body, { code: 'UNAUTHORIZED', message: '認証できませんでした' }); // 理由は本文に出さない
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
