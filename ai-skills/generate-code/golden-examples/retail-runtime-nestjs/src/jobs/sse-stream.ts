// 外の流れ (SSE) につなぎ続ける土台 (流れを受けるジョブ schedule.kind = stream。#1632)。生成物に 1 つ。設計の値は持たない。
// 写し方: ai-skills/generate-code/templates/backend/typescript-nestjs/JOB.md の「流れを受ける」
//
// - fetch で text/event-stream を行ごとに読み (改行は CRLF・LF・CR のどれでも)、空行で 1 つの出来事にして、名前ごとの受け手に渡す
//   (無い名前は既定の受け手)。data: が無いかたまりは渡さないが、id: と retry: は反映する (HTML の SSE の決まり)
// - 届いた順に 1 つずつ渡す (前の出来事の処理が終わるまで、次を渡さない)。stop() のあとは渡さない
// - つなぎ直しの間隔: つながってから切れたときは「つなぎ直しの時間」(既定 1 秒。相手が retry: を送ればその値を以後ずっと使う。
//   100 ms〜上限に収める) だけ待つ。つながらない失敗が続くときは、そこから 2 倍ずつ延ばす (上限 既定 60 秒)
// - つなぎ直すときは、最後に受けた id を Last-Event-ID で送る (空の id: を受けたら送らない)
// - 応答が text/event-stream でない・2xx でないときは失敗としてつなぎ直す。204 はつなぎ直しをやめる (相手が「もう来るな」と言っている)
// - 何も届かないまま idleTimeoutMs 過ぎたら切ってつなぎ直す (相手が心拍のコメントを送る間隔より長くする。0 で見張らない)
// - 取りこぼしは無くならない前提で使う: 別のジョブ (interval) の見直しで埋める (JOB.md)
// フレームワークに依存しない (Node 18 以降の fetch)。試験で偽の相手に向けられる。

export interface SseEvent {
  /** event: の値。無ければ 'message' (SSE の決まり) */
  event: string;
  /** data: の行をつないだもの。JSON なら呼ぶ側で JSON.parse する */
  data: string;
  /** この出来事の時点の最後の id (無ければ undefined) */
  id?: string;
}

export interface SseStreamOptions {
  url: string;
  headers?: Record<string, string>;
  /** 出来事の名前ごとの受け手 (設計の schedule.events) */
  /** 受け手。戻り値は使わない (処理フローの Service の結果をそのまま返してよい) */
  handlers: Record<string, (e: SseEvent) => Promise<unknown>>;
  /** 名前が handlers に無い出来事の受け手 (設計のジョブの processFlowId。無いジョブでは、ログに残して捨てる受け手) */
  fallback: (e: SseEvent) => Promise<unknown>;
  /** 受け手が失敗したとき (流れは止めない)。省くと console.error */
  onHandlerError?: (e: SseEvent, error: unknown) => void;
  /** つながった・切れた・やめた (ログ用) */
  onState?: (state: 'connected' | 'disconnected' | 'stopped', detail?: string) => void;
  /** つなぎ直しの時間 (相手が retry: を送るまで) と、延ばすときの上限 (ミリ秒)。既定 1000 / 60000 */
  initialDelayMs?: number;
  maxDelayMs?: number;
  /** 何も届かないまま、この時間が過ぎたら切ってつなぎ直す (ミリ秒)。既定 0 (見張らない) */
  idleTimeoutMs?: number;
}

/** 相手の retry: の下限 (0 などで相手を叩き続けないため) */
const MIN_RETRY_MS = 100;

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
  });

/** 1 行を読んだ結果 (SSE の決まりの「フィールドを処理する」) */
type Field = { field: string; value: string } | null;
export function parseSseLine(line: string): Field {
  if (line === '' || line.startsWith(':')) return null; // 空行は呼ぶ側で扱う・コメント
  const i = line.indexOf(':');
  const field = i < 0 ? line : line.slice(0, i);
  let value = i < 0 ? '' : line.slice(i + 1);
  if (value.startsWith(' ')) value = value.slice(1);
  return { field, value };
}

class Stopped extends Error {}

export class SseStream {
  private readonly abort = new AbortController();
  private lastEventId = '';
  private reconnectMs: number;
  private loop: Promise<void> | null = null;

  constructor(private readonly o: SseStreamOptions) {
    this.reconnectMs = o.initialDelayMs ?? 1000;
  }

  /** つなぎ始める (待たない)。stop() までつなぎ直し続ける */
  start(): void {
    this.loop ??= this.run();
  }

  /** 止める (つないでいる要求を切り、つなぎ直しをやめる)。処理中の出来事はその 1 つだけ最後まで待ち、残りは渡さない */
  async stop(): Promise<void> {
    this.abort.abort();
    await this.loop;
  }

  private get stopped(): boolean {
    return this.abort.signal.aborted;
  }

  private async run(): Promise<void> {
    const max = this.o.maxDelayMs ?? 60000;
    let failures = 0; // つながらない失敗が続いた回数
    while (!this.stopped) {
      let reason = '';
      let connected = false;
      const conn = new AbortController(); // この 1 本の接続 (無通信の見張りで切る)
      const onStop = () => conn.abort();
      this.abort.signal.addEventListener('abort', onStop, { once: true });
      // 無通信の見張り: つなぎに行く前から始め (応答の頭が来ないときも)、何か届くたびに延ばす
      const idleMs = this.o.idleTimeoutMs ?? 0;
      let idleTimer: ReturnType<typeof setTimeout> | undefined;
      let idled = false;
      const kick = () => {
        if (!idleMs) return;
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => { idled = true; conn.abort(); }, idleMs);
      };
      kick();
      try {
        const headers: Record<string, string> = { accept: 'text/event-stream', 'cache-control': 'no-cache', ...this.o.headers };
        if (this.lastEventId) headers['last-event-id'] = this.lastEventId;
        const res = await fetch(this.o.url, { headers, signal: conn.signal });
        const type = res.headers.get('content-type') ?? '';
        if (res.status === 204) {
          await res.body?.cancel();
          this.o.onState?.('stopped', 'status 204');
          return;
        }
        if (!res.ok || !res.body || !/^text\/event-stream\b/i.test(type)) {
          reason = !res.ok ? `status ${res.status}` : `content-type ${type || '(無し)'}`;
          await res.body?.cancel();
        } else {
          connected = true;
          failures = 0;
          this.o.onState?.('connected');
          reason = await this.read(res.body, kick, () => clearTimeout(idleTimer));
        }
      } catch (e) {
        if (e instanceof Stopped || this.stopped) break;
        reason = idled ? `no data for ${idleMs} ms` : e instanceof Error ? e.message : String(e);
      } finally {
        clearTimeout(idleTimer);
        this.abort.signal.removeEventListener('abort', onStop);
      }
      if (this.stopped) break;
      this.o.onState?.('disconnected', reason);
      // つながってから切れた: つなぎ直しの時間だけ待つ / つながらない失敗が続く: 2 倍ずつ延ばす
      if (!connected) failures += 1;
      const wait = connected ? this.reconnectMs : Math.min(this.reconnectMs * 2 ** (failures - 1), max);
      await sleep(wait, this.abort.signal);
    }
  }

  /** 流れを最後まで読む。切れた理由を返す */
  private async read(body: ReadableStream<Uint8Array>, kick: () => void, pause: () => void): Promise<string> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let first = true;
    let event = '', data: string[] = [], hasData = false;
    const dispatch = async () => {
      const e: SseEvent = { event: event || 'message', data: data.join('\n'), ...(this.lastEventId ? { id: this.lastEventId } : {}) };
      const send = hasData;
      event = ''; data = []; hasData = false;
      if (!send) return;
      if (this.stopped) throw new Stopped();
      const handler = this.o.handlers[e.event] ?? this.o.fallback;
      // 受け手が動いている間は読んでいないので、無通信に数えない (JobLock を待つ分も)
      pause();
      try { await handler(e); } // 1 つずつ (前が終わるまで次を渡さない)
      catch (error) { (this.o.onHandlerError ?? ((ev, err) => console.error(`SSE の出来事 ${ev.event} の処理に失敗しました`, err)))(e, error); }
      finally { kick(); }
    };
    const line = async (l: string) => {
      if (l === '') return dispatch();
      const f = parseSseLine(l);
      if (!f) return;
      if (f.field === 'event') event = f.value;
      else if (f.field === 'data') { data.push(f.value); hasData = true; }
      else if (f.field === 'id') { if (!f.value.includes('\0')) this.lastEventId = f.value; } // 空の id: は「送らない」に戻す
      else if (f.field === 'retry' && /^\d+$/.test(f.value)) this.reconnectMs = Math.min(Math.max(Number(f.value), MIN_RETRY_MS), this.o.maxDelayMs ?? 60000);
    };
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        kick();
        buf += decoder.decode(value, { stream: true });
        if (first && buf.length) { if (buf.charCodeAt(0) === 0xfeff) buf = buf.slice(1); first = false; }
        // 行ごと。末尾の \r は、次のかたまりの \n と組みになるかもしれないので残す
        let m: RegExpExecArray | null;
        while ((m = /\r\n|\n|\r(?!$)/.exec(buf))) {
          const l = buf.slice(0, m.index);
          buf = buf.slice(m.index + m[0].length);
          if (this.stopped) throw new Stopped();
          await line(l);
        }
      }
      return 'closed by server';
    } catch (e) {
      if (e instanceof Stopped || this.stopped) throw new Stopped();
      throw e; // 無通信の見張りで切ったときも、ここから run() が理由をつける
    } finally {
      reader.releaseLock();
    }
  }
}
