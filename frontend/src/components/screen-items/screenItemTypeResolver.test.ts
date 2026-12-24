import { describe, it, expect } from "vitest";
import { screenItemTypeResolver } from "./screenItemTypeResolver";
import type { CompletionContext } from "../../utils/reference-completer/types";
import type { LoadedExtensions } from "../../schemas/loadExtensions";

const mockExtensions: LoadedExtensions = {
  steps: {},
  fieldTypes: [
    { kind: "productCode", label: "商品コード", namespace: "retail" },
    { kind: "janCode", label: "JAN", namespace: "retail" },
  ],
  triggers: [],
  dbOperations: [],
  responseTypes: {},
};

const ctx = (extensions?: LoadedExtensions): CompletionContext => ({
  fieldKind: "extensionRef",
  extensions,
});

// #1768 の 4 段目: 基本の型の候補は日本語の名前 (値) で出し、設計データの名前 (hint) でも探せる (仕様 2.5。期待の値を追従)
describe("screenItemTypeResolver", () => {
  it("空 prefix → primitives + extensions 全候補", () => {
    const r = screenItemTypeResolver.match("", 0, ctx(mockExtensions));
    expect(r?.phase).toBe("active");
    if (r?.phase === "active") {
      const vals = r.candidates.map((c) => c.value);
      expect(vals).toContain("文字");
      expect(vals).toContain("数値");
      expect(vals).toContain("retail:productCode");
      expect(vals).toContain("retail:janCode");
    }
  });

  it("\"str\" prefix → primitive filter", () => {
    const r = screenItemTypeResolver.match("str", 3, ctx(mockExtensions));
    expect(r?.phase).toBe("active");
    if (r?.phase === "active") {
      const vals = r.candidates.map((c) => c.value);
      expect(vals).toEqual(["文字"]);
    }
  });

  it("\"retail\" prefix → extension filter", () => {
    const r = screenItemTypeResolver.match("retail", 6, ctx(mockExtensions));
    expect(r?.phase).toBe("active");
    if (r?.phase === "active") {
      const vals = r.candidates.map((c) => c.value);
      expect(vals).toContain("retail:productCode");
      expect(vals).toContain("retail:janCode");
      expect(vals).not.toContain("文字");
    }
  });

  it("ctx.extensions が undefined → primitives のみ", () => {
    const r = screenItemTypeResolver.match("", 0, ctx(undefined));
    expect(r?.phase).toBe("active");
    if (r?.phase === "active") {
      const vals = r.candidates.map((c) => c.value);
      expect(vals).toContain("文字");
      expect(vals).not.toContain("retail:productCode");
    }
  });
});

describe("型の欄の文字と原本の型", () => {
  it("日本語の名前・設計データの名前のどちらで打っても基本の型になり、ほかは拡張の型", async () => {
    const { parseTypeText, typeText } = await import("./screenItemTypeResolver");
    expect(parseTypeText("整数")).toEqual({ primitive: "integer" });
    expect(parseTypeText("integer")).toEqual({ primitive: "integer" });
    expect(parseTypeText("retail:janCode")).toEqual({ extensionRef: "retail:janCode" });
    expect(parseTypeText(" ")).toBeNull();
    expect(typeText("datetime")).toBe("日時");
    expect(typeText({ kind: "extension", extensionRef: "retail:janCode" })).toBe("retail:janCode");
    expect(typeText({ kind: "array", itemType: "json" })).toBe("配列");
  });
});

describe("決まった値の候補", () => {
  it("今の値そのものだけが当たるときは出さない (選ぶものが無い)。打ちかけ・空なら出す", () => {
    expect(screenItemTypeResolver.match("数値", 2, ctx(mockExtensions))?.phase).toBe("idle");
    expect(screenItemTypeResolver.match("数", 1, ctx(mockExtensions))?.phase).toBe("active");
    expect(screenItemTypeResolver.match("", 0, ctx(mockExtensions))?.phase).toBe("active");
  });
});
