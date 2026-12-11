/**
 * 待ち受けの宛先 (HARMONY_LISTEN_HOST) の結線テスト: 実際の WsBridge で、
 * - 127.0.0.1 だけで待つと、この機器の外向きの口 (非 loopback の IP) と ::1 からは接続を断られる
 * - loopback (127.0.0.1 と ::1) で待つと、両方で HTTP と WebSocket に届き、2 つめの口でも Origin の検査が効く
 * - 不正な値では起動しない (待ち受けない)
 * - /health (loopback からの詳細) に listen が出る
 */
import { describe, it, expect, afterEach, vi } from "vitest";

const PORT = vi.hoisted(() => {
  const port = 6400 + Math.floor(Math.random() * 300);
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

function wsClose(url: string, headers: Record<string, string> = {}): Promise<{ opened: boolean; code: number }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    let opened = false;
    ws.on("open", () => { opened = true; ws.close(1000); });
    ws.on("close", (code) => resolve({ opened, code }));
    ws.on("error", reject);
  });
}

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
  it("両方の口で HTTP と WebSocket に届く。外向きの口からは断られる", async () => {
    await startWith("loopback");
    expect(await canConnect("127.0.0.1")).toBe(true);
    expect(await canConnect("::1")).toBe(true);
    if (externalIPv4) expect(await canConnect(externalIPv4)).toBe(false);
    const body = await (await fetch(`http://[::1]:${PORT}/health`)).json() as { listen?: string[] };
    expect(body.listen).toEqual([`127.0.0.1:${PORT}`, `[::1]:${PORT}`]);
    expect((await wsClose(`ws://127.0.0.1:${PORT}/`)).opened).toBe(true);
    expect((await wsClose(`ws://[::1]:${PORT}/`)).opened).toBe(true);
  });

  it("2 つめの口 (::1) の WebSocket でも、Origin の検査が効く (他サイトは close 1008)", async () => {
    await startWith("loopback");
    const r = await wsClose(`ws://[::1]:${PORT}/`, { Origin: "http://evil.example" });
    expect(r.code).toBe(1008);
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
