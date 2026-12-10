import { describe, it, expect } from "vitest";
import { modulePathProblem, responseStreamProblems, screenStreamProblems } from "./screenStream.js";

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
  });
  it("置き場所: 空・絶対の道・URL・アプリの外", () => {
    expect(modulePathProblem("web/x.ts")).toBeNull();
    for (const bad of ["", "/x", "C:\\x", "https://e/x", "file:x", "../x"]) expect(modulePathProblem(bad), bad).not.toBeNull();
  });
});

describe("画面の流しの点検 (#1635 の 2 段目)", () => {
  const flows = [{ meta: { id: "f" }, actions: [{ id: "s", responses: [{ stream: { relay: { systemRef: "r", path: "/p" }, events: ["screen", "run", "bye"] } }] }, { id: "plain", responses: [{}] }] }];
  const targets = new Set(["console", "runStatus"]);
  const sev = (stream: unknown, refresh = true) => screenStreamProblems(stream, flows, targets, refresh).map((p) => `${p.severity}:${p.message}`);

  it("正しい形は指摘なし", () => {
    expect(sev({ processFlowId: "f", actionId: "s", on: [{ event: "screen", set: [{ target: "console", from: "$.payload.text" }] }, { event: "bye", reload: true }] })).toEqual([]);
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
