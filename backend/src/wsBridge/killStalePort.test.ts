/**
 * 起動のときに、同じ口の古い backend を止める仕組みが、相手を間違えないこと。
 * 配布 image の lsof (busybox) は口の指定を無視して全部のプロセスを返すので、以前は関係の無いプロセスに kill -9 をしていた。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const execSync = vi.hoisted(() => vi.fn());
vi.mock("child_process", () => ({ execSync }));
vi.mock("node:os", async (orig) => ({ ...(await orig<typeof import("node:os")>()), platform: () => "linux" }));

import { killStaleProcessOnPort, looksLikeBackend, parseLsofPids } from "./killStalePort.js";

const BUSYBOX = "1\t/usr/local/bin/node\t/dev/null\n1\t/usr/local/bin/node\tsocket:[123456]\n42\t/bin/busybox\tpipe:[777]\n57\t/usr/local/bin/node\t/app/logs/5179\n";
const kills = () => execSync.mock.calls.map((c) => String(c[0])).filter((c) => c.startsWith("kill"));
/** lsof の返りと、番号ごとの起動の命令 */
function env(lsof: string, commands: Record<number, string> = {}) {
  execSync.mockImplementation((cmd: string) => {
    if (cmd.startsWith("lsof")) return lsof;
    const m = /^ps .* -p (\d+)$/.exec(cmd);
    if (m) { const c = commands[Number(m[1])]; if (!c) throw new Error("no such process"); return `${c}\n`; }
    return "";
  });
}

beforeEach(() => { execSync.mockReset(); vi.stubEnv("NODE_ENV", "development"); vi.spyOn(console, "warn").mockImplementation(() => undefined); vi.spyOn(console, "error").mockImplementation(() => undefined); });
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("古い backend を止める仕組み", () => {
  it("簡易版の lsof (口の指定を無視して全部を返す) の返りは信用せず、何も止めない", () => {
    expect(parseLsofPids(BUSYBOX)).toBeNull();
    env(BUSYBOX, { 42: "sh", 57: "node backend/dist/index.js" });
    expect(killStaleProcessOnPort(5179)).toBe(false);
    expect(kills()).toEqual([]);
  });

  it("配布 image・本番 (NODE_ENV=production) では、調べもしない", () => {
    vi.stubEnv("NODE_ENV", "production");
    env("4242\n", { 4242: "node backend/dist/index.js" });
    expect(killStaleProcessOnPort(5179)).toBe(false);
    expect(execSync).not.toHaveBeenCalled();
  });

  it("Harmony の backend でない相手・何か分からない相手は止めない", () => {
    env("4242\n4343\n", { 4242: "python3 -m http.server 5179" });
    expect(killStaleProcessOnPort(5179)).toBe(false);
    expect(kills()).toEqual([]);
  });

  it("Harmony の backend だけを止める (自分・番号 1 は止めない)", () => {
    env(`1\n${process.pid}\n4242\n4343\n`, { 1: "node backend/dist/index.js", 4242: "/usr/bin/node --require /x/preflight.cjs --import file:///x/loader.mjs src/index.ts", 4343: "nginx" });
    expect(killStaleProcessOnPort(5179)).toBe(true);
    expect(kills()).toEqual(["kill -9 4242"]);
  });

  it("起動の命令の見分け", () => {
    for (const c of ["node backend/dist/index.js", "/w/node_modules/.bin/tsx watch src/index.ts", "node /app/backend/dist/index.js --x"]) expect(looksLikeBackend(c), c).toBe(true);
    for (const c of ["vite --port 5173", "node other/index.js", "tsx src/index.tsx", "node mysrc/index.ts", "claude --resume dist/index.js.bak"]) expect(looksLikeBackend(c), c).toBe(false);
  });
});
