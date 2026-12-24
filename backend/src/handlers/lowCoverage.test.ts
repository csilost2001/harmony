/**
 * 試験の薄かった handler (ER 図・仕様の書き出し・画面項目の改名・ページレイアウト・タブ)。
 * 改善提案 50 件 第 3 弾 (#1611): カバレッジを測って低かったもの (screenItem 47%・tab 51%・pageLayout 70%・export 82%) に足した。
 * ER 図の tool は、試験が無かったために、古い形 (カラムの foreignKey・テーブルの logicalName) を読んだまま残っていた。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { handleExportTool } from "./export.js";
import { handleScreenItemTool } from "./screenItem.js";
import { handlePageLayoutTool } from "./pageLayout.js";
import { handleTabTool } from "./tab.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
let WS = "";
const text = async (h: typeof handleExportTool, name: string, args: Record<string, unknown> = {}): Promise<string> => {
  const r = await h(name, args, WS, "s") as { content: Array<{ text: string }> } | null;
  if (!r) throw new Error(`${name}: handler が null を返した`);
  return r.content[0].text;
};
const readJson = async (rel: string) => JSON.parse(await fs.readFile(path.join(WS, "harmony", rel), "utf-8")) as Record<string, any>;

beforeAll(async () => {
  WS = await fs.mkdtemp(path.join(os.tmpdir(), "low-cov-"));
  await fs.copyFile(path.join(REPO, "examples/retail/harmony.json"), path.join(WS, "harmony.json"));
  await fs.cp(path.join(REPO, "examples/retail/harmony"), path.join(WS, "harmony"), { recursive: true });
});
afterAll(async () => { await fs.rm(WS, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

describe("ER 図 (generate_er_mermaid / get_er_diagram)", () => {
  it("テーブル・カラムは物理名で、外部キー (制約) からリレーションを出す", async () => {
    const m = await text(handleExportTool, "designer__generate_er_mermaid");
    expect(m).toContain("erDiagram");
    expect(m).toMatch(/^\s+cart_items \{$/m);
    expect(m).not.toMatch(/^\s+カート明細 \{$/m);
    // リレーションの数は、設計の外部キー (制約を張るもの) の数と同じ
    let fks = 0;
    for (const f of await fs.readdir(path.join(WS, "harmony/tables"))) {
      const t = await readJson(`tables/${f}`);
      fks += ((t.constraints ?? []) as Array<{ kind: string; noConstraint?: boolean }>).filter((c) => c.kind === "foreignKey" && !c.noConstraint).length;
    }
    const rels = m.split("\n").filter((l) => l.includes("||--o{"));
    expect(fks).toBeGreaterThanOrEqual(8);
    expect(rels.length).toBe(fks);
    expect(rels.join("\n")).toMatch(/carts \|\|--o\{ cart_items : "cart_id"/);
    // 外部キーの列に FK の印
    expect(m).toMatch(/BIGINT cart_id FK/);
  });

  it("get_er_diagram: テーブルは「物理名（表示名）」、リレーションは「子.列 → 親.列」。undefined を出さない", async () => {
    const t = await text(handleExportTool, "designer__get_er_diagram");
    expect(t).not.toContain("undefined");
    expect(t).toContain("## テーブル (8件)");
    expect(t).toContain("  - cart_items（カート明細）");
    expect(t).toMatch(/## リレーション \((8|9)件\)/);
    expect(t).toContain("  - cart_items.cart_id → carts.id");
    expect(t).toContain("```mermaid");
  });

  it("論理リレーション (ER 図の配置の logicalRelations) と、制約を張らない外部キー (noConstraint) は「(論理)」で出す", async () => {
    await fs.writeFile(path.join(WS, "harmony", "er-layout.json"), JSON.stringify({ positions: {}, logicalRelations: [{ id: "lr-1", sourceTableId: "order", targetTableId: "store-master", cardinality: "one-to-many", label: "店舗で受けた注文" }], updatedAt: "2026-12-01T00:00:00Z" }));
    const cart = await readJson("tables/cart.json");
    const fk = (cart.constraints as Array<Record<string, unknown>>).find((c) => c.kind === "foreignKey")!;
    fk.noConstraint = true;
    await fs.writeFile(path.join(WS, "harmony/tables/cart.json"), JSON.stringify(cart));
    const t = await text(handleExportTool, "designer__get_er_diagram");
    expect(t).toContain("orders → stores (論理) — 店舗で受けた注文");
    expect(t).toMatch(/carts\.customer_id → customers\.id \(論理\)/);
    expect(t).toMatch(/stores \|\|\.\.o\{ orders : "店舗で受けた注文"/);
    // 制約を張らない外部キーも、Mermaid に点線で出る (一覧にだけ出て、図に線が無い、にしない)
    expect(t).toMatch(/customers \|\|\.\.o\{ carts : "customer_id"/);
    expect(t).not.toMatch(/customers \|\|--o\{ carts/);
  });

  it("設計の無いフォルダ (harmony.json が無い) では、何が無いかを言って断る。テーブルが 0 件のワークスペースでは、空の図を返す", async () => {
    const empty = await fs.mkdtemp(path.join(os.tmpdir(), "low-cov-empty-"));
    try {
      await expect(handleExportTool("designer__get_er_diagram", {}, empty, "s")).rejects.toThrow(/harmony\.json が見つかりません/);
      const project = JSON.parse(await fs.readFile(path.join(WS, "harmony.json"), "utf-8")) as { entities: Record<string, unknown> };
      await fs.writeFile(path.join(empty, "harmony.json"), JSON.stringify({ ...project, entities: { ...project.entities, tables: [] } }));
      const r = await handleExportTool("designer__get_er_diagram", {}, empty, "s") as { content: Array<{ text: string }> };
      expect(r.content[0].text).toContain("## テーブル (0件)");
      expect(r.content[0].text).toContain("## リレーション (0件)");
    } finally { await fs.rm(empty, { recursive: true, force: true }); }
  });
});

describe("仕様の書き出し (export_spec)", () => {
  it("プロジェクト名・テーブル (DDL つき)・画面を JSON で返す", async () => {
    const spec = JSON.parse(await text(handleExportTool, "designer__export_spec")) as { projectName: string; tables: Array<Record<string, unknown>>; screens?: unknown[] };
    expect(spec.projectName).toContain("リテール");
    expect(spec.tables).toHaveLength(8);
    expect((spec.tables[0].columns as unknown[]).length).toBeGreaterThan(0);
    expect(Array.isArray(spec.screens)).toBe(true);
    // リレーションは、外部キーの制約から (物理名)。古い形 (カラムの foreignKey) を読んでいたときは、0 件だった
    const rels = (spec as unknown as { relations: Array<{ from: string; to: string; constraintType: string }> }).relations;
    expect(rels.length).toBeGreaterThanOrEqual(8);
    expect(rels).toContainEqual(expect.objectContaining({ from: "cart_items.cart_id", to: "carts.id", constraintType: "physical" }));
  });
});

describe("画面項目の ID の改名 (rename_screen_item ほか)", () => {
  it("引数が足りない・ID の形が違うときは、業務の言葉で断る", async () => {
    await expect(handleScreenItemTool("designer__rename_screen_item", { screenId: "cart" }, WS, "s")).rejects.toThrow(/screenId, oldId, newId は必須/);
    await expect(handleScreenItemTool("designer__check_screen_item_refs", { screenId: "cart" }, WS, "s")).rejects.toThrow(/screenId, itemId は必須/);
    await expect(handleScreenItemTool("designer__get_rename_context", {}, WS, "s")).rejects.toThrow(/screenId は必須/);
    await expect(handleScreenItemTool("designer__apply_rename_mapping", { screenId: "cart", mapping: ["a"] }, WS, "s")).rejects.toThrow(/mapping は/);
    await expect(handleScreenItemTool("designer__rename_screen_item", { screenId: "Bad ID", oldId: "a", newId: "b" }, WS, "s")).rejects.toThrow();
    expect(await handleScreenItemTool("designer__other", {}, WS, "s")).toBeNull();
  });

  it("改名の前に、参照している処理フローを数えられる。命名の状況 (未命名の項目) を読める", async () => {
    expect(await text(handleScreenItemTool, "designer__check_screen_item_refs", { screenId: "cart", itemId: "no-such-item" })).toContain("を参照する処理フローはありません");
    const ctx = await text(handleScreenItemTool, "designer__get_rename_context", { screenId: "cart" });
    expect(ctx).toContain("画面 cart の未命名項目: 0 件 (命名済み: 7 件)");
    expect(JSON.parse(ctx.slice(ctx.indexOf("{")))).toMatchObject({ screenId: "cart", namedCount: 7 });
  });

  it("rename_screen_item: 画面項目の ID が変わり、結果に更新した場所が出る。元の ID は残らない", async () => {
    const before = await readJson("screens/cart.json");
    expect((before.items as Array<{ id: string }>).some((i) => i.id === "addQuantity")).toBe(true);
    const out = await text(handleScreenItemTool, "designer__rename_screen_item", { screenId: "cart", oldId: "addQuantity", newId: "addQty" });
    expect(out).toContain('"addQuantity" → "addQty" のリネームが完了しました');
    expect(out).toContain("画面項目: 更新済み"); // 返りの文の言葉を今の名前にした (#1805。廃止した「画面 HTML」の行を外した)
    const after = await readJson("screens/cart.json");
    const ids = (after.items as Array<{ id: string }>).map((i) => i.id);
    expect(ids).toContain("addQty");
    expect(ids).not.toContain("addQuantity");
    expect(ids).toHaveLength((before.items as unknown[]).length);
  });

  it("apply_rename_mapping (画面が開いていないとき): まとめて改名し、成功と失敗を分けて返す", async () => {
    const out = await text(handleScreenItemTool, "designer__apply_rename_mapping", { screenId: "cart", mapping: { addProductCode: "productCodeInput", noSuchItem: "x" } });
    expect(out).toMatch(/成功 1 件/);
    expect(out).toMatch(/失敗 1 件/);
    const ids = ((await readJson("screens/cart.json")).items as Array<{ id: string }>).map((i) => i.id);
    expect(ids).toContain("productCodeInput");
    expect(ids).not.toContain("addProductCode");
  });
});

describe("ページレイアウト (list / get / add / update / save / remove)", () => {
  it("一覧と 1 件の読み出し。無い id・形の違う id は断る", async () => {
    const list = await text(handlePageLayoutTool, "designer__list_page_layouts");
    expect(list).toContain("PageLayout 一覧 (1件)");
    expect(list).toContain("main-layout");
    const one = await text(handlePageLayoutTool, "designer__get_page_layout", { pageLayoutId: "main-layout" });
    expect(one).toContain("main-layout");
    expect(await text(handlePageLayoutTool, "designer__get_page_layout", { pageLayoutId: "no-such-layout" })).toContain("PageLayout no-such-layout が見つかりません");
    await expect(text(handlePageLayoutTool, "designer__get_page_layout", {})).rejects.toThrow();
    expect(await handlePageLayoutTool("designer__other", {}, WS, "s")).toBeNull();
  });

  it("足す → 一覧に出る → 読める → 消す → 一覧から消える", async () => {
    const added = await text(handlePageLayoutTool, "designer__add_page_layout", { name: "管理画面のレイアウト" });
    expect(added).toContain("PageLayout 「管理画面のレイアウト」を追加しました");
    const id = /ID: ([\w-]+)/.exec(added)![1];
    expect(await text(handlePageLayoutTool, "designer__list_page_layouts")).toContain("PageLayout 一覧 (2件)");
    expect(await text(handlePageLayoutTool, "designer__get_page_layout", { pageLayoutId: id })).toContain("管理画面のレイアウト");
    await text(handlePageLayoutTool, "designer__remove_page_layout", { pageLayoutId: id });
    const list = await text(handlePageLayoutTool, "designer__list_page_layouts");
    expect(list).toContain("PageLayout 一覧 (1件)");
    expect(list).not.toContain(id);
  });
});

describe("タブ (open_tab / close_tab / list_tabs): 画面が開いていないとき", () => {
  it("タブはブラウザの画面の状態なので、開いていなければ、開き方の案内つきで断る", async () => {
    await expect(handleTabTool("designer__list_tabs", {}, WS, "s")).rejects.toThrow(/ブラウザで開かれていません/);
    await expect(handleTabTool("designer__open_tab", {}, WS, "s")).rejects.toThrow(/screenId または tableId が必要/);
    await expect(handleTabTool("designer__close_tab", {}, WS, "s")).rejects.toThrow(/tabId は必須/);
    expect(await handleTabTool("designer__other", {}, WS, "s")).toBeNull();
  });
});

describe("利用者の誤りは INTERNAL でなく INVALID_ARGS / NOT_FOUND で返す (#1805)", () => {
  it("rename_screen_item: 同じ画面にすでにある ID への改名・無い項目は、引数の誤り (McpError InvalidParams) で断る", async () => {
    const { McpError, ErrorCode } = await import("@modelcontextprotocol/sdk/types.js");
    const items = (await readJson("screens/cart.json")).items as Array<{ id: string }>;
    expect(items.length).toBeGreaterThan(1);
    const dup = handleScreenItemTool("designer__rename_screen_item", { screenId: "cart", oldId: items[0].id, newId: items[1].id }, WS, "s");
    await expect(dup).rejects.toBeInstanceOf(McpError);
    await expect(handleScreenItemTool("designer__rename_screen_item", { screenId: "cart", oldId: items[0].id, newId: items[1].id }, WS, "s")).rejects.toMatchObject({ code: ErrorCode.InvalidParams });
    await expect(handleScreenItemTool("designer__rename_screen_item", { screenId: "cart", oldId: "no-such-item", newId: "x2" }, WS, "s")).rejects.toThrow(/見つかりません.*get_design_part/);
  });

  it("list_versions: 版に対応していない種類は、引数の誤り (McpError InvalidParams) で、対応する種類つきで断る", async () => {
    const { McpError, ErrorCode } = await import("@modelcontextprotocol/sdk/types.js");
    const { handleDesignTool } = await import("./design.js");
    const p = handleDesignTool("designer__list_versions", { resourceType: "nope", id: "x" }, WS, "s");
    await expect(p).rejects.toBeInstanceOf(McpError);
    await expect(handleDesignTool("designer__list_versions", { resourceType: "nope", id: "x" }, WS, "s")).rejects.toMatchObject({ code: ErrorCode.InvalidParams });
    await expect(handleDesignTool("designer__list_versions", { resourceType: "nope", id: "x" }, WS, "s")).rejects.toThrow(/対応していません \(対応: /);
  });
});
