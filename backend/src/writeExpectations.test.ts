/**
 * 書き込みの鍵と、書く直前の版の確かめ (#1797。writeExpectations.ts)。
 *
 * - 確かめてから書くまでの間に、ほかの道 (画面の保存・改名・検索置換・取り消し) の書き込みが割り込まない (同じ鍵で 1 本ずつ)
 * - 鍵を持ったまま止まる道が無い: 書き込みの失敗・版の食い違い・道具の側の待ち (時間切れ) のどれでも、次の書き込みは待たされない
 * - 読む道具が足す _version・_mcpSource は、どの種類の原本にも 1 度も書かない (種類の一覧から回す。いちばん外だけを取り除き、中は変えない)
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DRAFT_RESOURCE_TYPES } from "@harmony/shared";
import { guardedFileWrite, omitReadMeta, readFileVersion, withWriteExpectations, WriteVersionConflictError } from "./writeExpectations.js";
import { writeJSON } from "./storageCore.js";
import { strictUnlink, writeFileContent } from "./renameEntityHelpers.js";
import { guardReplace, isRefusal } from "./mcpReplaceGuard.js";
import {
  deleteTable, writeBusinessFlow, writeConventions, writeErLayout, writeExtensionsFile, writeGenericDefinition, writePageLayout, writeProcessFlow, writeProject,
  writeReport, writeScreenItems, writeSequence, writeTable, writeView, writeViewDefinition,
} from "./projectStorage.js";

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "write-expect-"));
  await fs.writeFile(path.join(dir, "harmony.json"), JSON.stringify({ schemaVersion: "v3", dataDir: "data", meta: { id: "w", name: "w" }, entities: { screens: [{ id: "s1", no: 1, name: "s1", kind: "list", path: "/s1" }] } }, null, 2));
  await fs.mkdir(path.join(dir, "data"), { recursive: true });
});
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

const deferred = () => { let open!: () => void; const p = new Promise<void>((r) => { open = r; }); return { p, open }; };
/** ms 以内に終わるか (鍵で待たされていないか) */
const within = <T,>(p: Promise<T>, ms: number) => Promise.race([p.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), ms))]);

describe("版の確かめ", () => {
  it("見た版のままなら書け、書いたあとの版に進む。同じ呼び出しの中で 2 度書ける", async () => {
    const f = path.join(dir, "a.json");
    await writeJSON(f, { n: 1 });
    const exp = { version: await readFileVersion(f) };
    await withWriteExpectations(new Map([[f, exp]]), async () => { await writeJSON(f, { n: 2 }); await writeJSON(f, { n: 3 }); });
    expect(exp.version).toBe(await readFileVersion(f));
    expect(JSON.parse(await fs.readFile(f, "utf-8"))).toEqual({ n: 3 });
  });

  it("見たあとにほかの道 (画面の保存・改名の書き込み) が書いていたら、何も書かずに断る", async () => {
    const f = path.join(dir, "b.json");
    await writeJSON(f, { n: 1 });
    const seen = await readFileVersion(f);
    await writeFileContent(f, JSON.stringify({ n: "rename" }, null, 2)); // 改名の書き込み
    await expect(withWriteExpectations(new Map([[f, { version: seen }]]), () => writeJSON(f, { n: "ai" }))).rejects.toBeInstanceOf(WriteVersionConflictError);
    expect(JSON.parse(await fs.readFile(f, "utf-8"))).toEqual({ n: "rename" });
  });

  it("部分 (pick) の版: ほかの部分が変わっても、その部分が同じなら書ける", async () => {
    const f = path.join(dir, "c.json");
    await writeJSON(f, { mine: 1, other: 1 });
    const pick = (p: unknown) => (p as { mine: unknown }).mine;
    const exp = { version: await readFileVersion(f, pick), pick };
    await writeJSON(f, { mine: 1, other: 2 });
    await withWriteExpectations(new Map([[f, exp]]), () => writeJSON(f, { mine: 5, other: 2 }));
    expect(JSON.parse(await fs.readFile(f, "utf-8"))).toEqual({ mine: 5, other: 2 });
  });
});

describe("鍵: ほかの道の書き込みも同じ鍵で 1 本ずつ。鍵を持ったまま止まらない", () => {
  it("鍵の中の書き込みが終わるまで、改名・画面の保存の書き込みは待つ (割り込まない)", async () => {
    const f = path.join(dir, "d.json");
    await writeJSON(f, { n: 0 });
    const gate = deferred();
    const order: string[] = [];
    const slow = guardedFileWrite(f, "{}", async () => { await gate.p; await fs.writeFile(f, JSON.stringify({ n: "first" })); order.push("first"); });
    const rename = writeFileContent(f, JSON.stringify({ n: "rename" })).then(() => order.push("rename"));
    const screen = writeJSON(f, { n: "screen" }).then(() => order.push("screen"));
    expect(await within(rename, 50)).toBe(false); // 先の書き込みが終わるまで待つ
    gate.open();
    await Promise.all([slow, rename, screen]);
    // 決まっているのは「先の書き込みのあと」だけ。あとの 2 つの順は、鍵を取る前の準備 (フォルダを作るなど) の終わる順で入れ替わりうる
    expect(order[0]).toBe("first");
    expect([...order].sort()).toEqual(["first", "rename", "screen"]);
    // 中身は、最後に書いた方のもの (混ざらない)
    expect(JSON.parse(await fs.readFile(f, "utf-8"))).toEqual({ n: order[2] });
  });

  it("改名・削除の消しも同じ鍵: 鍵を持った書き込みの途中では待ち、書き終えてから消す (消したはずのファイルが書き戻されない)", async () => {
    const f = path.join(dir, "data", "tables", "t2.json");
    await writeTable("t2", { id: "t2", name: "元" }, dir);
    for (const remove of [() => strictUnlink(f), () => deleteTable("t2", dir)]) {
      await writeTable("t2", { id: "t2", name: "元" }, dir);
      const gate = deferred();
      // 置き換えの道具の書き込み (版を確かめたあと、書き終えるまで鍵を持つ)
      const writing = guardedFileWrite(f, "{}", async () => { await gate.p; await fs.writeFile(f, JSON.stringify({ id: "t2", name: "AI" })); });
      const removing = remove();
      expect(await within(removing, 50)).toBe(false); // 書き込みの途中では消さない
      gate.open();
      await Promise.all([writing, removing]);
      await expect(fs.stat(f)).rejects.toThrow(); // 書き終えてから消す。消したあとに書き戻されない
    }
  });

  it("消しを先に始めると、あとから来た置き換えの道具は、確かめで断る (消した設計がよみがえらない)", async () => {
    const f = path.join(dir, "data", "tables", "t3.json");
    await writeTable("t3", { id: "t3", name: "元" }, dir);
    const version = await readFileVersion(f);
    await deleteTable("t3", dir);
    const out = await guardReplace("designer__update_table", dir, { file: f, label: "テーブル t3" }, { baseVersion: version }, async () => { await writeTable("t3", { id: "t3", name: "AI" }, dir); });
    expect(isRefusal(out) && JSON.parse(out.content[1].text).reason).toBe("deleted");
    await expect(fs.stat(f)).rejects.toThrow();
  });

  it("書き込みが失敗しても、版が食い違っても、鍵は外れる (次の書き込みは待たされない)", async () => {
    const f = path.join(dir, "e.json");
    await writeJSON(f, { n: 0 });
    await expect(guardedFileWrite(f, "x", async () => { throw new Error("書けません"); })).rejects.toThrow("書けません");
    expect(await within(writeJSON(f, { n: 1 }), 2000)).toBe(true);
    await expect(withWriteExpectations(new Map([[f, { version: "0000000000000000" }]]), () => writeJSON(f, { n: 2 }))).rejects.toBeInstanceOf(WriteVersionConflictError);
    expect(await within(writeJSON(f, { n: 3 }), 2000)).toBe(true);
    expect(JSON.parse(await fs.readFile(f, "utf-8"))).toEqual({ n: 3 });
  });

  it("置き換えの道具が書く前に待っている (時間切れなど) 間、鍵は持たない。画面の保存はすぐ書け、あとから来た AI の書き込みは断る", async () => {
    const f = path.join(dir, "data", "tables", "t1.json");
    await writeTable("t1", { id: "t1", name: "元" }, dir);
    const version = await readFileVersion(f);
    const gate = deferred();
    const ai = guardReplace("designer__update_table", dir, { file: f, label: "テーブル t1" }, { baseVersion: version }, async () => {
      await gate.p; // 道具の側で待つ (確かめのあと・書く前)
      await writeTable("t1", { id: "t1", name: "AI" }, dir);
    });
    // その間の画面の保存は、待たされずに書ける
    expect(await within(writeTable("t1", { id: "t1", name: "人" }, dir), 2000)).toBe(true);
    gate.open();
    const out = await ai;
    expect(isRefusal(out)).toBe(true);
    if (isRefusal(out)) expect(JSON.parse(out.content[1].text)).toMatchObject({ reason: "changed-while-writing" });
    expect(JSON.parse(await fs.readFile(f, "utf-8")).name).toBe("人");
  });
});

describe("_version・_mcpSource は原本に書かない (種類の一覧から回す)", () => {
  // 画面・MCP の保存がたどり着く書き込みの関数 (種類ごと)。新しい種類を足して、ここに足し忘れると落ちる
  const WRITERS: Record<string, { file: string; write: (data: Record<string, unknown>) => Promise<unknown>; top?: (disk: Record<string, unknown>) => Record<string, unknown> }> = {
    "table": { file: "data/tables/t1.json", write: (d) => writeTable("t1", { id: "t1", ...d }, dir) },
    "process-flow": { file: "data/process-flows/pf1.json", write: (d) => writeProcessFlow("pf1", { meta: { id: "pf1" }, actions: [], ...d }, dir) },
    "view": { file: "data/views/v1.json", write: (d) => writeView("v1", { id: "v1", ...d }, dir) },
    "view-definition": { file: "data/view-definitions/vd1.json", write: (d) => writeViewDefinition("vd1", { id: "vd1", ...d }, dir) },
    "page-layout": { file: "data/page-layouts/pl1.json", write: (d) => writePageLayout("pl1", { id: "pl1", ...d }, dir) },
    "screen-item": { file: "data/screens/s1.json", write: (d) => writeScreenItems("s1", { screenId: "s1", items: [], ...d }, dir) },
    "sequence": { file: "data/sequences/sq1.json", write: (d) => writeSequence("sq1", { id: "sq1", ...d }, dir) },
    "extension": { file: "data/extensions/steps.json", write: (d) => writeExtensionsFile("steps", { namespace: "acme", steps: {}, ...d }, dir).catch(() => writeJSON(path.join(dir, "data/extensions/steps.json"), { namespace: "acme", steps: {}, ...d })) },
    "convention": { file: "data/conventions/catalog.json", write: (d) => writeConventions({ version: "1.0.0", ...d }, dir) },
    "flow": { file: "harmony.json", write: async (d) => writeProject({ ...JSON.parse(await fs.readFile(path.join(dir, "harmony.json"), "utf-8")), ...d }, dir) },
    "er-layout": { file: "data/er-layout.json", write: (d) => writeErLayout({ positions: {}, ...d }, dir) },
    "generic-definition": { file: "data/generic-definitions/message/m1.json", write: (d) => writeGenericDefinition("m1", "message", { name: "m1", kind: "message", ...d }, dir) },
    "business-flow": { file: "data/business-flows/bf1.json", write: (d) => writeBusinessFlow("bf1", { id: "bf1", name: "b", lanes: [], steps: [], ...d }, dir) },
    "report": { file: "data/reports/rp1.json", write: (d) => writeReport("rp1", { id: "rp1", name: "r", sections: [], ...d }, dir) },
  };

  it("種類の一覧のすべてに、書き込みの関数がある", () => {
    expect(DRAFT_RESOURCE_TYPES.filter((t) => !(t in WRITERS))).toEqual([]);
  });

  it.each([...DRAFT_RESOURCE_TYPES])("%s: いちばん外の印は書かず、中の同じ名前の欄と、ほかの中身はそのまま", async (type) => {
    const w = WRITERS[type];
    const inner = { _version: "中の欄は設計の中身", _mcpSource: "これも", keep: [1, 2, 3] };
    // 画面項目の保存は、画面項目と部品の木だけを写す (ほかの欄は写さない)。中の欄は画面項目に置いて確かめる
    const screen = type === "screen-item";
    await w.write({ _version: "abc", _mcpSource: "file", ...(screen ? { items: [{ id: "i1", label: "中身", type: "string", inner }] } : { description: "中身", inner }) });
    const disk = JSON.parse(await fs.readFile(path.join(dir, w.file), "utf-8")) as Record<string, unknown>;
    expect(disk).not.toHaveProperty("_version");
    expect(disk).not.toHaveProperty("_mcpSource");
    const holder = screen ? (disk.items as Array<Record<string, unknown>>)[0] : disk;
    expect(holder.inner).toEqual(inner);
    expect(screen ? holder.label : holder.description).toBe("中身");
  });

  it("取り除いても、ほかの中身・欄の順番は変わらない。印が無ければ同じ物を返す", () => {
    const src = { a: 1, _version: "x", b: { _version: "y" }, c: [1], _mcpSource: "file", d: null };
    const out = omitReadMeta(src);
    expect(JSON.stringify(out)).toBe(JSON.stringify({ a: 1, b: { _version: "y" }, c: [1], d: null }));
    expect(src).toHaveProperty("_version"); // 渡した物は変えない
    const plain = { a: 1 };
    expect(omitReadMeta(plain)).toBe(plain);
    expect(omitReadMeta([{ _version: 1 }])).toEqual([{ _version: 1 }]);
  });
});
