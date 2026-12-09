// 外の流れ (SSE) につなぎ続ける土台 (流れを受けるジョブ schedule.kind = stream。#1632)。生成物に 1 つ。設計の値は持たない。
// 写し方: ai-skills/generate-code/templates/backend/typescript-nestjs/JOB.md の「流れを受ける」
//
// - fetch で text/event-stream を読み、出来事 (event:・data:・id:) に分けて、名前ごとの受け手に渡す (無い名前は既定の受け手)
// - 届いた順に 1 つずつ渡す (前の出来事の処理が終わるまで、次を渡さない)
// - 切れたら (相手が閉じた・通信の失敗・2xx 以外)、間隔を延ばしながらつなぎ直す。つながったら間隔を最初に戻す
// - つなぎ直すときは、最後に受けた id を Last-Event-ID で送る (相手が対応していれば、取りこぼしを送り直してもらえる)
// - 取りこぼしは無くならない前提で使う: 別のジョブ (interval) の見直しで埋める (JOB.md)
// フレームワークに依存しない (Node 18 以降の fetch)。試験で偽の相手に向けられる。

export interface SseEvent {
  /** event: の値。無ければ 'message' (SSE の決まり) */
  event: string;
  /** data: の行をつないだもの。JSON なら呼ぶ側で JSON.parse する */
  data: string;
  id?: string;
}

export interface SseStreamOptions {
  url: string;
  headers?: Record<string, string>;
  /** 出来事の名前ごとの受け手 (設計の schedule.events) */
  handlers: Record<string, (e: SseEvent) => Promise<void>>;
  /** 名前が handlers に無い出来事の受け手 (設計のジョブの processFlowId) */
  fallback: (e: SseEvent) => Promise<void>;
  /** 受け手が失敗したとき (流れは止めない) */
  onHandlerError?: (e: SseEvent, error: unknown) => void;
  /** つながった・切れた (ログ用) */
  onState?: (state: 'connected' | 'disconnected', detail?: string) => void;
  /** つなぎ直しの最初の間隔と上限 (ミリ秒)。既定 1000 / 60000 */
  initialDelayMs?: number;
  maxDelayMs?: number;
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
  });

/** SSE の 1 つの出来事のかたまり (空行で区切られた行の並び) を読む。data も event も無い (コメントだけ) なら null */
export function parseSseBlock(block: string): (SseEvent & { retry?: number }) | null {
  let event = '', id: string | undefined, retry: number | undefined;
  const data: string[] = [];
  let hasData = false;
  for (const raw of block.split(/\r\n|\r|\n/)) {
    if (!raw || raw.startsWith(':')) continue; // 空行・コメント
    const i = raw.indexOf(':');
    const field = i < 0 ? raw : raw.slice(0, i);
    let value = i < 0 ? '' : raw.slice(i + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') event = value;
    else if (field === 'data') { data.push(value); hasData = true; }
    else if (field === 'id') id = value;
    else if (field === 'retry' && /^\d+$/.test(value)) retry = Number(value);
  }
  if (!hasData) return null;
  return { event: event || 'message', data: data.join('\n'), ...(id !== undefined ? { id } : {}), ...(retry !== undefined ? { retry } : {}) };
}

export class SseStream {
  private readonly abort = new AbortController();
  private lastEventId: string | undefined;
  private loop: Promise<void> | null = null;

  constructor(private readonly o: SseStreamOptions) {}

  /** つなぎ始める (待たない)。stop() までつなぎ直し続ける */
  start(): void {
    this.loop ??= this.run();
  }

  /** 止める (つないでいる要求を切り、つなぎ直しをやめる)。処理中の出来事は最後まで渡す */
  async stop(): Promise<void> {
    this.abort.abort();
    await this.loop;
  }

  private async run(): Promise<void> {
    const first = this.o.initialDelayMs ?? 1000, max = this.o.maxDelayMs ?? 60000;
    let delay = first;
    while (!this.abort.signal.aborted) {
      let reason = '';
      try {
        const headers: Record<string, string> = { accept: 'text/event-stream', ...this.o.headers };
        if (this.lastEventId !== undefined) headers['last-event-id'] = this.lastEventId;
        const res = await fetch(this.o.url, { headers, signal: this.abort.signal });
        if (!res.ok || !res.body) {
          reason = `status ${res.status}`;
          await res.body?.cancel();
        } else {
          this.o.onState?.('connected');
          delay = first; // つながったら、間隔を最初に戻す
          const retry = await this.read(res.body);
          if (retry !== undefined) delay = retry; // 相手が retry: で間隔を指したら従う
          reason = 'closed by server';
        }
      } catch (e) {
        if (this.abort.signal.aborted) break;
        reason = e instanceof Error ? e.message : String(e);
      }
      if (this.abort.signal.aborted) break;
      this.o.onState?.('disconnected', reason);
      await sleep(delay, this.abort.signal);
      delay = Math.min(delay * 2, max);
    }
  }

  /** 流れを最後まで読む。相手が retry: を送っていれば、その値を返す */
  private async read(body: ReadableStream<Uint8Array>): Promise<number | undefined> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buf = '', retry: number | undefined;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let m: RegExpExecArray | null;
        // 空行 (改行 2 つ) で 1 つの出来事
        while ((m = /\r\n\r\n|\n\n|\r\r/.exec(buf))) {
          const block = buf.slice(0, m.index);
          buf = buf.slice(m.index + m[0].length);
          const ev = parseSseBlock(block);
          if (!ev) continue;
          if (ev.retry !== undefined) retry = ev.retry;
          if (ev.id !== undefined) this.lastEventId = ev.id;
          const { retry: _r, ...event } = ev;
          const handler = this.o.handlers[event.event] ?? this.o.fallback;
          try { await handler(event); } // 1 つずつ (前が終わるまで次を渡さない)
          catch (error) { this.o.onHandlerError?.(event, error); }
        }
      }
    } catch (e) {
      if (!this.abort.signal.aborted) throw e;
    } finally {
      reader.releaseLock();
    }
    return retry;
  }
}
