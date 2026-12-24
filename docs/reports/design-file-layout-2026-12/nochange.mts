// 「同じ中身でもう一度保存したとき、ファイルが変わるか」を、変えない保存の試験 (backend/src/noChangeSave.test.ts) に
// 入っていない書き込みで確かめる。同じ操作を同じ入力で 2 回行い、2 回目で変わったファイルと、変わった欄を出す。
// 作業は OS の一時フォルダの写し (examples/retail) で行い、同梱のサンプルは変えない。
//
//   npx tsx docs/reports/design-file-layout-2026-12/nochange.mts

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
import { repairRegistry } from "../../../backend/src/workspaceHealth.js";
import { suppressIssue } from "../../../backend/src/designCheckSettings.js";

type Obj = Record<string, unknown>;
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const WS = path.join(os.tmpdir(), `design-nochange-${process.pid}-${Date.now()}`);
const AI = `design-nochange-${process.pid}`;
const SKIP = new Set([".harmony-backups", ".harmony-journal", ".harmony-progress", ".harmony-ops", ".edit-sessions", ".edit-sessions-history"]);
let client: Client;
const mcp = async (name: string, args: Obj): Promise<Obj> => {
  const r = await client.callTool({ name: `designer__${name}`, arguments: args }) as { isError?: boolean; content: Array<{ text: string }> };
  if (r.isError) throw new Error(`${name}: ${r.content.map((c) => c.text).join("\n").slice(0, 300)}`);
  for (const c of r.content) { try { return JSON.parse(c.text) as Obj; } catch { /* 文 */ } }
  return {};
};
async function snap(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const walk = async (d: string) => { for (const e of await fs.readdir(d, { withFileTypes: true })) { if (SKIP.has(e.name)) continue; const a = path.join(d, e.name); if (e.isDirectory()) await walk(a); else out.set(path.relative(WS, a), await fs.readFile(a, "utf-8")); } };
  await walk(WS);
  return out;
}
/** 2 つの JSON の違う欄の道 (配列は添字) */
function diffPaths(a: unknown, b: unknown, at = "$", out: string[] = []): string[] {
  if (JSON.stringify(a) === JSON.stringify(b)) return out;
  if (a && b && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b)) {
    for (const k of new Set([...Object.keys(a as Obj), ...Object.keys(b as Obj)])) diffPaths((a as Obj)[k], (b as Obj)[k], `${at}.${k}`, out);
  } else out.push(at);
  return out;
}

const PROBES: Array<{ name: string; run: () => Promise<unknown> }> = [
  { name: "生成の記録を、同じ生成物・同じ元でもう一度残す (record_generation)", run: () => mcp("record_generation", { outputs: [{ path: "generated/CartController.java", sources: [{ kind: "processFlow", id: "cart-add" }], generator: "試し" }] }) },
  { name: "点検の抑制を、同じ指摘・同じ理由でもう一度残す (画面の「抑制」)", run: async () => { const i = { severity: "warning" as const, section: "試し", message: "同じ指摘" }; await suppressIssue(WS, { ...i, key: issueKey(i), reason: "同じ理由" }); } },
  { name: "画面フローの配置を、同じ座標で保存する (画面の配置の保存)", run: async () => writeScreenFlowPositions(structuredClone(await readScreenFlowPositions(WS)), WS) },
  { name: "規約の 1 件を、同じ値で直す (update_convention_entries)", run: () => mcp("update_convention_entries", { entries: [{ category: "msg", key: "probeSame", value: { template: "同じ", params: [] } }], apply: true }) },
  { name: "処理フローの説明を、同じ文で直す (update_flow_meta)", run: () => mcp("update_flow_meta", { processFlowId: "cart-add", patch: { description: "同じ説明" }, apply: true }) },
  { name: "一覧を、同じ中身で書く (一覧の保存)", run: async () => writeProject(await readProject(WS), WS) },
  { name: "一覧の修理を、直すものが無いときに流す (repair_registry)", run: () => repairRegistry(WS, true) },
];

async function main(): Promise<void> {
  await fs.mkdir(WS, { recursive: true });
  await fs.copyFile(path.join(REPO, "examples/retail/harmony.json"), path.join(WS, "harmony.json"));
  await fs.cp(path.join(REPO, "examples/retail/harmony"), path.join(WS, "harmony"), { recursive: true });
  await fs.mkdir(path.join(WS, "generated"), { recursive: true });
  await fs.writeFile(path.join(WS, "generated/CartController.java"), "class CartController {}\n");
  wsConnect(AI); setActivePath(AI, WS);
  await repairRegistry(WS, true);
  await writeProject(await readProject(WS), WS);
  const server = createMcpServer(AI);
  client = new Client({ name: AI, version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a); await client.connect(b);

  console.log("| 操作 (同じ入力で 2 回目) | 変わったファイル | 変わった欄 |");
  console.log("|---|---|---|");
  for (const p of PROBES) {
    await p.run();
    await new Promise((r) => setTimeout(r, 15));
    const before = await snap();
    await p.run();
    const after = await snap();
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter((k) => before.get(k) !== after.get(k)).sort();
    const fields = changed.map((f) => { try { return diffPaths(JSON.parse(before.get(f) ?? "null"), JSON.parse(after.get(f) ?? "null")).slice(0, 6).join(", "); } catch { return "(JSON でない)"; } });
    console.log(`| ${p.name} | ${changed.join("<br>") || "なし"} | ${fields.join("<br>") || "—"} |`);
  }
  await fs.rm(WS, { recursive: true, force: true });
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
