/** 予行の返りの頭に「何も書いていません」と書き方が出ること (予行のまま直したつもりにならない) */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "./mcpServer.js";
import { connect as wsConnect, disconnect as wsDisconnect, setActivePath } from "./workspaceState.js";
import { DRY_RUN_KEY, DRY_RUN_NOTICE, withDryRunNotice } from "./mcpDryRunNotice.js";

const ROOT = path.join(os.tmpdir(), `dry-run-notice-${process.pid}-${Date.now()}`);
const SESSION = `dry-${process.pid}`;
let client: Client;
const call = async (name: string, args: Record<string, unknown> = {}) => ((await client.callTool({ name: `designer__${name}`, arguments: args })).content as Array<{ text: string }>)[0].text;

beforeAll(async () => {
  await fs.cp(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../examples/retail"), ROOT, { recursive: true });
  wsConnect(SESSION);
  await setActivePath(SESSION, ROOT);
  const server = createMcpServer(SESSION);
  client = new Client({ name: SESSION, version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
}, 60_000);
afterAll(async () => { await client.close(); wsDisconnect(SESSION); await fs.rm(ROOT, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

describe("予行の返りの知らせ", () => {
  it("apply のある道具を、付けずに呼ぶと、JSON の先頭の欄に出る。apply: true では出ない", async () => {
    const dry = JSON.parse(await call("repair_registry")) as Record<string, unknown>;
    expect(Object.keys(dry)[0]).toBe(DRY_RUN_KEY);
    expect(dry[DRY_RUN_KEY]).toBe(DRY_RUN_NOTICE);
    expect(JSON.parse(await call("repair_registry", { apply: true }))).not.toHaveProperty(DRY_RUN_KEY);
    expect(JSON.parse(await call("migrate_storage", { to: "split" }))).toHaveProperty(DRY_RUN_KEY);
  }, 60_000);

  it("予行の無い道具・読むだけの道具には出ない", async () => {
    expect(await call("list_tables")).not.toContain("予行です");
    expect(await call("check_design")).not.toContain(DRY_RUN_KEY);
  }, 60_000);

  it("もう先頭で「何も…ません」と理由を言っている返りは、そのまま (無いものを消そうとしたとき)", async () => {
    expect(await call("remove_table", { tableId: "no-such-table" })).toMatch(/^何も消していません。/);
  });

  it("文の返りは先頭の行に足す。断り・配列の返りは変えない", () => {
    const text = (t: string, isError = false) => ({ content: [{ type: "text", text: t }], isError });
    expect(withDryRunNotice(text("3 件を直します"), true).content[0].text).toBe(`${DRY_RUN_NOTICE}\n3 件を直します`);
    expect(withDryRunNotice(text("3 件を直しました"), false).content[0].text).toBe("3 件を直しました");
    expect(withDryRunNotice(text("エラー: …", true), true).content[0].text).toBe("エラー: …");
    expect(withDryRunNotice(text("[1,2]"), true).content[0].text).toBe("[1,2]");
  });
});
