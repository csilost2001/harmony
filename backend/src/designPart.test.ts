/**
 * 設計の一部だけを読む・直す MCP の道具 (#1800)。retail を一時フォルダに複製し、実際の MCP (メモリ上の transport) で呼ぶ。
 * 種類ごとに 1 か所を直す・全部できるか全部しないか・ID で指す・版の確かめ (ほかの変更と両方を残す / 直す場所が変わっていれば断る)・
 * ID を変える操作を断る・予行・返りの大きさ、を確かめる。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "./mcpServer.js";
import { connect as wsConnect, disconnect as wsDisconnect, setActivePath } from "./workspaceState.js";
import { clearVersionSnapshots, versionSnapshotStats } from "./writeExpectations.js";
import { writeTable } from "./projectStorage.js";
import { wsBridge } from "./wsBridge.js";
import { isReadOnlyTool } from "./security/mcpAccess.js";
import { WRITE_TOOL_CLASSES } from "./mcpReplaceTools.js";
import { PART_KINDS } from "./handlers/designPart.js";
import { applyOp } from "./designPointer.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const WS = path.join(os.tmpdir(), `design-part-ws-${process.pid}-${Date.now()}`);
const DATA = path.join(WS, "harmony");
const AI_A = `design-part-a-${process.pid}`;
const AI_B = `design-part-b-${process.pid}`;
const HUMAN = `design-part-human-${process.pid}`;

type R = { isError?: boolean; content: Array<{ type: string; text: string }> };
let clientA: Client;
let clientB: Client;
let closeAll: () => Promise<void>;

async function connectClient(session: string): Promise<{ client: Client; close: () => Promise<void> }> {
  wsConnect(session);
  setActivePath(session, WS);
  const server = createMcpServer(session);
  const client = new Client({ name: session, version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, close: async () => { await client.close(); await server.close(); wsDisconnect(session); } };
}

const raw = async (c: Client, name: string, args: Record<string, unknown>): Promise<R> => {
  try { return await c.callTool({ name, arguments: args }) as R; } catch (e) { return { isError: true, content: [{ type: "text", text: (e as Error).message }] }; }
};
const text = (r: R) => r.content.map((x) => x.text).join("\n");
/** 成功の返りの JSON (返りの最初の欄。作業先の行が後ろに付くことがある) */
function ok(r: R): Record<string, unknown> {
  expect(r.isError, text(r)).toBeFalsy();
  return JSON.parse(r.content[0].text) as Record<string, unknown>;
}
const part = (c: Client, args: Record<string, unknown>) => raw(c, "designer__get_design_part", args);
const patch = (c: Client, args: Record<string, unknown>) => raw(c, "designer__patch_design", args);
const readJson = async (rel: string) => JSON.parse(await fs.readFile(path.join(DATA, rel), "utf-8"));
const tableFile = "tables/cart.json";

beforeAll(async () => {
  await fs.mkdir(WS, { recursive: true });
  await fs.copyFile(path.join(REPO, "examples/retail/harmony.json"), path.join(WS, "harmony.json"));
  await fs.cp(path.join(REPO, "examples/retail/harmony"), DATA, { recursive: true });
  // ER 図の配置 (#1804 で一部だけ直す種類に足した)。retail に無いので置く
  await fs.writeFile(path.join(DATA, "er-layout.json"), JSON.stringify({ positions: { cart: { x: 10, y: 20 } }, logicalRelations: [], updatedAt: "2026-12-01T00:00:00.000Z" }, null, 2));
  const a = await connectClient(AI_A);
  const b = await connectClient(AI_B);
  clientA = a.client; clientB = b.client;
  wsConnect(HUMAN);
  setActivePath(HUMAN, WS);
  closeAll = async () => { await a.close(); await b.close(); wsDisconnect(HUMAN); };
});
afterAll(async () => {
  await closeAll();
  await fs.rm(WS, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe("道具の登録", () => {
  it("読む道具は読み取り専用、直す道具は一部だけ直す道具 (版の確かめの分け方) に入る", () => {
    expect(isReadOnlyTool("designer__get_design_part")).toBe(true);
    expect(isReadOnlyTool("designer__patch_design")).toBe(false);
    expect(WRITE_TOOL_CLASSES.designer__patch_design).toBe("partial");
  });
});

describe("一部だけ読む", () => {
  it("ID で指した列 1 つと、全体の版を返す。outline: true は形だけ", async () => {
    const r = ok(await part(clientA, { kind: "table", id: "cart", path: "/columns/[id=col-status]" }));
    expect(r).toMatchObject({ kind: "table", id: "cart", at: "/columns/2" });
    expect((r.value as Record<string, unknown>).physicalName).toBe("status");
    expect(typeof r.version).toBe("string");
    const o = ok(await part(clientA, { kind: "table", id: "cart", path: "/columns", outline: true }));
    expect(o.outline).toMatchObject({ type: "array", items: expect.arrayContaining([expect.objectContaining({ id: "col-status" })]) });
    expect(o.value).toBeUndefined();
  });

  it("全体の読む道具の版と同じ版 (どちらを baseVersion に渡してもよい)", async () => {
    const whole = ok(await raw(clientA, "designer__get_report", { reportId: "delivery-note" }));
    const p = ok(await part(clientA, { kind: "report", id: "delivery-note", path: "/sections/[id=title]" }));
    expect(p.version).toBe(whole.version);
  });

  it("無い・2 つ以上当たる場所は断る", async () => {
    const r = await part(clientA, { kind: "table", id: "cart", path: "/columns/[id=nope]" });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/当たるもの|ありません/);
    expect(text(r)).toContain("col-status");
    const amb = await part(clientA, { kind: "table", id: "cart", path: "/columns/[dataType=TIMESTAMP]" });
    expect(amb.isError).toBe(true);
    const missing = await part(clientA, { kind: "table", id: "no-such-table", path: "" });
    expect(text(missing)).toMatch(/見つかりません/);
  });
});

describe("一部だけ直す: 予行・保存・全部か何もしないか", () => {
  const newCol = { id: "col-note", physicalName: "note", name: "備考", dataType: "VARCHAR", length: 200, notNull: false };

  it("予行は書かない。返りは変わった所と、増えたスキーマ違反だけ", async () => {
    const before = await fs.readFile(path.join(DATA, tableFile), "utf-8");
    const r = ok(await patch(clientA, { kind: "table", id: "cart", ops: [{ op: "insert", path: "/columns/[id=col-status]", where: "after", value: newCol }] }));
    expect(r.applied).toBe(false);
    expect(r.changed).toEqual([expect.objectContaining({ op: "insert", at: "/columns/3" })]);
    expect(r.addedSchemaErrors).toEqual([]);
    expect(r.applyWith).toMatchObject({ kind: "table", id: "cart", apply: true, baseVersion: r.version, ops: [expect.objectContaining({ op: "insert", path: "/columns/[id=col-status]" })] });
    expect(await fs.readFile(path.join(DATA, tableFile), "utf-8")).toBe(before);
    expect(JSON.stringify(r)).not.toContain("col-customer-id"); // 全体を返さない
  });

  it("保存には baseVersion が要る (無いと、書かずに断る)", async () => {
    const r = await patch(clientA, { kind: "table", id: "cart", apply: true, ops: [{ op: "insert", path: "/columns/-", value: newCol }] });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/baseVersion/);
    expect(JSON.parse(r.content[1].text)).toMatchObject({ refused: true, reason: "version-required", written: false });
  });

  it("baseVersion を付けて保存する。続けて直すときは返りの version を使う", async () => {
    const { version } = ok(await part(clientA, { kind: "table", id: "cart", path: "/columns", outline: true }));
    const r = ok(await patch(clientA, { kind: "table", id: "cart", apply: true, baseVersion: version, ops: [{ op: "insert", path: "/columns/[id=col-status]", where: "after", value: newCol }] }));
    expect(r.applied).toBe(true);
    expect(r.version).not.toBe(version);
    const saved = await readJson(tableFile);
    expect(saved.columns.map((c: { id: string }) => c.id).indexOf("col-note")).toBe(saved.columns.map((c: { id: string }) => c.id).indexOf("col-status") + 1);
    // 同じ version で続けて直す
    const r2 = ok(await patch(clientA, { kind: "table", id: "cart", apply: true, baseVersion: r.version, ops: [{ op: "replace", path: "/columns/[id=col-note]/name", value: "メモ" }] }));
    expect(r2.applied).toBe(true);
    expect((await readJson(tableFile)).columns.find((c: { id: string }) => c.id === "col-note").name).toBe("メモ");
  });

  it("1 つでも当たらなければ、全部しない (何も書かない)", async () => {
    const { version } = ok(await part(clientA, { kind: "table", id: "cart", path: "" , outline: true }));
    const before = await fs.readFile(path.join(DATA, tableFile), "utf-8");
    const r = await patch(clientA, { kind: "table", id: "cart", apply: true, baseVersion: version, ops: [
      { op: "replace", path: "/columns/[id=col-note]/name", value: "通らない" },
      { op: "remove", path: "/columns/[id=col-nope]" },
    ] });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("ops[1]");
    expect(await fs.readFile(path.join(DATA, tableFile), "utf-8")).toBe(before);
  });

  it("制約・インデックスも ID で指して直せる", async () => {
    const { version } = ok(await part(clientA, { kind: "table", id: "cart", path: "/constraints", outline: true }));
    const r = ok(await patch(clientA, { kind: "table", id: "cart", apply: true, baseVersion: version, ops: [
      { op: "replace", path: "/constraints/[id=uq-customer]/description", value: "顧客ごとにカートは 1 つ" },
      { op: "replace", path: "/indexes/[id=idx-customer]/description", value: "顧客 ID で引く" },
    ] }));
    expect(r.changed).toHaveLength(2);
    const saved = await readJson(tableFile);
    expect(saved.constraints[0].description).toBe("顧客ごとにカートは 1 つ");
    expect(saved.indexes[0].description).toBe("顧客 ID で引く");
  });

  it("排他制約 (#1846) を足す・直す・消せる。足した制約は DDL (PostgreSQL) に出る", async () => {
    const ex = { id: "ex-one-open", kind: "exclusion", physicalName: "cart_one_open", elements: [{ columnId: "customer_id", operator: "=" }, { expression: "tstzrange(created_at, updated_at)", operator: "&&" }], where: "status = 'open'" };
    const cols = (await readJson(tableFile)).columns as Array<{ id: string; physicalName: string }>;
    ex.elements[0].columnId = cols.find((c) => c.physicalName === "customer_id")!.id;
    let { version } = ok(await part(clientA, { kind: "table", id: "cart", path: "/constraints", outline: true }));
    const added = ok(await patch(clientA, { kind: "table", id: "cart", apply: true, baseVersion: version, ops: [{ op: "insert", path: "/constraints/[id=fk-customer]", where: "after", value: ex }] }));
    expect(added.addedSchemaErrors).toEqual([]);
    expect((await readJson(tableFile)).constraints.at(-1)).toEqual(ex);
    const ddl = text(await raw(clientA, "designer__generate_ddl", { tableId: "cart", dialect: "postgresql" }));
    expect(ddl).toContain("EXCLUDE USING gist");
    ({ version } = ok(await part(clientA, { kind: "table", id: "cart", path: "/constraints", outline: true })));
    ok(await patch(clientA, { kind: "table", id: "cart", apply: true, baseVersion: version, ops: [{ op: "replace", path: "/constraints/[id=ex-one-open]/elements/0/operator", value: "<>" }] }));
    expect((await readJson(tableFile)).constraints.at(-1).elements[0].operator).toBe("<>");
    ({ version } = ok(await part(clientA, { kind: "table", id: "cart", path: "/constraints", outline: true })));
    ok(await patch(clientA, { kind: "table", id: "cart", apply: true, baseVersion: version, ops: [{ op: "remove", path: "/constraints/[id=ex-one-open]" }] }));
    expect((await readJson(tableFile)).constraints.map((c: { id: string }) => c.id)).not.toContain("ex-one-open");
  });
});

describe("版の確かめ: ほかの変更と両方を残す・直す場所が変わっていれば断る", () => {
  it("2 つの AI が同じ版を読み、別の列を直すと、両方が残る", async () => {
    const { version } = ok(await part(clientA, { kind: "table", id: "cart", path: "/columns", outline: true }));
    ok(await patch(clientB, { kind: "table", id: "cart", apply: true, baseVersion: version, ops: [{ op: "replace", path: "/columns/[id=col-id]/name", value: "カート ID (B)" }] }));
    const r = ok(await patch(clientA, { kind: "table", id: "cart", apply: true, baseVersion: version, ops: [{ op: "replace", path: "/columns/[id=col-status]/name", value: "状態 (A)" }] }));
    expect(r.merged).toBe(true);
    const saved = await readJson(tableFile);
    expect(saved.columns.find((c: { id: string }) => c.id === "col-id").name).toBe("カート ID (B)");
    expect(saved.columns.find((c: { id: string }) => c.id === "col-status").name).toBe("状態 (A)");
  });

  it("同じ場所を、古い版で直すと、書かずに断る (いまの版を返す)", async () => {
    const { version } = ok(await part(clientA, { kind: "table", id: "cart", path: "/columns/[id=col-status]" }));
    const b = ok(await patch(clientB, { kind: "table", id: "cart", apply: true, baseVersion: version, ops: [{ op: "replace", path: "/columns/[id=col-status]/name", value: "状態 (B が先)" }] }));
    const r = await patch(clientA, { kind: "table", id: "cart", apply: true, baseVersion: version, ops: [{ op: "replace", path: "/columns/[id=col-status]/name", value: "状態 (A があと)" }] });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/ほかの変更があります/);
    expect(JSON.parse(r.content[1].text)).toMatchObject({ refused: true, reason: "conflict", currentVersion: b.version, written: false });
    expect((await readJson(tableFile)).columns.find((c: { id: string }) => c.id === "col-status").name).toBe("状態 (B が先)");
  });

  it("人が画面の保存の道 (MCP を通らない書き込み) で別の所を直しても、両方が残る", async () => {
    const { version } = ok(await part(clientA, { kind: "table", id: "cart", path: "/columns", outline: true }));
    const human = await readJson(tableFile);
    human.description = "人が直した説明";
    await writeTable("cart", human, WS);
    const r = ok(await patch(clientA, { kind: "table", id: "cart", apply: true, baseVersion: version, ops: [{ op: "replace", path: "/columns/[id=col-created-at]/name", value: "作成日時 (A)" }] }));
    expect(r.merged).toBe(true);
    const saved = await readJson(tableFile);
    expect(saved.description).toBe("人が直した説明");
    expect(saved.columns.find((c: { id: string }) => c.id === "col-created-at").name).toBe("作成日時 (A)");
  });

  it("人と AI: AI が読んだあとに、人が画面の編集セッションで別の所を保存しても、AI の一部だけの直しと両方が残る。人が編集中なら返りに知らせが出る", async () => {
    const { version } = ok(await part(clientA, { kind: "table", id: "cart", path: "/columns", outline: true }));
    const es = wsBridge.editSessionCreate(HUMAN, "table", "cart", "人") as { editSession: { id: string } };
    try {
      const human = await readJson(tableFile);
      wsBridge.editSessionUpdate(HUMAN, es.editSession.id, { ...human, description: "人が画面で保存した説明" });
      const saved = await wsBridge.editSessionSave(HUMAN, es.editSession.id) as { ok?: boolean };
      expect(saved.ok).not.toBe(false);
    } finally {
      await wsBridge.editSessionDiscard(HUMAN, es.editSession.id).catch(() => undefined);
    }
    const r = ok(await patch(clientA, { kind: "table", id: "cart", apply: true, baseVersion: version, ops: [{ op: "replace", path: "/columns/[id=col-customer-id]/name", value: "顧客 (AI)" }] }));
    expect(r.merged).toBe(true);
    const disk = await readJson(tableFile);
    expect(disk.description).toBe("人が画面で保存した説明");
    expect(disk.columns.find((c: { id: string }) => c.id === "col-customer-id").name).toBe("顧客 (AI)");
    // 人が編集中のときは、書いたうえで返りに知らせる (人の保存のときに確認が出る)
    const es2 = wsBridge.editSessionCreate(HUMAN, "table", "cart", "人") as { editSession: { id: string } };
    try {
      const r2 = ok(await patch(clientA, { kind: "table", id: "cart", apply: true, baseVersion: r.version, ops: [{ op: "replace", path: "/columns/[id=col-customer-id]/name", value: "顧客 (AI 2)" }] }));
      expect(r2.editing).toBe("編集中の人がいます (保存のときに確認が出ます)");
    } finally {
      await wsBridge.editSessionDiscard(HUMAN, es2.editSession.id).catch(() => undefined);
    }
  });

  it("サーバが覚えていない古い版は、直す場所を確かめられないので断る", async () => {
    const { version } = ok(await part(clientA, { kind: "table", id: "cart", path: "/columns", outline: true }));
    ok(await patch(clientB, { kind: "table", id: "cart", apply: true, baseVersion: version, ops: [{ op: "replace", path: "/comment", value: "B の備考" }] }));
    clearVersionSnapshots();
    const r = await patch(clientA, { kind: "table", id: "cart", apply: true, baseVersion: version, ops: [{ op: "replace", path: "/columns/[id=col-id]/name", value: "x" }] });
    expect(JSON.parse(r.content[1].text)).toMatchObject({ refused: true, reason: "version-unknown" });
  });
});

describe("予行の返りを、そのまま保存に渡す (#2212 の条件)", () => {
  it("予行の applyWith をそのまま渡すと保存できる。予行のあとに別の所が変わっても、両方が残る", async () => {
    const pre = ok(await patch(clientA, { kind: "table", id: "cart", ops: [{ op: "replace", path: "/columns/[id=col-updated-at]/name", value: "更新日時 (A)" }] }));
    const applyWith = pre.applyWith as Record<string, unknown>;
    expect(applyWith.baseVersion).toBe(pre.version);
    ok(await patch(clientB, { kind: "table", id: "cart", apply: true, baseVersion: pre.version, ops: [{ op: "replace", path: "/comment", value: "B が予行のあとに直した" }] }));
    const r = ok(await patch(clientA, applyWith));
    expect(r).toMatchObject({ applied: true, merged: true });
    expect(r.changedSinceRead).toEqual(expect.arrayContaining([{ at: "/comment", change: "changed" }]));
    const saved = await readJson(tableFile);
    expect(saved.comment).toBe("B が予行のあとに直した");
    expect(saved.columns.find((c: { id: string }) => c.id === "col-updated-at").name).toBe("更新日時 (A)");
  });
  it("予行のあとに、直す場所が変わったら、applyWith でも断る", async () => {
    const pre = ok(await patch(clientA, { kind: "table", id: "cart", ops: [{ op: "replace", path: "/columns/[id=col-updated-at]/name", value: "更新日時 (A2)" }] }));
    ok(await patch(clientB, { kind: "table", id: "cart", apply: true, baseVersion: pre.version, ops: [{ op: "replace", path: "/columns/[id=col-updated-at]/name", value: "更新日時 (B2)" }] }));
    const r = await patch(clientA, pre.applyWith as Record<string, unknown>);
    expect(JSON.parse(r.content[1].text)).toMatchObject({ refused: true, reason: "conflict", written: false });
    expect((await readJson(tableFile)).columns.find((c: { id: string }) => c.id === "col-updated-at").name).toBe("更新日時 (B2)");
  });
});

describe("両方を残した結果で増えた問題を返す (#2213 の条件)", () => {
  it("ほかの人が消した列を、こちらの変更 (インデックス) が指すと、参照切れを返す", async () => {
    const { version } = ok(await part(clientA, { kind: "table", id: "cart", path: "/indexes", outline: true }));
    ok(await patch(clientB, { kind: "table", id: "cart", apply: true, baseVersion: version, ops: [{ op: "remove", path: "/columns/[id=col-note]" }] }));
    const r = ok(await patch(clientA, { kind: "table", id: "cart", apply: true, baseVersion: version, ops: [
      { op: "insert", path: "/indexes/-", value: { id: "idx-note", physicalName: "idx_carts_note", columns: [{ columnId: "col-note", order: "asc" }], unique: false, method: "btree" } },
    ] }));
    expect(r.merged).toBe(true);
    expect(r.changedSinceRead).toEqual(expect.arrayContaining([{ at: "/columns/[id=col-note]", change: "removed" }]));
    expect(JSON.stringify(r.addedCheckIssues), JSON.stringify(r)).toContain("col-note");
  });
});

describe("覚える版 (#2213 の条件)", () => {
  it("設計ごとに分けて覚え、版の数と大きさに上限がある。覚えていなくても、版が同じなら書ける", async () => {
    clearVersionSnapshots();
    const t1 = ok(await part(clientA, { kind: "table", id: "cart", path: "/id" }));
    ok(await part(clientA, { kind: "layoutComponent", id: "master-search-panel", path: "/id" }));
    ok(await part(clientA, { kind: "techStack", path: "/database" }));
    const st = versionSnapshotStats();
    expect(st.designs).toBe(3);
    expect(st.bytes).toBeGreaterThan(0);
    clearVersionSnapshots();
    const r = ok(await patch(clientA, { kind: "table", id: "cart", apply: true, baseVersion: t1.version, ops: [{ op: "replace", path: "/comment", value: "覚えていない版でも、同じ版なら書ける" }] }));
    expect(r.applied).toBe(true);
    // 1 件あたりの版の数の上限 (古い版から忘れる)
    let v = r.version as string;
    for (let i = 0; i < 10; i++) v = ok(await patch(clientA, { kind: "table", id: "cart", apply: true, baseVersion: v, ops: [{ op: "replace", path: "/comment", value: `書き直し ${i}` }] })).version as string;
    expect(versionSnapshotStats().versions).toBeLessThanOrEqual(8);
  });
});

describe("ID を変える操作は断り、参照もまとめて直す道具を案内する", () => {
  it("テーブルの id は rename_entity を案内する", async () => {
    const r = await patch(clientA, { kind: "table", id: "cart", ops: [{ op: "replace", path: "/id", value: "cart2" }] });
    expect(text(r)).toContain("designer__rename_entity");
    expect(text(r)).toContain('entityType: "table"');
  });
  it("画面項目の id は rename_screen_item を案内する (項目を丸ごと替えて id を変えるのも断る)", async () => {
    const r = await patch(clientA, { kind: "screen", id: "cart", ops: [{ op: "replace", path: "/items/[id=addQuantity]/id", value: "qty" }] });
    expect(text(r)).toContain("designer__rename_screen_item");
    const item = ok(await part(clientA, { kind: "screen", id: "cart", path: "/items/[id=addQuantity]" })).value as Record<string, unknown>;
    const r2 = await patch(clientA, { kind: "screen", id: "cart", ops: [{ op: "replace", path: "/items/[id=addQuantity]", value: { ...item, id: "qty" } }] });
    expect(text(r2)).toContain("designer__rename_screen_item");
  });
  it("列の id・uuid を変える・消す操作、同じ id を入れる操作も断る", async () => {
    expect(text(await patch(clientA, { kind: "table", id: "cart", ops: [{ op: "replace", path: "/columns/[id=col-id]/id", value: "c" }] }))).toContain("designer__find_references");
    expect(text(await patch(clientA, { kind: "table", id: "cart", ops: [{ op: "remove", path: "/uuid" }] }))).toContain("uuid は変えられません");
    expect(text(await patch(clientA, { kind: "table", id: "cart", ops: [{ op: "insert", path: "/columns/-", value: { id: "col-id", physicalName: "x" } }] }))).toContain("同じ id「col-id」");
    expect(text(await patch(clientA, { kind: "processFlow", id: "cart-add", ops: [{ op: "replace", path: "/meta/id", value: "x" }] }))).toContain('entityType: "processFlow"');
  });
  it("配列・部品の木を丸ごと替えて、中の id を変える操作も断る (画面項目・部品・列。親の id は同じで子の id だけ変えるものも)", async () => {
    const before = await fs.readFile(path.join(DATA, "screens/cart.json"), "utf-8");
    // 画面項目の並びを丸ごと替えて、項目の id を変える → rename_screen_item を案内する
    const items = ok(await part(clientA, { kind: "screen", id: "cart", path: "/items" })).value as Array<Record<string, unknown>>;
    const r1 = await patch(clientA, { kind: "screen", id: "cart", ops: [{ op: "replace", path: "/items", value: items.map((x) => (x.id === "addQuantity" ? { ...x, id: "qtyRenamed" } : x)) }] });
    expect(r1.isError, text(r1)).toBe(true);
    expect(text(r1)).toContain("designer__rename_screen_item");
    expect(text(r1)).toContain("addQuantity");
    // 部品の木を丸ごと替えて、部品の id を変える
    const layout = ok(await part(clientA, { kind: "screen", id: "cart", path: "/layout" })).value as Record<string, unknown>;
    const renamed = JSON.parse(JSON.stringify(layout).replace('"id":"addToCartButton"', '"id":"addToCartButton2"'));
    const r2 = await patch(clientA, { kind: "screen", id: "cart", ops: [{ op: "replace", path: "/layout", value: renamed }] });
    expect(r2.isError, text(r2)).toBe(true);
    expect(text(r2)).toContain("addToCartButton");
    expect(text(r2)).toContain("designer__find_references");
    // id を持つ部品 (フォーム) を、id は同じで、中の子の id だけ変えて替える
    const form = ok(await part(clientA, { kind: "screen", id: "cart", path: "/layout/nodes/**[id=addItemForm]" })).value as Record<string, unknown>;
    const formRenamed = JSON.parse(JSON.stringify(form).replace('"id":"addStoreCode"', '"id":"addStoreCode2"'));
    const r3 = await patch(clientA, { kind: "screen", id: "cart", ops: [{ op: "replace", path: "/layout/nodes/**[id=addItemForm]", value: formRenamed }] });
    expect(r3.isError, text(r3)).toBe(true);
    expect(text(r3)).toContain("addStoreCode");
    // 列の並びを丸ごと替えて、列の id を変える
    const cols = ok(await part(clientA, { kind: "table", id: "cart", path: "/columns" })).value as Array<Record<string, unknown>>;
    const r4 = await patch(clientA, { kind: "table", id: "cart", ops: [{ op: "replace", path: "/columns", value: cols.map((x) => (x.id === "col-status" ? { ...x, id: "col-state" } : x)) }] });
    expect(r4.isError, text(r4)).toBe(true);
    expect(text(r4)).toContain("col-status");
    expect(text(r4)).toContain("op: \"remove\"");
    // 制約の並びを丸ごと空にすると、制約の id が消えるので断る (1 つずつ消すときは remove)
    const r5 = await patch(clientA, { kind: "table", id: "cart", ops: [{ op: "replace", path: "/constraints", value: [] }] });
    expect(r5.isError, "制約を丸ごと空にすると、制約の id が消える").toBe(true);
    expect(text(r5)).toContain("uq-customer");
    // id を変えずに、中身だけを丸ごと替えるのは通る (並べ替え・文言の直し)
    const ok1 = ok(await patch(clientA, { kind: "table", id: "cart", ops: [{ op: "replace", path: "/columns", value: [...cols].reverse().map((x) => ({ ...x, comment: "直した" })) }] }));
    expect(ok1.applied).toBe(false);
    expect(ok1.addedSchemaErrors).toEqual([]);
    // 何も書いていない
    expect(await fs.readFile(path.join(DATA, "screens/cart.json"), "utf-8")).toBe(before);
  });
  it("丸ごと替える値の中の uuid を変える・消す操作も断る (並びの中の物・処理フローの meta)", async () => {
    // uuid を持つ列を足しておき、列の並びを丸ごと替えて、その uuid を変える・消す
    const { version } = ok(await part(clientA, { kind: "table", id: "cart-item", path: "/columns", outline: true }));
    ok(await patch(clientA, { kind: "table", id: "cart-item", apply: true, baseVersion: version, ops: [{ op: "insert", path: "/columns/-", value: { id: "col-with-uuid", uuid: "11111111-2222-4333-8444-555555555555", physicalName: "with_uuid", name: "uuid つき", dataType: "TEXT" } }] }));
    const cols = ok(await part(clientA, { kind: "table", id: "cart-item", path: "/columns" })).value as Array<Record<string, unknown>>;
    const changed = await patch(clientA, { kind: "table", id: "cart-item", ops: [{ op: "replace", path: "/columns", value: cols.map((c) => (c.id === "col-with-uuid" ? { ...c, uuid: "99999999-2222-4333-8444-555555555555" } : c)) }] });
    expect(changed.isError, text(changed)).toBe(true);
    expect(text(changed)).toContain("uuid は変えられません");
    const dropped = await patch(clientA, { kind: "table", id: "cart-item", ops: [{ op: "replace", path: "/columns", value: cols.map((c) => { if (c.id !== "col-with-uuid") return c; const { uuid: _u, ...rest } = c; return rest; }) }] });
    expect(dropped.isError, text(dropped)).toBe(true);
    expect(text(dropped)).toContain("uuid は変えられません");
    // 処理フローの meta を丸ごと替えて、uuid を変えるのは断る。uuid を省いたときは元の値を引き継ぐ (断らない)
    const meta = ok(await part(clientA, { kind: "processFlow", id: "cart-add", path: "/meta" })).value as Record<string, unknown>;
    const r1 = await patch(clientA, { kind: "processFlow", id: "cart-add", ops: [{ op: "replace", path: "/meta", value: { ...meta, uuid: "99999999-2222-4333-8444-555555555555" } }] });
    expect(text(r1)).toContain("uuid は変えられません");
    const { uuid: _u, ...noUuid } = meta;
    const r2 = ok(await patch(clientA, { kind: "processFlow", id: "cart-add", ops: [{ op: "replace", path: "/meta", value: { ...noUuid, description: "uuid を省いた" } }] }));
    expect(r2.applied).toBe(false);
    expect((r2.applyWith as { ops: Array<{ value: Record<string, unknown> }> }).ops[0].value.uuid === undefined).toBe(true); // 渡す操作はそのまま。引き継ぎは当てるときに行う
    expect(JSON.stringify(r2.changed)).toContain(String(meta.uuid));
  });
  it("配列の要素でない物の中の id (工程の resource.id のような式) は ID とみなさず、直せる", async () => {
    const step = ok(await part(clientA, { kind: "processFlow", id: "shipment-dispatch", path: "/actions/**[id=step-04]" })).value as Record<string, unknown>;
    expect((step.resource as Record<string, unknown>).id).toBe("@inputs.orderId");
    // resource.id を直接直す
    const a = ok(await patch(clientA, { kind: "processFlow", id: "shipment-dispatch", ops: [{ op: "replace", path: "/actions/**[id=step-04]/resource/id", value: "@inputs.orderNo" }] }));
    expect(a.applied).toBe(false);
    // resource を丸ごと替える
    ok(await patch(clientA, { kind: "processFlow", id: "shipment-dispatch", ops: [{ op: "replace", path: "/actions/**[id=step-04]/resource", value: { type: "order", id: "@inputs.orderNo" } }] }));
    // 工程を丸ごと替えて resource.id を直す (工程の id は同じ)。保存までする
    const { version } = ok(await part(clientA, { kind: "processFlow", id: "shipment-dispatch", path: "/actions/**[id=step-04]" }));
    const done = ok(await patch(clientA, { kind: "processFlow", id: "shipment-dispatch", apply: true, baseVersion: version, ops: [{ op: "replace", path: "/actions/**[id=step-04]", value: { ...step, resource: { type: "order", id: "@inputs.orderNo" } } }] }));
    expect(done.applied).toBe(true);
    expect(done.addedSchemaErrors).toEqual([]);
    const saved = ok(await part(clientA, { kind: "processFlow", id: "shipment-dispatch", path: "/actions/**[id=step-04]/resource/id" }));
    expect(saved.value).toBe("@inputs.orderNo");
    // 工程そのものの id (配列の要素の id) を変えるのは、今までどおり断る
    expect((await patch(clientA, { kind: "processFlow", id: "shipment-dispatch", ops: [{ op: "replace", path: "/actions/**[id=step-04]/id", value: "step-99" }] })).isError).toBe(true);
  });
  it("替える場所の欄が無いときは、insert を使うことを案内する", async () => {
    const r = await patch(clientA, { kind: "table", id: "cart", ops: [{ op: "replace", path: "/columns/[id=col-id]/noSuchField", value: "x" }] });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('op: "insert"');
  });
  it("画面の名前などは update_screen を案内する", async () => {
    const r = await patch(clientA, { kind: "screen", id: "cart", ops: [{ op: "replace", path: "/name", value: "x" }] });
    expect(text(r)).toContain("designer__update_screen");
  });
});

/** 種類ごとに 1 か所を直す (予行で増えたスキーマ違反が 0、保存で原本に入る) */
const PER_KIND: Array<{ kind: string; args: Record<string, unknown>; file: string; op: Record<string, unknown>; check: (d: Record<string, unknown>) => unknown; expected: unknown }> = [
  { kind: "screen", args: { id: "cart" }, file: "screens/cart.json", op: { op: "replace", path: "/items/[id=addQuantity]/label", value: "数量 (直した)" },
    check: (d) => (d.items as Array<Record<string, unknown>>).find((i) => i.id === "addQuantity")!.label, expected: "数量 (直した)" },
  { kind: "table", args: { id: "cart-item" }, file: "tables/cart-item.json", op: { op: "replace", path: "/description", value: "直した説明" }, check: (d) => d.description, expected: "直した説明" },
  { kind: "processFlow", args: { id: "cart-add" }, file: "process-flows/cart-add.json", op: { op: "replace", path: "/meta/description", value: "直した説明" }, check: (d) => (d.meta as Record<string, unknown>).description, expected: "直した説明" },
  { kind: "businessFlow", args: { id: "order-to-shipment" }, file: "business-flows/order-to-shipment.json", op: { op: "replace", path: "/lanes/[id=staff]/name", value: "店員 (直した)" },
    check: (d) => (d.lanes as Array<Record<string, unknown>>).find((l) => l.id === "staff")!.name, expected: "店員 (直した)" },
  { kind: "report", args: { id: "delivery-note" }, file: "reports/delivery-note.json", op: { op: "replace", path: "/description", value: "直した説明" }, check: (d) => d.description, expected: "直した説明" },
  { kind: "view", args: { id: "cart-summary-view" }, file: "views/cart-summary-view.json", op: { op: "replace", path: "/description", value: "直した説明" }, check: (d) => d.description, expected: "直した説明" },
  { kind: "viewDefinition", args: { id: "cart-item-viewer" }, file: "view-definitions/cart-item-viewer.json", op: { op: "replace", path: "/pageSize", value: 30 }, check: (d) => d.pageSize, expected: 30 },
  { kind: "sequence", args: { id: "order-number-sequence" }, file: "sequences/order-number-sequence.json", op: { op: "replace", path: "/description", value: "直した説明" }, check: (d) => d.description, expected: "直した説明" },
  { kind: "pageLayout", args: { id: "main-layout" }, file: "page-layouts/main-layout.json", op: { op: "replace", path: "/description", value: "直した説明" }, check: (d) => d.description, expected: "直した説明" },
  { kind: "genericDefinition", args: { definitionKind: "constants", id: "OrderConstants" }, file: "generic-definitions/constants/OrderConstants.json", op: { op: "replace", path: "/purpose", value: "直した目的" }, check: (d) => d.purpose, expected: "直した目的" },
  { kind: "techStack", args: {}, file: "../harmony.json", op: { op: "replace", path: "/database/version", value: "18" }, check: (d) => ((d.techStack as Record<string, Record<string, unknown>>).database).version, expected: "18" },
  { kind: "layoutComponent", args: { id: "master-search-panel" }, file: "layout-components.json", op: { op: "replace", path: "/label", value: "検索の枠 (直した)" },
    check: (d) => (d.components as Array<Record<string, unknown>>).find((c) => c.id === "master-search-panel")!.label, expected: "検索の枠 (直した)" },
  { kind: "erLayout", args: {}, file: "er-layout.json", op: { op: "replace", path: "/positions/cart", value: { x: 300, y: 40 } }, check: (d) => (d.positions as Record<string, unknown>).cart, expected: { x: 300, y: 40 } },
];

describe("種類ごとに 1 か所を直す", () => {
  it("すべての種類に試しがある", () => {
    expect(PART_KINDS.filter((k) => !PER_KIND.some((p) => p.kind === k))).toEqual([]);
  });
  for (const c of PER_KIND) {
    it(`${c.kind}`, async () => {
      const read = ok(await part(clientA, { kind: c.kind, ...c.args, path: "", outline: true }));
      const preview = ok(await patch(clientA, { kind: c.kind, ...c.args, ops: [c.op] }));
      expect(preview.applied).toBe(false);
      expect(preview.addedSchemaErrors ?? [], JSON.stringify(preview)).toEqual([]);
      const done = ok(await patch(clientA, { kind: c.kind, ...c.args, ops: [c.op], apply: true, baseVersion: read.version }));
      expect(done.applied).toBe(true);
      expect(done.addedSchemaErrors).toEqual([]);
      expect(c.check(await readJson(c.file))).toEqual(c.expected);
    });
  }
});

describe("手引き (mcp-design-access.md「種類ごとの例」) の例は、サンプルで当たる (予行)", () => {
  const EXAMPLES: Array<Record<string, unknown>> = [
    { kind: "table", id: "order", ops: [{ op: "insert", path: "/columns/[id=col-status]", where: "after", value: { id: "col-memo", physicalName: "memo", name: "メモ", dataType: "TEXT" } }] },
    { kind: "report", id: "delivery-note", ops: [{ op: "insert", path: "/sections/[id=shipTo]/fields/[id=shipPostal]", where: "after", value: { id: "shipTel", kind: "text", label: "電話" } }] },
    { kind: "pageLayout", id: "main-layout", ops: [{ op: "replace", path: "/regions/[name=header]/description", value: "見出しの領域" }] },
    { kind: "processFlow", id: "cart-add", ops: [{ op: "replace", path: "/meta/description", value: "説明" }] },
    { kind: "screen", id: "cart", ops: [{ op: "replace", path: "/items/[id=addQuantity]/label", value: "数量" }] },
  ];
  for (const ex of EXAMPLES) {
    it(`${ex.kind} ${String(ex.id)}`, async () => {
      const r = ok(await patch(clientA, ex));
      expect(r.applied).toBe(false);
      expect(r.addedSchemaErrors).toEqual([]);
    });
  }
});

describe("触っていない欄の並び・知らない欄・配列の並びが変わらない (#2214 の条件。同梱サンプルの全種類)", () => {
  /** 書くたびに変わる欄 (作成日時は変わらない) */
  const VOLATILE = (d: unknown): unknown => {
    const c = structuredClone(d) as Record<string, unknown>;
    delete c.updatedAt;
    if (c.meta && typeof c.meta === "object") delete (c.meta as Record<string, unknown>).updatedAt;
    return c;
  };
  /** 設計 1 件の中身 (原本のファイル・その一部) を取り出す */
  const docOf = (kind: string, file: unknown): Record<string, unknown> => {
    const f = file as Record<string, unknown>;
    if (kind === "techStack") return f.techStack as Record<string, unknown>;
    if (kind === "layoutComponent") return (f.components as Array<Record<string, unknown>>).find((c) => c.id === "master-search-panel")!;
    return f;
  };
  for (const c of PER_KIND) {
    it(`${c.kind}`, async () => {
      // 知らない欄を、設計の中に足しておく (中の並びも、わざと並べ替えていない順)
      const file = await readJson(c.file);
      const doc = docOf(c.kind, file);
      doc["x-unknown-field"] = { keep: [3, 1, 2], z: 1, a: 2 };
      await fs.writeFile(path.join(DATA, c.file), JSON.stringify(file, null, 2));
      // 期待: ファイル全体 (技術スタックは harmony.json の全体・独自部品はほかの部品も含む一覧の全体) に、その 1 か所だけを当てたもの
      const expectedFile = await readJson(c.file);
      const op = { ...c.op, value: `並び確認 ${c.kind}` } as Record<string, unknown>;
      if (typeof c.expected === "number") op.value = 99;
      applyOp(docOf(c.kind, expectedFile), op as never);
      const read = ok(await part(clientA, { kind: c.kind, ...c.args, path: "", outline: true }));
      ok(await patch(clientA, { kind: c.kind, ...c.args, ops: [op], apply: true, baseVersion: read.version }));
      const afterFile = await readJson(c.file);
      // 直した 1 件 (書くたびに変わる更新日時を除く)
      expect(JSON.stringify(VOLATILE(docOf(c.kind, afterFile)))).toBe(JSON.stringify(VOLATILE(docOf(c.kind, expectedFile))));
      // 同じファイルの残り (harmony.json のほかの欄・ほかの独自部品) も、並びと中身が変わらない
      expect(JSON.stringify(VOLATILE(afterFile))).toBe(JSON.stringify(VOLATILE(expectedFile)));
    });
  }
});

describe("部品を動かす (入れ子をまたぐ)", () => {
  it("画面の部品の木で、ボタンを別の部品の後ろへ動かす", async () => {
    const { version } = ok(await part(clientA, { kind: "screen", id: "cart", path: "/layout/nodes/**[id=addToCartButton]" }));
    const r = ok(await patch(clientA, { kind: "screen", id: "cart", apply: true, baseVersion: version, ops: [
      { op: "move", from: "/layout/nodes/**[id=addToCartButton]", path: "/layout/nodes/**[id=addProductCode]", where: "after" },
    ] }));
    expect(r.addedDuplicateIds).toEqual([]);
    const form = ok(await part(clientA, { kind: "screen", id: "cart", path: "/layout/nodes/**[id=addItemForm]/children", outline: true }));
    const ids = ((form.outline as { items: Array<{ id: string }> }).items).map((x) => x.id);
    expect(ids.indexOf("addToCartButton")).toBe(ids.indexOf("addProductCode") + 1);
  });
});

describe("やりとりの大きさ (全体を読んで全体を書くときとの比べ)", () => {
  it("列を 1 つ足す・項目を 1 つ直す・部品を 1 つ動かすとき、読む返り + 送る引数 + 書く返り が、全体のやりとりよりずっと小さい", async () => {
    type Size = { before: number; after: number; detail: Record<string, number> };
    const sizes: Record<string, Size> = {};
    /** 前: 全体を読む → 直した全体を送る → 返り。後: 一部を読む → 操作を送る → 返り (文字数) */
    const measure = async (label: string,
      whole: { read: () => Promise<R>; args: (read: Record<string, unknown>) => { name: string; args: Record<string, unknown> } },
      partial: { read: () => Promise<R>; args: (version: string) => Record<string, unknown> }) => {
      const wr = await whole.read();
      const w = whole.args(ok(wr));
      const ww = await raw(clientA, w.name, w.args);
      expect(ww.isError, text(ww)).toBeFalsy();
      const pr = await partial.read();
      const pa = partial.args(ok(pr).version as string);
      const pw = await patch(clientA, pa);
      ok(pw);
      const d = { wholeRead: text(wr).length, wholeSend: JSON.stringify(w.args).length, wholeReturn: text(ww).length, partRead: text(pr).length, partSend: JSON.stringify(pa).length, partReturn: text(pw).length };
      sizes[label] = { before: d.wholeRead + d.wholeSend + d.wholeReturn, after: d.partRead + d.partSend + d.partReturn, detail: d };
    };
    const strip = (o: Record<string, unknown>) => { const { _version: _v, _mcpSource: _s, _workspace: _w, ...rest } = o; return rest; };
    const screenArgs = (r: Record<string, unknown>, change: (items: Array<Record<string, unknown>>, layout: Record<string, unknown>) => void) => {
      const items = structuredClone(r.items) as Array<Record<string, unknown>>;
      const layout = structuredClone(r.layout) as Record<string, unknown>;
      change(items, layout);
      return { name: "designer__set_screen_layout", args: { screenId: "cart", layout, items, baseVersion: r.version } };
    };
    await measure("列を 1 つ足す",
      { read: () => raw(clientA, "designer__get_table", { tableId: "order" }),
        args: (r) => { const def = strip(r); (def.columns as unknown[]).push({ id: "col-memo1", physicalName: "memo1", name: "メモ", dataType: "TEXT" }); return { name: "designer__update_table", args: { tableId: "order", definition: def, baseVersion: r._version } }; } },
      { read: () => part(clientA, { kind: "table", id: "order", path: "/columns", outline: true }),
        args: (v) => ({ kind: "table", id: "order", apply: true, baseVersion: v, ops: [{ op: "insert", path: "/columns/-", value: { id: "col-memo2", physicalName: "memo2", name: "メモ", dataType: "TEXT" } }] }) });
    await measure("項目を 1 つ直す",
      { read: () => raw(clientA, "designer__get_screen_layout", { screenId: "cart" }),
        args: (r) => screenArgs(r, (items) => { items.find((i) => i.id === "addStoreCode")!.label = "店舗"; }) },
      { read: () => part(clientA, { kind: "screen", id: "cart", path: "/items/[id=addStoreCode]/label" }),
        args: (v) => ({ kind: "screen", id: "cart", apply: true, baseVersion: v, ops: [{ op: "replace", path: "/items/[id=addStoreCode]/label", value: "店舗コード" }] }) });
    await measure("部品を 1 つ動かす",
      { read: () => raw(clientA, "designer__get_screen_layout", { screenId: "cart" }),
        args: (r) => screenArgs(r, (_items, layout) => { (layout.nodes as unknown[]).push((layout.nodes as unknown[]).shift()); }) },
      { read: () => part(clientA, { kind: "screen", id: "cart", path: "/layout/nodes/**[id=checkOrderButton]", outline: true }),
        args: (v) => ({ kind: "screen", id: "cart", apply: true, baseVersion: v, ops: [{ op: "move", from: "/layout/nodes/**[id=checkOrderButton]", path: "/layout/nodes/**[id=button]", where: "after" }] }) });
    // 手引き (mcp-design-access.md) の比べの数字を取り直すときは、DESIGN_PART_SIZES_OUT に書き出す先を渡す
    if (process.env.DESIGN_PART_SIZES_OUT) await fs.writeFile(process.env.DESIGN_PART_SIZES_OUT, JSON.stringify(sizes, null, 2));
    for (const [label, s] of Object.entries(sizes)) expect(s.after, label).toBeLessThan(s.before / 3);
  });
});
