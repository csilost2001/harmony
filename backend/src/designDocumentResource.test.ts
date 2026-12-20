/**
 * MCP の Resource: 設計書の章 (harmony://project/document/…。#1557 の 50)。examples/retail を、実際の MCP プロトコルで読む (読み取りだけ)。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "./mcpServer.js";
import { listResourceTemplates, listResources, readResource } from "./mcpKnowledge.js";
import { connect as wsConnect, disconnect as wsDisconnect, setActivePath } from "./workspaceState.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const RETAIL = path.join(REPO, "examples/retail");
const SESSION = `mcp-docres-${process.pid}`;
const U = "harmony://project/document";

async function open(session: string) {
  const server = createMcpServer(session);
  const client = new Client({ name: "t", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, close: async () => { await client.close(); await server.close(); } };
}
const text = (r: { contents: ReadonlyArray<object> }): string => String((r.contents[0] as { text?: unknown }).text);

let client: Client; let close: () => Promise<void>;
beforeAll(async () => { wsConnect(SESSION); setActivePath(SESSION, RETAIL); ({ client, close } = await open(SESSION)); });
afterAll(async () => { await close(); wsDisconnect(SESSION); });

describe("設計書の章の Resource", () => {
  it("資料の一覧とテンプレートに載っている", () => {
    expect(listResources(null).map((r) => r.uri)).toContain(`${U}/sections`);
    expect(listResourceTemplates().map((t) => t.uriTemplate)).toContain(`${U}/{n}`);
  });

  it("sections: 章の一覧 (番号・見出し・大きさ・節・読む URI)。retail の設計書の目次と同じ", async () => {
    const r = await client.readResource({ uri: `${U}/sections` });
    expect(r.contents[0].mimeType).toBe("application/json");
    const body = JSON.parse(text(r)) as { chapters: Array<{ n: number; id: string; title: string; chars: number; uri: string; sections?: Array<{ m: number; chars: number; uri: string }> }> };
    expect(body.chapters.length).toBeGreaterThan(3);
    expect(body.chapters.map((c) => c.n)).toEqual(body.chapters.map((_, i) => i + 1));
    expect(body.chapters[0].id).toBe("cover");
    expect(body.chapters.find((c) => c.id === "screen-design")?.sections?.length).toBeGreaterThan(0);
    for (const c of body.chapters) { expect(c.chars).toBeGreaterThan(0); expect(c.uri).toBe(`${U}/${c.n}`); }
  });

  it("第 n 章: その章だけ (節をまとめて)。第 n.m 節: その節だけ", async () => {
    const list = JSON.parse(text(await client.readResource({ uri: `${U}/sections` }))) as { chapters: Array<{ n: number; id: string; title: string; chars: number; sections?: Array<{ m: number; title: string; chars: number }> }> };
    const cover = await client.readResource({ uri: `${U}/1` });
    expect(cover.contents[0].mimeType).toBe("text/plain");
    expect(text(cover)).toContain("リテール総合"); // 表紙は、プロジェクト名と文書の情報
    expect(text(cover)).not.toContain("<");
    const design = list.chapters.find((c) => c.id === "screen-design")!;
    const whole = text(await client.readResource({ uri: `${U}/${design.n}` }));
    const first = design.sections![0];
    const one = text(await client.readResource({ uri: `${U}/${design.n}.${first.m}` }));
    expect(one).toContain(first.title);
    expect(whole).toContain(one); // 章の中に、節がそのまま入っている
    expect(one.length).toBeLessThan(whole.length);
    expect(whole.length).toBeGreaterThanOrEqual(design.chars - 10 * (design.sections!.length + 1)); // 大きさの目安と本文が合う
    // 他の章の中身は混ざらない
    expect(whole).not.toContain(text(cover));
  });

  it("ワークスペースが選ばれていないとき・無い番号・形の違う URI は、分かる日本語で断る", async () => {
    await expect(readResource(`${U}/sections`, null)).rejects.toThrow(/workspace_open/);
    await expect(readResource(`${U}/1`, null)).rejects.toThrow(/ワークスペースが選ばれていません/);
    await expect(client.readResource({ uri: `${U}/9999` })).rejects.toThrow(/章 9999 がありません.*sections/);
    await expect(client.readResource({ uri: `${U}/2.9999` })).rejects.toThrow(/節 9999 がありません/);
    await expect(client.readResource({ uri: `${U}/abc` })).rejects.toThrow(/見つかりません/);
    await expect(client.readResource({ uri: U })).rejects.toThrow();
  });

  it("上限 (HARMONY_MCP_MAX_RESPONSE_CHARS) を超える章は、節ごとに読む案内つきで返す。節も超えるなら、切ったと書いて切る", async () => {
    const list = JSON.parse(text(await client.readResource({ uri: `${U}/sections` }))) as { chapters: Array<{ n: number; id: string; chars: number; sections?: Array<{ m: number; chars: number }> }> };
    const design = list.chapters.find((c) => c.id === "screen-design")!;
    const limit = Math.floor(design.chars / 2);
    expect(design.sections!.every((s) => s.chars <= limit)).toBe(true); // 節は上限に収まる (章だけが超える)
    const r = await readResource(`${U}/${design.n}`, RETAIL, null, limit);
    const body = text(r);
    expect(body.length).toBeLessThanOrEqual(limit + 200);
    expect(body).toContain("節に分けて読んでください");
    expect(body).toContain(`harmony://project/document/${design.n}.1 `);
    // 案内だけで上限を超える小さな上限でも、応答は上限の中に収まる (載せる節を減らし、残りは一覧へ誘う)
    for (const small of [600, 300, 200]) {
      const t = text(await readResource(`${U}/${design.n}`, RETAIL, null, small));
      expect(t.length, `上限 ${small}`).toBeLessThanOrEqual(small);
      expect(t).toContain("節に分けて読んでください");
    }
    const mid = text(await readResource(`${U}/${design.n}`, RETAIL, null, 300));
    expect(mid).toContain("harmony://project/document/sections の一覧から");
    // 案内の URI で、節は上限の中で読める
    const sec = await readResource(`${U}/${design.n}.1`, RETAIL, null, limit);
    expect(text(sec)).not.toContain("切りました");
    // 節も超える小さな上限: 切って、切ったと書く
    const tiny = await readResource(`${U}/${design.n}.1`, RETAIL, null, 50);
    expect(text(tiny)).toContain("50 文字で切りました");
    // 節の無い章も、上限で切って、切ったと書く
    const cover = await readResource(`${U}/1`, RETAIL, null, 20);
    expect(text(cover)).toContain("切りました");
    // 上限 0 は無効 (切らない)
    expect(text(await readResource(`${U}/${design.n}`, RETAIL, null, 0)).length).toBeGreaterThan(limit);
  });

  it("tool と同じ権限で守る: HARMONY_MCP_DENY に designer__get_design_document を入れると、Resource でも読めない", async () => {
    const prev = process.env.HARMONY_MCP_DENY;
    process.env.HARMONY_MCP_DENY = "get_design_document";
    const o = await open(SESSION);
    try {
      await expect(o.client.readResource({ uri: `${U}/sections` })).rejects.toThrow(/HARMONY_MCP_DENY/);
    } finally {
      if (prev === undefined) delete process.env.HARMONY_MCP_DENY; else process.env.HARMONY_MCP_DENY = prev;
      await o.close();
    }
  });
});
