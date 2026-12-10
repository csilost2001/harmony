/** CallerContext の試験 (依存なし): `npx tsx --test <このファイル>` */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { callerFrom, identityValue, systemContext } from './caller-context';

test('ジョブの文脈は、sub が system:<名前>。役・権限・印の項目は無い', () => {
  const ctx = systemContext('ReconcileOnStartup');
  assert.equal(ctx.kind, 'system');
  assert.equal(identityValue(ctx, 'sub'), 'system:ReconcileOnStartup');
  assert.equal(identityValue(ctx, 'role'), null);
  assert.deepEqual(identityValue(ctx, 'scopes'), []);
  assert.equal(identityValue(ctx, 'deviceId'), null);
});

test('HTTP の口は、確かめた相手をそのまま写す。無ければ anonymous (sub は null)', () => {
  const ctx = callerFrom({ kind: 'human', sub: 'u_1', role: 'operator', claims: { deviceId: 'd1' } });
  assert.deepEqual([identityValue(ctx, 'sub'), identityValue(ctx, 'role'), identityValue(ctx, 'deviceId')], ['u_1', 'operator', 'd1']);
  assert.deepEqual(ctx.scopes, []);
  assert.equal(callerFrom(undefined).kind, 'anonymous');
  assert.equal(identityValue(callerFrom(), 'sub'), null);
});
