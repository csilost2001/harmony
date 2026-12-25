import { describe, expect, it } from "vitest";
import { KNOWN_STORAGE_SPLITS, SUPPORTED_STORAGE_FORMAT, UnsupportedWorkspaceFormatError, assertWorkspaceFormat, checkWorkspaceFormat } from "./workspaceFormat";

const base = { schemaVersion: "v3", dataDir: "harmony", meta: { name: "x" } };

describe("保存の形の印 (#1828)", () => {
  it("印が無いワークスペース (いまの形) は読める", () => {
    expect(checkWorkspaceFormat(base)).toBeNull();
  });

  it("印の version がこの版の読める数までなら読める", () => {
    expect(SUPPORTED_STORAGE_FORMAT).toBe(1);
    expect(checkWorkspaceFormat({ ...base, storageFormat: { version: 1 } })).toBeNull();
  });

  it("印の version がこの版より大きいと断る。文に、形の数・書いた版・この版・1 文字も書かないこと・戻し方が入る", () => {
    const p = checkWorkspaceFormat({ ...base, storageFormat: { version: 2, writtenBy: "1.1.0" } }, { harmonyVersion: "1.0.0", where: "/w/a" });
    expect(p?.code).toBe("storage-format-newer");
    expect(p?.storageFormat).toBe(2);
    expect(p?.writtenBy).toBe("1.1.0");
    expect(p?.message).toContain("新しい保存の形 (保存の形 2");
    expect(p?.message).toContain("Harmony 1.1.0 で書かれた");
    expect(p?.message).toContain("この Harmony (1.0.0)");
    expect(p?.message).toContain("保存の形 1 まで");
    expect(p?.message).toContain("1 文字も書いていません");
    expect(p?.message).toContain("Harmony を新しくする");
    expect(p?.message).toContain("--to single");
    expect(p?.message).toContain("/w/a");
  });

  it("この版が知っている分けた種類の名前は、設計の一覧を持たない形 (entity-lists)・規約 (conventions。#1830)・画面の遷移と図の配置 (#1831)・運用の記録と点検の設定と拡張 (#1832) の 1 件 1 ファイルだけ。split が空・知っている名前だけなら読める", () => {
    expect(KNOWN_STORAGE_SPLITS).toEqual([
      "entity-lists", "conventions", "screen-transitions", "screen-flow-positions", "er-layout",
      "approvals", "review-comments", "generation", "design-check",
      "extension-steps", "extension-field-types", "extension-triggers", "extension-db-operations", "extension-response-types",
    ]);
    expect(checkWorkspaceFormat({ ...base, storageFormat: { version: 1, split: [] } })).toBeNull();
    expect(checkWorkspaceFormat({ ...base, storageFormat: { version: 1, split: ["entity-lists"], writtenBy: "1.0.0" } })).toBeNull();
  });

  it("split に知らない名前が 1 つでもあれば断り、その名前を文に出す (version が知っている数でも)", () => {
    const p = checkWorkspaceFormat({ ...base, storageFormat: { version: 1, split: ["registry", "extensions"], writtenBy: "1.2.0" } }, { harmonyVersion: "1.0.0" });
    expect(p?.code).toBe("storage-format-unknown-split");
    expect(p?.unknownSplits).toEqual(["registry", "extensions"]);
    expect(p?.message).toContain("「registry」");
    expect(p?.message).toContain("「extensions」");
    expect(p?.message).toContain("Harmony 1.2.0 で書かれた");
    expect(p?.message).toContain("1 文字も書いていません");
  });

  it("途中の版 (一覧の分けだけ知っている) は、規約も分けたワークスペースを、知らない名前だけを挙げて断る。知っている分けだけなら読む", () => {
    const opts = { knownSplits: ["registry"] };
    expect(checkWorkspaceFormat({ ...base, storageFormat: { version: 1, split: ["registry"] } }, opts)).toBeNull();
    const p = checkWorkspaceFormat({ ...base, storageFormat: { version: 1, split: ["registry", "conventions"] } }, opts);
    expect(p?.code).toBe("storage-format-unknown-split");
    expect(p?.unknownSplits).toEqual(["conventions"]);
    expect(p?.message).toContain("知らない分け方: 「conventions」。");
    expect(p?.message).toContain("読める分け方は「registry」 だけ");
  });

  it("version が知っている数より大きければ、split より先に version で断る", () => {
    expect(checkWorkspaceFormat({ ...base, storageFormat: { version: 2, split: ["x"] } })?.code).toBe("storage-format-newer");
    expect(checkWorkspaceFormat({ ...base, storageFormat: { version: 2 } }, { supportedVersion: 2 })).toBeNull();
  });

  it("writtenBy は見せるだけで判定に使わない (文字でなくても、それだけでは断らない)", () => {
    expect(checkWorkspaceFormat({ ...base, storageFormat: { version: 1, writtenBy: "9.9.9" } })).toBeNull();
    expect(checkWorkspaceFormat({ ...base, storageFormat: { version: 1, writtenBy: 5 } })).toBeNull();
  });

  it("書いた版が無ければ「この版より新しい Harmony で書かれた」と書く", () => {
    expect(checkWorkspaceFormat({ ...base, storageFormat: { version: 3 } })?.message).toContain("この版より新しい Harmony で書かれた");
  });

  it.each([
    ["文字", "2"],
    ["数", 2],
    ["null", null],
    ["配列", [2]],
    ["version が無い", {}],
    ["version が小数", { version: 1.5 }],
    ["version が 0", { version: 0 }],
    ["version が文字", { version: "2" }],
    ["split が文字", { version: 1, split: "registry" }],
    ["split の中に数", { version: 1, split: [1] }],
    ["split の中に空の文字", { version: 1, split: [""] }],
    ["知らない欄", { version: 1, layout: "split" }],
  ])("読めない印 (%s) は、新しい形かもしれないので断る", (_label, storageFormat) => {
    const p = checkWorkspaceFormat({ ...base, storageFormat });
    expect(p?.code).toBe("storage-format-unreadable");
    expect(p?.storageFormat).toBeNull();
  });

  it("schemaVersion がこの版より新しい vN なら断る。v3 と、vN の形でない値は (今までどおり) ここでは断らない", () => {
    expect(checkWorkspaceFormat({ ...base, schemaVersion: "v4" })?.code).toBe("schema-version-newer");
    expect(checkWorkspaceFormat({ ...base, schemaVersion: "v10" })?.message).toContain("v10");
    expect(checkWorkspaceFormat({ ...base, schemaVersion: "v2" })).toBeNull();
    expect(checkWorkspaceFormat({ ...base, schemaVersion: "draft" })).toBeNull();
    expect(checkWorkspaceFormat({ ...base, schemaVersion: undefined })).toBeNull();
  });

  it("保存の形の印を先に見る (両方が新しければ、保存の形の文)", () => {
    expect(checkWorkspaceFormat({ ...base, schemaVersion: "v4", storageFormat: { version: 2 } })?.code).toBe("storage-format-newer");
  });

  it("オブジェクトでない harmony.json は、今までの扱いに任せる (null)", () => {
    expect(checkWorkspaceFormat(null)).toBeNull();
    expect(checkWorkspaceFormat([])).toBeNull();
    expect(checkWorkspaceFormat("x")).toBeNull();
  });

  it("assertWorkspaceFormat は読めない形で UnsupportedWorkspaceFormatError を投げる", () => {
    expect(() => assertWorkspaceFormat(base)).not.toThrow();
    let err: unknown;
    try { assertWorkspaceFormat({ ...base, storageFormat: { version: 2 } }); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(UnsupportedWorkspaceFormatError);
    expect((err as UnsupportedWorkspaceFormatError).code).toBe("WORKSPACE_FORMAT_UNSUPPORTED");
    expect((err as UnsupportedWorkspaceFormatError).problem.code).toBe("storage-format-newer");
  });
});

describe("断りの文の見分け (#1828)", () => {
  it("どの断りの文にも、見分けの言葉が入る。ほかの文には入らない", async () => {
    const { isWorkspaceFormatRefusal } = await import("./workspaceFormat");
    for (const project of [
      { ...base, storageFormat: { version: 2 } },
      { ...base, storageFormat: { version: 1, split: ["registry"] } },
      { ...base, storageFormat: "x" },
      { ...base, schemaVersion: "v4" },
    ]) expect(isWorkspaceFormatRefusal(checkWorkspaceFormat(project)?.message)).toBe(true);
    expect(isWorkspaceFormatRefusal("フォルダが見つかりません")).toBe(false);
    expect(isWorkspaceFormatRefusal(undefined)).toBe(false);
  });
});
