/**
 * 待ち受けの宛先 (HARMONY_LISTEN_HOST) の結線テスト: 実際の WsBridge で、
 * - 127.0.0.1 だけで待つと、この機器の外向きの口 (非 loopback の IP) と ::1 からは接続を断られる
 * - loopback (127.0.0.1 と ::1) で待つと、両方で HTTP と WebSocket に届き、2 つめの口でも Origin の検査が効く
 * - 不正な値では起動しない (待ち受けない)
 * - /health (loopback からの詳細) に listen が出る
 */
import { describe, it, expect, afterEach, vi } from "vitest";

const PORT = await vi.hoisted(async () => {
  // OS に空きを選ばせる。fetch (undici) が断る番号 (bad port。前は乱数で 2% ほど当たって「fetch failed: bad port」で落ちた) は freePort が避ける。
  // 127.0.0.1 と ::1 の両方で待つ試験があるので、::1 でも空いている口を返す
  const { freePort } = await import("../test-helpers/ports.js");
  const port = await freePort();
  process.env.DESIGNER_MCP_PORT = String(port);
  return port;
});

import net from "node:net";
import os from "node:os";
import WebSocket from "ws";
import { WsBridge } from "../wsBridge.js";

/** この機器の、loopback でない IPv4 (無ければ undefined: その試験は飛ばす) */
const externalIPv4 = Object.values(os.networkInterfaces()).flat()
  .find((a) => a && a.family === "IPv4" && !a.internal)?.address;

/** ::1 で待てる機器か (IPv6 の無い機器ではその試験を飛ばす) */
const ipv6Loopback = await new Promise<boolean>((resolve) => {
  const s = net.createServer();
  s.once("error", () => resolve(false));
  s.listen(0, "::1", () => s.close(() => resolve(true)));
});

/** TCP でつなげるか (つながれば true、断られたら false) */
function canConnect(host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port: PORT });
    sock.once("connect", () => { sock.destroy(); resolve(true); });
    sock.once("error", () => resolve(false));
    sock.setTimeout(3000, () => { sock.destroy(); resolve(false); });
  });
}

type WsOutcome = { registered: boolean; code?: number; reason?: string };

/**
 * WebSocket でつなぎ、register を送る。`registered` が返れば受け入れ (registered: true)。
 * 先に切られたら、close の code と reason (Forbidden / Unauthorized / 1009 など) を返す。
 * payload を渡すと、register の代わりにそれを送る (上限の試験)
 */
function wsTry(url: string, headers: Record<string, string> = {}, payload?: string): Promise<WsOutcome> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    let done = false;
    const finish = (o: WsOutcome) => { if (!done) { done = true; resolve(o); } };
    ws.on("open", () => ws.send(payload ?? JSON.stringify({ type: "register", clientId: `c-listen-${Math.random()}` })));
    ws.on("message", (d) => {
      const m = JSON.parse(d.toString()) as { type?: string };
      if (m.type === "registered") { finish({ registered: true }); ws.close(1000); }
    });
    ws.on("close", (code, reason) => finish({ registered: false, code, reason: reason.toString() }));
    ws.on("error", (e) => { if (!done) reject(e); });
    setTimeout(() => { finish({ registered: false, code: -1, reason: "timeout" }); ws.terminate(); }, 5000);
  });
}

/** ::1 の口へ、ブラウザと同じ Host (localhost) で */
const v6 = () => `ws://[::1]:${PORT}/`;
const localHost = () => ({ Host: `localhost:${PORT}` });

let bridge: WsBridge | null = null;
afterEach(async () => {
  if (bridge) await bridge.stop();
  bridge = null;
  vi.unstubAllEnvs();
});

async function startWith(value: string): Promise<WsBridge> {
  vi.stubEnv("HARMONY_LISTEN_HOST", value);
  const b = new WsBridge();
  await b.start();
  bridge = b;
  return b;
}

describe("HARMONY_LISTEN_HOST=127.0.0.1", () => {
  it("127.0.0.1 には届き、/health の詳細に listen が出る", async () => {
    await startWith("127.0.0.1");
    expect(await canConnect("127.0.0.1")).toBe(true);
    const body = await (await fetch(`http://127.0.0.1:${PORT}/health`)).json() as { listen?: string[] };
    expect(body.listen).toEqual([`127.0.0.1:${PORT}`]);
  });

  it.skipIf(!externalIPv4)("この機器の外向きの口 (非 loopback の IP) からは、接続を断られる", async () => {
    await startWith("127.0.0.1");
    expect(await canConnect(externalIPv4!)).toBe(false);
  });

  it.skipIf(!ipv6Loopback)("::1 からも断られる (IPv4 の loopback だけで待つ)", async () => {
    await startWith("127.0.0.1");
    expect(await canConnect("::1")).toBe(false);
  });
});

describe.skipIf(!ipv6Loopback)("HARMONY_LISTEN_HOST=loopback (127.0.0.1 と ::1 の 2 つの口)", () => {
  it("両方の口で HTTP と WebSocket に届き、受け入れられる (registered が返る)。外向きの口からは断られる", async () => {
    await startWith("loopback");
    expect(await canConnect("127.0.0.1")).toBe(true);
    expect(await canConnect("::1")).toBe(true);
    if (externalIPv4) expect(await canConnect(externalIPv4)).toBe(false);
    const body = await (await fetch(`http://[::1]:${PORT}/health`)).json() as { listen?: string[] };
    expect(body.listen).toEqual([`127.0.0.1:${PORT}`, `[::1]:${PORT}`]);
    expect(await wsTry(`ws://127.0.0.1:${PORT}/`)).toEqual({ registered: true });
    expect(await wsTry(v6(), localHost())).toEqual({ registered: true });
  });

  it("2 つめの口 (::1) でも Host の検査が効く (Host が [::1] のままなら close 1008 Forbidden)", async () => {
    await startWith("loopback");
    expect(await wsTry(v6())).toMatchObject({ registered: false, code: 1008, reason: "Forbidden" });
  });

  it("2 つめの口 (::1) でも Origin の検査が効く (Host は localhost・他サイトの Origin は close 1008 Forbidden)", async () => {
    await startWith("loopback");
    expect(await wsTry(v6(), { ...localHost(), Origin: "http://evil.example" })).toMatchObject({ registered: false, code: 1008, reason: "Forbidden" });
    expect(await wsTry(v6(), { ...localHost(), Origin: "http://localhost:5173" })).toEqual({ registered: true });
  });

  it("2 つめの口 (::1) でも接続トークンが効く (無い・違うと close 1008 Unauthorized、合えば受け入れ)", async () => {
    vi.stubEnv("HARMONY_AUTH_TOKEN", "t0k3n-for-listen-test");
    await startWith("loopback");
    expect(await wsTry(v6(), localHost())).toMatchObject({ registered: false, code: 1008, reason: "Unauthorized" });
    expect(await wsTry(`${v6()}?token=t0k3n-for-listen-test`, localHost())).toEqual({ registered: true });
  });

  it("2 つめの口 (::1) でも、1 メッセージの上限 (maxPayload) が効く (超えると close 1009)", async () => {
    vi.stubEnv("HARMONY_MAX_WS_PAYLOAD_BYTES", "1024");
    await startWith("loopback");
    expect(await wsTry(v6(), localHost(), "x".repeat(4096))).toMatchObject({ registered: false, code: 1009 });
  });
});

describe.skipIf(!ipv6Loopback)("IPv6 の書き方の違い (正規化)", () => {
  it("::1 と 0:0:0:0:0:0:0:1 を並べても、1 つの口として待つ (自分どうしで EADDRINUSE にならない)", async () => {
    await startWith("::1,0:0:0:0:0:0:0:1");
    const body = await (await fetch(`http://[::1]:${PORT}/health`)).json() as { listen?: string[] };
    expect(body.listen).toEqual([`[::1]:${PORT}`]);
  });
});

describe("不正な値", () => {
  it("名前 (localhost) では起動しない。待ち受けもしない", async () => {
    vi.stubEnv("HARMONY_LISTEN_HOST", "localhost");
    const b = new WsBridge();
    await expect(b.start()).rejects.toThrow(/HARMONY_LISTEN_HOST/);
    expect(await canConnect("127.0.0.1")).toBe(false);
    await b.stop();
  });
});

describe("未設定 (既定)", () => {
  it("今までどおり 0.0.0.0 で待つ", async () => {
    vi.stubEnv("HARMONY_LISTEN_HOST", "");
    const b = new WsBridge();
    await b.start();
    bridge = b;
    const body = await (await fetch(`http://127.0.0.1:${PORT}/health`)).json() as { listen?: string[] };
    expect(body.listen).toEqual([`0.0.0.0:${PORT}`]);
  });
});
