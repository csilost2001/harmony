// 前段の署名つきの印の確かめ (signed-header.ts)・権限の照らし方 (permissions.ts)・開発用の偽の前段 (dev-identity.ts) を確かめる (#1634)。
// 流し方: リポジトリの根で npx tsx --test ai-skills/generate-code/golden-examples/signed-header-nestjs/test/signed-header.test.ts
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { DevIdentity } from '../src/auth/dev-identity';
import { IdentityError, JwksSource, SignedHeaderVerifier, checkOriginAndHost } from '../src/auth/signed-header';
import { expandRoles, isAllowed } from '../src/auth/permissions';

const dir = mkdtempSync(join(tmpdir(), 'signed-header-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const T0 = 1_800_000_000; // 秒
const idp = new DevIdentity('k1');
const jwksFile = join(dir, 'jwks.json');
idp.writeJwks(jwksFile);
const req = { method: 'POST', path: '/api/cards' };
const base = { aud: 'harbor-api', sub: 'u_alice', method: 'POST', path: '/api/cards', app_role: 'member', iat: T0 };
const verifier = (now = T0 * 1000, file = jwksFile) => new SignedHeaderVerifier({ jwks: new JwksSource(file, () => now), audience: 'harbor-api', now: () => now });
const rejects = (p: Promise<unknown>, re: RegExp) => assert.rejects(p, (e: unknown) => e instanceof IdentityError && re.test(e.message));

describe('印を確かめる', () => {
  it('正しい印なら、人 (役つき) として通す', async () => {
    const p = await verifier().verify(idp.issue(base), req);
    assert.deepEqual({ kind: p.kind, sub: p.sub, role: p.role, scopes: p.scopes, via: p.via }, { kind: 'human', sub: 'u_alice', role: 'member', scopes: [], via: undefined });
  });

  it('sub が app: ならアプリ (scopes つき)。act があれば人の代わりのアプリ', async () => {
    const app = await verifier().verify(idp.issue({ ...base, sub: 'app:tsunagi', app_role: undefined, kind: 'app', scopes: ['cards.read'] }), req);
    assert.deepEqual([app.kind, app.scopes], ['app', ['cards.read']]);
    const via = await verifier().verify(idp.issue({ ...base, act: { sub: 'app:runner', device: 'pc1' }, scopes: ['cards.write'] }), req);
    assert.deepEqual([via.kind, via.sub, via.via, via.role, via.scopes], ['human', 'u_alice', 'app:runner', 'member', ['cards.write']]);
    await rejects(verifier().verify(idp.issue({ ...base, act: { sub: 'u_mallory' } }), req), /act\.sub/);
  });

  it('署名・鍵・形の誤りは拒否', async () => {
    const t = idp.issue(base);
    const [h, b] = t.split('.');
    await rejects(verifier().verify(`${h}.${b}.${'A'.repeat(86)}`, req), /署名が合いません/);
    const other = new DevIdentity('k1'); // 同じ kid でも、別の鍵で署名した印
    await rejects(verifier().verify(other.issue(base), req), /署名が合いません/);
    await rejects(verifier().verify(idp.issue(base, { alg: 'HS256' }), req), /EdDSA/);
    await rejects(verifier().verify(idp.issue(base, { kid: 'nope' }), req), /kid/);
    await rejects(verifier().verify(undefined, req), /印がありません/);
    await rejects(verifier().verify('a.b', req), /形/);
    // 中身を書き換えると署名が合わない
    const forged = `${h}.${Buffer.from(JSON.stringify({ ...base, app_role: 'admin', exp: T0 + 60, jti: 'x' })).toString('base64url')}.${t.split('.')[2]}`;
    await rejects(verifier().verify(forged, req), /署名が合いません/);
  });

  it('aud・期限 (ずれ 30 秒まで)・発行の時刻・method・path (query を除く) を見る', async () => {
    await rejects(verifier().verify(idp.issue({ ...base, aud: 'harbor' }), req), /aud/);
    assert.ok(await verifier().verify(idp.issue({ ...base, aud: ['harbor', 'harbor-api'] }), req));
    await rejects(verifier((T0 + 60 + 30) * 1000).verify(idp.issue(base), req), /期限/);
    assert.ok(await verifier((T0 + 60 + 29) * 1000).verify(idp.issue(base), req));
    await rejects(verifier().verify(idp.issue({ ...base, iat: T0 + 31, exp: T0 + 91 }), req), /未来/);
    await rejects(verifier().verify(idp.issue({ ...base, method: 'GET' }), req), /method/);
    await rejects(verifier().verify(idp.issue(base), { method: 'POST', path: '/api/cards/1' }), /path/);
    assert.ok(await verifier().verify(idp.issue(base), { method: 'post', path: '/api/cards?x=1' }));
  });

  it('同じ印 (jti) の 2 度目は拒否', async () => {
    let now = T0 * 1000;
    const v = new SignedHeaderVerifier({ jwks: new JwksSource(jwksFile, () => now), audience: 'harbor-api', now: () => now });
    const t = idp.issue({ ...base, jti: 'j-1' });
    await v.verify(t, req);
    await rejects(v.verify(t, req), /もう使われています/);
    now = (T0 + 60 + 31) * 1000;
    // 期限が過ぎているので、使い回しの前に期限で拒否される
    await rejects(v.verify(t, req), /期限/);
  });

  it('必須の項目 (exp・jti・sub) が無い印・act が null の印・寿命が長すぎる印は拒否', async () => {
    const strip = (k: string) => { const c: Record<string, unknown> = { ...base }; delete c[k]; return c as typeof base; };
    await rejects(verifier().verify(idp.issue({ ...base, exp: 'soon' as unknown as number }), req), /期限/);
    await rejects(verifier().verify(idp.issue({ ...base, jti: '' }), req), /jti/);
    await rejects(verifier().verify(idp.issue({ ...strip('sub'), sub: '' }), req), /sub/);
    await rejects(verifier().verify(idp.issue({ ...base, act: null as unknown as { sub: string } }), req), /act\.sub/);
    await rejects(verifier().verify(idp.issue({ ...base, exp: T0 + 301 }), req), /寿命/);
    assert.ok(await verifier().verify(idp.issue({ ...base, exp: T0 + 300 }), req));
  });

  it('act があるのに sub もアプリなら拒否 (アプリを人として通さない)。base64url でない文字は拒否', async () => {
    await rejects(verifier().verify(idp.issue({ ...base, sub: 'app:z', act: { sub: 'app:runner' } }), req), /sub もアプリ/);
    await rejects(verifier().verify(`${idp.issue(base)}!!`, req), /base64url/);
  });
});

describe('公開鍵 (JWKS) の読み方', () => {
  let server: http.Server;
  let url = '';
  let hits = 0;
  let body = '';
  before(async () => {
    server = http.createServer((_q, res) => { hits += 1; res.writeHead(200, { 'content-type': 'application/json' }); res.end(body); });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/.well-known/jwks.json`;
  });
  after(() => new Promise<void>((ok) => { server.closeAllConnections(); server.close(() => ok()); }));

  it('URL からも読む。知らない kid では読み直すが、10 秒に 1 度まで。鍵を替えたら読み直して通す', async () => {
    const a = new DevIdentity('a');
    const b = new DevIdentity('b');
    body = JSON.stringify(a.jwks());
    let now = T0 * 1000;
    const v = new SignedHeaderVerifier({ jwks: new JwksSource(url, () => now), audience: 'harbor-api', now: () => now });
    await v.verify(a.issue({ ...base, iat: T0 }), req);
    assert.equal(hits, 1);
    await rejects(v.verify(b.issue({ ...base, iat: T0 }), req), /kid/);
    await rejects(v.verify(b.issue({ ...base, iat: T0 }), req), /kid/);
    assert.equal(hits, 1); // 10 秒たつまで読み直さない
    body = JSON.stringify({ keys: [...a.jwks().keys, ...b.jwks().keys] });
    now += 10_000;
    await v.verify(b.issue({ ...base, iat: T0 + 10 }), req);
    assert.equal(hits, 2);
  });

  it('応えない置き場所は時間切れで 401 (IdentityError)。止まったままにしない', { timeout: 3000 }, async () => {
    const hang = http.createServer(() => { /* 何も返さない */ });
    await new Promise<void>((ok) => hang.listen(0, '127.0.0.1', ok));
    try {
      const u = `http://127.0.0.1:${(hang.address() as AddressInfo).port}/jwks.json`;
      const v = new SignedHeaderVerifier({ jwks: new JwksSource(u, () => T0 * 1000, 10_000, 100), audience: 'harbor-api', now: () => T0 * 1000 });
      const t0 = Date.now();
      await rejects(v.verify(idp.issue(base), req), /公開鍵を読めません/);
      assert.ok(Date.now() - t0 < 2000);
    } finally { hang.closeAllConnections(); hang.close(); }
  });

  it('読めない・壊れた置き場所は 401 (IdentityError)。壊れた鍵は 1 本だけ飛ばし、ほかの鍵で通す', async () => {
    const notJson = join(dir, 'bad.json');
    writeFileSync(notJson, 'not json');
    await rejects(verifier(T0 * 1000, notJson).verify(idp.issue(base), req), /公開鍵を読めません/);
    await rejects(verifier(T0 * 1000, join(dir, 'missing.json')).verify(idp.issue(base), req), /公開鍵を読めません/);
    const mixed = join(dir, 'mixed.json');
    writeFileSync(mixed, JSON.stringify({ keys: [{ kty: 'OKP', crv: 'Ed25519', kid: 'broken', x: '!!' }, ...idp.jwks().keys] }));
    assert.ok(await verifier(T0 * 1000, mixed).verify(idp.issue(base), req));
  });

  it('Ed25519 でない鍵は使わない', async () => {
    const f = join(dir, 'rsa.json');
    writeFileSync(f, JSON.stringify({ keys: [{ kty: 'RSA', kid: 'k1', n: 'x', e: 'AQAB' }] }));
    await rejects(verifier(T0 * 1000, f).verify(idp.issue(base), req), /kid/);
  });
});

describe('権限の照らし方', () => {
  const roles = expandRoles({
    member: { permissions: ['cards:view'] },
    lead: { inherits: ['member'], permissions: ['cards:edit'] },
    loopA: { inherits: ['loopB'], permissions: [] },
    loopB: { inherits: ['loopA'], permissions: ['x'] },
  });
  const human = (role?: string) => ({ kind: 'human' as const, sub: 'u', role, scopes: [], claims: {} });

  it('人は役 (継承を含む) で、アプリは scopes で、人の代わりのアプリは両方の積で照らす', () => {
    assert.equal(isAllowed(human('lead'), ['cards:view', 'cards:edit'], roles), true);
    assert.equal(isAllowed(human('member'), ['cards:edit'], roles), false);
    assert.equal(isAllowed(human(undefined), ['cards:view'], roles), false);
    assert.equal(isAllowed(human(undefined), [], roles), true);
    assert.equal(isAllowed({ kind: 'app', sub: 'app:x', scopes: ['cards:view'], claims: {} }, ['cards:view'], roles), true);
    assert.equal(isAllowed({ kind: 'app', sub: 'app:x', scopes: [], claims: {} }, ['cards:view'], roles), false);
    const via = (role: string, scopes: string[]) => ({ kind: 'human' as const, sub: 'u', role, scopes, via: 'app:r', claims: {} });
    assert.equal(isAllowed(via('lead', ['cards:edit']), ['cards:edit'], roles), true);
    assert.equal(isAllowed(via('lead', []), ['cards:edit'], roles), false);
    assert.equal(isAllowed(via('member', ['cards:edit']), ['cards:edit'], roles), false);
    assert.equal(roles.get('loopA')?.has('x'), true); // 継承が輪でも止まる
  });
});

describe('ブラウザからの横取りの守り (任意)', () => {
  it('Origin があれば許した名前だけ。Host は許した名前だけ。設定が無ければ見ない', () => {
    assert.doesNotThrow(() => checkOriginAndHost({ origin: 'https://harbor.example', host: 'harbor.example' }, { origins: ['https://harbor.example'], hosts: ['harbor.example'] }));
    assert.doesNotThrow(() => checkOriginAndHost({ host: 'harbor.example' }, { origins: ['https://harbor.example'], hosts: ['harbor.example'] }));
    assert.throws(() => checkOriginAndHost({ origin: 'https://evil.example', host: 'harbor.example' }, { origins: ['https://harbor.example'] }), /Origin/);
    assert.throws(() => checkOriginAndHost({ host: '127.0.0.1:3000' }, { hosts: ['harbor.example'] }), /Host/);
    assert.doesNotThrow(() => checkOriginAndHost({ origin: 'https://evil.example' }, {}));
  });
});
