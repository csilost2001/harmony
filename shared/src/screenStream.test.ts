import { describe, it, expect } from "vitest";
import { modulePathProblem, renameStreamTargets, responseStreamProblems, screenStreamProblems } from "./screenStream.js";

describe("応答の流しの点検 (#1635 の 2 段目)", () => {
  const good = { relay: { systemRef: "runner", path: "/rpc/sessions.read" }, lineFilter: { module: "server/src/redact.ts", export: "redact" }, heartbeatSeconds: 15 };
  it("正しい形は指摘なし", () => {
    expect(responseStreamProblems(good, "text/event-stream")).toEqual([]);
    expect(responseStreamProblems(good)).toEqual([]);
  });
  it("上流・道が無い、関数の置き場所の誤り、名前の形、0 秒、contentType の誤りを指摘する", () => {
    expect(responseStreamProblems({ relay: { systemRef: "", path: "" } }).length).toBe(2);
    expect(responseStreamProblems({ ...good, lineFilter: { module: "/abs/x.ts" } })[0]).toContain("相対の道");
    expect(responseStreamProblems({ ...good, lineFilter: { module: "x.ts", export: "2x" } })[0]).toContain("名前");
    expect(responseStreamProblems({ ...good, maxDurationSeconds: 0 })[0]).toContain("1 以上の整数");
    expect(responseStreamProblems(good, "application/json")[0]).toContain("text/event-stream");
    expect(responseStreamProblems({ relay: { systemRef: "r", path: "/s/:sid" } }, undefined, "/api/runs/:id")[0]).toContain("「:sid」が、アクションの経路");
    expect(responseStreamProblems({ relay: { systemRef: "r", path: "/s/:id" } }, undefined, "/api/runs/:id")).toEqual([]);
  });
  it("置き場所: 空・絶対の道・URL・アプリの外", () => {
    expect(modulePathProblem("web/x.ts")).toBeNull();
    for (const bad of ["", "/x", "C:\\x", "https://e/x", "file:x", "../x"]) expect(modulePathProblem(bad), bad).not.toBeNull();
  });
});

describe("画面の流しの点検 (#1635 の 2 段目)", () => {
  const flows = [{ meta: { id: "f" }, actions: [{ id: "s", httpRoute: { path: "/api/runs/:id/stream" }, responses: [{ stream: { relay: { systemRef: "r", path: "/p" }, events: ["screen", "run", "bye"] } }] }, { id: "plain", responses: [{}] }] }];
  const targets = new Set(["console", "runStatus"]);
  const sev = (stream: unknown, refresh = true, screenPath = "/runs/:id") => screenStreamProblems(stream, flows, targets, { hasRefreshInterval: refresh, screenPath }).map((p) => `${p.severity}:${p.message}`);

  it("正しい形は指摘なし", () => {
    expect(sev({ processFlowId: "f", actionId: "s", on: [{ event: "screen", set: [{ target: "console", from: "$.text" }, { target: "console.text", from: "$.text" }] }, { event: "bye", reload: true }] })).toEqual([]);
  });
  it("つなぐ道の :名前 が画面の経路に無い・アクションに経路が無い", () => {
    const base = { processFlowId: "f", actionId: "s", on: [{ event: "bye", reload: true }] };
    expect(sev(base, true, "/runs")[0]).toMatch(/^warning:.*「:id」が、画面の経路/);
    const noRoute = [{ meta: { id: "f" }, actions: [{ id: "s", responses: [{ stream: { relay: { systemRef: "r", path: "/p" } } }] }] }];
    expect(screenStreamProblems(base, noRoute, targets, { hasRefreshInterval: true }).map((p) => p.message).join()).toContain("経路 (httpRoute) がありません");
  });
  it("処理フロー・アクション・流しの応答が無い", () => {
    expect(sev({ processFlowId: "nope", actionId: "s", on: [{ event: "run", reload: true }] })[0]).toMatch(/^warning:.*処理フロー「nope」がありません/);
    expect(sev({ processFlowId: "f", actionId: "x", on: [{ event: "run", reload: true }] })[0]).toMatch(/^warning:.*アクション「x」がありません/);
    expect(sev({ processFlowId: "f", actionId: "plain", on: [{ event: "run", reload: true }] })[0]).toMatch(/^warning:.*流し \(stream\) の応答がありません/);
  });
  it("流さない出来事・重なる出来事・無い置き換え先・$ で始まらない元・何もしない出来事", () => {
    const out = sev({ processFlowId: "f", actionId: "s", on: [
      { event: "other", reload: true },
      { event: "run", set: [{ target: "nope", from: "payload" }] },
      { event: "run" },
    ] });
    expect(out.some((m) => m.startsWith("warning:") && m.includes("「other」は、つなぐアクションの流しが流す出来事"))).toBe(true);
    expect(out.some((m) => m.startsWith("warning:") && m.includes("「nope」が、画面項目にも部品にもありません"))).toBe(true);
    expect(out.some((m) => m.startsWith("error:") && m.includes("$ で始まる道"))).toBe(true);
    expect(out.some((m) => m.startsWith("warning:") && m.includes("重なっています"))).toBe(true);
    expect(out.some((m) => m.startsWith("info:") && m.includes("置き換える値 (set) も読み直し (reload) もありません"))).toBe(true);
  });
  it("読み直しの間隔が無いと info (fallback.useRefreshInterval=false なら出さない)", () => {
    const base = { processFlowId: "f", actionId: "s", on: [{ event: "bye", reload: true }] };
    expect(sev(base, false).some((m) => m.startsWith("info:") && m.includes("refreshIntervalSeconds"))).toBe(true);
    expect(sev({ ...base, fallback: { useRefreshInterval: false } }, false)).toEqual([]);
    expect(sev({ ...base, fallback: { retryAfterSeconds: 0 } }).some((m) => m.startsWith("error:"))).toBe(true);
  });
});

describe("改名に流しの置き換え先を追従させる (#1635 の 2 段目)", () => {
  it("ID そのものと「部品の ID.差し込み口」の部品の部分を付け替え、ほかは触らない", () => {
    const st = { processFlowId: "f", actionId: "s", on: [{ event: "e", set: [{ target: "a", from: "$" }, { target: "a.text", from: "$" }, { target: "b", from: "$" }] }, { event: "x", reload: true }] };
    const r = renameStreamTargets(st, { a: "z" });
    expect(r.count).toBe(2);
    expect(r.stream.on[0].set!.map((x) => x.target)).toEqual(["z", "z.text", "b"]);
    expect(renameStreamTargets(st, { q: "w" }).stream).toBe(st);
    expect(renameStreamTargets({ on: "broken" }, { a: "b" }).count).toBe(0);
  });
});
