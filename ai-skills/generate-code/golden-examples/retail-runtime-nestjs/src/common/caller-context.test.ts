/** CallerContext の試験 (依存なし): `npx tsx --test <このファイル>` */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { callerFrom, claimValue, systemContext } from './caller-context';

test('ジョブの文脈は、kind が system・sub が system:<名前>。役・権限・via・印の項目は無い', () => {
  const ctx = systemContext('ReconcileOnStartup');
  assert.deepEqual(ctx, { kind: 'system', sub: 'system:ReconcileOnStartup', role: null, scopes: [], via: null, claims: {} });
  assert.equal(claimValue(ctx, 'deviceId'), null);
});

test('HTTP の口は、確かめた相手をそのまま写す (kind と via も)。無ければ anonymous', () => {
  const ctx = callerFrom({ kind: 'human', sub: 'u_1', role: 'operator', via: 'app:cli', claims: { deviceId: 'd1' } });
  assert.deepEqual([ctx.kind, ctx.sub, ctx.role, ctx.via, claimValue(ctx, 'deviceId')], ['human', 'u_1', 'operator', 'app:cli', 'd1']);
  assert.deepEqual(ctx.scopes, []);
  assert.deepEqual([callerFrom().kind, callerFrom().sub, callerFrom().via], ['anonymous', null, null]);
});

test('継承した名前は、印の項目として拾わない', () => {
  const ctx = callerFrom({ kind: 'human', sub: 'u_1' });
  assert.equal(claimValue(ctx, 'constructor'), null);
  assert.equal(claimValue(ctx, 'toString'), null);
});
