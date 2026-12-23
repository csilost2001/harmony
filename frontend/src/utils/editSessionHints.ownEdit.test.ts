/**
 * 「前回の編集の続き」になる自分のセッションの選び方 (#1762)。窓を出す判断 (11 画面) と、窓の「破棄」が使う。
 */
import { describe, it, expect, beforeEach } from "vitest";
import { ownEditSessions, hasUnsavedOwnSession, rememberEditSessionOrigin, editSessionOrigin, resumeChoice } from "./editSessionHints";

const s = (id: string, who: Record<string, "Edit" | "View">, state = "Active", sequence = 2) => ({
  id, state, sequence, saveHistory: [] as Array<{ sequence?: number }>,
  participants: Object.fromEntries(Object.entries(who).map(([k, role]) => [k, { sessionId: k, role }])),
});

beforeEach(() => { sessionStorage.clear(); });

describe("ownEditSessions (#1762)", () => {
  it("見ているだけ (View) で入っているセッション (ほかの人の編集) は選ばない", () => {
    expect(ownEditSessions([s("es-1", { someone: "Edit", me: "View" })], "me")).toEqual([]);
    expect(hasUnsavedOwnSession([s("es-1", { someone: "Edit", me: "View" })], "me")).toBe(false);
  });

  it("自分の編集と、見ているだけのほかの人の編集が両方あれば、自分の分だけを選ぶ", () => {
    const list = [s("es-mine", { me: "Edit" }), s("es-theirs", { someone: "Edit", me: "View" }), s("es-other", { someone: "Edit" })];
    expect(ownEditSessions(list, "me").map((x) => x.id)).toEqual(["es-mine"]);
  });

  it("終わったセッションは選ばない", () => {
    expect(ownEditSessions([s("es-1", { me: "Edit" }, "Discarded")], "me")).toEqual([]);
  });

  it("origin を渡すと、そのページで作ったセッションだけを選ぶ。どのページか分からないものは選ばない", () => {
    rememberEditSessionOrigin("es-design", "screen-layout");
    rememberEditSessionOrigin("es-items", "screen-items");
    const list = [s("es-design", { me: "Edit" }), s("es-items", { me: "Edit" }), s("es-unknown", { me: "Edit" })];
    expect(ownEditSessions(list, "me", "screen-items").map((x) => x.id)).toEqual(["es-items"]);
    expect(ownEditSessions(list, "me", "screen-layout").map((x) => x.id)).toEqual(["es-design"]);
    // origin を渡さないページ (1 つの資源を 1 つのページで編集する) は、これまでどおり全部
    expect(ownEditSessions(list, "me").map((x) => x.id)).toEqual(["es-design", "es-items", "es-unknown"]);
  });

  it("作ったページは、読み込み直しても (sessionStorage に) 残る。新しいものから 200 件まで", () => {
    for (let i = 0; i < 205; i++) rememberEditSessionOrigin(`es-${i}`, "screen-items");
    expect(editSessionOrigin("es-204")).toBe("screen-items");
    expect(editSessionOrigin("es-5")).toBe("screen-items");
    expect(editSessionOrigin("es-4")).toBeUndefined();
  });
});

describe("resumeChoice (#1762)", () => {
  it("どのページで作ったか分からない下書きに変更が残っていれば、窓を出して「続ける」だけにする (黙って出さないにしない)", () => {
    expect(resumeChoice([s("es-unknown", { me: "Edit" })], "me", "screen-items")).toEqual({ show: true, canDiscard: false });
  });
  it("このページの下書きがあれば、破棄も出す。もう片方のページの下書きだけなら、ここでは出さない", () => {
    rememberEditSessionOrigin("es-items", "screen-items");
    rememberEditSessionOrigin("es-design", "screen-layout");
    expect(resumeChoice([s("es-items", { me: "Edit" }), s("es-unknown", { me: "Edit" })], "me", "screen-items")).toEqual({ show: true, canDiscard: true });
    expect(resumeChoice([s("es-design", { me: "Edit" })], "me", "screen-items")).toEqual({ show: false, canDiscard: false });
  });
  it("保存したまま (変更なし) の分からない下書き・見ているだけのセッションでは出さない", () => {
    const saved = { ...s("es-unknown", { me: "Edit" }), saveHistory: [{ sequence: 2 }] };
    expect(resumeChoice([saved], "me", "screen-items").show).toBe(false);
    expect(resumeChoice([s("es-theirs", { someone: "Edit", me: "View" })], "me", "screen-items").show).toBe(false);
  });
});
