/**
 * 「前回の編集の続き」を中身で決める (#1764 の 2)。同じ・違う・比べられない (違うとみなす)。
 */
import { describe, it, expect, beforeEach } from "vitest";
import { judgeLeftover, othersEditingState, rememberEditSessionOrigin, resumeBannerText, type LeftoverSession } from "./editSessionHints";

const ME = "me";
const original = { id: "t1", name: "受注", columns: [{ id: "c1", name: "ID" }], updatedAt: "2026-01-01T00:00:00Z" };
const mine = (over: Partial<LeftoverSession> = {}): LeftoverSession => ({ id: "es-1", state: "Active", participants: { [ME]: { role: "Edit" } }, sequence: 2, saveHistory: [{ sequence: 2 }], payload: original, ...over });

beforeEach(() => { sessionStorage.clear(); });

describe("judgeLeftover", () => {
  it("続きが無い", () => {
    expect(judgeLeftover({ sessions: [], mySessionId: ME, original, localDraft: null })).toEqual({ kind: "none" });
  });

  it("同じ: 保存したまま残ったセッション (更新日時だけ違う) は同じ。閉じてよい", () => {
    const r = judgeLeftover({ sessions: [mine({ payload: { ...original, updatedAt: "2026-12-24T00:00:00Z" } })], mySessionId: ME, original, localDraft: null });
    expect(r).toEqual({ kind: "same", discardIds: ["es-1"], localDraftSame: false });
  });

  it("同じ: 下書きを 1 度も送っていないセッション・原本と同じブラウザの下書き", () => {
    const r = judgeLeftover({ sessions: [mine({ payload: null, sequence: 0, saveHistory: [] })], mySessionId: ME, original, localDraft: structuredClone(original) });
    expect(r).toEqual({ kind: "same", discardIds: ["es-1"], localDraftSame: true });
  });

  it("違う: このブラウザの下書きが違えば、その変更の件数。続けるのは、このブラウザの下書き", () => {
    const draft = { ...original, name: "受注 (改)", columns: [...original.columns, { id: "c2", name: "日付" }] };
    const r = judgeLeftover({ sessions: [mine()], mySessionId: ME, original, localDraft: draft });
    expect(r).toMatchObject({ kind: "different", count: 2, canDiscard: true, sessionIds: ["es-1"] });
    expect((r as { resumeSessionId?: string }).resumeSessionId).toBeUndefined();
  });

  it("違う: サーバの下書きだけが違えば、そのセッションに入り直して続ける", () => {
    const r = judgeLeftover({ sessions: [mine({ payload: { ...original, name: "受注 (改)" }, sequence: 3 })], mySessionId: ME, original, localDraft: null });
    expect(r).toMatchObject({ kind: "different", count: 1, canDiscard: true, resumeSessionId: "es-1" });
  });

  it("比べられない: 原本を読めていない・中身が届いていない変更がある → 違うとみなす (件数は分からない)", () => {
    expect(judgeLeftover({ sessions: [mine()], mySessionId: ME, original: null, localDraft: null })).toMatchObject({ kind: "different", count: null });
    expect(judgeLeftover({ sessions: [mine({ payload: null, sequence: 4, saveHistory: [{ sequence: 1 }] })], mySessionId: ME, original, localDraft: null })).toMatchObject({ kind: "different", count: null });
  });

  it("見ているだけ (View) で入っているセッションは、続きではない (ほかの人の編集)", () => {
    const viewer = mine({ participants: { [ME]: { role: "View" }, other: { role: "Edit" } }, payload: { ...original, name: "ほかの人" } });
    expect(judgeLeftover({ sessions: [viewer], mySessionId: ME, original, localDraft: null })).toEqual({ kind: "none" });
  });

  it("origin を渡すページ: もう片方のページのセッションは見ない。どのページか分からず違う中身があれば「続ける」だけ", () => {
    rememberEditSessionOrigin("es-design", "screen-layout");
    const other = mine({ id: "es-design", payload: { ...original, name: "デザイン" }, sequence: 3 });
    expect(judgeLeftover({ sessions: [other], mySessionId: ME, origin: "screen-items", original, localDraft: null })).toEqual({ kind: "none" });
    const unknown = mine({ id: "es-unknown", payload: { ...original, name: "どこか" }, sequence: 3 });
    expect(judgeLeftover({ sessions: [unknown], mySessionId: ME, origin: "screen-items", original, localDraft: null })).toMatchObject({ kind: "different", canDiscard: false, sessionIds: [] });
    // どのページか分からないセッションは、同じ中身でも閉じない
    const unknownSame = mine({ id: "es-unknown", sequence: 3, saveHistory: [] });
    expect(judgeLeftover({ sessions: [unknownSame], mySessionId: ME, origin: "screen-items", original, localDraft: null })).toEqual({ kind: "same", discardIds: [], localDraftSame: false });
  });

  it("このページで編集中のまま開いているセッション (タブを閉じずに移った) は、中身が同じでも比べられないとみなす (#1764 の条件)", () => {
    const r = judgeLeftover({ sessions: [mine()], mySessionId: ME, original, localDraft: null, liveSessionIds: new Set(["es-1"]) });
    expect(r).toMatchObject({ kind: "different", count: null, canDiscard: true });
    // タブを閉じた・読み込み直した (編集中の印が無い) なら、中身で比べて同じ
    expect(judgeLeftover({ sessions: [mine()], mySessionId: ME, original, localDraft: null, liveSessionIds: new Set() }).kind).toBe("same");
  });

  it("このブラウザの下書きとサーバの下書きの両方があり、中身が違えば、その印 (otherDraftSessionId) を付ける (#1764 の条件)", () => {
    const local = { ...original, name: "このブラウザ" };
    const server = mine({ payload: { ...original, name: "サーバ" }, sequence: 3 });
    expect(judgeLeftover({ sessions: [server], mySessionId: ME, original, localDraft: local })).toMatchObject({ kind: "different", otherDraftSessionId: "es-1" });
    // 同じ中身なら付けない
    const same = mine({ payload: local, sequence: 3 });
    expect((judgeLeftover({ sessions: [same], mySessionId: ME, original, localDraft: local }) as { otherDraftSessionId?: string }).otherDraftSessionId).toBeUndefined();
  });

  it("このブラウザの下書きが原本と同じで、サーバの下書きだけが違う: 2 つの下書きどうしは違うので、黙って片方を選ばない (サーバの下書きで続け、このブラウザの下書きもあると印を付ける。指摘 1)", () => {
    const r = judgeLeftover({ sessions: [mine({ payload: { ...original, name: "サーバ" }, sequence: 3 })], mySessionId: ME, original, localDraft: structuredClone(original) });
    expect(r).toMatchObject({ kind: "different", count: 1, continueWith: "server", resumeSessionId: "es-1", otherDraft: "local" });
  });

  it("両方の下書きが同じ中身なら、印を付けない", () => {
    const local = { ...original, name: "同じ変更" };
    const r = judgeLeftover({ sessions: [mine({ payload: local, sequence: 3 })], mySessionId: ME, original, localDraft: structuredClone(local) });
    expect(r).toMatchObject({ kind: "different", continueWith: "local" });
    expect((r as { otherDraft?: string }).otherDraft).toBeUndefined();
  });

  describe("同じブラウザの別のタブが書いた共有の下書き (下書きの欄はタブで共有。指摘 3・条件)", () => {
    const draftOfOtherTab = { ...original, name: "別のタブの変更" };
    const shared = (owner: "editing" | "closed" | "unknown") => ({ content: draftOfOtherTab, owner });

    it("書いたタブがつながっている (編集中): 自分の続きとして使わず、消さない。黙って隠さず、知らせだけを出す", () => {
      const r = judgeLeftover({ sessions: [], mySessionId: ME, original, localDraft: null, otherDrafts: [shared("editing")] });
      expect(r).toMatchObject({ kind: "different", heldOnly: true, localDraftHeld: true, keepLocalDraft: true, canDiscard: false, count: 1 });
      expect(judgeLeftover({ sessions: [mine()], mySessionId: ME, original, localDraft: null, otherDrafts: [shared("editing")] })).toMatchObject({ heldOnly: true });
      expect(judgeLeftover({ sessions: [mine({ payload: { ...original, name: "自分" }, sequence: 3 })], mySessionId: ME, original, localDraft: null, otherDrafts: [shared("editing")] }))
        .toMatchObject({ kind: "different", continueWith: "server", localDraftHeld: true, keepLocalDraft: false });
      expect(judgeLeftover({ sessions: [], mySessionId: ME, original, localDraft: null, otherDrafts: [{ content: original, owner: "editing" }] })).toEqual({ kind: "none" });
    });

    it("書いたタブが閉じた: 前回の続きとして使う (続けると引き継ぎ、捨てるとその欄を消す)", () => {
      expect(judgeLeftover({ sessions: [], mySessionId: ME, original, localDraft: null, otherDrafts: [shared("closed")] }))
        .toMatchObject({ kind: "different", continueWith: "local", adoptShared: true, adoptIndex: 0, keepLocalDraft: false, localDraftMaybeOthers: false });
      // 編集中のタブの下書きと、閉じたタブの下書きの両方: 閉じたタブの方を続きとして使い、編集中の方は知らせる
      expect(judgeLeftover({ sessions: [], mySessionId: ME, original, localDraft: null, otherDrafts: [shared("editing"), { content: { ...original, name: "閉じたタブ" }, owner: "closed" }] }))
        .toMatchObject({ kind: "different", adoptShared: true, adoptIndex: 1, localDraftHeld: true });
      // 閉じたタブの下書きが 2 つ: 1 つ目を続きにし、ほかにも残っていることを数える (どのタブの分も見つかる)
      expect(judgeLeftover({ sessions: [], mySessionId: ME, original, localDraft: null, otherDrafts: [shared("closed"), { content: { ...original, name: "閉じたタブ 2" }, owner: "closed" }] }))
        .toMatchObject({ kind: "different", adoptIndex: 0, moreLeftovers: 1 });
      // このタブの下書きで続けるときも、閉じたタブの下書きが残っていることを数える
      expect(judgeLeftover({ sessions: [], mySessionId: ME, original, localDraft: { ...original, name: "このタブ" }, otherDrafts: [shared("closed")] }))
        .toMatchObject({ kind: "different", continueWith: "local", moreLeftovers: 1 });
      // このタブの下書きが原本と同じ (中身が無い) なら、閉じたタブの下書きを続きとして使う
      expect(judgeLeftover({ sessions: [], mySessionId: ME, original, localDraft: structuredClone(original), otherDrafts: [shared("closed")] }))
        .toMatchObject({ kind: "different", adoptShared: true, adoptIndex: 0 });
    });

    it("閉じたタブの下書きのうち、原本と違う中身の欄を先に続きに選ぶ。原本と同じ欄は片づける (指摘 6)", () => {
      const r = judgeLeftover({ sessions: [], mySessionId: ME, original, localDraft: null, otherDrafts: [{ content: structuredClone(original), owner: "closed" }, { content: { ...original, name: "閉じたタブ B" }, owner: "closed" }] });
      expect(r).toMatchObject({ kind: "different", adoptIndex: 1, sameOtherIndexes: [0] });
      expect((r as { moreLeftovers?: number }).moreLeftovers).toBeUndefined();
    });

    it("見分けられない: 使うが消さない側に倒し、別のタブのものかもしれないと印を付ける", () => {
      expect(judgeLeftover({ sessions: [], mySessionId: ME, original, localDraft: null, otherDrafts: [shared("unknown")] }))
        .toMatchObject({ kind: "different", adoptShared: true, keepLocalDraft: true, localDraftMaybeOthers: true });
    });

    it("このタブの下書きがあれば、そちらを使い、別のタブの欄には触らない", () => {
      const r = judgeLeftover({ sessions: [], mySessionId: ME, original, localDraft: { ...original, name: "このタブ" }, otherDrafts: [shared("closed")] });
      expect(r).toMatchObject({ kind: "different", continueWith: "local" });
      expect((r as { adoptShared?: boolean }).adoptShared).toBeUndefined();
    });

    it("つながっている編集者の見分け (一覧の参加者の connected)", () => {
      const s = (connected?: boolean): LeftoverSession => ({ id: "x", state: "Active", participants: { other: { role: "Edit", ...(connected === undefined ? {} : { connected }) } } });
      expect(othersEditingState([s(true)], ME)).toBe("yes");
      expect(othersEditingState([s(false)], ME)).toBe("no");
      expect(othersEditingState([s()], ME)).toBe("unknown");
    });
  });

  it("帯の文", () => {
    expect(resumeBannerText(3)).toBe("保存していない変更が 3 件あります");
    expect(resumeBannerText(null)).toBe("保存していない変更があります");
  });
});
