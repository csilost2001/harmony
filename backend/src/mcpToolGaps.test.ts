/**
 * #1804: 足りなかった MCP の道具 (作るときの ID・写す・ID の変更・編集セッション・処理フローの束・細かい直し・書き出し) の試験。
 * 実際の MCP の呼び出し (createMcpServer + InMemoryTransport) で、サンプル (examples/retail) の写しに対して流す。ブラウザは要らない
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
import { REMOVED_TOOLS } from "./mcpRemovedTools.js";
import { COPY_KINDS } from "./handlers/designCopy.js";
import { INLINE_EXPORT_MAX_BYTES } from "./mcpExportDir.js";
import { readZip } from "@harmony/shared";
import { inflateRawSync } from "node:zlib";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const WS = path.join(os.tmpdir(), `mcp-tool-gaps-ws-${process.pid}-${Date.now()}`);
const DATA = path.join(WS, "harmony");
const AI = `mcp-tool-gaps-${process.pid}`;

type R = { isError?: boolean; content: Array<{ type: string; text: string }> };
let client: Client;
let closeAll: () => Promise<void>;

const raw = async (name: string, args: Record<string, unknown> = {}): Promise<R> => {
  try { return await client.callTool({ name, arguments: args }) as R; } catch (e) { return { isError: true, content: [{ type: "text", text: (e as Error).message }] }; }
};
const text = (r: R) => r.content.map((x) => x.text).join("\n");
function ok(r: R): Record<string, any> { // eslint-disable-line @typescript-eslint/no-explicit-any -- 試験で返りの JSON の深い欄を読むため
  expect(r.isError, text(r)).toBeFalsy();
  return JSON.parse(r.content[0].text);
}
const readJson = async (rel: string) => JSON.parse(await fs.readFile(path.join(DATA, rel), "utf-8"));
const exists = (abs: string) => fs.access(abs).then(() => true, () => false);

beforeAll(async () => {
  await fs.mkdir(WS, { recursive: true });
  await fs.copyFile(path.join(REPO, "examples/retail/harmony.json"), path.join(WS, "harmony.json"));
  await fs.cp(path.join(REPO, "examples/retail/harmony"), DATA, { recursive: true });
  // 汎用定義の参照 (式の参照・道の参照・名前とそのまま同じ値) を、処理フローに置く
  const flow = await readJson("process-flows/cart-add.json");
  flow.meta.description = "税率は @const.OrderConstants.TAX_RATE で読む (道: generic-definitions/constants/OrderConstants)。@const.OrderConstantsX は別のもの";
  flow.actions[0].description = "OrderConstants";
  await fs.writeFile(path.join(DATA, "process-flows/cart-add.json"), JSON.stringify(flow, null, 2));
  // 自分自身を指す外部キー (写すときの自己参照)
  const item = await readJson("tables/cart-item.json");
  item.constraints.push({ id: "fk-self", kind: "foreignKey", physicalName: "fk_cart_items_parent", columnIds: ["col-id"], referencedTableId: "cart-item", referencedColumnIds: ["col-id"] });
  await fs.writeFile(path.join(DATA, "tables/cart-item.json"), JSON.stringify(item, null, 2));
  wsConnect(AI);
  setActivePath(AI, WS);
  const server = createMcpServer(AI);
  client = new Client({ name: AI, version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  closeAll = async () => { await client.close(); await server.close(); wsDisconnect(AI); };
});
afterAll(async () => {
  await closeAll?.();
  await fs.rm(WS, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe("1. 作る道具が任意の id を受ける", () => {
  const CASES: Array<{ tool: string; args: Record<string, unknown>; file: (id: string) => string; registry: string; kind: string }> = [
    { tool: "designer__add_table", args: { physicalName: "gap_orders", name: "注文 (試し)" }, file: (id) => `tables/${id}.json`, registry: "tables", kind: "table" },
    { tool: "designer__add_process_flow", args: { name: "試しの処理", flowType: "common" }, file: (id) => `process-flows/${id}.json`, registry: "processFlows", kind: "processFlow" },
    { tool: "designer__add_page_layout", args: { name: "試しのレイアウト" }, file: (id) => `page-layouts/${id}.json`, registry: "pageLayouts", kind: "pageLayout" },
    { tool: "designer__add_screen", args: { name: "試しの画面" }, file: (id) => `screens/${id}.json`, registry: "screens", kind: "screen" },
  ];
  for (const c of CASES) {
    it(`${c.tool}: id を渡すとその ID で作る。重なり・形の誤りは断る。渡さないと仮の ID と変える道具を返す`, async () => {
      const id = `gap-${c.kind.toLowerCase()}-named`;
      const r = await raw(c.tool, { ...c.args, id });
      expect(r.isError, text(r)).toBeFalsy();
      expect(r.content).toHaveLength(1); // 返りの数は今までどおり 1 つ
      expect(r.content[0].text).toContain(`（ID: ${id}）`);
      expect(r.content[0].text).toMatch(/版: [0-9a-f]{16}/);
      expect(r.content[0].text).not.toContain("仮の ID");
      expect(await exists(path.join(DATA, c.file(id)))).toBe(true);
      const project = JSON.parse(await fs.readFile(path.join(WS, "harmony.json"), "utf-8"));
      expect(project.entities[c.registry].some((e: { id: string }) => e.id === id)).toBe(true);
      // 同じ ID は断る (テーブルは物理名も変える)
      const again = await raw(c.tool, { ...c.args, ...(c.kind === "table" ? { physicalName: "gap_orders_2" } : {}), id });
      expect(again.isError).toBe(true);
      expect(text(again)).toMatch(/すでにあります/);
      // 形の誤り
      const bad = await raw(c.tool, { ...c.args, ...(c.kind === "table" ? { physicalName: "gap_orders_3" } : {}), id: "Bad_ID" });
      expect(bad.isError).toBe(true);
      // 渡さない: 仮の ID と、変える道具
      const temp = await raw(c.tool, { ...c.args, ...(c.kind === "table" ? { physicalName: "gap_orders_4" } : {}) });
      expect(temp.isError, text(temp)).toBeFalsy();
      expect(temp.content[0].text).toContain("仮の ID");
      expect(temp.content[0].text).toContain("designer__rename_entity");
      expect(temp.content[0].text).toContain(`entityType: "${c.kind}"`);
    });
  }
});

describe("2. 設計を写す (designer__copy_design)", () => {
  const SRC: Record<string, Record<string, unknown>> = {
    screen: { id: "cart" }, table: { id: "cart-item" }, processFlow: { id: "cart-add" }, businessFlow: { id: "order-to-shipment" }, report: { id: "delivery-note" },
    view: { id: "cart-summary-view" }, viewDefinition: { id: "cart-item-viewer" }, sequence: { id: "order-number-sequence" }, pageLayout: { id: "main-layout" },
    genericDefinition: { id: "OrderConstants", definitionKind: "constants" }, layoutComponent: { id: "master-search-panel" },
  };
  it("全種類に試しがある", () => {
    expect(COPY_KINDS.filter((k) => !SRC[k])).toEqual([]);
  });
  for (const kind of COPY_KINDS) {
    it(`${kind}: 予行は書かない。apply: true で新しい ID・新しい uuid で作り、ほかの設計への参照は元のまま`, async () => {
      const newId = kind === "genericDefinition" ? "OrderConstantsCopy" : `gap-copy-${kind.toLowerCase()}`;
      const args = { kind, ...SRC[kind], newId };
      const preview = ok(await raw("designer__copy_design", args));
      expect(preview.applied).toBe(false);
      expect(preview.addedSchemaErrors).toEqual([]);
      expect(preview.applyWith).toMatchObject({ newId, apply: true });
      const done = ok(await raw("designer__copy_design", preview.applyWith));
      expect(done.applied, JSON.stringify(done)).toBe(true);
      expect(done.version).toMatch(/^[0-9a-f]{16}$/);
      expect(done.addedSchemaErrors).toEqual([]);
      expect(done._workspace?.path).toBe(path.resolve(WS)); // 書く道具の返りに作業先が出る
      // 読み直せる・uuid が違う
      const readArgs = kind === "genericDefinition" ? { kind, definitionKind: "constants", id: newId } : { kind, id: newId };
      const copied = ok(await raw("designer__get_design_part", { ...readArgs, path: "" }));
      const orig = ok(await raw("designer__get_design_part", { kind, ...SRC[kind], path: "" }));
      const uuidOf = (d: Record<string, any>) => d.value?.meta?.uuid ?? d.value?.uuid; // eslint-disable-line @typescript-eslint/no-explicit-any -- 試験で返りの JSON の深い欄を読むため
      if (uuidOf(orig)) expect(uuidOf(copied)).not.toBe(uuidOf(orig));
      // 同じ newId はもう断る
      const again = await raw("designer__copy_design", { ...args, apply: true });
      expect(again.isError).toBe(true);
      expect(text(again)).toMatch(/すでにあります/);
    });
  }
  it("テーブル: 物理名を変える (省略は _copy)。自分を指す外部キーは、既定で写しを指し、selfReferences: original なら元のまま。ほかの設計への参照は元のまま", async () => {
    const pre = ok(await raw("designer__copy_design", { kind: "table", id: "cart-item", newId: "gap-self-copy" }));
    expect(pre.selfReferences).toMatchObject({ mode: "copy", count: 1 });
    expect(pre.selfReferences.places[0]).toMatch(/^\/constraints\/\d+\/referencedTableId$/);
    expect(pre.otherReferences.count).toBeGreaterThan(0);
    expect(pre.notCopied.join("・")).toContain("レビューのコメント");
    ok(await raw("designer__copy_design", { ...pre.applyWith }));
    const c = await readJson("tables/gap-self-copy.json");
    expect(c.physicalName).toMatch(/_copy\d*$/);
    expect(c.constraints.find((x: { id: string }) => x.id === "fk-self").referencedTableId).toBe("gap-self-copy");
    expect(c.constraints.find((x: { id: string }) => x.id === "fk-cart").referencedTableId).toBe("cart"); // ほかの設計への参照は元のまま
    const keep = ok(await raw("designer__copy_design", { kind: "table", id: "cart-item", newId: "gap-self-keep", physicalName: "gap_self_keep", selfReferences: "original", apply: true }));
    expect(keep.selfReferences).toMatchObject({ mode: "original", count: 1 });
    const k = await readJson("tables/gap-self-keep.json");
    expect(k.physicalName).toBe("gap_self_keep");
    expect(k.constraints.find((x: { id: string }) => x.id === "fk-self").referencedTableId).toBe("cart-item");
  });
  it("マーカーは写さない (返りの notCopied に件数)。画面は遷移も写さない", async () => {
    const m = await raw("designer__add_marker", { entityType: "table", entityId: "cart", kind: "question", body: "元のテーブルへの質問 (試し)" });
    expect(m.isError, text(m)).toBeFalsy();
    const before = await readJson("tables/cart.json");
    const markers = before.authoring?.markers?.length ?? 0;
    expect(markers).toBeGreaterThan(0);
    const done = ok(await raw("designer__copy_design", { kind: "table", id: "cart", newId: "gap-marker-copy", apply: true }));
    const copied = await readJson("tables/gap-marker-copy.json");
    expect(copied.authoring?.markers ?? []).toEqual([]);
    expect(done.notCopied.join("・")).toContain(`マーカー ${markers} 件`);
    const screen = ok(await raw("designer__copy_design", { kind: "screen", id: "cart", newId: "gap-screen-nt" }));
    expect(screen.notCopied.join("・")).toContain("遷移");
  });
});

describe("3. 業務フロー・帳票・汎用定義の ID の変更", () => {
  it("業務フロー: 予行 → 実行 → 取り消し", async () => {
    const pre = ok(await raw("designer__rename_entity", { entityType: "businessFlow", oldId: "order-to-shipment", newId: "order-flow-renamed" }));
    expect(pre.applied).toBe(false);
    expect(pre.blockers).toEqual([]);
    const done = ok(await raw("designer__rename_entity", { entityType: "businessFlow", oldId: "order-to-shipment", newId: "order-flow-renamed", apply: true }));
    expect(done.applied).toBe(true);
    expect(await exists(path.join(DATA, "business-flows/order-to-shipment.json"))).toBe(false);
    expect((await readJson("business-flows/order-flow-renamed.json")).id).toBe("order-flow-renamed");
    ok(await raw("designer__undo_rename", { operationId: done.operation.operationId }));
    expect(await exists(path.join(DATA, "business-flows/order-flow-renamed.json"))).toBe(false);
    expect((await readJson("business-flows/order-to-shipment.json")).id).toBe("order-to-shipment");
  });
  it("帳票: 実行すると中の id とファイルが変わる。同じ ID があれば止める", async () => {
    const blocked = ok(await raw("designer__rename_entity", { entityType: "report", oldId: "delivery-note", newId: "delivery-note", apply: true }));
    expect(blocked.applied).toBe(false);
    const done = ok(await raw("designer__rename_entity", { entityType: "report", oldId: "delivery-note", newId: "delivery-slip", apply: true }));
    expect(done.applied).toBe(true);
    expect((await readJson("reports/delivery-slip.json")).id).toBe("delivery-slip");
    ok(await raw("designer__undo_rename", { operationId: done.operation.operationId }));
  });
  it("汎用定義: 名前と、式 (@const.<名前>)・道 (generic-definitions/…) の参照が付け替わる。名前と同じだけの値は替えずに知らせる。取り消せる", async () => {
    const pre = ok(await raw("designer__rename_entity", { entityType: "genericDefinition", oldId: "constants/OrderConstants", newId: "SalesConstants" }));
    // 写しの試し (2.) で写した処理フローも同じ参照を持つ。どちらも 2 か所 (式と道)
    expect(pre.refUpdates.find((r: { filePath: string }) => r.filePath === "process-flows/cart-add.json")?.count, JSON.stringify(pre.refUpdates)).toBe(2);
    expect(pre.unconfirmedRefs?.[0]?.filePath).toBe("process-flows/cart-add.json");
    const done = ok(await raw("designer__rename_entity", { entityType: "genericDefinition", definitionKind: "constants", oldId: "OrderConstants", newId: "SalesConstants", apply: true }));
    expect(done.applied).toBe(true);
    const flow = await readJson("process-flows/cart-add.json");
    expect(flow.meta.description).toContain("@const.SalesConstants.TAX_RATE");
    expect(flow.meta.description).toContain("generic-definitions/constants/SalesConstants");
    expect(flow.meta.description).toContain("@const.OrderConstantsX"); // 別の名前は替えない
    expect(flow.actions[0].description).toBe("OrderConstants"); // 名前とそのまま同じ値は替えない (unconfirmedRefs)
    expect((await readJson("generic-definitions/constants/SalesConstants.json")).name).toBe("SalesConstants");
    ok(await raw("designer__undo_rename", { operationId: done.operation.operationId }));
    expect((await readJson("process-flows/cart-add.json")).meta.description).toContain("@const.OrderConstants.TAX_RATE");
    expect(await exists(path.join(DATA, "generic-definitions/constants/SalesConstants.json"))).toBe(false);
  });
  it("DB の関数 (db-function) は変えない (理由と、代わりの手順を返す)", async () => {
    const r = await raw("designer__rename_entity", { entityType: "genericDefinition", oldId: "db-function/any", newId: "other" });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("SQL");
  });
});

describe("4. 編集セッションの書く道具は一覧から外し、呼ばれたら代わりを案内する", () => {
  it("一覧には読む 2 つだけ。外した名前で呼ぶと、理由と代わりの道具 (patch_design) を返す", async () => {
    const { tools } = await client.listTools();
    expect(tools.filter((t) => t.name.startsWith("editSession__")).map((t) => t.name).sort()).toEqual(["editSession__fetch_payload", "editSession__list"]);
    for (const name of Object.keys(REMOVED_TOOLS)) {
      const r = await raw(name, { resourceType: "table", resourceId: "cart" });
      expect(r.isError).toBe(true);
      // 次の 1 手 (道具の名前と、渡された設計を埋めた引数) が、断りの文だけで分かる
      expect(text(r)).toContain('designer__get_design_part {"kind":"table","id":"cart"');
      expect(text(r)).toContain('designer__patch_design {"kind":"table","id":"cart"');
      expect(text(r)).toContain("baseVersion");
      expect(text(r)).toContain("UNKNOWN_TOOL");
    }
    // 画面項目・汎用定義は、一部だけ直す道具の種類に読み替える
    expect(text(await raw("editSession__update", { resourceType: "screen-item", resourceId: "cart" }))).toContain('{"kind":"screen","id":"cart"');
    expect(text(await raw("editSession__create", { resourceType: "generic-definition", resourceId: "constants__OrderConstants" }))).toContain('{"kind":"genericDefinition","definitionKind":"constants","id":"OrderConstants"');
    expect((await raw("editSession__list", {})).isError).toBeFalsy();
  });
});

describe("5. 処理フローの束を、今の形で行って戻る", () => {
  it("pack → (消す) → unpack の予行 → apply で戻る。同じ id は既定で取り込まない・rename で別の id", async () => {
    const pack = await raw("designer__solution_pack", { processFlowIds: ["cart-add"], publisherPrefix: "gap", version: "1.0.0", fileName: "gap-flows" });
    expect(pack.isError, text(pack)).toBeFalsy();
    expect(await exists(path.join(WS, ".harmony-exports", "gap-flows.zip"))).toBe(true);
    const before = await readJson("process-flows/cart-add.json");
    // 同じ id があるとき: 既定は取り込まない
    const skip = await raw("designer__solution_unpack", { inputPath: "gap-flows.zip", apply: true });
    expect(text(skip)).toContain("SKIP (exists)");
    // rename: 頭を付けた別の id・uuid は新しく
    const pre = await raw("designer__solution_unpack", { inputPath: "gap-flows.zip", conflictResolution: "rename", publisherPrefix: "imp" });
    expect(text(pre)).toContain("予行です");
    expect(await exists(path.join(DATA, "process-flows/imp-cart-add.json"))).toBe(false);
    const done = await raw("designer__solution_unpack", { inputPath: "gap-flows.zip", conflictResolution: "rename", publisherPrefix: "imp", apply: true });
    expect(done.isError, text(done)).toBeFalsy();
    expect(text(done)).toContain("OK: imp-cart-add");
    const imported = await readJson("process-flows/imp-cart-add.json");
    expect(imported.meta.id).toBe("imp-cart-add");
    expect(imported.meta.uuid).not.toBe(before.meta.uuid);
    expect(imported.actions).toEqual(before.actions);
    const project = JSON.parse(await fs.readFile(path.join(WS, "harmony.json"), "utf-8"));
    expect(project.entities.processFlows.some((e: { id: string }) => e.id === "imp-cart-add")).toBe(true);
    // フォルダを含む道で書こうとすると断る
    const bad = await raw("designer__solution_pack", { processFlowIds: ["cart-add"], publisherPrefix: "gap", version: "1", outputPath: "harmony/x.zip" });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toContain(".harmony-exports");
  });
});

describe("6. 細かい直しの道具", () => {
  it("レビューの指摘を解決済みにする・未解決に戻す (返事を添えられる)", async () => {
    const added = ok(await raw("designer__add_review_findings", { findings: [{ kind: "table", id: "cart", message: "説明が足りない (試し)" }] }));
    const id = added.threadIds[0];
    const done = ok(await raw("designer__resolve_review_comments", { threadIds: id, reply: "説明を足しました" }));
    expect(done.changed).toEqual([id]);
    const listed = ok(await raw("designer__list_review_comments", { status: "resolved" }));
    const th = listed.threads.find((t: { id: string }) => t.id === id);
    expect(th.messages.at(-1).text).toBe("説明を足しました");
    ok(await raw("designer__resolve_review_comments", { threadIds: [id], resolved: false }));
    expect(ok(await raw("designer__list_review_comments", {})).threads.some((t: { id: string }) => t.id === id)).toBe(true);
    expect((await raw("designer__resolve_review_comments", { threadIds: ["no-such"] })).isError).toBe(true);
  });
  it("画面フローの遷移を直す (id はそのまま。無い画面は断る)", async () => {
    const project = JSON.parse(await fs.readFile(path.join(WS, "harmony.json"), "utf-8"));
    const edge = project.entities.screenTransitions[0];
    const r = await raw("designer__update_edge", { edgeId: edge.id, label: "直したラベル", trigger: "submit" });
    expect(r.isError, text(r)).toBeFalsy();
    const after = JSON.parse(await fs.readFile(path.join(WS, "harmony.json"), "utf-8")).entities.screenTransitions.find((e: { id: string }) => e.id === edge.id);
    expect(after).toMatchObject({ label: "直したラベル", trigger: "submit", sourceScreenId: edge.sourceScreenId, targetScreenId: edge.targetScreenId });
    expect((await raw("designer__update_edge", { edgeId: edge.id, target: "no-such-screen" })).isError).toBe(true);
  });
  it("アクションを並べ替える (patch_design と同じ: 予行 → baseVersion つきで保存)", async () => {
    const flowId = "cart-add";
    let flow = await readJson(`process-flows/${flowId}.json`);
    if (flow.actions.length < 2) {
      const r = await raw("designer__add_action", { processFlowId: flowId, name: "2 つ目", trigger: "click" });
      expect(r.isError, text(r)).toBeFalsy();
      flow = await readJson(`process-flows/${flowId}.json`);
    }
    const [first, second] = flow.actions.map((x: { id: string }) => x.id);
    const pre = ok(await raw("designer__move_action", { processFlowId: flowId, actionId: second, before: first }));
    expect(pre.applied).toBe(false);
    const done = ok(await raw("designer__move_action", { ...pre.applyWith, processFlowId: flowId, actionId: second, before: first, ops: undefined, kind: undefined }));
    expect(done.applied, JSON.stringify(done)).toBe(true);
    expect((await readJson(`process-flows/${flowId}.json`)).actions.slice(0, 2).map((x: { id: string }) => x.id)).toEqual([second, first]);
    // 版が無い保存は断る (ほかの書く道具と同じ)
    expect((await raw("designer__move_action", { processFlowId: flowId, actionId: first, toIndex: 0, apply: true })).isError).toBe(true);
  });
  it("ER 図の配置: 読む (_version) → 置き換え (baseVersion) → 1 か所だけ直す (patch_design kind: erLayout)", async () => {
    const created = ok(await raw("designer__save_er_layout", { create: true, layout: { positions: { cart: { x: 1, y: 2 } } } }));
    expect(created.created).toBe(true);
    const cur = ok(await raw("designer__get_er_layout"));
    expect(cur._version).toMatch(/^[0-9a-f]{16}$/);
    // 版が違えば断る
    expect((await raw("designer__save_er_layout", { baseVersion: "0000000000000000", layout: { positions: {} } })).isError).toBe(true);
    const saved = ok(await raw("designer__save_er_layout", { baseVersion: cur._version, layout: { positions: { cart: { x: 5, y: 6 } }, logicalRelations: [] } }));
    expect(saved.replaced).toBe(true);
    const done = ok(await raw("designer__patch_design", { kind: "erLayout", ops: [{ op: "insert", path: "/positions/order", value: { x: 100, y: 200 } }], baseVersion: saved.version, apply: true }));
    expect(done.applied).toBe(true);
    expect((await readJson("er-layout.json")).positions).toEqual({ cart: { x: 5, y: 6 }, order: { x: 100, y: 200 } });
    // スキーマ違反は、増えた違反として返る (予行)
    const badPre = ok(await raw("designer__patch_design", { kind: "erLayout", ops: [{ op: "replace", path: "/positions/cart", value: { x: "右" } }] }));
    expect(badPre.addedSchemaErrors.length).toBeGreaterThan(0);
  });
});

describe("7. 設計書の Word・Excel・HTML の書き出し", () => {
  it("作業先の .harmony-exports/ だけに書く。開ける docx / xlsx になる。フォルダを含む名前は断る", async () => {
    for (const format of ["docx", "xlsx", "html"] as const) {
      const r = await raw("designer__export_design_document", { format, fileName: `gap-doc` });
      expect(r.isError, text(r)).toBeFalsy();
      const fields = JSON.parse(r.content[1].text.split("\n")[0].startsWith("{") ? r.content[1].text : "{}");
      expect(fields.path).toBe(`.harmony-exports/gap-doc.${format}`);
      const bytes = await fs.readFile(path.join(WS, ".harmony-exports", `gap-doc.${format}`));
      if (format === "html") expect(bytes.toString("utf-8")).toContain("<html");
      else {
        const files = await readZip(new Uint8Array(bytes), async (d: Uint8Array) => new Uint8Array(inflateRawSync(d)));
        expect([...files.keys()].some((n) => n.startsWith(format === "docx" ? "word/" : "xl/"))).toBe(true);
      }
    }
    expect(await fs.readFile(path.join(WS, ".harmony-exports", ".gitignore"), "utf-8")).toBe("*\n");
    // 小さいファイルは、返りでも中身を受け取れる (ファイルを読める所に居ない AI のため)。上限を超えたら場所だけ
    let inlined = 0;
    for (const format of ["docx", "xlsx", "html"] as const) {
      const inl = await raw("designer__export_design_document", { format, fileName: "gap-inline", includeContent: true }) as unknown as { content: Array<{ type: string; text?: string; resource?: { blob: string; mimeType: string } }> };
      const onDisk = await fs.readFile(path.join(WS, ".harmony-exports", `gap-inline.${format}`));
      const res = inl.content.find((c) => c.type === "resource");
      if (onDisk.byteLength <= INLINE_EXPORT_MAX_BYTES) {
        expect(res, format).toBeTruthy();
        expect(Buffer.from(res!.resource!.blob, "base64").equals(onDisk)).toBe(true);
        inlined++;
      } else {
        expect(res, format).toBeUndefined();
        expect(inl.content[0].text).toContain("中身は返りに入れていません");
      }
    }
    expect(inlined, "サンプルの書き出しのうち、少なくとも 1 つは中身を返りで受け取れる大きさ").toBeGreaterThan(0);
    // 既定 (includeContent なし) は場所だけ
    expect((await raw("designer__export_design_document", { format: "xlsx", fileName: "gap-inline" })).content.some((c) => c.type === "resource")).toBe(false);
    for (const fileName of ["../evil", "sub/doc", "/tmp/doc"]) {
      const r = await raw("designer__export_design_document", { format: "docx", fileName });
      expect(r.isError, fileName).toBe(true);
      expect(text(r)).toContain(".harmony-exports");
    }
  });
});

describe("8. 共通の形 (作業先の表示・作業先の取り違えの確かめ)", () => {
  it("新しい書く道具は expectWorkspace を持ち、違う作業先なら書かずに断る", async () => {
    const { tools } = await client.listTools();
    for (const n of ["designer__copy_design", "designer__save_er_layout", "designer__update_edge", "designer__move_action", "designer__resolve_review_comments", "designer__export_design_document"]) {
      const t = tools.find((x) => x.name === n);
      expect(t, n).toBeTruthy();
      expect((t!.inputSchema as { properties: Record<string, unknown> }).properties.expectWorkspace, n).toBeTruthy();
    }
    const r = await raw("designer__copy_design", { kind: "table", id: "cart", newId: "gap-mismatch", apply: true, expectWorkspace: path.join(os.tmpdir(), "not-this-workspace") });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("WORKSPACE_MISMATCH");
    expect(await exists(path.join(DATA, "tables/gap-mismatch.json"))).toBe(false);
  });
});

describe("独自部品を写す: 前の形 (1 つのファイル)・新しい形 (1 件 1 ファイル) の両方で動き、両方あるときは断る (#1801)", () => {
  it("前の形 → 新しい形へ移して写す → 両方ある間は予行でも断る", async () => {
    // 前の形 (retail の layout-components.json) で写せることは「2.」で確かめた。ここでは新しい形へ移す
    const moved = ok(await raw("designer__migrate_layout_components", { to: "split", apply: true }));
    expect(moved).toBeTruthy();
    expect(await exists(path.join(DATA, "layout-components.json"))).toBe(false);
    const done = ok(await raw("designer__copy_design", { kind: "layoutComponent", id: "master-search-panel", newId: "gap-split-copy", apply: true }));
    expect(done.applied).toBe(true);
    const dir = path.join(DATA, "layout-components");
    const names = await fs.readdir(dir);
    expect(names.some((n) => n.startsWith("gap-split-copy"))).toBe(true);
    // 両方の形を置く: 写すのは断る (予行でも)
    await fs.writeFile(path.join(DATA, "layout-components.json"), JSON.stringify({ version: 1, components: [] }, null, 2));
    const both = await raw("designer__copy_design", { kind: "layoutComponent", id: "master-search-panel", newId: "gap-both-copy" });
    expect(both.isError).toBe(true);
    expect(text(both)).toContain("designer__migrate_layout_components");
    await fs.rm(path.join(DATA, "layout-components.json"));
  });
});

describe("人が画面で編集中に、AI が designer__patch_design で書いても、人の編集中の内容は失われない", () => {
  it("AI の返りに編集中の知らせ。人の作業コピーはそのまま。人の保存は確認になり、保存しない (キャンセル) なら作業コピーが残り、上書き (force) なら人の内容で書ける", async () => {
    const HUMAN = `mcp-tool-gaps-human-${process.pid}`;
    wsConnect(HUMAN);
    setActivePath(HUMAN, WS);
    const { wsBridge } = await import("./wsBridge.js");
    const es = wsBridge.editSessionCreate(HUMAN, "table", "cart", "人") as { editSession: { id: string } };
    const id = es.editSession.id;
    try {
      await wsBridge.editSessionRebase(HUMAN, id); // 編集を始めたときの版を覚え終わるのを待つ
      const human = await readJson("tables/cart.json");
      wsBridge.editSessionUpdate(HUMAN, id, { ...human, description: "人が編集中の説明 (まだ保存していない)" });
      // AI が一部だけ直す
      const { version } = ok(await raw("designer__get_design_part", { kind: "table", id: "cart", path: "/comment" }));
      const r = ok(await raw("designer__patch_design", { kind: "table", id: "cart", apply: true, baseVersion: version, ops: [{ op: "replace", path: "/columns/[id=col-id]/name", value: "ID (AI が直した)" }] }));
      expect(r.applied).toBe(true);
      expect(r.editing).toBe("編集中の人がいます (保存のときに確認が出ます)");
      // 人の作業コピーは、AI の書き込みで消えない
      const draft = await wsBridge.editSessionFetchPayload(HUMAN, id) as { payload: { description?: string } };
      expect(draft.payload.description).toBe("人が編集中の説明 (まだ保存していない)");
      // 人の保存は確認になる (AI の書き込みを黙って消さない・人の内容も黙って捨てない)
      const check = await wsBridge.editSessionSave(HUMAN, id, { stage: "checkOnly" });
      expect(check).toMatchObject({ ok: false, conflict: { other: { kind: "external" } } });
      // キャンセル (保存しない): 原本は AI の変更のまま、人の作業コピーも残る
      expect((await readJson("tables/cart.json")).columns.find((c: { id: string }) => c.id === "col-id").name).toBe("ID (AI が直した)");
      expect(((await wsBridge.editSessionFetchPayload(HUMAN, id)) as { payload: { description?: string } }).payload.description).toBe("人が編集中の説明 (まだ保存していない)");
      // 上書きを選ぶと、人の内容で書ける
      expect(await wsBridge.editSessionSave(HUMAN, id, { force: true })).toMatchObject({ ok: true });
      expect((await readJson("tables/cart.json")).description).toBe("人が編集中の説明 (まだ保存していない)");
    } finally {
      await wsBridge.editSessionDiscard(HUMAN, id).catch(() => undefined);
      wsDisconnect(HUMAN);
    }
  });
});

describe("道具の手引き (designer__get_tool_guide) も、外した道具の代わりを案内する", () => {
  it("editSession__save の詳細を求めると、外した理由と次の 1 手", async () => {
    const r = await raw("designer__get_tool_guide", { name: "editSession__save" });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("designer__patch_design");
  });
});

describe("人が ER 図を編集中に、AI が配置を書いても、どちらも黙って消えない", () => {
  for (const via of ["save_er_layout", "patch_design"] as const) {
    it(`AI が ${via} で書く → 人の保存は上書き確認。キャンセルなら AI の配置と人の作業コピーの両方が残り、上書きなら人の配置で書ける`, async () => {
      const HUMAN = `mcp-tool-gaps-er-${via}-${process.pid}`;
      wsConnect(HUMAN);
      setActivePath(HUMAN, WS);
      const { wsBridge } = await import("./wsBridge.js");
      // 元の配置
      const base = ok(await raw("designer__get_er_layout"));
      ok(await raw("designer__save_er_layout", { ...(base._version ? { baseVersion: base._version } : { create: true }), layout: { positions: { cart: { x: 1, y: 1 } }, logicalRelations: [] } }));
      const es = wsBridge.editSessionCreate(HUMAN, "er-layout", "singleton", "人") as { editSession: { id: string } };
      const id = es.editSession.id;
      try {
        await wsBridge.editSessionRebase(HUMAN, id); // 編集を始めたときの版を覚え終わるのを待つ
        const humanLayout = { positions: { cart: { x: 500, y: 500 } }, logicalRelations: [], updatedAt: "2026-12-25T00:00:00.000Z" };
        wsBridge.editSessionUpdate(HUMAN, id, humanLayout);
        // AI が配置を書く
        const cur = ok(await raw("designer__get_er_layout"));
        const r = via === "save_er_layout"
          ? ok(await raw("designer__save_er_layout", { baseVersion: cur._version, layout: { positions: { cart: { x: 1, y: 1 }, order: { x: 300, y: 0 } }, logicalRelations: [] } }))
          : ok(await raw("designer__patch_design", { kind: "erLayout", baseVersion: cur._version, apply: true, ops: [{ op: "insert", path: "/positions/order", value: { x: 300, y: 0 } }] }));
        expect(r.editing).toBe("編集中の人がいます (保存のときに確認が出ます)");
        // 人の保存の確かめは、外の書き込みとして確認になる
        expect(await wsBridge.editSessionSave(HUMAN, id, { stage: "checkOnly" })).toMatchObject({ ok: false, conflict: { other: { kind: "external" } } });
        // キャンセル: AI の配置は原本に、人の配置は作業コピーに残る
        expect((await readJson("er-layout.json")).positions.order).toEqual({ x: 300, y: 0 });
        expect(((await wsBridge.editSessionFetchPayload(HUMAN, id)) as { payload: { positions: Record<string, unknown> } }).payload.positions.cart).toEqual({ x: 500, y: 500 });
        // 上書きを選ぶ: 画面は、原本を書いてから保存の記録 (commit) をする (ER 図の画面と同じ順)
        const { writeErLayout } = await import("./projectStorage.js");
        await writeErLayout(humanLayout, WS);
        expect(await wsBridge.editSessionSave(HUMAN, id, { stage: "commit" })).toMatchObject({ ok: true });
        expect((await readJson("er-layout.json")).positions).toEqual({ cart: { x: 500, y: 500 } });
      } finally {
        await wsBridge.editSessionDiscard(HUMAN, id).catch(() => undefined);
        wsDisconnect(HUMAN);
      }
    });
  }
});
