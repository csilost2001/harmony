/**
 * 試験用の手元の HTTP サーバー。Claude (POST /v1/messages) と OpenAI 互換 (POST /v1/chat/completions) の両方の形で答える。
 * 答え方は route ごとの関数で決め、受けた要求 (道・ヘッダー・本文) を順に残す。
 */
import http from "node:http";
import type { AddressInfo } from "node:net";

export interface Received {
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  body: any;
}
export interface Reply {
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
  /** 答えずに待つ (時間切れの試験) */
  hangMs?: number;
  /** 接続を切る (通信の失敗の試験) */
  destroy?: boolean;
}
export type Handler = (req: Received, index: number) => Reply | Promise<Reply>;

export interface MockServer {
  url: string;
  received: Received[];
  setHandler(h: Handler): void;
  close(): Promise<void>;
}

export async function startServer(handler: Handler): Promise<MockServer> {
  let current = handler;
  const received: Received[] = [];
  const sockets = new Set<import("node:net").Socket>();
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let body: unknown = raw;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        // そのまま
      }
      const r: Received = { method: req.method ?? "", path: req.url ?? "", headers: req.headers, body };
      received.push(r);
      const reply = await current(r, received.length - 1);
      if (reply.destroy) {
        req.socket.destroy();
        return;
      }
      if (reply.hangMs) await new Promise((x) => setTimeout(x, reply.hangMs));
      if (res.destroyed) return;
      res.writeHead(reply.status ?? 200, { "content-type": "application/json", ...reply.headers });
      res.end(typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body ?? {}));
    });
  });
  server.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    received,
    setHandler(h) {
      current = h;
    },
    close: () =>
      new Promise<void>((r) => {
        for (const s of sockets) s.destroy();
        server.close(() => r());
      }),
  };
}

// ---- 答えの形 ----

export function claudeMessage(text: string, opts: { stop?: string; model?: string; usage?: Record<string, unknown>; stopDetails?: unknown } = {}) {
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: opts.model ?? "claude-test-served",
    content: [
      { type: "thinking", thinking: "", signature: "x" },
      { type: "text", text },
    ],
    stop_reason: opts.stop ?? "end_turn",
    stop_sequence: null,
    ...(opts.stopDetails ? { stop_details: opts.stopDetails } : {}),
    usage: {
      input_tokens: 100,
      output_tokens: 50,
      cache_read_input_tokens: 10,
      cache_creation_input_tokens: 0,
      output_tokens_details: { thinking_tokens: 20 },
      ...opts.usage,
    },
  };
}

export function claudeError(type: string, message: string, errorCode?: string) {
  return {
    type: "error",
    error: { type, message, ...(errorCode ? { details: { error_code: errorCode } } : {}) },
    request_id: "req_test",
  };
}

export function oaCompletion(content: string | null, opts: { finish?: string; refusal?: string | null; model?: string } = {}) {
  return {
    id: "chatcmpl-test",
    object: "chat.completion",
    model: opts.model ?? "oa-test-served",
    choices: [{ index: 0, finish_reason: opts.finish ?? "stop", message: { role: "assistant", content, refusal: opts.refusal ?? null } }],
    usage: {
      prompt_tokens: 120,
      completion_tokens: 30,
      prompt_tokens_details: { cached_tokens: 20 },
      completion_tokens_details: { reasoning_tokens: 5 },
    },
  };
}

export function oaError(message: string, code?: string | null, type = "invalid_request_error") {
  return { error: { message, type, code: code ?? null } };
}
