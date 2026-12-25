/**
 * 規約の 2 つの保存の形の決まり (#1830。docs/spec/conventions-storage.md)。ファイル名・まとめ方・両方の形・3 方向の書き込み・ファイルの直し
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CONVENTION_CATEGORIES, catalogEntries, conventionEntryRelPath, conventionNameProblem, conventionsRestOf, decodeConventionName, encodeConventionName,
  isConventionsSplit, mergeConventionsChange, mergeConventionsSources, planConventionsFiles, type ConventionEntrySource,
} from "./conventionStorage.js";
import { KNOWN_STORAGE_SPLITS, checkWorkspaceFormat } from "./workspaceFormat.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
type Rec = Record<string, unknown>;
const file = (category: string, key: string, value: unknown, order?: number): ConventionEntrySource => ({
  dir: encodeConventionName(category), name: `${encodeConventionName(key)}.json`, doc: { ...(order !== undefined ? { order } : {}), value },
});

describe("区分の名前とファイル名", () => {
  it("組み込みの区分は、規約のスキーマの区分と同じ (並びも)", () => {
    const schema = JSON.parse(fs.readFileSync(path.join(REPO, "schemas/v3/conventions.v3.schema.json"), "utf-8")) as { properties: Rec };
    const notCategories = ["$schema", "version", "description", "updatedAt", "i18n", "extensionCategories"];
    expect([...CONVENTION_CATEGORIES]).toEqual(Object.keys(schema.properties).filter((k) => !notCategories.includes(k)));
  });

  it("キーをファイル名にして戻せる。英数字・_・-・. と日本語はそのまま、ほかは %XX。先頭と末尾の . と Windows の予約の名前も %XX", () => {
    const cases: Array<[string, string]> = [
      ["stockShortage", "stockShortage"], ["validation.title.required", "validation.title.required"], ["product:view", "product%3Aview"],
      ["a/b", "a%2Fb"], ["100%", "100%25"], ["在庫不足", "在庫不足"], [".hidden", "%2Ehidden"], ["end.", "end%2E"], ["con", "%63on"], ["NUL.txt", "%4EUL.txt"],
      ["a b", "a%20b"],
    ];
    for (const [key, name] of cases) {
      expect(encodeConventionName(key), key).toBe(name);
      expect(decodeConventionName(name), name).toBe(key);
    }
    expect(conventionEntryRelPath("permission", "order:view")).toBe("conventions/permission/order%3Aview.json");
    expect(decodeConventionName("bad%ZZ")).toBeNull();
    expect(conventionNameProblem("x".repeat(300))).toMatch(/長すぎ/);
    expect(conventionNameProblem("")).toMatch(/空/);
  });

  it("印: storageFormat.split に conventions。この版はその名前を知っていて、知らない版 (entity-lists だけ) は断る", () => {
    const h = { storageFormat: { version: 1, split: ["entity-lists", "conventions"] } };
    expect(isConventionsSplit(h)).toBe(true);
    expect(isConventionsSplit({})).toBe(false);
    expect(KNOWN_STORAGE_SPLITS).toContain("conventions");
    expect(checkWorkspaceFormat(h)).toBeNull();
    expect(checkWorkspaceFormat(h, { knownSplits: ["entity-lists"] })?.code).toBe("storage-format-unknown-split");
  });
});

describe("まとめ方", () => {
  const catalog = {
    $schema: "x", version: "1.0.0", description: "d", updatedAt: "2026-01-01T00:00:00.000Z", i18n: { defaultLocale: "ja-JP", supportedLocales: ["ja-JP"] },
    numbering: { a: { format: "A" } }, msg: { m1: { template: "1" }, m2: { template: "2" } }, extensionCategories: { cefr: { A1: { x: 1 } } }, scope: {},
  };

  it("区分の外の欄と中身の無い区分が catalog.json に残る", () => {
    expect(conventionsRestOf(catalog)).toEqual({ $schema: "x", version: "1.0.0", description: "d", updatedAt: "2026-01-01T00:00:00.000Z", i18n: catalog.i18n, scope: {} });
    expect(conventionsRestOf({ ...catalog, extensionCategories: { cefr: { A1: {} }, empty: {} } }).extensionCategories).toEqual({ empty: {} });
    expect(conventionsRestOf({ version: "1", extensionCategories: { cefr: { A1: {} } } })).toEqual({ version: "1" });
    expect(conventionsRestOf({ version: "1", extensionCategories: {} })).toEqual({ version: "1", extensionCategories: {} });
  });

  it("新しい形: catalog.json の並び (区分の並び → 区分の中の並び) で振った order から、もとの全体が欄の並びまで同じに戻る", () => {
    let o = 0;
    const files = catalogEntries(catalog).map((e) => file(e.category, e.key, e.value, (o++) * 10));
    const m = mergeConventionsSources({ split: true, catalog: { doc: conventionsRestOf(catalog) }, files: files.reverse() });
    expect(m.mode).toBe("split");
    expect(m.issues).toEqual([]);
    expect(JSON.stringify(m.catalog)).toBe(JSON.stringify(catalog));
    // 中身の無い拡張の区分と中身のある拡張の区分が混ざると、中身の無い区分 (catalog.json に残る) が先になる (値は同じ)
    const mixed = { ...catalog, extensionCategories: { cefr: { A1: { x: 1 } }, empty: {} } };
    const m2 = mergeConventionsSources({ split: true, catalog: { doc: conventionsRestOf(mixed) }, files: catalogEntries(mixed).map((e, i) => file(e.category, e.key, e.value, i * 10)) });
    expect(m2.catalog).toEqual(mixed);
    expect(Object.keys((m2.catalog as Rec).extensionCategories as Rec)).toEqual(["empty", "cefr"]);
    // 中身の無い区分は、中身のある区分のあとになる (catalog.json に残り、並びの order を持たないため。値は同じ)
    const between = { version: "1", msg: { a: { template: "A" } }, scope: {}, role: { r: { name: "R" } } };
    const m3 = mergeConventionsSources({ split: true, catalog: { doc: conventionsRestOf(between) }, files: catalogEntries(between).map((e, i) => file(e.category, e.key, e.value, i * 10)) });
    expect(Object.keys(m3.catalog as Rec)).toEqual(["version", "msg", "role", "scope"]);
  });

  it("前の形: catalog.json だけを読み、1 件ずつのファイルがあれば片付け忘れとして知らせる", () => {
    const m = mergeConventionsSources({ split: false, catalog: { doc: catalog }, files: [file("msg", "m9", { template: "9" }, 0)] });
    expect(m.mode).toBe("single");
    expect(m.catalog).toBe(catalog);
    expect(m.issues.map((i) => i.code)).toEqual(["leftover-files"]);
  });

  it("両方の形: 和で読み、同じ規約はファイルの値。catalog.json の並びのあとにファイルにしか無い規約。違う値と両方の形を知らせる", () => {
    const m = mergeConventionsSources({ split: true, catalog: { doc: catalog }, files: [file("msg", "m2", { template: "2b" }, 10), file("msg", "m0", { template: "0" }, 0), file("role", "admin", { name: "管理者" }, 5)] });
    expect(m.mode).toBe("both");
    expect(Object.keys((m.catalog as Rec).msg as Rec)).toEqual(["m1", "m2", "m0"]);
    expect(((m.catalog as Rec).msg as Rec).m2).toEqual({ template: "2b" });
    expect(((m.catalog as Rec).role as Rec).admin).toEqual({ name: "管理者" });
    expect(m.issues.map((i) => i.code).sort()).toEqual(["both-forms", "both-forms-differ"]);
  });

  it("読めない・形の違う・名前の戻せない・同じ規約が 2 つ・大文字と小文字だけ違う・order の無いファイルを知らせ、ほかは読み続ける", () => {
    const m = mergeConventionsSources({
      split: true, catalog: { doc: { version: "1" } },
      files: [
        { dir: "msg", name: "broken.json", error: "Unexpected token" }, { dir: "msg", name: "shape.json", doc: { template: "x" } },
        { dir: "msg", name: "bad%ZZ.json", doc: { order: 0, value: {} } }, { dir: "msg", name: "dup.json", doc: { order: 0, value: { template: "a" } } },
        { dir: "msg", name: "d%75p.json", doc: { order: 1, value: { template: "b" } } }, { dir: "msg", name: "Ok.json", doc: { order: 2, value: { template: "c" } } },
        { dir: "msg", name: "ok.json", doc: { order: 3, value: { template: "d" } } }, { dir: "msg", name: "late.json", doc: { value: { template: "e" } } },
      ],
    });
    expect(m.issues.map((i) => i.code).sort()).toEqual(["case-collision", "duplicate-file", "file-name", "file-order", "file-shape", "file-unreadable"]);
    expect(Object.keys((m.catalog as Rec).msg as Rec)).toEqual(["dup", "Ok", "ok", "late"]);
  });
});

describe("3 方向の書き込み (読んだときから変えた所だけ)", () => {
  const base = { version: "1", description: "前", msg: { a: { template: "A" }, b: { template: "B" } }, role: { r: { name: "R" } } };

  it("読んだあとにほかで直された規約・足された規約・区分の外の欄を戻さない。自分が直した・足した・消した所だけ当たる", () => {
    const current = { version: "1", description: "ほかが直した", msg: { a: { template: "A2" }, b: { template: "B" }, c: { template: "C" } }, role: { r: { name: "R" } } };
    const next = { version: "1", description: "前", msg: { a: { template: "A" }, b: { template: "B-mine" }, d: { template: "D" } }, role: {} };
    const out = mergeConventionsChange(current, base, next);
    expect(out).toEqual({ version: "1", description: "ほかが直した", msg: { a: { template: "A2" }, b: { template: "B-mine" }, c: { template: "C" }, d: { template: "D" } }, role: {} });
    // 並び: 自分は並べ替えていないので、いまの並び。自分が足したキーは、書く全体での直前のキー (b) の後ろ
    expect(Object.keys(out.msg as Rec)).toEqual(["a", "b", "d", "c"]);
  });

  it("保存の並びでは並べ替えない (いまの並びのまま。前の形の書き込みも、区分の中のキーの並びは、いまのファイルの並び)", () => {
    const current = { msg: { a: { template: "A" }, b: { template: "B" }, x: { template: "X" } } };
    const out = mergeConventionsChange(current, { msg: { a: { template: "A" }, b: { template: "B" } } }, { msg: { b: { template: "B" }, a: { template: "A" } } });
    expect(Object.keys(out.msg as Rec)).toEqual(["a", "b", "x"]);
  });

  it("読んだときの全体が無い (base なし) ときは、渡した全体で置き換える (今までどおり)", () => {
    const next = { version: "2", msg: { z: { template: "Z" } } };
    expect(mergeConventionsChange({ version: "1", msg: { a: {} } }, undefined, next)).toEqual(next);
  });
});

describe("新しい形のファイルの直し", () => {
  const rest = { version: "1", updatedAt: "2026-01-01T00:00:00.000Z" };
  const store = () => mergeConventionsSources({ split: true, catalog: { doc: rest }, files: [file("msg", "a", { template: "A" }, 0), file("msg", "b", { template: "B" }, 10), file("role", "r", { name: "R" }, 20)] });

  it("変わった規約のファイルだけを書き、消した規約のファイルを消す。更新日時だけの違いでは catalog.json を書かない", () => {
    const m = store();
    const want = mergeConventionsChange(m.catalog, m.catalog, { ...structuredClone(m.catalog as Rec), updatedAt: "2026-12-25T00:00:00.000Z", msg: { a: { template: "A" }, b: { template: "B2" }, c: { template: "C" } }, role: {} });
    const plan = planConventionsFiles(m, want);
    expect(plan.problems).toEqual([]);
    expect(plan.writes).toEqual([{ category: "msg", key: "b", value: { template: "B2" }, order: 10 }, { category: "msg", key: "c", value: { template: "C" }, order: 20 }]);
    expect(plan.removes).toEqual([{ category: "role", key: "r" }]);
    expect(plan.rest).toBeNull();
  });

  it("新しい区分は、全部の規約のいちばん大きい order の後ろから振る (区分の並びが最後になる)", () => {
    const m = store();
    const plan = planConventionsFiles(m, { ...(m.catalog as Rec), limit: { max: { value: 1 } } });
    expect(plan.writes).toEqual([{ category: "limit", key: "max", value: { value: 1 }, order: 30 }]);
  });

  it("書けない名前・大文字と小文字だけ違うキー・組み込みの区分と同じ名前の拡張の区分は、理由を返す", () => {
    const m = store();
    const plan = planConventionsFiles(m, { ...(m.catalog as Rec), msg: { Ab: {}, ab: {}, ["x".repeat(300)]: {} }, extensionCategories: { role: { y: {} } } });
    expect(plan.problems.join("\n")).toMatch(/大文字と小文字/);
    expect(plan.problems.join("\n")).toMatch(/長すぎ/);
    expect(plan.problems.join("\n")).toMatch(/組み込みの区分と同じ名前/);
  });
});
