/**
 * 独自部品の 2 つの保存の形 (#1801): 1 つのファイル (layout-components.json) と 1 件 1 ファイル (layout-components/<id>.json)。
 * - 前の形も今までどおり読める・直せる・点検できる / 開いた・読んだだけでは書かない
 * - 移す命令 (既定は予行)・戻す命令・行って戻すと中身が同じ / 途中で止まっても失わない・両方あるときの決まり
 * - 1 件の保存は、そのファイルだけを書く / 使えない id・大文字と小文字だけ違う id を断る
 * - 版 (形をまたいだ履歴と復元)・画面の改名・外の書き換えの検出
 * - 2 つの枝で別々の部品を足す・直すと、git の取り込みがぶつからない
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import {
  deleteLayoutComponent, layoutComponentsStorageModeOf, migrateLayoutComponentsStorage, readLayoutComponents, readLayoutComponentsStore,
  upsertLayoutComponent, writeScreenEntity, LayoutComponentsBothFormsError,
} from "./projectStorage.js";
import { collectLayoutComponentStorageIssues } from "./schemaIssues.js";
import { listEntityVersions, restoreEntityVersionToFile } from "./fileVersions.js";
import { classifyChangedPath } from "./externalChanges.js";
import { renameEntityId } from "./renameEntity.js";
import { loadDesignInputFromRoot } from "./designInput.js";

const BASE = path.join(os.tmpdir(), `lc-forms-${process.pid}-${Date.now()}`);
let n = 0;
let ROOT = "";
const DATA = () => path.join(ROOT, "harmony");
const part = (id: string, extra: Record<string, unknown> = {}) => ({ id, label: id, params: [], nodes: [{ id: "t", type: "text", props: { text: id } }], ...extra });
const readRaw = (rel: string) => fs.readFile(path.join(DATA(), rel), "utf-8");
const readJson = async (rel: string) => JSON.parse(await readRaw(rel));
const exists = (rel: string) => fs.access(path.join(DATA(), rel)).then(() => true, () => false);
const ids = async () => (await readLayoutComponents(ROOT)).components.map((c) => c.id);

async function makeWs(): Promise<string> {
  const root = path.join(BASE, `ws${++n}`);
  await fs.mkdir(path.join(root, "harmony", "screens"), { recursive: true });
  await fs.writeFile(path.join(root, "harmony.json"), JSON.stringify({
    schemaVersion: "v3", dataDir: "harmony",
    meta: { id: "00000000-0000-4000-8000-000000000003", name: "t", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" },
    entities: { screens: [{ id: "home", name: "ホーム", kind: "form", path: "/home" }] },
  }));
  return root;
}
/** 前の形のファイルを、Harmony が書くのと同じ形で置く */
async function writeSingle(components: unknown[]): Promise<string> {
  const text = JSON.stringify({ $schema: "../../schemas/v3/layout-components.v3.schema.json", version: 1, components }, null, 2);
  await fs.writeFile(path.join(DATA(), "layout-components.json"), text);
  return text;
}
/** 1 件 1 ファイルの形のファイルを置く */
async function writeSplit(c: { id: string }, order: number): Promise<void> {
  await fs.mkdir(path.join(DATA(), "layout-components"), { recursive: true });
  await fs.writeFile(path.join(DATA(), "layout-components", `${c.id}.json`), JSON.stringify({ version: 1, order, component: c }, null, 2));
}
/** データフォルダの中のファイルの一覧と中身 (書いていないことを確かめる) */
async function snapshot(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (dir: string) => {
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) await walk(abs); else out[path.relative(ROOT, abs)] = `${(await fs.stat(abs)).mtimeMs}:${await fs.readFile(abs, "utf-8")}`;
    }
  };
  await walk(ROOT);
  return out;
}

beforeEach(async () => { ROOT = await makeWs(); });
afterAll(async () => { await fs.rm(BASE, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

describe("前の形 (1 つのファイル) は、今までどおり読める・直せる・点検できる", () => {
  it("読める。保存・削除は前の形のファイルに書き、新しい形のフォルダを作らない (勝手に移さない)", async () => {
    await writeSingle([part("a"), part("b")]);
    expect(await layoutComponentsStorageModeOf(DATA())).toBe("single");
    expect(await ids()).toEqual(["a", "b"]);
    await upsertLayoutComponent(part("c"), ROOT);
    await upsertLayoutComponent(part("a", { label: "直した" }), ROOT);
    expect(await deleteLayoutComponent("b", ROOT)).toMatchObject({ deleted: true });
    expect((await readJson("layout-components.json")).components.map((c: { id: string; label: string }) => `${c.id}:${c.label}`)).toEqual(["a:直した", "c:c"]);
    expect(await exists("layout-components")).toBe(false);
  });
  it("点検: 保存の形の指摘は無く、設計の入力に部品が入る", async () => {
    await writeSingle([part("a")]);
    expect(await collectLayoutComponentStorageIssues(ROOT)).toEqual([]);
    expect((await loadDesignInputFromRoot(ROOT)).input.layoutComponents?.map((c) => c.id)).toEqual(["a"]);
  });
});

describe("どちらの形も無いワークスペースは、新しい形で書く", () => {
  it("足すと layout-components/<id>.json ができ、order は 0・10・20", async () => {
    await upsertLayoutComponent(part("first"), ROOT);
    await upsertLayoutComponent(part("second"), ROOT);
    await upsertLayoutComponent(part("third"), ROOT);
    expect(await exists("layout-components.json")).toBe(false);
    expect((await readJson("layout-components/first.json")).order).toBe(0);
    expect((await readJson("layout-components/third.json")).order).toBe(20);
    expect(await exists("layout-components/.gitkeep")).toBe(true);
    expect(await ids()).toEqual(["first", "second", "third"]);
  });
});

describe("開いただけ・読んだだけでは、ファイルを書き換えない", () => {
  for (const form of ["single", "split", "both"] as const) {
    it(`${form}: 読む・一覧・点検・設計の入力・予行の移し替え`, async () => {
      if (form !== "split") await writeSingle([part("a"), part("b", { label: "前" })]);
      if (form !== "single") { await writeSplit(part("b", { label: "後" }), 0); await writeSplit(part("c"), 10); }
      const before = await snapshot();
      await readLayoutComponents(ROOT);
      await readLayoutComponentsStore(ROOT);
      await collectLayoutComponentStorageIssues(ROOT);
      await loadDesignInputFromRoot(ROOT);
      await migrateLayoutComponentsStorage(ROOT, "split");
      await migrateLayoutComponentsStorage(ROOT, "single");
      expect(await snapshot()).toEqual(before);
    });
  }
});

describe("移す命令 (既定は予行)・戻す命令", () => {
  it("予行は書かずに、書くファイル・消すファイルを返す", async () => {
    await writeSingle([part("a"), part("b")]);
    const r = await migrateLayoutComponentsStorage(ROOT, "split");
    expect(r).toMatchObject({ dryRun: true, from: "single", to: "split", write: ["layout-components/a.json", "layout-components/b.json"], remove: ["layout-components.json"], blockers: [] });
    expect(await layoutComponentsStorageModeOf(DATA())).toBe("single");
  });

  it("前の形 → 新しい形 → 前の形 で、ファイルの中身が 1 文字も変わらない。並びも保つ", async () => {
    const comps = [part("zeta", { category: "検索" }), part("alpha", { params: [{ id: "title", label: "表題", kind: "text", default: "x" }] }), part("mid")];
    // Harmony が前の形で書いたファイル (upsert で作る)
    await fs.writeFile(path.join(DATA(), "layout-components.json"), JSON.stringify({ version: 1, components: [] }));
    for (const c of comps) await upsertLayoutComponent(c, ROOT);
    const original = await readRaw("layout-components.json");

    const toSplit = await migrateLayoutComponentsStorage(ROOT, "split", { apply: true });
    expect(toSplit.blockers).toEqual([]);
    expect(await layoutComponentsStorageModeOf(DATA())).toBe("split");
    expect(await exists("layout-components.json")).toBe(false);
    expect(await ids()).toEqual(["zeta", "alpha", "mid"]);
    expect((await readJson("layout-components/alpha.json")).order).toBe(10);
    expect((await readJson("layout-components/alpha.json")).$schema).toContain("layout-component.v3.schema.json");

    const back = await migrateLayoutComponentsStorage(ROOT, "single", { apply: true });
    expect(back.blockers).toEqual([]);
    expect(await layoutComponentsStorageModeOf(DATA())).toBe("single");
    expect(await exists("layout-components")).toBe(false);
    expect(await readRaw("layout-components.json")).toBe(original);
  });

  it("新しい形 → 前の形 → 新しい形 で、部品の中身と並びが同じ (order は 0 から 10 おきに振る)", async () => {
    await writeSplit(part("b"), 5); await writeSplit(part("a"), 7); await writeSplit(part("c", { category: "x" }), 100);
    const before = (await readLayoutComponents(ROOT)).components;
    await migrateLayoutComponentsStorage(ROOT, "single", { apply: true });
    await migrateLayoutComponentsStorage(ROOT, "split", { apply: true });
    expect((await readLayoutComponents(ROOT)).components).toEqual(before);
    expect([(await readJson("layout-components/b.json")).order, (await readJson("layout-components/a.json")).order, (await readJson("layout-components/c.json")).order]).toEqual([0, 10, 20]);
  });

  it("もう望みの形なら、することが無い", async () => {
    await writeSplit(part("a"), 0);
    expect(await migrateLayoutComponentsStorage(ROOT, "split", { apply: true })).toMatchObject({ noop: true, write: [], remove: [] });
  });

  it("読めないファイル・ファイル名にできない id・大文字と小文字だけ違う id があると、移さない (何も書かない)", async () => {
    await writeSingle([part("ok"), part("bad id"), part("Dup"), part("dup")]);
    const before = await snapshot();
    const r = await migrateLayoutComponentsStorage(ROOT, "split", { apply: true });
    expect(r.blockers.join("\n")).toContain("bad id");
    expect(r.blockers.join("\n")).toContain("Dup と dup");
    expect(await snapshot()).toEqual(before);
    await fs.writeFile(path.join(DATA(), "layout-components.json"), "{ not json");
    expect((await migrateLayoutComponentsStorage(ROOT, "split", { apply: true })).blockers[0]).toContain("読めません");
    expect(await exists("layout-components")).toBe(false);
  });
});

describe("移す途中で止まっても、部品を失わない (両方あるときの決まり)", () => {
  it("新しい形を一部だけ書いた所で止まった: 読むと全部ある・点検が知らせる・保存と削除は断る・もう一度流すと片付く", async () => {
    const comps = [part("a"), part("b"), part("c")];
    await writeSingle(comps);
    await writeSplit(comps[0], 0); // 1 件目だけ書いて止まった
    expect(await layoutComponentsStorageModeOf(DATA())).toBe("both");
    expect(await ids()).toEqual(["a", "b", "c"]);
    const issues = await collectLayoutComponentStorageIssues(ROOT);
    expect(issues.map((i) => i.severity)).toEqual(["warning"]);
    expect(issues[0].message).toContain("designer__migrate_layout_components");
    await expect(upsertLayoutComponent(part("d"), ROOT)).rejects.toBeInstanceOf(LayoutComponentsBothFormsError);
    await expect(deleteLayoutComponent("a", ROOT)).rejects.toBeInstanceOf(LayoutComponentsBothFormsError);

    const r = await migrateLayoutComponentsStorage(ROOT, "split", { apply: true });
    expect(r.write).toEqual(["layout-components/b.json", "layout-components/c.json"]); // もうあって並びも合う a は書かない
    expect(await layoutComponentsStorageModeOf(DATA())).toBe("split");
    expect(await ids()).toEqual(["a", "b", "c"]);
    expect(await collectLayoutComponentStorageIssues(ROOT)).toEqual([]);
  });

  it("前の形に戻す途中 (前の形を書いて、新しい形を一部消した所) で止まった: 読むと全部ある", async () => {
    const comps = [part("a"), part("b")];
    await writeSplit(comps[1], 0); // a は消した後・b は残っている
    await writeSingle(comps);
    expect(await ids()).toEqual(["a", "b"]);
    await migrateLayoutComponentsStorage(ROOT, "single", { apply: true });
    expect(await layoutComponentsStorageModeOf(DATA())).toBe("single");
    expect(await ids()).toEqual(["a", "b"]);
  });

  it("中身の違う部品: 予行で id と違う欄を出し、実行では使わない側 (前の形) を版の控えに残してから片付け、控えの場所を返す", async () => {
    await writeSingle([part("a", { label: "前の形の名前", category: "古い" }), part("same")]);
    await writeSplit(part("a", { label: "新しい形の名前" }), 0);
    await writeSplit(part("same"), 10);
    const dry = await migrateLayoutComponentsStorage(ROOT, "split");
    expect(dry.differences).toEqual([{ id: "a", fields: ["category", "label"], used: "layout-components/a.json", unused: "layout-components.json" }]);
    expect(dry.backups).toEqual([]);

    const done = await migrateLayoutComponentsStorage(ROOT, "split", { apply: true });
    expect(done.keptNewer).toEqual(["a"]);
    expect(done.backups).toHaveLength(1);
    const kept = JSON.parse(await fs.readFile(path.join(ROOT, done.backups[0].place), "utf-8"));
    expect(kept.components.find((c: { id: string }) => c.id === "a").label).toBe("前の形の名前");
    expect((await readLayoutComponents(ROOT)).components.find((c) => c.id === "a")?.label).toBe("新しい形の名前");
  });

  it("中身の違う部品を前の形へ片付けるときも、書き換える前の前の形を控えに残す", async () => {
    await writeSingle([part("a", { label: "前" })]);
    await writeSplit(part("a", { label: "後" }), 0);
    const done = await migrateLayoutComponentsStorage(ROOT, "single", { apply: true });
    expect(done.differences.map((d) => d.id)).toEqual(["a"]);
    const kept = JSON.parse(await fs.readFile(path.join(ROOT, done.backups[0].place), "utf-8"));
    expect(kept.components[0].label).toBe("前");
    expect((await readJson("layout-components.json")).components[0].label).toBe("後");
  });
});

describe("新しい形の保存: 1 件の保存は、その 1 件のファイルだけを書く", () => {
  it("足す・直すで、ほかの部品のファイル (と order) を変えない", async () => {
    for (const id of ["a", "b", "c"]) await upsertLayoutComponent(part(id), ROOT);
    const other = async () => ({ a: await readRaw("layout-components/a.json"), c: await readRaw("layout-components/c.json"), aT: (await fs.stat(path.join(DATA(), "layout-components/a.json"))).mtimeMs });
    const before = await other();
    await upsertLayoutComponent(part("b", { label: "直した" }), ROOT);
    await upsertLayoutComponent(part("d"), ROOT);
    expect(await other()).toEqual(before);
    expect((await readJson("layout-components/b.json")).order).toBe(10); // 直しても並びは保つ
    expect((await readJson("layout-components/d.json")).order).toBe(30);
    await deleteLayoutComponent("c", ROOT);
    expect(await exists("layout-components/c.json")).toBe(false);
    expect(await ids()).toEqual(["a", "b", "d"]);
  });

  it("ファイル名にできない id・大文字と小文字だけ違う id は、保存を断る", async () => {
    await upsertLayoutComponent(part("panel"), ROOT);
    await expect(upsertLayoutComponent(part("../escape"), ROOT)).rejects.toThrow(/ファイル名にできません/);
    await expect(upsertLayoutComponent(part("Panel"), ROOT)).rejects.toThrow(/大文字と小文字だけが違います/);
    expect(await ids()).toEqual(["panel"]);
  });

  it("中の id とファイル名の食い違いは、点検で知らせる", async () => {
    await fs.mkdir(path.join(DATA(), "layout-components"), { recursive: true });
    await fs.writeFile(path.join(DATA(), "layout-components", "wrong-name.json"), JSON.stringify({ version: 1, order: 0, component: part("right-id") }));
    const issues = await collectLayoutComponentStorageIssues(ROOT);
    expect(issues.map((i) => i.detail)).toEqual([expect.stringContaining("[file-name-mismatch]")]);
  });
});

describe("版 (保存前の版) は、形をまたいで引ける・戻せる", () => {
  it("前の形で直した版が、新しい形に移したあとも一覧に出て、戻せる", async () => {
    await fs.writeFile(path.join(DATA(), "layout-components.json"), JSON.stringify({ version: 1, components: [] }));
    await upsertLayoutComponent(part("a", { label: "1 回目" }), ROOT);
    await upsertLayoutComponent(part("a", { label: "2 回目" }), ROOT); // 1 回目が版に残る
    await migrateLayoutComponentsStorage(ROOT, "split", { apply: true });
    await upsertLayoutComponent(part("a", { label: "3 回目" }), ROOT); // 2 回目 (新しい形) が版に残る
    const versions = await listEntityVersions(ROOT, "layout-component", "a");
    expect(versions.length).toBeGreaterThanOrEqual(2);
    const oldest = versions[versions.length - 1];
    await restoreEntityVersionToFile(ROOT, "layout-component", "a", oldest.id);
    expect((await readJson("layout-components/a.json")).component.label).toBe("1 回目");
  });
});

describe("画面の改名・外の書き換えの検出", () => {
  it("画面の改名が、新しい形の部品のファイルの差し込み口 (種類 = 画面) の既定値を書き換える", async () => {
    await writeScreenEntity("home", { id: "home", uuid: "11111111-1111-4111-8111-111111111111", name: "ホーム", kind: "form", path: "/home", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", items: [] }, ROOT);
    await upsertLayoutComponent(part("go-home", { params: [{ id: "to", label: "行き先", kind: "screen", default: "home" }] }), ROOT);
    await renameEntityId("screen", "home", "top", ROOT);
    expect((await readJson("layout-components/go-home.json")).component.params[0].default).toBe("top");
  });
  it("新しい形のファイルの書き換えを、独自部品の変更として知らせる", () => {
    expect(classifyChangedPath("layout-components/search-panel.json")).toEqual({ event: "layoutComponentsChanged", data: { componentId: "search-panel" } });
    expect(classifyChangedPath("layout-components/.gitkeep")).toBeNull();
    expect(classifyChangedPath("layout-components.json")?.event).toBe("layoutComponentsChanged");
  });
});

describe("2 つの枝で別々の部品を足す・直すと、git の取り込みがぶつからない", () => {
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] });
  /** 2 つの枝で、それぞれ別の部品を 1 つ足し、別の部品を 1 つ直してから、取り込む。ぶつかったら true */
  async function branchAndMerge(): Promise<{ conflicted: boolean; out: string }> {
    git(ROOT, "init", "-q");
    git(ROOT, "add", "-A"); git(ROOT, "commit", "-q", "-m", "base");
    git(ROOT, "checkout", "-q", "-b", "a");
    await upsertLayoutComponent(part("from-a"), ROOT);
    await upsertLayoutComponent(part("one", { label: "枝 a で直した" }), ROOT);
    git(ROOT, "add", "-A"); git(ROOT, "commit", "-q", "-m", "a");
    git(ROOT, "checkout", "-q", "main");
    git(ROOT, "checkout", "-q", "-b", "b");
    await upsertLayoutComponent(part("from-b"), ROOT);
    await upsertLayoutComponent(part("two", { label: "枝 b で直した" }), ROOT);
    git(ROOT, "add", "-A"); git(ROOT, "commit", "-q", "-m", "b");
    try { return { conflicted: false, out: git(ROOT, "merge", "-q", "--no-edit", "a") }; } catch (e) { return { conflicted: true, out: String((e as { stdout?: string }).stdout ?? e) }; }
  }

  it("新しい形: ぶつからず、両方の枝の変更が残り、同じ order の 2 件は id の順に並ぶ", async () => {
    for (const id of ["one", "two", "three"]) await upsertLayoutComponent(part(id), ROOT);
    const { conflicted, out } = await branchAndMerge();
    expect(conflicted, out).toBe(false);
    const comps = (await readLayoutComponents(ROOT)).components;
    expect(comps.map((c) => c.id)).toEqual(["one", "two", "three", "from-a", "from-b"]);
    expect((await readJson("layout-components/from-a.json")).order).toBe((await readJson("layout-components/from-b.json")).order); // 両方の枝で同じ order
    expect(comps.find((c) => c.id === "one")?.label).toBe("枝 a で直した");
    expect(comps.find((c) => c.id === "two")?.label).toBe("枝 b で直した");
    // 同じ order の 2 件は、重なりとして警告で知らせる (#1848)
    expect((await collectLayoutComponentStorageIssues(ROOT)).map((i) => i.detail)).toEqual([expect.stringMatching(/^\[order-overlap\].*「from-a」と「from-b」/)]);
  });

  it("(比べ) 前の形: 同じ操作で、取り込みがぶつかる", async () => {
    await fs.writeFile(path.join(DATA(), "layout-components.json"), JSON.stringify({ version: 1, components: [] }));
    for (const id of ["one", "two", "three"]) await upsertLayoutComponent(part(id), ROOT);
    const { conflicted } = await branchAndMerge();
    expect(conflicted).toBe(true);
  });
});
