/**
 * 資料の鮮度検査 (scripts/verify/docs-freshness.mjs) が、TypeScript を動かさずに文字で読む道具の一覧が、
 * 実際に tools/list に出る一覧 (`tools`) と、一覧から外した道具 (`REMOVED_TOOLS`) と同じことを確かめる (#1805)。
 * 検査は「手引きに名前の出ない道具」「手引きの無い道具の名前」で `npm run check` を落とすので、読み違えると、検査が黙って通る
 */
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { tools } from "./tools.js";
import { REMOVED_TOOLS } from "./mcpRemovedTools.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

describe("資料の検査が読む道具の一覧", () => {
  it("tools*.ts を文字で読んだ一覧は、tools/list に出る道具と同じ (足し忘れ・読み違いが無い)", async () => {
    const { mcpToolNames } = await import(pathToFileURL(path.join(REPO, "scripts/verify/docs-freshness.mjs")).href);
    expect([...mcpToolNames(REPO)].sort()).toEqual(tools.map((t) => t.name).sort());
  });

  it("一覧から外した道具も、REMOVED_TOOLS と同じに読む", async () => {
    const { removedToolNames } = await import(pathToFileURL(path.join(REPO, "scripts/verify/docs-freshness.mjs")).href);
    expect([...removedToolNames(REPO)].sort()).toEqual(Object.keys(REMOVED_TOOLS).sort());
  });

  it("いまの手引きに、名前の出ない道具・無い道具の名前が無い", async () => {
    const { unlistedToolIssues, aiIndexToolIssues } = await import(pathToFileURL(path.join(REPO, "scripts/verify/docs-freshness.mjs")).href);
    expect(unlistedToolIssues(REPO)).toEqual([]);
    expect(aiIndexToolIssues(REPO)).toEqual([]);
  });
});

describe("道具の説明 (tools/list) の言葉", () => {
  // 説明は毎回 AI の文脈に載る。経緯 (課題の番号・RFC・Phase・レビューの巡目) は今の動きに関係しないので書かない (#1805)
  const HISTORY = /#\d{3,}|\bRFC\b|\bPhase\s*[A-Z]?\d|Codex\s*\d+\s*巡目|巡目\s*M\d/;
  const texts = (t: (typeof tools)[number]): string[] => {
    const out = [t.description ?? ""];
    const walk = (v: unknown): void => {
      if (!v || typeof v !== "object") return;
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) { if (k === "description" && typeof x === "string") out.push(x); else walk(x); }
    };
    walk(t.inputSchema);
    return out;
  };
  it("説明と引数の説明に、経緯の番号を書かない", () => {
    const bad = tools.flatMap((t) => texts(t).filter((s) => HISTORY.test(s)).map((s) => `${t.name}: ${HISTORY.exec(s)?.[0]}`));
    expect(bad).toEqual([]);
  });
});

describe("書く道具に共通の引数 expectWorkspace の説明 (#1805)", () => {
  it("道具ごとの引数の説明は 1 行 (短い)。詳しい説明は、接続の案内と get_tool_guide に 1 回だけ出る", async () => {
    const { EXPECT_WORKSPACE_GUIDE, isWriteTool } = await import("./mcpWorkspace.js");
    const { SERVER_INSTRUCTIONS } = await import("./mcpKnowledge.js");
    const { toolGuide } = await import("./handlers/designInsight.js");
    const writers = tools.filter((t) => isWriteTool(t.name));
    expect(writers.length).toBeGreaterThan(50);
    for (const t of writers) {
      const d = ((t.inputSchema as { properties?: Record<string, { description?: string }> }).properties?.expectWorkspace?.description) ?? "";
      expect(d.length, t.name).toBeLessThanOrEqual(60);
      expect(d).not.toContain(EXPECT_WORKSPACE_GUIDE);
    }
    expect(SERVER_INSTRUCTIONS).toContain(EXPECT_WORKSPACE_GUIDE);
    const g = JSON.parse(((toolGuide({ name: "update_table" }, {}) as { content: Array<{ text: string }> }).content[0].text)) as { sharedArgs?: Record<string, string> };
    expect(g.sharedArgs?.expectWorkspace).toBe(EXPECT_WORKSPACE_GUIDE);
    const r = JSON.parse(((toolGuide({ name: "check_design" }, {}) as { content: Array<{ text: string }> }).content[0].text)) as { sharedArgs?: unknown };
    expect(r.sharedArgs).toBeUndefined(); // 読み取りの道具には出さない
  });

  it("縮めた説明のままでも、違う作業先・形の誤りは、直し方の分かる文で断る", async () => {
    const { checkExpectWorkspace } = await import("./mcpWorkspace.js");
    const ws = { name: "見本", path: path.join(REPO, "examples", "retail"), id: null };
    expect(await checkExpectWorkspace("relative/dir", ws, false)).toMatch(/絶対の道で書いてください/);
    expect(await checkExpectWorkspace(123, ws, false)).toMatch(/絶対の道 \(文字\) で指定してください/);
    const other = await checkExpectWorkspace(path.join(REPO, "examples", "diary"), ws, false);
    expect(other).toMatch(/今の作業先「見本」/);
    expect(other).toMatch(/designer__workspace_open で開き直すか/);
    expect(await checkExpectWorkspace(ws.path, ws, false)).toBeNull();
  });
});

describe("点検の種類の直し方に出る道具の名前 (#1805)", () => {
  it("検査の種類 (ISSUE_KINDS) の直し方・まとめての案内に出る道具は、どれも今ある道具", async () => {
    const { ISSUE_KINDS } = await import("@harmony/shared");
    const names = new Set(tools.map((t) => t.name.replace(/^designer__/, "")));
    const bad = ISSUE_KINDS.flatMap((k) => (`${k.howTo} ${k.bulk ?? ""}`.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []).filter((w) => !names.has(w)).map((w) => `${k.id}: ${w}`));
    expect(bad).toEqual([]);
  });
});
