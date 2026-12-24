// 同梱のサンプル (examples/retail) で、2 人が同じ元から別々の直しをしたときに、git の取り込みでぶつかるファイルを数える
//
// 直しは Harmony の保存そのもの (MCP の道具と、画面が呼ぶ手続き) で行う。書いたファイルを写し、
// 案ごとに写しを分け直してから (layouts.mjs)、使い捨ての git で 3 方向の取り込みをする (gitmerge.mjs)。
// Harmony の保存の形も、同梱のサンプルも変えない (作業は OS の一時フォルダの写しで行う)。
//
//   npx tsx docs/reports/design-file-layout-2026-12/scenarios.mts [--json <出力>] [--sample <examples の名前>] [--entity-lists]
//   --entity-lists: 写しを一覧を持たない形 (#1829) へ移してから数える (「いま」の列が新しい形の数)

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { issueKey } from "@harmony/shared";
import { createMcpServer } from "../../../backend/src/mcpServer.js";
import { connect as wsConnect, setActivePath } from "../../../backend/src/workspaceState.js";
import { readProject, writeProject, readScreenFlowPositions, writeScreenFlowPositions } from "../../../backend/src/projectStorage.js";
import { composeFlowProject, decomposeFlowProject } from "../../../frontend/src/store/flowStore";
import { repairRegistry } from "../../../backend/src/workspaceHealth.js";
import { suppressIssue } from "../../../backend/src/designCheckSettings.js";
import { LAYOUTS, applyLayout } from "./layouts.mjs";
import { MergeRepo, semanticClashes } from "./gitmerge.mjs";

type Obj = Record<string, unknown>;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../..");
const arg = (name: string) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const SAMPLE = arg("--sample") ?? "retail";
const WS = path.join(os.tmpdir(), `design-layout-${process.pid}-${Date.now()}`);
const AI = `design-layout-ai-${process.pid}`;
const WORK_DIRS = new Set([".harmony-backups", ".harmony-journal", ".harmony-progress", ".harmony-ops", ".edit-sessions", ".edit-sessions-history"]);

let client: Client;
async function mcp(name: string, args: Obj): Promise<Obj> {
  const r = await client.callTool({ name: `designer__${name}`, arguments: args }) as { isError?: boolean; content: Array<{ text: string }> };
  if (r.isError) throw new Error(`${name}: ${r.content.map((c) => c.text).join("\n").slice(0, 400)}`);
  for (const c of r.content) {
    let j: unknown;
    try { j = JSON.parse(c.text); } catch { continue; }
    // 予行で返った (書いていない) ときは、場面が空振りしないように止める
    if (j && typeof j === "object" && (j as Obj).dryRun === true) throw new Error(`${name}: 予行で返った (書いていない)`);
    if (j && typeof j === "object") return j as Obj;
  }
  return {};
}

/** ワークスペースの設計のファイルの写し (作業用のフォルダは除く) */
async function snapshot(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const walk = async (dir: string): Promise<void> => {
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      if (WORK_DIRS.has(e.name) || e.name === ".gitignore") continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) await walk(abs);
      else out.set(path.relative(WS, abs).split(path.sep).join("/"), await fs.readFile(abs, "utf-8"));
    }
  };
  await walk(WS);
  return out;
}
async function restore(files: Map<string, string>): Promise<void> {
  for (const e of await fs.readdir(WS)) await fs.rm(path.join(WS, e), { recursive: true, force: true });
  for (const [p, text] of files) {
    await fs.mkdir(path.dirname(path.join(WS, p)), { recursive: true });
    await fs.writeFile(path.join(WS, p), text);
  }
  // 一覧の要約の覚え (更新時刻・大きさ・inode) が、書き直したファイルで食い違わないように、少し待つ
  await new Promise((r) => setTimeout(r, 20));
}

// ── 直し (1 つずつ Harmony の保存で行う) ────────────────────────────────────

const ops = {
  addScreen: (id: string) => () => mcp("add_screen", { id, name: `画面 ${id}`, type: "list", path: `/${id}` }),
  editScreen: (screenId: string) => () => mcp("update_screen", { screenId, description: `説明を直した (${screenId})` }),
  addTable: (physicalName: string) => () => mcp("add_table", { physicalName, name: `表 ${physicalName}` }),
  editTable: (tableId: string) => async () => {
    const t = await mcp("get_table", { tableId });
    const { _version, _mcpSource, ...definition } = t as Obj & { _version: string };
    void _mcpSource;
    const cols = Array.isArray(definition.columns) ? definition.columns as Obj[] : [];
    definition.columns = [...cols, { id: `col-extra-${tableId}`, physicalName: "extra_note", name: "備考", dataType: "VARCHAR", length: 200, notNull: false }];
    return mcp("update_table", { tableId, definition, baseVersion: _version });
  },
  addFlow: (name: string) => () => mcp("add_process_flow", { name, flowType: "common" }),
  editFlow: (processFlowId: string) => () => mcp("update_flow_meta", { processFlowId, patch: { description: `説明を直した (${processFlowId})` }, apply: true }),
  editAction: (processFlowId: string, actionId: string) => () => mcp("update_action", { processFlowId, actionId, patch: { description: `処理の説明を直した (${actionId})` }, apply: true }),
  addEdge: (source: string, target: string) => () => mcp("add_edge", { source, target, label: `${source} から ${target}` }),
  /** 画面フローで箱を動かして保存する (画面の保存の道: 読む → 組み立て直す (更新日時は今) → 一覧と配置を書く) */
  moveScreen: (screenId: string, dx: number) => () => uiSave((fp) => {
    const node = (fp.screens as Array<{ id: string; position: { x: number } }>).find((n) => n.id === screenId)!;
    node.position.x += dx;
  }),
  addComponent: (id: string) => () => mcp("save_layout_component", { component: { id, label: `部品 ${id}`, category: "試し", params: [], nodes: [] }, create: true }),
  addConvention: (key: string) => () => mcp("update_convention_entries", { entries: [{ category: "msg", key, value: { template: `{name} の確かめ (${key})`, params: ["name"] } }], apply: true }),
  addMarker: (entityType: string, entityId: string) => () => mcp("add_marker", { entityType, entityId, kind: "todo", body: `確かめる (${entityId})` }),
  suppress: (message: string) => async () => {
    const input = { severity: "warning" as const, section: "試し", message };
    await suppressIssue(WS, { ...input, key: issueKey(input), reason: "測るための抑制" });
  },
  removeScreen: (screenId: string) => () => mcp("remove_screen", { screenId, apply: true, force: true }),
  /** 一覧の画面で行を並べ替えて保存したのと同じ (並びを変え、番号を 1..N に振り直し、harmony.json を書く) */
  reorderTables: () => async () => {
    const p = await readProject(WS) as { entities: { tables: Array<{ no: number }> } };
    const t = p.entities.tables;
    t.unshift(t.pop()!);
    t.forEach((row, i) => { row.no = i + 1; });
    await writeProject(p, WS);
  },
  recordGeneration: (file: string, flowId: string) => async () => {
    await fs.mkdir(path.join(WS, "generated"), { recursive: true });
    await fs.writeFile(path.join(WS, "generated", file), `// ${file}\n`);
    return mcp("record_generation", { outputs: [{ path: `generated/${file}`, sources: [{ kind: "processFlow", id: flowId }], generator: "試し" }] });
  },
  addReview: (kind: string, id: string) => () => mcp("add_review_findings", { findings: [{ kind, id, message: `確かめる (${id})`, severity: "warning" }] }),
  addFieldType: (kind: string) => () => mcp("add_field_type_extension", { namespace: "retail", kind, label: `型 ${kind}` }),
};

/** 画面の保存と同じ手順 (frontend/src/store/flowStore.ts の saveProject → persistFlowProject)。mutate で画面の上の変更をまねる */
async function uiSave(mutate?: (fp: Obj) => void): Promise<void> {
  const raw = await readProject(WS) as Obj;
  const pos = await readScreenFlowPositions(WS) as Obj;
  const fp = (composeFlowProject as (a: unknown, b: unknown) => Obj)(raw, pos);
  mutate?.(fp);
  fp.updatedAt = new Date().toISOString(); // saveProject が保存の前に今にする
  const { project, layout } = (decomposeFlowProject as (a: unknown, b: unknown, c: unknown) => { project: unknown; layout: unknown })(fp, pos, raw);
  await writeProject(project, WS);
  await writeScreenFlowPositions(layout, WS);
}

/** prepare: 2 人が分かれる前に、元で 1 回だけ行う操作 (場面ごとの元を作る) */
interface Scenario { name: string; a: () => Promise<unknown>; b: () => Promise<unknown>; prepare?: () => Promise<unknown> }
const SCENARIOS: Scenario[] = [
  { name: "画面を足す ‖ 別の画面を足す", a: ops.addScreen("member-list"), b: ops.addScreen("coupon-list") },
  { name: "テーブルを足す ‖ 別のテーブルを足す", a: ops.addTable("members"), b: ops.addTable("coupons") },
  { name: "処理フローを足す ‖ 別の処理フローを足す", a: ops.addFlow("会員登録"), b: ops.addFlow("クーポン発行") },
  { name: "画面 X を直す ‖ 画面 Y を直す", a: ops.editScreen("cart"), b: ops.editScreen("inventory-list") },
  { name: "テーブル X を直す ‖ テーブル Y を直す", a: ops.editTable("cart-item"), b: ops.editTable("product-master") },
  { name: "処理フロー X を直す ‖ 処理フロー Y を直す", a: ops.editFlow("cart-add"), b: ops.editFlow("order-confirm") },
  { name: "画面を足す ‖ テーブルを直す", a: ops.addScreen("member-list"), b: ops.editTable("cart-item") },
  { name: "同じ処理フローの処理 1 を直す ‖ 処理 2 を直す", a: ops.editAction("shipment-dispatch", "act-001"), b: ops.editAction("shipment-dispatch", "act-002") },
  { name: "画面を消す ‖ 別の画面を足す", a: ops.removeScreen("product-search"), b: ops.addScreen("coupon-list") },
  { name: "テーブルを並べ替える ‖ テーブルを足す", a: ops.reorderTables(), b: ops.addTable("coupons") },
  { name: "画面の遷移を足す ‖ 別の遷移を足す", a: ops.addEdge("dashboard", "cart"), b: ops.addEdge("inventory-list", "dashboard") },
  // 元は「画面フローを一度画面から保存したあと」(1 回目の保存で組み立て直しの変化が出るので、それを元に含める)
  { name: "画面 X の配置を動かす ‖ 画面 Y の配置を動かす", a: ops.moveScreen("cart", 40), b: ops.moveScreen("dashboard", -40), prepare: () => uiSave() },
  { name: "独自部品を足す ‖ 別の独自部品を足す", a: ops.addComponent("member-card"), b: ops.addComponent("coupon-card") },
  { name: "規約 (メッセージ) を足す ‖ 別のメッセージを足す", a: ops.addConvention("memberNotFound"), b: ops.addConvention("couponExpired") },
  { name: "処理フロー X にマーカー ‖ 処理フロー X を直す", a: ops.addMarker("processFlow", "cart-add"), b: ops.editFlow("cart-add") },
  { name: "処理フロー X にマーカー ‖ 処理フロー Y にマーカー", a: ops.addMarker("processFlow", "cart-add"), b: ops.addMarker("processFlow", "order-confirm") },
  { name: "点検の抑制を足す ‖ 別の抑制を足す", a: ops.suppress("測る指摘 1"), b: ops.suppress("測る指摘 2") },
  { name: "生成の記録を残す ‖ 別の生成物の記録を残す", a: ops.recordGeneration("CartAdd.java", "cart-add"), b: ops.recordGeneration("OrderConfirm.java", "order-confirm") },
  { name: "レビューの指摘を足す ‖ 別の設計に指摘を足す", a: ops.addReview("table", "cart-item"), b: ops.addReview("table", "product-master") },
  { name: "拡張 (入力の型) を足す ‖ 別の型を足す", a: ops.addFieldType("memberCode"), b: ops.addFieldType("couponCode") },
];

const changedFiles = (x: Map<string, string>, y: Map<string, string>) => [...new Set([...x.keys(), ...y.keys()])].filter((k) => x.get(k) !== y.get(k)).sort();

async function main(): Promise<void> {
  await fs.mkdir(WS, { recursive: true });
  const src = path.join(REPO, "examples", SAMPLE);
  await fs.copyFile(path.join(src, "harmony.json"), path.join(WS, "harmony.json"));
  const dataDir = JSON.parse(await fs.readFile(path.join(src, "harmony.json"), "utf-8")).dataDir ?? "harmony";
  await fs.cp(path.join(src, dataDir), path.join(WS, dataDir), { recursive: true });
  wsConnect(AI);
  setActivePath(AI, WS);
  // 一覧の要約をファイルにそろえ、最初の書き込みで 1 回だけ起きる直しを先に済ませる (比べの元。使う側のリポジトリでは 1 回コミットされる)
  await repairRegistry(WS, true);
  await writeProject(await readProject(WS), WS);
  const server = createMcpServer(AI);
  client = new Client({ name: AI, version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);

  // --format-first: 先に、いまのファイルを共通の書き方にそろえる (npm run format:design と同じ道具)。そろえる前と後で数える
  if (process.argv.includes("--format-first")) await mcp("format_design_files", { apply: true });
  // --entity-lists: 先に、写しを一覧を持たない形 (#1829) へ移す (移す命令そのもの)。「いま」の列が新しい形の数になる
  if (process.argv.includes("--entity-lists")) await mcp("migrate_storage", { to: "split", only: ["entity-lists"], apply: true });
  const base = await snapshot();
  const repo = new MergeRepo();
  const results: Obj[] = [];
  const only = arg("--only");
  const dump = arg("--dump");
  for (const s of SCENARIOS.filter((x) => !only || x.name.includes(only))) {
    let sbase = base;
    if (s.prepare) { await restore(base); await s.prepare(); sbase = await snapshot(); }
    await restore(sbase);
    await new Promise((r) => setTimeout(r, 5));
    await s.a();
    const ours = await snapshot();
    await restore(sbase);
    await new Promise((r) => setTimeout(r, 5)); // 2 人の保存の時刻が違うように
    await s.b();
    const theirs = await snapshot();
    const row: Obj = { name: s.name, changedA: changedFiles(sbase, ours), changedB: changedFiles(sbase, theirs), layouts: {} };
    for (const layout of Object.keys(LAYOUTS)) {
      const [lb, lo, lt] = [sbase, ours, theirs].map((f) => applyLayout(layout, f));
      const cb = repo.commit(lb);
      const r = repo.merge(cb, repo.commit(lo, [cb]), repo.commit(lt, [cb]));
      const from = new Map([...lb, ...lo, ...lt].map(([p, v]) => [p, v.from]));
      const merged = r.tree ? repo.read(r.tree) : new Map();
      (row.layouts as Obj)[layout] = {
        conflicts: [...new Set(r.conflicts.map((p) => from.get(p) ?? p))].sort(),
        paths: r.conflicts,
        semantic: r.clean ? semanticClashes(merged) : [],
      };
    }
    results.push(row);
    // --dump <フォルダ>: 元と片方の直しのあとを、いまの形と勧める形で書き出す (見本の差分の前後を作るため)
    if (dump) {
      for (const [tag, layout] of [["now", "いま"], ["new", "勧める組 (B+C+D+E+F+G+K+L)"]] as const) {
        for (const [side, files] of [["before", sbase], ["after", ours]] as const) {
          const dir = path.join(dump, `${SCENARIOS.indexOf(s)}`, tag, side);
          for (const [p, v] of applyLayout(layout, files)) { await fs.mkdir(path.dirname(path.join(dir, p)), { recursive: true }); await fs.writeFile(path.join(dir, p), v.text); }
        }
      }
    }
    process.stderr.write(`済: ${s.name}\n`);
  }
  repo.dispose();
  await fs.rm(WS, { recursive: true, force: true });

  // 表: 案ごとに、ぶつかった場面の数・ぶつかったファイルの数 (のべ)・中身のぶつかり (番号が 2 つ など)
  const layouts = Object.keys(LAYOUTS);
  console.log(`# ${SAMPLE} で ${results.length} の場面${process.argv.includes("--format-first") ? " (先に書き方をそろえた)" : ""}${process.argv.includes("--entity-lists") ? " (一覧を持たない形へ移した写し)" : ""}\n`);
  console.log(`| 場面 | 変わったファイル (片方 / もう片方) | ${layouts.join(" | ")} |`);
  console.log(`|---|---|${layouts.map(() => "---").join("|")}|`);
  for (const r of results) {
    const L = r.layouts as Record<string, { conflicts: string[]; semantic: string[] }>;
    const cell = (x: { conflicts: string[]; semantic: string[] }) => x.conflicts.length ? x.conflicts.map((p) => p.replace(/^.*\//, "")).join("<br>") : (x.semantic.length ? `(中身) ${x.semantic.length}` : "—");
    console.log(`| ${r.name} | ${(r.changedA as string[]).length} / ${(r.changedB as string[]).length} | ${layouts.map((l) => cell(L[l])).join(" | ")} |`);
  }
  const sum = (l: string) => {
    const xs = results.map((r) => (r.layouts as Record<string, { conflicts: string[]; semantic: string[] }>)[l]);
    return { scenes: xs.filter((x) => x.conflicts.length).length, files: xs.reduce((n, x) => n + x.conflicts.length, 0), semantic: xs.reduce((n, x) => n + x.semantic.length, 0) };
  };
  console.log(`| **ぶつかった場面 / ファイル (のべ) / 中身** | | ${layouts.map((l) => { const s = sum(l); return `${s.scenes} / ${s.files} / ${s.semantic}`; }).join(" | ")} |`);
  const out = arg("--json");
  if (out) await fs.writeFile(out, JSON.stringify(results, null, 2));
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
