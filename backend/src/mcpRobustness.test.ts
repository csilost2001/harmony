/**
 * MCP の tool の頑丈さ (改善提案 50 件 第 3 弾、#1611)。
 *
 * - 契約: tool の名前・必須の引数・引数の型が、知らないうちに変わっていない (外の業務プロジェクトが MCP だけで使っている)
 * - 空のワークスペース: 全部の tool を最小の引数で呼んでも、落ちない (プログラムの誤りの文で失敗しない)
 * - 壊れた JSON: 設計のファイルが壊れていても、読み取りの tool が落ちない
 * - 日本語・絵文字・長い文字: 保存して読み直すと、同じ文字が返る
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "./mcpServer.js";
import { tools } from "./tools.js";
import { isReadOnlyTool } from "./security/mcpAccess.js";
import { sanitizeBusinessFlow, sanitizeProcessFlow, sanitizeReport, sanitizeScreen, sanitizeTable, shapeProblems } from "@harmony/shared";
import { connect as wsConnect, disconnect as wsDisconnect, setActivePath } from "./workspaceState.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../..");
const BASELINE = path.join(HERE, "mcpToolContract.baseline.json");

type Prop = { type?: unknown; enum?: unknown[]; anyOf?: unknown; oneOf?: unknown; allOf?: unknown; items?: unknown; properties?: unknown; required?: unknown };
type Schema = { properties?: Record<string, Prop>; required?: string[] };
const schemaOf = (t: { inputSchema?: unknown }): Schema => (t.inputSchema ?? {}) as Schema;
const typeText = (t: unknown): string => (Array.isArray(t) ? [...t].sort().join("|") : typeof t === "string" ? t : "");
/** 説明 (description) を除いた形を、キーの順をそろえて文字にする (入れ子の形の変更に気づくため) */
const shapeText = (v: unknown): string => JSON.stringify(v, (k, x) => (k === "description" ? undefined : x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as object).sort(([p], [q]) => p.localeCompare(q))) : x));

interface PropContract { type: string; enum?: string[]; complex?: true; nested?: string }
interface ToolContract { required: string[]; properties: Record<string, PropContract> }

/** 契約の形: tool → { required, properties: { 名前: 型・選べる値・入れ子の形 } } */
function contractOf(defs: ReadonlyArray<{ name: string; inputSchema?: unknown }> = tools): Record<string, ToolContract> {
  const out: Record<string, ToolContract> = {};
  for (const t of [...defs].sort((a, b) => a.name.localeCompare(b.name))) {
    const s = schemaOf(t);
    out[t.name] = {
      required: [...(s.required ?? [])].sort(),
      properties: Object.fromEntries(Object.entries(s.properties ?? {}).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => {
        const p: PropContract = { type: typeText(v?.type) };
        if (Array.isArray(v?.enum)) p.enum = v.enum.map(String);
        if (v?.anyOf || v?.oneOf || v?.allOf) p.complex = true;
        // 配列の中身・オブジェクトの中身の形 (あれば)
        const nested = { ...(v?.items !== undefined ? { items: v.items } : {}), ...(v?.properties !== undefined ? { properties: v.properties, required: v.required } : {}), ...(p.complex ? { anyOf: v.anyOf, oneOf: v.oneOf, allOf: v.allOf } : {}) };
        if (Object.keys(nested).length) p.nested = shapeText(nested);
        return [k, p];
      })),
    };
  }
  return out;
}

/** 記録 (base) から見て、壊す向きの変更の一覧 */
function breakingChanges(base: Record<string, ToolContract>, now: Record<string, ToolContract>): string[] {
  const breaking: string[] = [];
  for (const [name, b] of Object.entries(base)) {
    const n = now[name];
    // 廃止は、先に deprecated を付けて知らせてから (docs/spec/mcp-design-access.md「廃止予定の tool」)。消すときは、この記録からも消す
    if (!n) { breaking.push(`${name}: tool が無くなった`); continue; }
    for (const r of n.required) if (!b.required.includes(r)) breaking.push(`${name}: 必須の引数が増えた (${r})`);
    for (const [p, was] of Object.entries(b.properties)) {
      const cur = n.properties[p];
      if (!cur) { breaking.push(`${name}: 引数が無くなった (${p})`); continue; }
      // 型は、広がる (受ける型が増える) のはよい。前に受けていた型を受けなくなるのは、壊す変更
      const before = was.type.split("|").filter(Boolean), after = cur.type.split("|").filter(Boolean);
      if (after.length && before.some((x) => !after.includes(x))) breaking.push(`${name}: 引数 ${p} の型が変わった (${was.type || "指定なし"} → ${cur.type})`);
      if (after.length && before.length === 0 && !was.complex) breaking.push(`${name}: 引数 ${p} に型の指定が付いた (これまで何でも受けていた → ${cur.type})`);
      // 型の指定が、anyOf / oneOf の組み合わせに変わった: 前の型を受けるか、ここでは決められないので、壊す変更として人が確かめる
      if (cur.complex && !was.complex) breaking.push(`${name}: 引数 ${p} が、組み合わせの型 (anyOf / oneOf) に変わった (前の ${was.type || "指定なし"} を受けるか確かめる)`);
      // 選べる値 (enum): 減るのは壊す変更。増えるのはよい。これまで自由だった引数に付くのも、壊す変更
      if (cur.enum) {
        if (!was.enum) breaking.push(`${name}: 引数 ${p} に、選べる値の指定が付いた (これまで自由 → ${cur.enum.join(" / ")})`);
        else { const gone = was.enum.filter((x) => !cur.enum!.includes(x)); if (gone.length) breaking.push(`${name}: 引数 ${p} の選べる値が減った (${gone.join(" / ")})`); }
      }
      // 入れ子の形 (配列の中身・オブジェクトの中身) は、広がったか狭まったかを機械では決められない。変わったら、壊す変更として人が確かめる
      if (was.nested !== undefined && cur.nested !== undefined && was.nested !== cur.nested) breaking.push(`${name}: 引数 ${p} の中身の形が変わった (広げただけか、人が確かめる)`);
    }
  }
  return breaking;
}

const BREAKING_HELP = "外の利用者 (MCP だけで使う業務プロジェクト) を壊す変更です。意図した変更なら、先に廃止予定 (deprecated) で知らせ、確かめたうえで UPDATE_TOOL_CONTRACT=1 ALLOW_BREAKING_TOOL_CONTRACT=1 npx vitest run src/mcpRobustness.test.ts で記録を更新してください";

describe("MCP tool の契約 (名前・必須の引数・引数の型・選べる値)", () => {
  it("記録した契約から、壊す向きの変更が無い。足す向きの変更は、記録を更新する", () => {
    const now = contractOf();
    const base = fsSync.existsSync(BASELINE) ? JSON.parse(fsSync.readFileSync(BASELINE, "utf-8")) as Record<string, ToolContract> : {};
    const breaking = breakingChanges(base, now);
    if (process.env.UPDATE_TOOL_CONTRACT === "1") {
      // 記録の更新でも、壊す変更は素通りさせない (「契約が変わっています」と言われて更新したら、壊す変更まで記録に入った、を防ぐ)
      if (process.env.ALLOW_BREAKING_TOOL_CONTRACT !== "1") expect(breaking, BREAKING_HELP).toEqual([]);
      fsSync.writeFileSync(BASELINE, `${JSON.stringify(now, null, 2)}\n`);
      return;
    }
    expect(breaking, BREAKING_HELP).toEqual([]);
    // 足す向きの変更 (新しい tool・新しい任意の引数・必須が減った・型が広がった・選べる値が増えた) は、記録が古いことだけを知らせる
    expect(now, "tool の契約が変わっています (壊す変更ではありません)。UPDATE_TOOL_CONTRACT=1 npx vitest run src/mcpRobustness.test.ts で記録を更新して、差分をレビューに出してください").toEqual(base);
  });

  it("壊す変更の判定: 消えた tool・増えた必須・消えた引数・狭まった型・減った選べる値・組み合わせの型・入れ子の形", () => {
    const T = (props: Record<string, unknown>, required: string[] = []) => contractOf([{ name: "designer__t", inputSchema: { type: "object", properties: props, required } }]);
    const base = T({ id: { type: "string" }, kind: { type: "string", enum: ["a", "b"] }, any: {}, list: { type: "array", items: { type: "string" } }, free: { type: "string" } }, ["id"]);
    const same = (now: Record<string, ToolContract>) => breakingChanges(base, now);
    expect(same(base)).toEqual([]);
    // 足す向き: 新しい任意の引数・必須が減る・型が広がる・選べる値が増える
    expect(same(T({ id: { type: ["string", "number"] }, kind: { type: "string", enum: ["a", "b", "c"] }, any: {}, list: { type: "array", items: { type: "string" } }, free: { type: "string" }, extra: { type: "number" } }))).toEqual([]);
    expect(breakingChanges(base, {})).toEqual(["designer__t: tool が無くなった"]);
    const all = same(T({ id: { type: "number" }, kind: { type: "string", enum: ["a"] }, any: { type: "string" }, list: { type: "array", items: { type: "number" } }, free: { type: "string", enum: ["x"] } }, ["id", "kind"])).join("\n");
    for (const w of ["必須の引数が増えた (kind)", "引数 id の型が変わった (string → number)", "引数 kind の選べる値が減った (b)", "引数 any に型の指定が付いた", "引数 list の中身の形が変わった", "引数 free に、選べる値の指定が付いた"]) expect(all, w).toContain(w);
    expect(same(T({ kind: { type: "string", enum: ["a", "b"] }, any: {}, list: { type: "array", items: { type: "string" } }, free: { type: "string" } }, [])).join()).toContain("引数が無くなった (id)");
    expect(same(T({ id: { anyOf: [{ type: "number" }] }, kind: { type: "string", enum: ["a", "b"] }, any: {}, list: { type: "array", items: { type: "string" } }, free: { type: "string" } }, ["id"])).join()).toContain("引数 id が、組み合わせの型 (anyOf / oneOf) に変わった");
  });
});

// ── 実際に呼ぶ試験 ──────────────────────────────────────────────────────

const SESSION = `mcp-robust-${process.pid}`;
const TMP = path.join(os.tmpdir(), `mcp-robust-${process.pid}-${Date.now()}`);
let client: Client; let closeAll: () => Promise<void>;

async function open() {
  const server = createMcpServer(SESSION);
  const c = new Client({ name: "t", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), c.connect(b)]);
  return { c, close: async () => { await c.close(); await server.close(); } };
}
const callText = async (name: string, args: Record<string, unknown> = {}): Promise<{ text: string; failed: boolean }> => {
  try {
    const r = await client.callTool({ name, arguments: args });
    return { text: (r.content as Array<{ text?: string }>).map((x) => x.text ?? "").join("\n"), failed: !!r.isError };
  } catch (e) { return { text: (e as Error).message, failed: true }; }
};
async function useWorkspace(name: string, from?: string): Promise<string> {
  const ws = path.join(TMP, name);
  await fs.mkdir(ws, { recursive: true });
  if (from) {
    await fs.copyFile(path.join(REPO, "examples", from, "harmony.json"), path.join(ws, "harmony.json"));
    await fs.cp(path.join(REPO, "examples", from, "harmony"), path.join(ws, "harmony"), { recursive: true });
  }
  setActivePath(SESSION, ws);
  return ws;
}

beforeAll(async () => { await fs.mkdir(TMP, { recursive: true }); wsConnect(SESSION); const o = await open(); client = o.c; closeAll = o.close; });
afterAll(async () => { await closeAll(); wsDisconnect(SESSION); await fs.rm(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

/** プログラムの誤りで落ちたときの文 (業務の言葉の失敗ではない) */
const CRASH = /Cannot read propert|is not a function|is not iterable|is not defined|undefined is not|Maximum call stack|Unexpected token|Unexpected end of JSON|\bat [\w.<>]+ \(.*:\d+:\d+\)|ENOENT: no such file/;

/** 型に合う最小の引数 (必須だけ)。id らしい名前には、存在しない id を入れる */
function minimalArgs(t: { name: string; inputSchema?: unknown }): Record<string, unknown> {
  const s = schemaOf(t);
  const out: Record<string, unknown> = {};
  for (const k of s.required ?? []) {
    const p = s.properties?.[k] ?? {};
    const type = Array.isArray(p.type) ? p.type[0] : p.type;
    if (Array.isArray(p.enum) && p.enum.length) out[k] = p.enum[0];
    else if (type === "number" || type === "integer") out[k] = 1;
    else if (type === "boolean") out[k] = false;
    else if (type === "array") out[k] = [];
    else if (type === "object") out[k] = {};
    else out[k] = /Id$|^id$/.test(k) ? "no-such-id" : "x";
  }
  return out;
}

/** 呼ばない tool: 外へ問い合わせる・ワークスペースを切り替える / 一覧から外す (この試験の作業先を変えてしまう) */
const SKIP = new Set(["designer__check_harmony_update", "designer__workspace_open", "designer__workspace_close", "designer__workspace_remove"]);

describe("全部の tool を、最小の引数で呼ぶ", () => {
  const targets = tools.filter((t) => !SKIP.has(t.name));

  it("空のワークスペース (harmony.json も無いフォルダ) でも、落ちない (成功か、業務の言葉の失敗)", async () => {
    await useWorkspace("empty");
    const crashed: string[] = [];
    for (const t of targets) {
      const r = await callText(t.name, minimalArgs(t));
      if (r.failed && CRASH.test(r.text)) crashed.push(`${t.name}: ${r.text.slice(0, 160)}`);
    }
    expect(crashed).toEqual([]);
  }, 120_000);

  it("設計のあるワークスペース (retail) で、存在しない id を渡しても、落ちない", async () => {
    await useWorkspace("retail-ids", "retail");
    const crashed: string[] = [];
    for (const t of targets) {
      const r = await callText(t.name, minimalArgs(t));
      if (r.failed && CRASH.test(r.text)) crashed.push(`${t.name}: ${r.text.slice(0, 160)}`);
    }
    expect(crashed).toEqual([]);
  }, 120_000);
});

describe("壊れた JSON", () => {
  it("設計のファイルが壊れていても、読み取りの tool は落ちず、点検は「読めない」と知らせる", async () => {
    const ws = await useWorkspace("broken", "retail");
    const dir = path.join(ws, "harmony");
    // 種類ごとに 1 つずつ、違う壊し方をする: 途中で切れた JSON・空のファイル・JSON だが配列・null
    const breakOne = async (sub: string, content: string): Promise<string | null> => {
      const d = path.join(dir, sub);
      const files = (await fs.readdir(d).catch(() => [])).filter((f) => f.endsWith(".json")).sort();
      if (!files.length) return null;
      await fs.writeFile(path.join(d, files[0]), content);
      return files[0].replace(/\.json$/, "");
    };
    const brokenFlow = await breakOne("process-flows", '{ "meta": { "id": "x", ');
    const brokenTable = await breakOne("tables", "");
    await breakOne("screens", "[1, 2, 3]");
    await breakOne("reports", "null");
    await breakOne("business-flows", '{"id": 5, "lanes": "x"}');
    expect(brokenFlow && brokenTable).toBeTruthy();

    const crashed: string[] = [];
    for (const t of tools.filter((x) => isReadOnlyTool(x.name) && !SKIP.has(x.name))) {
      const args = minimalArgs(t);
      // 壊したもの自身も読ませる
      if ("processFlowId" in args) args.processFlowId = brokenFlow;
      if ("tableId" in args) args.tableId = brokenTable;
      const r = await callText(t.name, args);
      if (r.failed && CRASH.test(r.text)) crashed.push(`${t.name}: ${r.text.slice(0, 160)}`);
    }
    expect(crashed).toEqual([]);

    // 1 件ずつの一覧は、絞らずに呼ぶと 20 件を超えると省かれる (#1805)。崩れの全部を見るので all: true
    const check = JSON.parse((await callText("designer__check_design", { all: true })).text) as { ok: boolean; summary: { error: number }; issues: Array<{ message: string }> };
    expect(check.ok).toBe(false);
    expect(check.summary.error).toBeGreaterThan(0);
    // 全体の要約も返る (1 件が壊れていても、ほかの設計は読める)
    const ctx = JSON.parse((await callText("designer__get_project_context")).text) as { designs: { tables: { total: number } } };
    expect(ctx.designs.tables.total).toBeGreaterThan(0);
  }, 120_000);
});

describe("形の違う JSON (JSON としては正しいが、中身の型が違う)", () => {
  it("一覧であるはずの項目が文字・数・null でも、読み取りの tool は落ちない", async () => {
    const ws = await useWorkspace("misshapen", "retail");
    const dir = path.join(ws, "harmony");
    const patchFirst = async (sub: string, patch: (j: Record<string, unknown>) => void): Promise<string | null> => {
      const d = path.join(dir, sub);
      const files = (await fs.readdir(d).catch(() => [])).filter((f) => f.endsWith(".json")).sort();
      if (!files.length) return null;
      const file = path.join(d, files[0]);
      const j = JSON.parse(await fs.readFile(file, "utf-8")) as Record<string, unknown>;
      patch(j);
      await fs.writeFile(file, JSON.stringify(j));
      return files[0].replace(/\.json$/, "");
    };
    const flow = await patchFirst("process-flows", (j) => { j.actions = "x"; });
    const flow2 = await (async () => {
      const d = path.join(dir, "process-flows");
      const files = (await fs.readdir(d)).filter((f) => f.endsWith(".json")).sort();
      const file = path.join(d, files[1]);
      const j = JSON.parse(await fs.readFile(file, "utf-8")) as { actions: Array<Record<string, unknown>>; meta: unknown };
      j.actions[0].steps = [null, 5, "x", { kind: 3 }, { id: "ok", kind: "branch", branches: "x" }, { id: "ok2", kind: "loop", steps: { a: 1 } },
        // 失敗時の副作用 (errorHandling.outcomes.<結果>.sideEffects): 項目でないもの・入れ子が一覧でないもの・結果が項目でないもの
        { id: "ex1", kind: "externalSystem", errorHandling: { outcomes: { failure: { action: "abort", sideEffects: [null, { id: "se", kind: "log", description: "l", subSteps: "x" }] }, timeout: 5 } } },
        { id: "ex2", kind: "externalSystem", errorHandling: "x" }, { id: "ex3", kind: "externalSystem", errorHandling: { outcomes: [1] } }];
      j.actions.push(null as never, "x" as never);
      await fs.writeFile(file, JSON.stringify(j));
      return files[1].replace(/\.json$/, "");
    })();
    const table = await patchFirst("tables", (j) => { j.columns = { a: 1 }; j.indexes = "x"; j.constraints = [null, 5, { kind: "foreignKey" }]; });
    await patchFirst("screens", (j) => { j.items = "x"; j.layout = 5; });
    await patchFirst("reports", (j) => { j.sections = [{ id: "s", fields: "x" }, { id: "t", kind: 5 }]; j.params = "x"; });
    await patchFirst("business-flows", (j) => { j.lanes = [{ id: 5 }]; j.steps = [{ id: "a", next: "x" }, { id: "b", next: [null, 5] }]; });
    await patchFirst("generic-definitions", (j) => { for (const k of Object.keys(j)) if (Array.isArray(j[k])) j[k] = "x"; });

    const crashed: string[] = [];
    for (const t of tools.filter((x) => isReadOnlyTool(x.name) && !SKIP.has(x.name))) {
      for (const flowId of [flow, flow2]) {
        const args = minimalArgs(t);
        if ("processFlowId" in args) args.processFlowId = flowId;
        if ("tableId" in args) args.tableId = table;
        const r = await callText(t.name, args);
        if (r.failed && CRASH.test(r.text)) crashed.push(`${t.name}: ${r.text.slice(0, 200)}`);
        if (!("processFlowId" in args)) break;
      }
    }
    expect(crashed).toEqual([]);

    // 落ちないだけで、崩れは隠さない: 点検は、崩した種類ごとに知らせる。1 件を読む tool は原本のまま返す (AI が、崩れた所を見て直せる)
    // 1 件ずつの一覧は、絞らずに呼ぶと 20 件を超えると省かれる (#1805)。崩れの全部を見るので all: true
    const check = JSON.parse((await callText("designer__check_design", { all: true })).text) as { ok: boolean; summary: { error: number; warning: number }; issues: Array<{ section: string; message: string; ref?: { kind: string } }> };
    expect(check.ok).toBe(false);
    const kindsTold = new Set(check.issues.map((i) => i.ref?.kind ?? (/^(テーブル|処理フロー|画面|帳票|業務フロー)/.exec(i.section)?.[1] ?? "")));
    for (const k of [["table", "テーブル"], ["processFlow", "処理フロー"], ["screen", "画面"], ["report", "帳票"], ["businessFlow", "業務フロー"]]) {
      expect(kindsTold.has(k[0]) || kindsTold.has(k[1]), `${k[1]} の崩れを、点検が知らせる`).toBe(true);
    }
    // 帳票・業務フロー (スキーマの検査の対象でない種類) は、崩れの場所を書く
    const shape = check.issues.filter((i) => i.message.startsWith("形の違う項目があります")).map((i) => `${i.section}: ${i.message}`).join("\n");
    expect(shape).toContain("params: 一覧であるはずが、文字");
    expect(shape).toMatch(/sections\[0\]\.fields: 一覧であるはずが、文字/);
    expect(shape).toMatch(/steps\[0\]\.next: 一覧であるはずが、文字/);
    // 一覧の中に項目でないものが混じっているだけの業務フロー・帳票は、一覧から消えない (読めないものにしない)
    const bf = JSON.parse((await callText("designer__list_business_flows")).text) as { unreadable: string[]; flows: unknown[] };
    expect(bf.unreadable).toEqual([]);
    expect(bf.flows.length).toBeGreaterThan(0);
    const rawTable = JSON.parse((await callText("designer__get_table", { tableId: table })).text) as { columns: unknown; indexes: unknown };
    expect(rawTable.columns).toEqual({ a: 1 });
    expect(rawTable.indexes).toBe("x");
    const onDisk = JSON.parse(await fs.readFile(path.join(dir, "tables", `${table}.json`), "utf-8")) as { columns: unknown };
    expect(onDisk.columns).toEqual({ a: 1 }); // 読んだだけで、原本を書き換えない
  }, 180_000);
});

describe("sanitize* (形をそろえる関数) は、写しを直し、正しい設計は変えない", () => {
  it("正しい設計 (retail の全部) は、そろえても同じ。渡した値そのものは変えない", async () => {
    const dir = path.join(REPO, "examples/retail/harmony");
    const cases: Array<[string, (v: unknown) => unknown]> = [["tables", sanitizeTable], ["process-flows", sanitizeProcessFlow], ["screens", sanitizeScreen], ["reports", sanitizeReport], ["business-flows", sanitizeBusinessFlow]];
    let n = 0;
    for (const [sub, fn] of cases) {
      for (const f of (await fs.readdir(path.join(dir, sub))).filter((x) => x.endsWith(".json"))) {
        const raw = JSON.parse(await fs.readFile(path.join(dir, sub, f), "utf-8")) as unknown;
        const before = JSON.stringify(raw);
        expect(fn(raw), `${sub}/${f}`).toEqual(raw);
        expect(JSON.stringify(raw), `${sub}/${f}`).toBe(before);
        n++;
      }
    }
    expect(n).toBeGreaterThan(20);
  });
  it("崩れた所だけを直す: 一覧でないものは空に、項目でないものは捨てる。値の中身は見ない", () => {
    const raw = { id: "t", columns: [null, 5, { id: "c", physicalName: "a", dataType: 3 }], indexes: "x", constraints: [{ kind: "foreignKey", columnIds: "x" }, { columnIds: ["c"] }] };
    const fixed = sanitizeTable(raw) as unknown as { columns: unknown[]; indexes: unknown[]; constraints: Array<Record<string, unknown>> };
    expect(fixed.columns).toEqual([{ id: "c", physicalName: "a", dataType: 3 }]);
    expect(fixed.indexes).toEqual([]);
    expect(fixed.constraints).toEqual([{ kind: "foreignKey", columnIds: [], referencedColumnIds: [], id: "constraint_1" }]);
    expect(raw.indexes).toBe("x");
    const flow = sanitizeProcessFlow({ meta: null, actions: [null, { id: "a", steps: [null, { id: "s", kind: "branch", branches: "x", elseBranch: 5 }, { id: "l", kind: "loop", steps: { a: 1 } }], inputs: "x" }] }) as { meta: unknown; actions: Array<{ steps: Array<Record<string, unknown>>; inputs: unknown }> };
    expect(flow.meta).toEqual({});
    expect(flow.actions).toHaveLength(1);
    expect(flow.actions[0].steps).toEqual([{ id: "s", kind: "branch", branches: [] }, { id: "l", kind: "loop", steps: [] }]);
    expect(flow.actions[0].inputs).toEqual([]);
    // 失敗時の副作用は errorHandling.outcomes の下
    const eh = sanitizeProcessFlow({ meta: {}, actions: [{ id: "a", steps: [{ id: "e", kind: "externalSystem", errorHandling: { outcomes: { failure: { sideEffects: [null, { id: "se", kind: "log", subSteps: "x" }] }, timeout: 5 } } }, { id: "v", kind: "other", rules: "拡張の工程の rules は触らない" }] }] }) as { actions: Array<{ steps: Array<Record<string, any>> }> };
    expect(eh.actions[0].steps[0].errorHandling.outcomes).toEqual({ failure: { sideEffects: [{ id: "se", kind: "log", subSteps: [] }] } });
    expect(eh.actions[0].steps[1].rules).toBe("拡張の工程の rules は触らない");
    // 崩れの場所: 原本とそろえた写しの違い
    const rawReport = { id: "r", name: "n", params: "x", sections: [{ id: "s", fields: "x" }, null, { id: "t", fields: [{ id: "f" }, 5] }] };
    expect(shapeProblems(rawReport, sanitizeReport(rawReport))).toEqual(["params: 一覧であるはずが、文字", "sections: 項目でないものが 1 個入っている", "sections[0].fields: 一覧であるはずが、文字", "sections[2].fields: 項目でないものが 1 個入っている"]);
    expect(shapeProblems({ id: "ok", sections: [] }, sanitizeReport({ id: "ok", sections: [] }))).toEqual([]);
    expect(sanitizeTable(null)).toBeNull();
    expect(sanitizeProcessFlow("x")).toBe("x");
  });
});

describe("日本語・絵文字・長い文字の往復", () => {
  const TEXTS = {
    kanji: "受注伝票の「合計金額」(税込) ／ 髙橋・𠮷野家 — ①②③ ㈱",
    emoji: "在庫 📦 → 出荷 🚚 / 家族 👨‍👩‍👧‍👦 / 旗 🇯🇵 / 肌色 👍🏽",
    width: "ｶﾀｶﾅ ＡＢＣ　全角空白 １２３ ﾊﾟﾋﾟﾌﾟ",
    control: "改行\n2 行目\tタブ \"引用符\" \\バックスラッシュ </script> ${x} {{y}}",
    combining: "が (か + 濁点) / é (e + ́) / ｸﾞ",
    long: "長い説明。".repeat(2000),
  };

  it("テーブルの名前・説明・カラムの説明に書いた文字が、読み直すと同じ", async () => {
    await useWorkspace("unicode", "retail");
    const added = await callText("designer__add_table", { physicalName: "unicode_check", name: TEXTS.kanji });
    expect(added.failed, added.text).toBe(false);
    const id = /ID: ([\w-]+)/.exec(added.text)?.[1] ?? "unicode-check";
    const columns = Object.entries(TEXTS).map(([k, text], i) => ({ id: `c-${k}`, physicalName: `col_${i}`, name: text.slice(0, 60), dataType: "VARCHAR", length: 100, comment: text }));
    // 置き換える前に読み、版を渡す (#1797)
    const base = (JSON.parse((await callText("designer__get_table", { tableId: id })).text) as { _version: string })._version;
    const saved = await callText("designer__update_table", { tableId: id, baseVersion: base, definition: { id, physicalName: "unicode_check", name: TEXTS.kanji, description: TEXTS.emoji, columns } });
    expect(saved.failed, saved.text).toBe(false);
    const back = JSON.parse((await callText("designer__get_table", { tableId: id })).text) as { name: string; description: string; columns: Array<{ id: string; comment: string; name: string }> };
    expect(back.name).toBe(TEXTS.kanji);
    expect(back.description).toBe(TEXTS.emoji);
    for (const [k, text] of Object.entries(TEXTS)) {
      const col = back.columns.find((c) => c.id === `c-${k}`)!;
      expect(col.comment, k).toBe(text);
      expect(col.name, k).toBe(text.slice(0, 60));
    }
    // 検索でも、絵文字・異体字の文字で見つかる
    const found = await callText("designer__search_design", { query: "𠮷野家" });
    expect(found.failed, found.text).toBe(false);
    expect(found.text).toContain(id);
    // DDL のコメントに入れても、SQL が壊れない (引用符を二重にする)
    const ddl = (await callText("designer__generate_ddl", { tableId: id, dialect: "postgresql" })).text;
    expect(ddl).toContain("COMMENT ON TABLE");
    expect(ddl).toContain("👨‍👩‍👧‍👦");
  }, 60_000);
});
