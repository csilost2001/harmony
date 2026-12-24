/**
 * designer__check_design の返り (#1805): 頭の合計と絞り方・種類ごとのまとめ・1 件ずつの一覧を返す条件・エラーを必ず出すこと・引数の誤り。
 * ブラウザもサーバも要らない (返りを組み立てる関数だけを見る)
 */
import { describe, expect, it } from "vitest";
import { attachIssueKind, issueKey, type DocIssue } from "@harmony/shared";
import { McpError } from "@modelcontextprotocol/sdk/types.js";
import { buildCheckDesignReply, ERRORS_ALWAYS, LIST_ALL_UP_TO } from "./checkDesignReply.js";

const mk = (detail: string, section: string, severity: DocIssue["severity"] = "warning", ref?: DocIssue["ref"]): DocIssue => {
  const x: DocIssue = { severity, section, message: detail, detail, location: {}, ...(ref ? { ref } : {}) };
  x.key = issueKey(x);
  return attachIssueKind(x);
};

const many = (): DocIssue[] => [
  ...Array.from({ length: 30 }, (_, i) => mk(`アクション act-1 の工程 s${i}: 式に、式の言語で書けない書き方「===」があります (runIf)`, `処理フロー f${i % 3}`, "warning", { kind: "processFlow", id: `f${i % 3}` })),
  ...Array.from({ length: 7 }, (_, i) => mk("画面レイアウト (業務部品) が未作成です", `画面 s${i}`, "error", { kind: "screen", id: `s${i}` })),
  mk("登録 (C) する処理フローがありません", "CRUD 顧客", "info", { kind: "table", id: "customers" }),
];
const head = { project: "試験", counts: {}, suppressed: 0 };

describe("buildCheckDesignReply", () => {
  it("頭に合計 (summary・ok) と、そのまま渡せる絞り方 (howToOpen) を出す", () => {
    const r = buildCheckDesignReply(many(), {}, head) as Record<string, any>;
    expect(r.summary).toEqual({ error: 7, warning: 30, info: 1 });
    expect(r.ok).toBe(false);
    expect(r.howToOpen.byKind).toEqual({ kind: r.kinds[0].kind });
    expect(r.howToOpen.all).toEqual({ all: true });
    expect(typeof r.howToOpen.byDesign.designId).toBe("string");
    expect(Object.keys(r).indexOf("summary")).toBeLessThan(Object.keys(r).indexOf("kinds"));
  });

  it("多いときは 1 件ずつの一覧を省くが、エラーは先頭の数件を必ず出す", () => {
    const r = buildCheckDesignReply(many(), {}, head) as Record<string, any>;
    expect(r.issues).toBeUndefined();
    expect(r.issuesOmitted).toBe(37);
    expect(r.errors).toHaveLength(ERRORS_ALWAYS);
    for (const e of r.errors) {
      expect(e.severity).toBe("error");
      expect(typeof e.message).toBe("string");
      expect(typeof e.detail).toBe("string");
      expect(e.location).toBeDefined();
      expect(e.kind).toBe("screen-no-layout");
    }
  });

  it("種類ごとのまとめは、件数の多い順で、名前・件数・入った版・代表の 1 件・直し方を持つ", () => {
    const r = buildCheckDesignReply(many(), { since: "2000-01-01" }, head) as Record<string, any>;
    expect(r.kinds.map((k: any) => [k.kind, k.count])).toEqual([["expr-syntax", 30], ["screen-no-layout", 7]]);
    for (const k of r.kinds) {
      expect(k.name).toBeTruthy();
      expect(k.since).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(k.example.message).toBeTruthy();
      expect(k.howTo).toBeTruthy();
      expect(k.open).toEqual({ kind: k.kind });
    }
    expect(r.kinds[0].bulk).toBeTruthy(); // 同じ種類が多いときの、まとめて直す案内
  });

  it("kind・designId で絞ると、その指摘を 1 件ずつ返す。少ないときと all: true も返す", () => {
    const byKind = buildCheckDesignReply(many(), { kind: "screen-no-layout" }, head) as Record<string, any>;
    expect(byKind.issues).toHaveLength(7);
    expect(byKind.issues[0].hint).toMatch(/set_screen_layout/);
    expect(byKind.issues[0].key).toBeUndefined();
    const byArray = buildCheckDesignReply(many(), { kind: ["screen-no-layout", "expr-syntax"] }, head) as Record<string, any>;
    expect(byArray.issues).toHaveLength(37);
    const byDesign = buildCheckDesignReply(many(), { designId: "f1" }, head) as Record<string, any>;
    expect(byDesign.issues).toHaveLength(10);
    expect(byDesign.issues.every((i: DocIssue) => i.ref?.id === "f1")).toBe(true);
    const all = buildCheckDesignReply(many(), { all: true }, head) as Record<string, any>;
    expect(all.issues).toHaveLength(37);
    const few = buildCheckDesignReply(many().slice(0, LIST_ALL_UP_TO), {}, head) as Record<string, any>;
    expect(few.issues).toHaveLength(LIST_ALL_UP_TO);
    // 情報は includeInfo のときだけ
    expect((buildCheckDesignReply(many(), { all: true, includeInfo: true }, head) as Record<string, any>).issues).toHaveLength(38);
  });

  it("引数の誤りは、直し方の分かる文で断る (INTERNAL にしない)", () => {
    expect(() => buildCheckDesignReply(many(), { since: "12/01" }, head)).toThrow(McpError);
    expect(() => buildCheckDesignReply(many(), { since: "12/01" }, head)).toThrow(/YYYY-MM-DD/);
    expect(() => buildCheckDesignReply(many(), { kind: "no-such" }, head)).toThrow(/検査の種類はありません。いま指摘のある種類: .*expr-syntax/);
  });

  it("定義にある種類で指摘が 0 件なら断らず、issues: [] と ok・summary を返す (直し終えて同じ引数で確かめられる)", () => {
    const empty = buildCheckDesignReply([], { kind: "screen-no-layout" }, head) as Record<string, any>;
    expect(empty.ok).toBe(true);
    expect(empty.summary).toEqual({ error: 0, warning: 0, info: 0 });
    expect(empty.issues).toEqual([]);
    // 指摘はあるが、その種類だけ 0 件のときも同じ
    const none = buildCheckDesignReply(many(), { kind: "table-index" }, head) as Record<string, any>;
    expect(none.issues).toEqual([]);
    expect(none.ok).toBe(false);
    expect(none.kinds).toEqual([]);
  });

  it("何も覚えない: 同じ指摘・同じ引数なら同じ返り", () => {
    expect(JSON.stringify(buildCheckDesignReply(many(), { since: "2026-12-01" }, head))).toBe(JSON.stringify(buildCheckDesignReply(many(), { since: "2026-12-01" }, head)));
  });
});
