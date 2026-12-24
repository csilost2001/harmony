/**
 * 直す前の版の画面の編集の続きの数え方 (#1768 仕様 4.4。U-3 のブラウザなしの分)。
 * 候補 0・1・2・3 件以上 / 同じページのブラウザの分とサーバの分の中身が同じ・違う / デザインと項目定義の中身が同じ /
 * 印の分からないセッション / 中身が原本と同じ・違う・比べられない / 引き継ぎ済み / 別のタブの下書き / 写す先 / 期限 / 原本の変わり
 */
import { describe, it, expect } from "vitest";
import {
  collectLegacyCandidates, copyTargetForUnchosen, legacyBaseChanged, legacyChangeText, legacyChanges, legacyContentHash,
  legacySessionExpiresAt, overlappingChanges, type LegacyInputSession,
} from "./legacyScreenDrafts";

const original = {
  screenId: "s1", updatedAt: "2026-12-01T00:00:00.000Z",
  items: [{ id: "name", label: "氏名", type: "string" }, { id: "tel", label: "電話", type: "string" }],
  layout: { version: 1, nodes: [{ id: "h", type: "heading", props: { text: "顧客" } }, { id: "form", type: "form", children: [{ id: "name", type: "field", itemRef: "name" }] }] },
};
type Doc = typeof original;
const withLabel = (label: string, base: Doc = original): Doc => ({ ...structuredClone(base), items: [{ ...base.items[0], label }, base.items[1]] });
const withHeading = (text: string, base: Doc = original): Doc => {
  const d = structuredClone(base);
  (d.layout.nodes[0] as { props: { text: string } }).props.text = text;
  return d;
};
const session = (id: string, origin: string | undefined, payload: unknown, lastActivityAt: string | null = null, hasEditor = true): LegacyInputSession => ({ id, origin, payload, lastActivityAt, hasEditor });
const none = { localLayout: null, localItems: null, sessions: [] as LegacyInputSession[] };

describe("collectLegacyCandidates", () => {
  it("0 件: 何も無い。中身が原本と同じものは数えず、片づけてよいものとして返す", () => {
    expect(collectLegacyCandidates({ original, ...none }).candidates).toEqual([]);
    const r = collectLegacyCandidates({ original, ...none, localLayout: structuredClone(original), sessions: [session("es1", "screen-items", structuredClone(original))] });
    expect(r.candidates).toEqual([]);
    expect(r.sameAsOriginal).toEqual([{ kind: "local", page: "layout" }, expect.objectContaining({ kind: "session", sessionId: "es1", page: "items" })]);
  });

  it("1 件: 同じページのブラウザの分とサーバの分の中身が同じなら 1 つ (時刻はサーバの分)", () => {
    const d = withLabel("お名前");
    const r = collectLegacyCandidates({ original, ...none, localLayout: d, sessions: [session("es1", "screen-layout", structuredClone(d), "2026-12-20T15:04:00.000Z")] });
    expect(r.candidates).toHaveLength(1);
    expect(r.candidates[0]).toMatchObject({ label: "デザインの続き", lastActivityAt: "2026-12-20T15:04:00.000Z" });
    expect(r.candidates[0].sources.map((s) => s.kind)).toEqual(["local", "session"]);
    expect(legacyChangeText(r.candidates[0].changes)).toBe("変えた所 1 件 (項目 1)");
  });

  it("同じページの 2 つの中身が違えば 2 つ (このブラウザの分・サーバの分と書き分ける)", () => {
    const r = collectLegacyCandidates({ original, ...none, localItems: withLabel("A"), sessions: [session("es1", "screen-items", withLabel("B"), "2026-12-21T09:12:00.000Z")] });
    expect(r.candidates.map((c) => c.label)).toEqual(["項目定義の続き (サーバの分)", "項目定義の続き (このブラウザの分)"]);
  });

  it("デザインと項目定義の中身が同じなら 1 つ (「デザインと項目定義の続き」)", () => {
    const d = withLabel("お名前");
    const r = collectLegacyCandidates({ original, ...none, localLayout: d, localItems: structuredClone(d) });
    expect(r.candidates).toHaveLength(1);
    expect(r.candidates[0].label).toBe("デザインと項目定義の続き");
  });

  it("まとめる前の 2 つのタブが別々に持っていた変更は、どちらも候補に出す (片方だけを自動で選ばない)", () => {
    const r = collectLegacyCandidates({ original, ...none, localLayout: withHeading("デザインで直した"), localItems: withLabel("項目定義で直した") });
    expect(r.candidates).toHaveLength(2);
    expect(r.candidates.map((c) => c.label).sort()).toEqual(["デザインの続き", "項目定義の続き"]);
  });

  it("別のブラウザのタブが書いた下書きも、候補に出す (別のタブの分)", () => {
    const r = collectLegacyCandidates({ original, ...none, localItems: withLabel("このタブ"), localOthers: [{ page: "items", tab: "tab-b", payload: withLabel("別のタブ") }] });
    expect(r.candidates).toHaveLength(2);
    expect(r.candidates.map((c) => c.label).sort()).toEqual(["項目定義の続き (このブラウザの分)", "項目定義の続き (別のタブの分)"]);
  });

  it("3 件以上 (4 つの中身がみな違う): 最後の操作の新しい順。時刻の分からない候補は最後 (変えた所の多い順)", () => {
    const many = withHeading("見出し 2", withLabel("C"));
    const r = collectLegacyCandidates({
      original, localLayout: withLabel("A"), localItems: many,
      sessions: [session("s-old", "screen-layout", withLabel("B"), "2026-12-20T15:04:00.000Z"), session("s-new", "screen-items", withLabel("D"), "2026-12-21T09:12:00.000Z")],
    });
    expect(r.candidates).toHaveLength(4);
    expect(r.candidates.map((c) => c.lastActivityAt)).toEqual(["2026-12-21T09:12:00.000Z", "2026-12-20T15:04:00.000Z", null, null]);
    expect(r.candidates[2].payload).toEqual(many); // 時刻の分からない 2 つは、変えた所の多い方が上
    expect(overlappingChanges(r.candidates, (id) => (id === "name" ? "氏名" : id))).toEqual(["項目『氏名』"]);
  });

  it("印の分からないセッションは「どのページか分からない続き」", () => {
    const r = collectLegacyCandidates({ original, ...none, sessions: [session("es1", undefined, withLabel("X"))] });
    expect(r.candidates[0].label).toBe("どのページか分からない続き");
  });

  it("比べられない (中身が届いていない・原本が読めない) ものは、原本と違うとみなし、ほかとまとめない", () => {
    const r = collectLegacyCandidates({ original, ...none, sessions: [session("a", "screen-items", null), session("b", "screen-items", null)] });
    expect(r.candidates).toHaveLength(2);
    expect(r.candidates[0].changes).toBeNull();
    expect(legacyChangeText(null)).toBe("変えた所 (比べられません)");
    const noOrig = collectLegacyCandidates({ original: null, ...none, localItems: structuredClone(original) });
    expect(noOrig.candidates).toHaveLength(1);
    expect(noOrig.sameAsOriginal).toEqual([]);
  });

  it("引き継ぎ済みの中身は候補に出さない (下書きは消さない)", () => {
    const d = withLabel("引き継いだ");
    const r = collectLegacyCandidates({ original, ...none, localItems: d, localLayout: withHeading("残り"), adopted: new Set([legacyContentHash(d)]) });
    expect(r.candidates).toHaveLength(1);
    expect(r.candidates[0].label).toBe("デザインの続き");
    expect(r.sameAsOriginal).toEqual([]);
  });
});

describe("legacyChanges", () => {
  it("項目・部品・画面の設定の変わった所を数える (部品の子は別に数える)", () => {
    const d = withHeading("新しい見出し", withLabel("お名前"));
    (d as Record<string, unknown>).refreshIntervalSeconds = 30;
    expect(legacyChanges(original, d)).toEqual({ items: ["name"], nodes: ["h"], settings: true });
  });
  it("並べ替えだけ (中身は同じ) は「部品の並び」1 つ", () => {
    const d = structuredClone(original);
    d.layout.nodes.reverse();
    expect(legacyChanges(original, d)).toEqual({ items: [], nodes: ["(部品の並び)"], settings: false });
  });
});

describe("copyTargetForUnchosen (選ばなかった・選んだ候補のうち、中身がサーバにだけあるものの写す先)", () => {
  const c = (sources: Array<{ kind: "local"; page: "layout" | "items" } | { kind: "session"; page: "layout" | "items" | "unknown"; sessionId: string; lastActivityAt: null; expiresAt: null }>, payload: unknown = withLabel("X")) =>
    ({ key: "k", sources, payload, lastActivityAt: null, changes: null, label: "" });
  it("空いている同じページの名前に写す。ブラウザの分を持つ候補は写さない", () => {
    expect(copyTargetForUnchosen(c([{ kind: "session", page: "items", sessionId: "s", lastActivityAt: null, expiresAt: null }]), { layout: null, items: null })).toBe("items");
    expect(copyTargetForUnchosen(c([{ kind: "local", page: "items" }]), { layout: null, items: null })).toBeNull();
  });
  it("同じ名前に別の中身があれば上書きしない (どちらが新しいか分からない)。同じ中身なら写さない", () => {
    const s = [{ kind: "session" as const, page: "items" as const, sessionId: "s", lastActivityAt: null, expiresAt: null }];
    expect(copyTargetForUnchosen(c(s), { layout: null, items: withLabel("別") })).toBeNull();
    expect(copyTargetForUnchosen(c(s, withLabel("同じ")), { layout: null, items: withLabel("同じ") })).toBeNull();
  });
  it("どのページか分からない続きは、空いている方へ (デザイン → 項目定義)", () => {
    const s = [{ kind: "session" as const, page: "unknown" as const, sessionId: "s", lastActivityAt: null, expiresAt: null }];
    expect(copyTargetForUnchosen(c(s), { layout: null, items: null })).toBe("layout");
    expect(copyTargetForUnchosen(c(s), { layout: withLabel("別"), items: null })).toBe("items");
  });
});

describe("legacySessionExpiresAt (期限の知らせ)", () => {
  it("編集する人がいないときだけ、最後の操作 + 期限の日数", () => {
    expect(legacySessionExpiresAt("2026-12-21T09:12:00.000Z", false, 2)).toBe("2026-12-23T09:12:00.000Z");
    expect(legacySessionExpiresAt("2026-12-21T09:12:00.000Z", true, 2)).toBeNull();
    expect(legacySessionExpiresAt(null, false, 2)).toBeNull();
  });
});

describe("legacyBaseChanged (続きを作ったあとに原本が変わったか)", () => {
  it("下書きの元の更新日時と今の原本の更新日時が違えば知らせる。同じ・分からないなら知らせない", () => {
    expect(legacyBaseChanged({ ...original, updatedAt: "2026-12-22T00:00:00.000Z" }, withLabel("X"))).toEqual({ draftBase: original.updatedAt, current: "2026-12-22T00:00:00.000Z" });
    expect(legacyBaseChanged(original, withLabel("X"))).toBeNull();
    expect(legacyBaseChanged(original, { items: [] })).toBeNull();
  });
});
