import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { REQUIRED_NODE_MAJOR, runStartupDiagnostics, startupBudgetMs, summarizeDiagnostics } from "./startupDiagnostics.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const byName = (items: ReturnType<typeof runStartupDiagnostics>) => Object.fromEntries(items.map((i) => [i.name, i]));

describe("起動時の自己診断", () => {
  it("このリポジトリの設定では、全部 OK (Node の版は package.json の engines と同じ)", () => {
    const logDir = fs.mkdtempSync(path.join(os.tmpdir(), "diag-log-"));
    try {
      const items = runStartupDiagnostics({ env: {}, nodeVersion: `${REQUIRED_NODE_MAJOR}.0.0`, logDir, docsRoot: REPO });
      expect(items.filter((i) => !i.ok)).toEqual([]);
      expect(summarizeDiagnostics(items)).toMatchObject({ ok: true, failed: 0 });
    } finally { fs.rmSync(logDir, { recursive: true, force: true }); }
    const engines = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf-8")).engines.node as string;
    expect(engines).toBe(`>=${REQUIRED_NODE_MAJOR}`);
  });

  it("古い Node・資料なし・書けないログのフォルダ・同じ名前の tool・知らない権限・短いトークンを、理由つきで知らせる", () => {
    const d = byName(runStartupDiagnostics({
      env: { HARMONY_MCP_MODE: "readonyl", HARMONY_AUTH_TOKEN: "short" },
      nodeVersion: "20.11.0", logDir: path.join(os.tmpdir(), "no-such-dir-for-diag"), docsRoot: null, toolNames: ["designer__a", "designer__b", "designer__a"],
    }));
    expect(d.node).toMatchObject({ ok: false });
    expect(d.node.detail).toContain("Node 20.11.0 です。26 以上が要ります");
    expect(d.docs.detail).toContain("HARMONY_DOCS_DIR");
    expect(d["log-dir"].ok).toBe(false);
    expect(d.tools.detail).toContain("同じ名前の MCP tool があります: designer__a");
    expect(d["mcp-mode"].detail).toContain("「readonyl」は知らない値です");
    expect(d["auth-token"].detail).toContain("短すぎます");
    expect(summarizeDiagnostics(Object.values(d)).failed).toBe(6);
  });

  it("接続トークンの基準は 32 文字 (wsBridge の警告・仕様書と同じ)。ログのフォルダを作れなかった (空文字) ときも NG として知らせる", () => {
    const short = byName(runStartupDiagnostics({ env: { HARMONY_AUTH_TOKEN: "x".repeat(20) }, logDir: "", docsRoot: REPO }));
    expect(short["auth-token"].ok).toBe(false);
    expect(short["auth-token"].detail).toContain("32 文字以上");
    expect(short["log-dir"].ok).toBe(false);
    expect(short["log-dir"].detail).toContain("ログのフォルダ に書けません");
    expect(byName(runStartupDiagnostics({ env: { HARMONY_AUTH_TOKEN: "x".repeat(32) }, logDir: null, docsRoot: REPO }))["auth-token"].ok).toBe(true);
    expect(fs.readFileSync(path.join(REPO, "docs/spec/server-security.md"), "utf-8")).toContain("32 文字以上");
  });

  it("資料の場所はあるが、フォルダが足りないときは、足りないものを書く。logDir: null なら確かめない", () => {
    const partial = fs.mkdtempSync(path.join(os.tmpdir(), "diag-docs-"));
    try {
      fs.mkdirSync(path.join(partial, "docs/spec"), { recursive: true });
      const d = byName(runStartupDiagnostics({ env: {}, logDir: null, docsRoot: partial }));
      expect(d["docs-folders"].detail).toContain("資料のフォルダが足りません: schemas/v3、ai-skills");
      expect(d["log-dir"]).toBeUndefined();
    } finally { fs.rmSync(partial, { recursive: true, force: true }); }
  });

  it("起動時間の目安: 既定 15 秒。環境変数で変えられ、不正な値は既定", () => {
    expect(startupBudgetMs({})).toBe(15_000);
    expect(startupBudgetMs({ HARMONY_STARTUP_BUDGET_MS: "3000" })).toBe(3000);
    expect(startupBudgetMs({ HARMONY_STARTUP_BUDGET_MS: "x" })).toBe(15_000);
  });
});
