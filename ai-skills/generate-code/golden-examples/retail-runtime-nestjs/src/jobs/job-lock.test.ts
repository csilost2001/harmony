/** JobLock の試験 (依存なし): `npx tsx --test <このファイル>` */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JobLock } from './job-lock';

/** 手で終わらせる処理。started は動き始めた順を記録する */
function gate(name: string, started: string[]) {
  let open!: () => void;
  let fail!: (e: Error) => void;
  const done = new Promise<string>((resolve, reject) => { open = () => resolve(name); fail = reject; });
  return { task: () => { started.push(name); return done; }, open: () => open(), fail: (e: Error) => fail(e) };
}
const tick = () => new Promise<void>((r) => setImmediate(r));

test('同じ鍵は重ならず、呼んだ順に動く (別のジョブが同じ処理フローを呼ぶ)', async () => {
  const lock = new JobLock();
  const started: string[] = [];
  const a = gate('interval', started), b = gate('startup', started), c = gate('stream', started);
  const ra = lock.run(['flow:reconcile'], a.task);
  const rb = lock.run(['flow:reconcile'], b.task);
  const rc = lock.run(['flow:reconcile'], c.task);
  await tick();
  assert.deepEqual(started, ['interval']);
  a.open();
  await tick();
  assert.deepEqual(started, ['interval', 'startup']);
  b.open();
  await tick();
  assert.deepEqual(started, ['interval', 'startup', 'stream']); // 飛ばさず、全部動く
  c.open();
  assert.deepEqual(await Promise.all([ra, rb, rc]), ['interval', 'startup', 'stream']);
});

test('空いていれば、呼んだその場で動き始める', () => {
  const started: string[] = [];
  void new JobLock().run(['flow:a'], gate('a', started).task);
  assert.deepEqual(started, ['a']);
});

test('鍵が違えば並んで動く', async () => {
  const lock = new JobLock();
  const started: string[] = [];
  const a = gate('a', started), b = gate('b', started);
  const both = Promise.all([lock.run(['flow:a'], a.task), lock.run(['flow:b'], b.task)]);
  await tick();
  assert.deepEqual(started, ['a', 'b']);
  a.open(); b.open();
  await both;
});

test('同時に動かさない組が同じなら、処理フローが違っても重ならない (鍵が複数でも行き詰まらない)', async () => {
  const lock = new JobLock();
  const started: string[] = [];
  const a = gate('a', started), b = gate('b', started), c = gate('c', started);
  const all = Promise.all([
    lock.run(['flow:a', 'group:stock'], a.task),
    lock.run(['flow:b', 'group:stock'], b.task),
    lock.run(['flow:b'], c.task), // b の後ろに並ぶ
  ]);
  await tick();
  assert.deepEqual(started, ['a']);
  a.open(); await tick();
  assert.deepEqual(started, ['a', 'b']);
  b.open(); await tick();
  assert.deepEqual(started, ['a', 'b', 'c']);
  c.open();
  await all;
});

test('前の処理が失敗しても、次は動く。失敗はそのまま呼び手に返る', async () => {
  const lock = new JobLock();
  const started: string[] = [];
  const a = gate('a', started), b = gate('b', started);
  const ra = lock.run(['flow:a'], a.task);
  const rb = lock.run(['flow:a'], b.task);
  a.fail(new Error('down'));
  await assert.rejects(ra, /down/);
  await tick();
  assert.deepEqual(started, ['a', 'b']);
  b.open();
  assert.equal(await rb, 'b');
});
