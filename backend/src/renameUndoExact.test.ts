/**
 * 改名して取り消すと、作業用の隠しフォルダ (.harmony-backups など) を除く全部のファイルが、改名の前と 1 文字も違わない (#1804)。
 * 参照の多い画面・テーブル・処理フロー・汎用定義で見る (サンプル retail の写し)。途中にほかの変更が入っていたら、取り消しを断る。
 * 実際の MCP の呼び出し (createMcpServer + InMemoryTransport) で流す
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

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const WS = path.join(os.tmpdir(), `rename-undo-exact-${process.pid}-${Date.now()}`);
const DATA = path.join(WS, "harmony");
const AI = `rename-undo-exact-${process.pid}`;

type R = { isError?: boolean; content: Array<{ type: string; text: string }> };
let client: Client;
let closeAll: () => Promise<void>;

const raw = async (name: string, args: Record<string, unknown> = {}): Promise<R> => {
  try { return await client.callTool({ name, arguments: args }) as R; } catch (e) { return { isError: true, content: [{ type: "text", text: (e as Error).message }] }; }
};
const text = (r: R) => r.content.map((x) => x.text).join("\n");
function ok(r: R): Record<string, unknown> {
  expect(r.isError, text(r)).toBeFalsy();
  return JSON.parse(r.content[0].text) as Record<string, unknown>;
}

/** 作業用の隠しフォルダ (点で始まるフォルダ) を除く、全部のファイルの中身 (道 → 文字列) */
async function snapshot(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const walk = async (dir: string): Promise<void> => {
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".")) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) await walk(abs);
      else if (e.isFile()) out.set(path.relative(WS, abs), await fs.readFile(abs, "utf-8"));
    }
  };
  await walk(WS);
  return out;
}

function diff(a: Map<string, string>, b: Map<string, string>): string[] {
  const out: string[] = [];
  for (const [k, v] of a) if (!b.has(k)) out.push(`消えた: ${k}`); else if (b.get(k) !== v) out.push(`変わった: ${k}`);
  for (const k of b.keys()) if (!a.has(k)) out.push(`増えた: ${k}`);
  return out;
}

beforeAll(async () => {
  await fs.mkdir(WS, { recursive: true });
  await fs.copyFile(path.join(REPO, "examples/retail/harmony.json"), path.join(WS, "harmony.json"));
  await fs.cp(path.join(REPO, "examples/retail/harmony"), DATA, { recursive: true });
  // 汎用定義の式の参照を置く (retail には無い)
  const flowFile = path.join(DATA, "process-flows/cart-add.json");
  const flow = JSON.parse(await fs.readFile(flowFile, "utf-8"));
  flow.meta.description = "税率は @const.OrderConstants.TAX_RATE (道: generic-definitions/constants/OrderConstants)";
  await fs.writeFile(flowFile, `${JSON.stringify(flow, null, 2)}\n`);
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

const CASES: Array<{ label: string; args: Record<string, unknown> }> = [
  // 業務フロー・帳票からも参照される画面・処理フロー・テーブル
  { label: "画面 cart-confirm", args: { entityType: "screen", oldId: "cart-confirm", newId: "cart-confirm-renamed" } },
  { label: "処理フロー cart-add", args: { entityType: "processFlow", oldId: "cart-add", newId: "cart-add-renamed" } },
  { label: "テーブル inventory-by-store", args: { entityType: "table", oldId: "inventory-by-store", newId: "inventory-by-store-renamed" } },
  { label: "汎用定義 constants/OrderConstants", args: { entityType: "genericDefinition", oldId: "constants/OrderConstants", newId: "SalesConstants" } },
];

describe("改名 → 取り消しで、隠しフォルダの外のファイルが 1 文字も違わない", () => {
  for (const c of CASES) {
    it(c.label, async () => {
      const before = await snapshot();
      const done = ok(await raw("designer__rename_entity", { ...c.args, apply: true }));
      expect(done.applied, JSON.stringify(done)).toBe(true);
      const renamed = await snapshot();
      expect(diff(before, renamed).length).toBeGreaterThan(0); // 改名で、ファイルは変わっている
      // 改名は、変える参照の無いファイルを書かない・作らない (運用の記録が空のまま増えない)
      expect(diff(before, renamed).filter((d) => d.startsWith("増えた:") && !d.includes("renamed") && !d.includes("SalesConstants"))).toEqual([]);
      const undo = ok(await raw("designer__undo_rename", { operationId: (done.operation as { operationId: string }).operationId }));
      expect(undo.undone).toBe(true);
      expect(diff(before, await snapshot())).toEqual([]);
    });
  }

  it("改名のあとに、付け替えた業務フローが編集されていたら、取り消しを断る (編集を消さない)", async () => {
    const done = ok(await raw("designer__rename_entity", { entityType: "screen", oldId: "cart-confirm", newId: "cart-confirm-r2", apply: true }));
    const bfDir = path.join(DATA, "business-flows");
    let edited: string | undefined;
    for (const n of await fs.readdir(bfDir)) {
      const t = await fs.readFile(path.join(bfDir, n), "utf-8");
      if (t.includes("cart-confirm-r2")) { edited = path.join(bfDir, n); break; }
    }
    expect(edited, "画面を参照する業務フローがサンプルにある").toBeTruthy();
    const doc = JSON.parse(await fs.readFile(edited!, "utf-8"));
    doc.description = "改名のあとに人が直した";
    await fs.writeFile(edited!, JSON.stringify(doc, null, 2));
    const r = await raw("designer__undo_rename", { operationId: (done.operation as { operationId: string }).operationId });
    expect(r.isError).toBe(true);
    expect(JSON.parse(await fs.readFile(edited!, "utf-8")).description).toBe("改名のあとに人が直した");
  });
});
