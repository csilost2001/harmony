// 流れを受ける土台 (sse-stream.ts) を、偽の SSE の相手 (この試験の中で立てる HTTP サーバ) に向けて確かめる (#1632)。
// 流し方: リポジトリの根で npx tsx --test ai-skills/generate-code/golden-examples/retail-runtime-nestjs/src/jobs/sse-stream.test.ts
// (ほかの *.spec.ts は jest + NestJS の依存が要る。これは依存なしで流せる)
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SseStream, parseSseLine, type SseEvent, type SseStreamOptions } from './sse-stream';

type Conn = { n: number; lastEventId?: string; res: http.ServerResponse; at: number };
let server: http.Server | null = null;
let stream: SseStream | null = null;
afterEach(async () => {
  await stream?.stop();
  stream = null;
  if (server) { server.closeAllConnections(); await new Promise<void>((ok) => server!.close(() => ok())); server = null; }
});

/** 偽の相手。つながるたびに onConnect (何本目か・Last-Event-ID・時刻)。head で状態と種類を変えられる */
async function fakeServer(onConnect: (c: Conn) => void, head: (n: number) => { status: number; type?: string } = () => ({ status: 200 })): Promise<string> {
  let n = 0;
  server = http.createServer((req, res) => {
    n += 1;
    const h = head(n);
    if (h.status !== 200 || h.type) { res.writeHead(h.status, h.type ? { 'content-type': h.type } : {}); }
    else res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' });
    if (h.status !== 200 || (h.type && !h.type.startsWith('text/event-stream'))) { res.end(h.type ? '<html></html>' : undefined); onConnect({ n, res, at: Date.now() }); return; }
    onConnect({ n, lastEventId: req.headers['last-event-id'] as string | undefined, res, at: Date.now() });
  });
  await new Promise<void>((ok) => server!.listen(0, '127.0.0.1', ok));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}/v1/events/stream`;
}
const until = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error('時間切れ'); await new Promise((r) => setTimeout(r, 5)); }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const open = (o: Partial<SseStreamOptions> & { url: string }) => {
  stream = new SseStream({ handlers: {}, fallback: async () => {}, onHandlerError: () => {}, ...o });
  stream.start();
  return stream;
};

describe('SSE の 1 行を読む', () => {
  it('フィールドと値・先頭の空白 1 つ・コロンの無い行・コメント', () => {
    assert.deepEqual(parseSseLine('event: task.completed'), { field: 'event', value: 'task.completed' });
    assert.deepEqual(parseSseLine('data:  two spaces'), { field: 'data', value: ' two spaces' });
    assert.deepEqual(parseSseLine('data'), { field: 'data', value: '' });
    assert.equal(parseSseLine(': keep-alive'), null);
  });
});

describe('流れを受ける (schedule.kind = stream)', () => {
  it('名前ごとの受け手に振り分け、無い名前は既定の受け手。届いた順に 1 つずつ', async () => {
    const url = await fakeServer((c) => {
      c.res.write(': hello\n\n');
      c.res.write('event: task.completed\ndata: {"taskId":1}\nid: 1\n\n');
      c.res.write('event: task.failed\ndata: {"taskId":2}\nid: 2\n\n');
      c.res.write('event: task.completed\ndata: {"taskId":3}\nid: 3\n\n');
    });
    const log: string[] = [];
    let busy = false;
    const handle = (name: string) => async (e: SseEvent) => {
      assert.equal(busy, false, '前の出来事の処理中に次が渡された');
      busy = true;
      await sleep(20);
      log.push(`${name}:${JSON.parse(e.data).taskId}:${e.id}`);
      busy = false;
    };
    open({ url, handlers: { 'task.completed': handle('completed') }, fallback: handle('fallback') });
    await until(() => log.length === 3);
    assert.deepEqual(log, ['completed:1:1', 'fallback:2:2', 'completed:3:3']);
  });

  it('1 つの出来事が細切れに届いても・改行が CRLF や CR でも・先頭に BOM があっても読む', async () => {
    const url = await fakeServer(async (c) => {
      c.res.write('﻿event: a\r\nda');
      await sleep(15);
      c.res.write('ta: line1\r');
      await sleep(15);
      c.res.write('\ndata: line2\r\n\r\n');
      c.res.write('event: b\rdata: x\r\r');
      c.res.write('event: c\ndata: y\n\r\n'); // 改行の種類が混ざった空行
    });
    const got: string[] = [];
    open({ url, handlers: {}, fallback: async (e) => { got.push(`${e.event}=${e.data}`); } });
    await until(() => got.length === 3);
    assert.deepEqual(got, ['a=line1\nline2', 'b=x', 'c=y']);
  });

  it('相手が閉じたら、つなぎ直しの時間だけ待ってつなぎ直し、最後に受けた id を Last-Event-ID で送る', async () => {
    const conns: Conn[] = [];
    const url = await fakeServer((c) => {
      conns.push(c);
      if (c.n === 1) { c.res.write('event: a\ndata: 1\nid: 41\n\n'); c.res.end(); }
      else c.res.write('event: a\ndata: 2\nid: 42\n\n');
    });
    const got: string[] = [];
    const states: string[] = [];
    open({ url, handlers: { a: async (e) => { got.push(e.data); } }, onState: (s) => states.push(s), initialDelayMs: 40 });
    await until(() => got.length === 2);
    assert.deepEqual(conns.map((c) => c.lastEventId), [undefined, '41']);
    assert.ok(conns[1].at - conns[0].at >= 35, 'つなぎ直しの時間だけ待つ');
    assert.deepEqual(states.slice(0, 3), ['connected', 'disconnected', 'connected']);
  });

  it('data の無いかたまりは渡さないが、id: と retry: は反映する。空の id: で Last-Event-ID を送らなくなる', async () => {
    const conns: Conn[] = [];
    const url = await fakeServer((c) => {
      conns.push(c);
      if (c.n === 1) { c.res.write('id: 7\n\n'); c.res.end(); }
      else if (c.n === 2) { c.res.write('id:\n\n'); c.res.end(); }
      else c.res.write('data: done\n\n');
    });
    const got: string[] = [];
    open({ url, fallback: async (e) => { got.push(e.data); }, initialDelayMs: 10 });
    await until(() => got.length === 1);
    assert.deepEqual(conns.map((c) => c.lastEventId), [undefined, '7', undefined]);
  });

  it('相手の retry: に以後ずっと従う。0 などは下限 (100 ms) に上げる', async () => {
    const conns: Conn[] = [];
    const url = await fakeServer((c) => {
      conns.push(c);
      if (c.n === 1) c.res.write('retry: 0\n\n');
      c.res.end();
    });
    open({ url, initialDelayMs: 10 });
    await until(() => conns.length >= 4, 2000);
    const gaps = conns.slice(1).map((c, i) => c.at - conns[i].at);
    for (const g of gaps) assert.ok(g >= 90, `間隔 ${g} ms が 100 ms の下限より短い (連打している)`);
  });

  it('つながらない失敗が続くと、間隔を 2 倍ずつ延ばし、上限で止める', async () => {
    const conns: Conn[] = [];
    const url = await fakeServer((c) => conns.push(c), () => ({ status: 503 }));
    const reasons: Array<string | undefined> = [];
    open({ url, initialDelayMs: 20, maxDelayMs: 80, onState: (s, d) => { if (s === 'disconnected') reasons.push(d); } });
    await until(() => conns.length >= 5, 3000);
    const gaps = conns.slice(1).map((c, i) => c.at - conns[i].at);
    // 20, 40, 80, 80 (上限)
    assert.ok(gaps[0] >= 15 && gaps[0] < 40, `1 回目 ${gaps[0]}`);
    assert.ok(gaps[1] >= 35 && gaps[1] < 70, `2 回目 ${gaps[1]}`);
    assert.ok(gaps[2] >= 75 && gaps[3] >= 75 && gaps[3] < 140, `上限 ${gaps[2]}, ${gaps[3]}`);
    assert.equal(reasons[0], 'status 503');
  });

  it('text/event-stream でない応答 (プロキシの HTML など) は失敗としてつなぎ直す。204 はつなぎ直しをやめる', async () => {
    let conns = 0;
    const url = await fakeServer(() => { conns += 1; }, (n) => (n === 1 ? { status: 200, type: 'text/html' } : { status: 204 }));
    const states: string[] = [];
    open({ url, initialDelayMs: 10, onState: (s, d) => states.push(`${s}:${d ?? ''}`) });
    await until(() => states.some((s) => s.startsWith('stopped')));
    await sleep(60);
    assert.equal(conns, 2);
    assert.deepEqual(states, ['disconnected:content-type text/html', 'stopped:status 204']);
  });

  it('受け手が失敗しても、流れは止めずに次の出来事を渡す', async () => {
    const url = await fakeServer((c) => { c.res.write('event: a\ndata: 1\n\n'); c.res.write('event: a\ndata: 2\n\n'); });
    const got: string[] = [];
    const errors: string[] = [];
    open({
      url,
      handlers: { a: async (e) => { if (e.data === '1') throw new Error('だめ'); got.push(e.data); } },
      onHandlerError: (e, err) => errors.push(`${e.data}:${(err as Error).message}`),
    });
    await until(() => got.length === 1);
    assert.deepEqual(errors, ['1:だめ']);
    assert.deepEqual(got, ['2']);
  });

  it('stop() で切れ、読み込み済みの残りの出来事も渡さず、つなぎ直さない', async () => {
    let conns = 0;
    const url = await fakeServer((c) => { conns += 1; c.res.write(['0', '1', '2', '3', '4'].map((d) => `data: ${d}\n\n`).join('')); });
    const got: string[] = [];
    const s = open({ url, initialDelayMs: 10, fallback: async (e) => { got.push(e.data); if (e.data === '0') void s.stop(); await sleep(10); } });
    await until(() => got.length >= 1);
    await s.stop();
    await sleep(60);
    assert.deepEqual(got, ['0']);
    assert.equal(conns, 1);
  });

  it('何も届かないまま idleTimeoutMs 過ぎたら、切ってつなぎ直す', async () => {
    let conns = 0;
    const url = await fakeServer(() => { conns += 1; }); // 何も送らない
    const reasons: Array<string | undefined> = [];
    open({ url, initialDelayMs: 10, idleTimeoutMs: 50, onState: (st, d) => { if (st === 'disconnected') reasons.push(d); } });
    await until(() => conns >= 2);
    assert.equal(reasons[0], 'no data for 50 ms');
  });

  it('受け手が idleTimeoutMs より長くかかっても、切らない (JobLock を待つ分も無通信に数えない)', async () => {
    let conns = 0;
    const url = await fakeServer((c) => { conns += 1; c.res.write('data: 1\n\n'); setTimeout(() => c.res.write('data: 2\n\n'), 20); });
    const got: string[] = [];
    open({ url, initialDelayMs: 10, idleTimeoutMs: 100, fallback: async (e) => { if (e.data === '1') await sleep(250); got.push(e.data); } });
    await until(() => got.length >= 2);
    assert.deepEqual(got, ['1', '2']);
    assert.equal(conns, 1);
  });
});
