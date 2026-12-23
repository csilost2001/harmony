/**
 * 設計の分析 (第 3 弾): 点検の設定 (抑制・独自ルール)・外部システムの OpenAPI の読み込み・完成度の記録・MCP の分析 tool。
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { issueKey, summarizeProgress } from "@harmony/shared";
import { handleDesignTool } from "./handlers/design.js";
import { designCheckFile, readCheckSettings, removeSuppressions, saveRules, suppressIssue, unsuppressIssue } from "./designCheckSettings.js";
import { loadDesignInputFull, loadExternalSpec, MAX_SPEC_BYTES } from "./designInput.js";
import { readProgressHistory, recordProgress, sanitizeHistory } from "./progressStore.js";
import { classifyChangedPath } from "./externalChanges.js";
import { collectExtraIssues } from "./schemaIssues.js";
import { writeScreenEntity, writeTable } from "./projectStorage.js";
import { loadDesignInputFromRoot } from "./designInput.js";
import { analysisHandlers } from "./wsHandlers/analysis.js";
import { projectHandlers } from "./wsHandlers/project.js";
import type { RpcContext } from "./wsHandlers/types.js";

const ROOT = path.join(os.tmpdir(), `design-analysis-${process.pid}-${Date.now()}`);
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const res = await handleDesignTool(name, args, ROOT, "s") as { content: Array<{ text: string }> } | null;
  if (!res) throw new Error(`未処理のツール: ${name}`);
  return res.content[0].text;
};
const J = async (name: string, args: Record<string, unknown> = {}) => JSON.parse(await call(name, args));

const ts = "2026-01-01T00:00:00.000Z";
const table = (id: string, extra: Record<string, unknown> = {}) => ({
  id, uuid: `00000000-0000-4000-8000-0000000000${id.length}${id.charCodeAt(0) % 10}0`.slice(0, 36), name: id === "cust" ? "顧客" : "注文", physicalName: id, createdAt: ts, updatedAt: ts,
  columns: [{ id: "c1", physicalName: `${id}_id`, name: "ID", dataType: "INTEGER", primaryKey: true, notNull: true }, { id: "c2", physicalName: "note", name: "備考", dataType: "VARCHAR", length: 10 }], ...extra,
});

beforeAll(async () => {
  await fs.mkdir(path.join(ROOT, "harmony", "screens"), { recursive: true });
  await fs.mkdir(path.join(ROOT, "specs"), { recursive: true });
  await fs.writeFile(path.join(ROOT, "harmony.json"), JSON.stringify({
    schemaVersion: "v3", dataDir: "harmony",
    meta: { id: "00000000-0000-4000-8000-000000000019", name: "分析用", createdAt: ts, updatedAt: ts },
    entities: { screens: [{ id: "entry", name: "入力", kind: "form", path: "/entry" }], tables: [{ id: "cust", name: "顧客" }, { id: "order", name: "注文" }] },
  }));
  await writeScreenEntity("entry", {
    id: "entry", uuid: "11111111-1111-4111-8111-111111111112", name: "入力", kind: "form", path: "/entry", createdAt: ts, updatedAt: ts,
    items: [{ id: "name", label: "名前", type: "string", direction: "in", binding: { kind: "tableColumn", ref: { tableId: "cust", columnId: "c2" } } }],
    layout: { version: 1, nodes: [{ id: "name", type: "field", itemRef: "name" }] },
  }, ROOT);
  await writeTable("cust", table("cust"), ROOT);
  await writeTable("order", table("order", { constraints: [{ id: "fk", kind: "foreignKey", columnIds: ["c2"], referencedTableId: "cust", referencedColumnIds: ["c1"] }] }), ROOT);
  await fs.writeFile(path.join(ROOT, "specs", "pay.json"), JSON.stringify({ openapi: "3.0.0", paths: { "/charges": { post: { operationId: "charge" } } } }));
  await fs.writeFile(path.join(ROOT, "specs", "pay.yaml"), "openapi: 3.0.0\n");
  await fs.writeFile(path.join(ROOT, "specs", "broken.json"), "{ not json");
});
afterAll(async () => { await fs.rm(ROOT, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

describe("点検の設定: 抑制", () => {
  const issue = { severity: "warning" as const, section: "テスト", message: "何かの指摘" };
  const input = { ...issue, key: issueKey(issue), reason: "仕様どおり" };

  it("理由つきで抑制を書き、読み直せる。同じ印は上書き、外すと消える", async () => {
    const r = await suppressIssue(ROOT, { ...input, expiresOn: "2099-12-31", by: "松木田" }, new Date("2026-10-13T00:00:00Z"));
    expect(r.settings.suppressions).toHaveLength(1);
    expect(r.settings.suppressions[0]).toMatchObject({ key: input.key, reason: "仕様どおり", expiresOn: "2099-12-31", by: "松木田", at: "2026-10-13T00:00:00.000Z" });
    expect((await readCheckSettings(ROOT)).settings.suppressions).toHaveLength(1);
    await suppressIssue(ROOT, { ...input, reason: "理由を変えた" });
    const again = (await readCheckSettings(ROOT)).settings.suppressions;
    expect(again).toHaveLength(1);
    expect(again[0].reason).toBe("理由を変えた");
    expect((await unsuppressIssue(ROOT, input.key)).settings.suppressions).toHaveLength(0);
  });

  it("理由が無い・印と内容が合わない・日付が不正なものは書かない", async () => {
    await expect(suppressIssue(ROOT, { ...input, reason: "  " })).rejects.toThrow("理由");
    await expect(suppressIssue(ROOT, { ...input, message: "別の指摘" })).rejects.toThrow("合いません");
    await expect(suppressIssue(ROOT, { ...input, key: "x" })).rejects.toThrow("印が正しくありません");
    await expect(suppressIssue(ROOT, { ...input, expiresOn: "2026-02-30" })).rejects.toThrow("日付");
    expect((await readCheckSettings(ROOT)).settings.suppressions).toHaveLength(0);
  });

  it("手で書き換えて壊れた項目があるファイルは、読み込みでは項目を捨てて理由を返し、書き換えはしない (項目が消えないように)", async () => {
    const file = designCheckFile(path.join(ROOT, "harmony"));
    await fs.writeFile(file, JSON.stringify({ version: 1, suppressions: [{ key: "i-1", reason: "" }], rules: [] }));
    const loaded = await readCheckSettings(ROOT);
    expect(loaded.problems.join("")).toContain("抑制 1 件目");
    await expect(suppressIssue(ROOT, input)).rejects.toThrow("読めない項目があるため、書き換えません");
    expect(JSON.parse(await fs.readFile(file, "utf-8")).suppressions[0].key).toBe("i-1"); // そのまま
    // 利用者が、捨てることを承知したときだけ (ルールの保存で)、読めない項目を捨てて書き直せる
    await expect(saveRules(ROOT, [])).rejects.toThrow("書き換えません");
    const fixed = await saveRules(ROOT, [], true);
    expect(fixed.problems).toEqual([]);
    expect(JSON.parse(await fs.readFile(file, "utf-8")).suppressions).toEqual([]);
    await fs.rm(file);
  });

  it("長すぎる理由は拒否し、長い指摘は、控えを切って抑制できる", async () => {
    await expect(suppressIssue(ROOT, { ...input, reason: "あ".repeat(2001) })).rejects.toThrow("長すぎます");
    const long = { severity: "warning" as const, section: "テーブル 長い", message: "スキーマ: ".concat("x".repeat(3000)) };
    const r = await suppressIssue(ROOT, { ...long, key: issueKey(long), reason: "長いエラーの文面だが、意図どおり" });
    expect(r.settings.suppressions[0].message).toHaveLength(2000);
    expect(r.settings.suppressions[0].key).toBe(issueKey(long)); // 印は、全文から決まったまま
    await unsuppressIssue(ROOT, issueKey(long));
  });

  it("JSON として壊れたファイルは、空とは読まず、理由を返し、書き換えない (抑制・ルールが消えない)。要確認にも警告が出る", async () => {
    const file = designCheckFile(path.join(ROOT, "harmony"));
    const broken = '{ "version": 1, "suppressions": [], "rules": [ { "id": "r1", "name": "n", "target": "table", "path": "name", "check": { "type": "required" }, "severity": "info" }, ], }'; // 末尾のカンマ
    await fs.writeFile(file, broken);
    const loaded = await readCheckSettings(ROOT);
    expect(loaded.problems).toHaveLength(1);
    expect(loaded.problems[0]).toContain("JSON として読めません");
    expect(loaded.settings.rules).toEqual([]);
    await expect(suppressIssue(ROOT, input)).rejects.toThrow("書き換えません");
    await expect(saveRules(ROOT, [])).rejects.toThrow("書き換えません");
    await expect(unsuppressIssue(ROOT, input.key)).rejects.toThrow("書き換えません");
    await expect(saveRules(ROOT, [], true)).rejects.toThrow("書き換えません"); // 構文が壊れているものは、捨てることを承知しても書かない
    expect(await fs.readFile(file, "utf-8")).toBe(broken); // 元のまま
    const extra = await collectExtraIssues(ROOT);
    expect(extra.some((i) => i.severity === "warning" && i.message.includes("JSON として読めません"))).toBe(true);
    await fs.writeFile(file, ""); // 空のファイルは、空の設定
    expect((await readCheckSettings(ROOT)).problems).toEqual([]);
    await fs.rm(file);
  });

  it("まとめて外せる", async () => {
    await suppressIssue(ROOT, input);
    const b = { severity: "info" as const, section: "B", message: "もう一つ" };
    await suppressIssue(ROOT, { ...b, key: issueKey(b), reason: "r" });
    expect((await removeSuppressions(ROOT, [input.key, issueKey(b)])).settings.suppressions).toHaveLength(0);
  });
});

describe("指摘の人向けの文と機械向けの文 (#1785)", () => {
  it("画面からの抑制は、機械向けの文 (detail) から作った印で保存する。保存の形は前の版と同じ (message = 機械向けの文)、人向けの文は text の控え", async () => {
    const machine = "項目「phone」の結びつき先のカラム「col-06」が、テーブル「顧客」にありません (binding.ref.columnId)";
    const human = "項目「電話番号」の結びつき先の列が、テーブル「顧客」にありません";
    const key = issueKey({ severity: "warning", section: "画面 顧客", message: machine });
    const r = await suppressIssue(ROOT, { key, reason: "わざと", severity: "warning", section: "画面 顧客", message: human, detail: machine });
    const saved = r.settings.suppressions.find((s) => s.key === key)!;
    expect(saved).toMatchObject({ key, message: machine, text: human });
    // 人向けの文から作った印は受け付けない (前から保存されている印と形がそろわないため)
    await expect(suppressIssue(ROOT, { key: issueKey({ severity: "warning", section: "画面 顧客", message: human }), reason: "x", severity: "warning", section: "画面 顧客", message: human, detail: machine })).rejects.toThrow("合いません");
    // 前の版の画面 (detail なし) の頼みは、message を機械向けの文として扱う
    const old = await suppressIssue(ROOT, { key, reason: "前の版", severity: "warning", section: "画面 顧客", message: machine });
    expect(old.settings.suppressions.find((s) => s.key === key)).toMatchObject({ message: machine });
    expect(old.settings.suppressions.find((s) => s.key === key)?.text).toBeUndefined();
    await unsuppressIssue(ROOT, key);
  });

  it("designer__check_design の指摘は、どれも message・detail・location を持つ。位置の欄と ID が届く。抑制がそのまま効く", async () => {
    const screen = JSON.parse(await fs.readFile(path.join(ROOT, "harmony", "screens", "entry.json"), "utf-8"));
    const before = JSON.stringify(screen);
    screen.items[0].binding.ref.columnId = "c-gone";
    await fs.writeFile(path.join(ROOT, "harmony", "screens", "entry.json"), JSON.stringify(screen));
    try {
      const r = await J("designer__check_design", { includeInfo: true });
      for (const i of r.issues) { expect(typeof i.detail, i.message).toBe("string"); expect(typeof i.location, i.message).toBe("object"); }
      const col = r.issues.find((i: { detail: string }) => i.detail.includes("「c-gone」"));
      expect(col.message).toBe("項目「名前」の結びつき先の列が、テーブル「顧客」にありません");
      expect(col.detail).toBe("項目「name」の結びつき先のカラム「c-gone」が、テーブル「顧客」にありません (binding.ref.columnId)");
      expect(col.location).toMatchObject({ field: "binding.ref.columnId", ids: { itemId: "name", columnId: "c-gone", screenId: "entry" } });
      expect(col.hint).toMatch(/binding\.ref\.columnId/);
      // 前から保存されている抑制 (これまでの文 = 機械向けの文から作った印) が、そのまま効く
      await suppressIssue(ROOT, { key: issueKey({ severity: col.severity, section: col.section, message: col.detail }), reason: "わざと", severity: col.severity, section: col.section, message: col.detail });
      const after = await J("designer__check_design", { includeInfo: true });
      expect(after.issues.some((i: { detail: string }) => i.detail === col.detail)).toBe(false);
      expect(after.suppressed).toBeGreaterThanOrEqual(1);
    } finally {
      await fs.writeFile(path.join(ROOT, "harmony", "screens", "entry.json"), before);
      await removeSuppressions(ROOT, [issueKey({ severity: "warning", section: "画面 入力", message: "項目「name」の結びつき先のカラム「c-gone」が、テーブル「顧客」にありません (binding.ref.columnId)" })]);
    }
  });
});

describe("点検の設定: 独自ルール", () => {
  const rule = { id: "r1", name: "テーブルの説明", target: "table", path: "description", check: { type: "required" }, severity: "warning" };

  it("検証に通るルールだけ保存でき、壊れたルールは理由つきで拒否する (保存済みの内容は変えない)", async () => {
    await saveRules(ROOT, [rule]);
    expect((await readCheckSettings(ROOT)).settings.rules).toHaveLength(1);
    await expect(saveRules(ROOT, [rule, { ...rule, id: "r2", check: { type: "pattern", pattern: "(a+)+" } }])).rejects.toThrow("繰り返しのグループ");
    await expect(saveRules(ROOT, [{ ...rule, path: "__proto__.x" }])).rejects.toThrow("英数字と .");
    await expect(saveRules(ROOT, "x")).rejects.toThrow("形が正しくありません");
    expect((await readCheckSettings(ROOT)).settings.rules).toHaveLength(1);
  });

  it("保存したルールが check_design に出て、抑制すると消える (入力のキャッシュは設定の変更で更新される)", async () => {
    const before = await J("designer__check_design", { includeInfo: true });
    const ruled = before.issues.filter((i: { message: string }) => i.message.startsWith("ルール「テーブルの説明」"));
    expect(ruled).toHaveLength(2);
    const target = ruled[0] as { severity: "warning"; section: string; message: string };
    await suppressIssue(ROOT, { ...target, key: issueKey(target), reason: "意図どおり" });
    const after = await J("designer__check_design", { includeInfo: true });
    expect(after.issues.filter((i: { message: string }) => i.message.startsWith("ルール「テーブルの説明」"))).toHaveLength(1);
    expect(after.suppressed).toBe(1);
    await removeSuppressions(ROOT, [issueKey(target)]);
    await saveRules(ROOT, []);
  });
});

describe("外部システムの OpenAPI の読み込み", () => {
  it("ワークスペース内の JSON を読んで要約する (データフォルダからの相対も可)", async () => {
    expect(await loadExternalSpec(ROOT, "specs/pay.json")).toMatchObject({ source: "specs/pay.json", operations: [{ method: "POST", path: "/charges", operationId: "charge" }] });
  });
  it("URL は取りに行かず、ワークスペースの外・YAML・壊れた JSON・無いファイルは理由を返す", async () => {
    expect(await loadExternalSpec(ROOT, "https://example.com/spec.json")).toMatchObject({ skipped: "url" });
    expect((await loadExternalSpec(ROOT, "../../etc/passwd")).error).toContain("外のファイルは読みません");
    expect((await loadExternalSpec(ROOT, "/etc/passwd")).error).toContain("外のファイルは読みません");
    expect((await loadExternalSpec(ROOT, "specs/pay.yaml")).error).toContain("YAML");
    expect((await loadExternalSpec(ROOT, "specs/broken.json")).error).toContain("JSON として読めません");
    expect((await loadExternalSpec(ROOT, "specs/none.json")).error).toContain("見つかりません");
  });
  it("ワークスペースの外を指すリンク・通常のファイルでないもの (/dev/zero) は読まない。中を指すリンクは読める", async () => {
    const outside = path.join(os.tmpdir(), `outside-spec-${process.pid}.json`);
    await fs.writeFile(outside, JSON.stringify({ openapi: "3.0.0", paths: { "/secret": { get: {} } } }));
    await fs.symlink(outside, path.join(ROOT, "specs", "link-out.json")).catch(() => undefined);
    await fs.symlink("/dev/zero", path.join(ROOT, "specs", "zero.json")).catch(() => undefined);
    await fs.symlink(path.join(ROOT, "specs", "pay.json"), path.join(ROOT, "specs", "link-in.json")).catch(() => undefined);
    try {
      expect((await loadExternalSpec(ROOT, "specs/link-out.json")).error).toContain("外を指すリンク");
      expect((await loadExternalSpec(ROOT, "specs/link-out.json")).operations).toEqual([]);
      const t = Date.now();
      expect((await loadExternalSpec(ROOT, "specs/zero.json")).error).toContain("外を指すリンク"); // /dev/zero はワークスペースの外
      expect(Date.now() - t).toBeLessThan(1000);
      expect((await loadExternalSpec(ROOT, "specs/link-in.json")).operations).toHaveLength(1);
    } finally { await fs.rm(outside, { force: true }); }
  });

  it("通常のファイルでないものは、大きさの申告 (0) を信じず、読まない", async () => {
    // ワークスペースの中にある FIFO (名前つきパイプ) のような、通常のファイルでないもの
    const fifo = path.join(ROOT, "specs", "pipe.json");
    const { spawnSync } = await import("node:child_process");
    if (spawnSync("mkfifo", [fifo]).status === 0) {
      const t = Date.now();
      expect((await loadExternalSpec(ROOT, "specs/pipe.json")).error).toContain("通常のファイルではありません");
      expect(Date.now() - t).toBeLessThan(1000);
    }
  });

  it("大きすぎる定義は読まない", async () => {
    await fs.writeFile(path.join(ROOT, "specs", "big.json"), JSON.stringify({ openapi: "3.0.0", paths: {}, pad: "x".repeat(MAX_SPEC_BYTES) }));
    expect((await loadExternalSpec(ROOT, "specs/big.json")).error).toContain("大きすぎます");
  });
  it("処理フローのカタログが指す定義を、入力に載せる", async () => {
    const base = await loadDesignInputFromRoot(ROOT);
    expect(base.input.externalSpecs).toBeUndefined();
    const full = await loadDesignInputFull(ROOT);
    expect(full.input.externalSpecs).toBeUndefined(); // 処理フローが無いので、載せるものが無い
    expect(full.input.genericDefinitions).toEqual([]);
    expect(full.input.checkSettings?.version).toBe(1);
  });
});

describe("完成度の記録", () => {
  it("その日の記録を最新の件数で置き換え、同じ件数なら書き直さない", async () => {
    const { input } = await loadDesignInputFromRoot(ROOT);
    const s1 = summarizeProgress(input);
    const day = new Date(2026, 9, 13, 12);
    const h1 = await recordProgress(ROOT, s1, day);
    expect(h1).toHaveLength(1);
    const file = path.join(ROOT, ".harmony-progress", "history.json");
    const m1 = (await fs.stat(file)).mtimeMs;
    await new Promise((r) => setTimeout(r, 15));
    await recordProgress(ROOT, s1, day);
    expect((await fs.stat(file)).mtimeMs).toBe(m1);
    expect(await fs.readFile(path.join(ROOT, ".harmony-progress", ".gitignore"), "utf-8")).toBe("*\n");
    const changed = { ...s1, byKind: s1.byKind.map((k) => (k.kind === "table" ? { ...k, counts: { ...k.counts, draft: 0, committed: k.counts.total } } : k)) };
    const h2 = await recordProgress(ROOT, changed, day);
    expect(h2).toHaveLength(1);
    expect(h2[0].byKind.table.committed).toBe(2);
    const h3 = await recordProgress(ROOT, s1, new Date(2026, 9, 14, 12));
    expect(h3.map((x) => x.date)).toEqual(["2026-10-13", "2026-10-14"]);
    expect(await readProgressHistory(ROOT)).toHaveLength(2);
  });
  it("壊れた記録は捨てる", () => {
    expect(sanitizeHistory({ snapshots: [{ date: "x" }, { date: "2026-01-01", byKind: { table: { draft: -1, committed: "a" } } }, 5, null] })).toEqual([
      { date: "2026-01-01", byKind: expect.objectContaining({ table: { draft: 0, provisional: 0, committed: 0, total: 0 } }) },
    ]);
    expect(sanitizeHistory(null)).toEqual([]);
  });
});

describe("MCP: designer__analyze_design ほか", () => {
  it("影響分析: テーブルを変えたときの連鎖を返し、引数が不正なら拒否する", async () => {
    const r = await J("designer__analyze_design", { kind: "impact", entityType: "table", id: "cust" });
    expect(r.target.key).toBe("table:cust");
    expect(r.levels[0].hits.map((h: { node: { key: string } }) => h.node.key).sort()).toEqual(["screen:entry", "table:order"]);
    await expect(call("designer__analyze_design", { kind: "impact", entityType: "nope", id: "cust" })).rejects.toThrow("entityType");
    await expect(call("designer__analyze_design", { kind: "impact", entityType: "table", id: "../x" })).rejects.toThrow();
    // メッセージ・正規表現・上限値・汎用定義は、kebab-case でない鍵・名前でも指せる (安全な文字だけ)
    expect((await J("designer__analyze_design", { kind: "impact", entityType: "message", id: "stockShortage" })).target).toBeNull(); // 無い鍵は、対象なし
    expect((await J("designer__analyze_design", { kind: "impact", entityType: "genericDefinition", id: "component-definition/Button" })).total).toBe(0);
    await expect(call("designer__analyze_design", { kind: "impact", entityType: "message", id: "a/../b" })).rejects.toThrow("英数字");
    await expect(call("designer__analyze_design", { kind: "impact", entityType: "regex", id: "x y" })).rejects.toThrow("英数字");
    await expect(call("designer__analyze_design", { kind: "zzz" })).rejects.toThrow("kind");
  });
  it("各種の分析が読み取りで動く (csv も)", async () => {
    for (const kind of ["traceability", "unused", "terms", "column-map", "messages", "sql", "operations", "sla", "jobs", "external", "progress", "suppressions"]) {
      expect(await J("designer__analyze_design", { kind }), kind).toBeTruthy();
    }
    expect((await call("designer__analyze_design", { kind: "column-map", format: "csv" })).split("\r\n")[0]).toContain("画面項目");
    expect((await call("designer__analyze_design", { kind: "traceability", format: "csv" })).split("\r\n")[0]).toContain("業務フロー");
    expect((await call("designer__analyze_design", { kind: "sql", format: "csv" })).split("\r\n")[0]).toContain("SQL");
    const unused = await J("designer__analyze_design", { kind: "unused" });
    expect(unused.items.some((i: { kind: string; id: string }) => i.kind === "table" && i.id === "order")).toBe(true); // 外部キーの参照元だけ
  });
  it("進捗は、読み取りでは記録しない", async () => {
    const before = await readProgressHistory(ROOT);
    await J("designer__analyze_design", { kind: "progress" });
    expect(await readProgressHistory(ROOT)).toEqual(before);
  });
  it("OpenAPI・テストデータ・テスト雛形", async () => {
    expect((await J("designer__export_openapi")).warnings.join("")).toContain("HTTP の契約");
    const data = await J("designer__generate_test_data", { tableIds: ["order"], rowsPerTable: 3, seed: 5 });
    expect(data.tables.map((t: { table: { id: string } }) => t.table.id)).toEqual(["order"]);
    expect(data.tables[0].rows).toHaveLength(3);
    expect(await call("designer__generate_test_data", { tableIds: ["cust"], format: "sql", dialect: "sqlserver" })).toContain("INSERT INTO [cust]");
    expect((await call("designer__generate_test_data", { tableIds: ["cust"], format: "csv" })).split("\r\n")[0]).toBe("cust_id,note");
    await expect(call("designer__generate_test_data", { format: "csv" })).rejects.toThrow("1 つに絞って");
    await expect(call("designer__generate_test_data", { tableIds: ["nope"] })).rejects.toThrow("見つからない");
    const sc = await J("designer__get_test_viewpoints", { scaffold: "vitest" });
    expect(sc.files.length).toBeGreaterThan(0);
    await expect(call("designer__get_test_viewpoints", { scaffold: "mocha" })).rejects.toThrow("scaffold");
  });
});

describe("ファイル監視の分類", () => {
  it("design-check.json の変更を、点検の設定の変更として通知する", () => {
    expect(classifyChangedPath("design-check.json")).toEqual({ event: "designCheckChanged", data: {} });
    // 運用の記録 (承認・コメント・権限・体裁・生成の記録) の外部更新 (git pull など) も、画面へ知らせる
    for (const f of ["approvals.json", "review-comments.json", "access.json", "document-template.json", "generation.json"]) expect(classifyChangedPath(f)).toEqual({ event: "opsChanged", data: {} });
    expect(classifyChangedPath("notify.json")).toBeNull(); // 通知先は、データフォルダの外 (.harmony-ops/) にしか置かない
  });
});

describe("RPC (画面からの要求)", () => {
  const broadcast = vi.fn();
  const call = async (handlers: Record<string, (c: RpcContext) => unknown>, method: string, params: unknown = {}) => {
    let response: unknown, error: string | null = null;
    const ctx = { params, clientId: "c1", root: () => ROOT, wsId: () => "ws1", respond: (r: unknown) => { response = r; }, respondError: (m: string) => { error = m; }, bridge: { broadcast } } as unknown as RpcContext;
    await handlers[method](ctx);
    return { response: response as Record<string, any>, error: error as string | null };
  };

  it("抑制・外す・ルールの保存は、結果を返し、ほかの画面へ変更を通知する (自分は除く)。拒否は理由つきのエラー", async () => {
    broadcast.mockClear();
    const issue = { severity: "info" as const, section: "RPC", message: "試験" };
    const ok = await call(analysisHandlers, "designCheck.suppress", { ...issue, key: issueKey(issue), reason: "r" });
    expect(ok.response.settings.suppressions).toHaveLength(1);
    expect(broadcast).toHaveBeenCalledWith({ wsId: "ws1", event: "designCheckChanged", data: {}, excludeClientId: "c1" });
    expect((await call(analysisHandlers, "designCheck.load")).response.settings.suppressions).toHaveLength(1);
    const bad = await call(analysisHandlers, "designCheck.suppress", { ...issue, key: "x", reason: "r" });
    expect(bad.error).toContain("印が正しくありません");
    const gone = await call(analysisHandlers, "designCheck.unsuppress", { keys: [issueKey(issue)] });
    expect(gone.response.settings.suppressions).toHaveLength(0);
    const one = await call(analysisHandlers, "designCheck.suppress", { ...issue, key: issueKey(issue), reason: "r" });
    expect(one.error).toBeNull();
    expect((await call(analysisHandlers, "designCheck.unsuppress", { key: issueKey(issue) })).response.settings.suppressions).toHaveLength(0);
    expect((await call(analysisHandlers, "designCheck.saveRules", { rules: "x" })).error).toContain("形が正しくありません");
    expect((await call(analysisHandlers, "designCheck.saveRules", { rules: [] })).error).toBeNull();
  });

  it("design.progress: 記録を求められたら残し、record: false なら読むだけ", async () => {
    await fs.rm(path.join(ROOT, ".harmony-progress"), { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    const ro = await call(analysisHandlers, "design.progress", { record: false });
    expect(ro.response.history).toEqual([]);
    expect(ro.response.summary.overall.total).toBeGreaterThan(0);
    const rec = await call(analysisHandlers, "design.progress", { record: true });
    expect(rec.response.history).toHaveLength(1);
    expect((await call(analysisHandlers, "design.progress")).response.history).toHaveLength(1); // 既定は記録する (同じ日・同じ件数なので増えない)
  });

  it("loadDesignInput は、点検の設定と外部システムの OpenAPI の要約も返す", async () => {
    const r = await call(projectHandlers, "loadDesignInput");
    expect(r.error).toBeNull();
    expect(r.response.input.checkSettings.version).toBe(1);
    expect(r.response.input.genericDefinitions).toEqual([]);
    expect(Array.isArray(r.response.input.extraIssues)).toBe(true);
  });
});
