/**
 * タブごとの下書き (#1764)。持ち主でないタブが書いた欄も、そのタブを閉じたあとに見つけられる (一覧の「●」・ダッシュボード・
 * 別のタブの続き) こと、共有の欄を持ち主だけが消すこと
 */
import { describe, it, expect, beforeEach } from "vitest";
import {
  saveTabDraft, loadTabDraft, clearTabDraft, hasDraft, listAllDrafts, listOtherTabDrafts, adoptOtherTabDraft, clearOtherTabDraft, clearDraft, draftOwner, loadDraft,
} from "./draftStorage";

beforeEach(() => { localStorage.clear(); });

describe("タブごとの下書き", () => {
  it("A が共有の欄を持ち、B は自分の欄に書く。B の欄は一覧の「●」・ダッシュボードに出て、ほかのタブ (C) からも見える", () => {
    saveTabDraft("table", "t1", "A", { name: "A" });
    saveTabDraft("table", "t1", "B", { name: "B" });
    expect(draftOwner("table", "t1")).toBe("A");
    expect(loadDraft<{ name: string }>("table", "t1")?.name).toBe("A");
    expect(loadTabDraft<{ name: string }>("table", "t1", "B")?.name).toBe("B");
    // A が保存して自分の下書きを消しても、B の欄は残り、「●」とダッシュボードに出る
    clearTabDraft("table", "t1", "A");
    expect(loadDraft("table", "t1")).toBeNull();
    expect(hasDraft("table", "t1")).toBe(true);
    expect(listAllDrafts().map((d) => [d.kind, d.id])).toEqual([["table", "t1"]]);
    // B が閉じたあと、新しいタブ C から、B の欄が別のタブの下書きとして見える
    const others = listOtherTabDrafts("table", "t1", "C");
    expect(others).toEqual([{ source: { type: "tab", tab: "B" }, content: { name: "B" } }]);
    // 続ける: C が引き継ぐ (B の欄は消え、C の下書きになる)
    adoptOtherTabDraft("table", "t1", "C", others[0].source);
    expect(loadTabDraft<{ name: string }>("table", "t1", "C")?.name).toBe("B");
    expect(listOtherTabDrafts("table", "t1", "C")).toEqual([]);
  });

  it("捨てる (閉じたタブの続き): そのタブの欄だけを消す", () => {
    saveTabDraft("table", "t1", "A", { name: "A" });
    saveTabDraft("table", "t1", "B", { name: "B" });
    clearOtherTabDraft("table", "t1", { type: "tab", tab: "B" });
    expect(loadDraft<{ name: string }>("table", "t1")?.name).toBe("A");
    expect(listOtherTabDrafts("table", "t1", "C").map((d) => d.source)).toEqual([{ type: "shared", tab: "A" }]);
  });

  it("ダッシュボードの「破棄」(clearDraft) は、その設計の下書きをすべて捨てる", () => {
    saveTabDraft("table", "t1", "A", { name: "A" });
    saveTabDraft("table", "t1", "B", { name: "B" });
    clearDraft("table", "t1");
    expect(hasDraft("table", "t1")).toBe(false);
    expect(listAllDrafts()).toEqual([]);
  });
  it("共有の欄がこのタブのものに変わって書いたら、このタブが前に書いた欄 (古い中身) は消す。閉じたあと古い中身が続きに出ない (指摘 5)", () => {
    saveTabDraft("table", "t1", "A", { name: "A1" });
    saveTabDraft("table", "t1", "B", { name: "B-old" }); // A が持ち主なので、B は自分の欄へ
    clearTabDraft("table", "t1", "A"); // A が保存して、共有の欄と持ち主を消した
    // 共有の欄が空いても、B は自分の欄の中身を読む (読み込み直したとき)
    expect(loadTabDraft<{ name: string }>("table", "t1", "B")?.name).toBe("B-old");
    saveTabDraft("table", "t1", "B", { name: "B-new" }); // B が打つ: 共有の欄に書く
    expect(draftOwner("table", "t1")).toBe("B");
    expect(loadTabDraft<{ name: string }>("table", "t1", "B")?.name).toBe("B-new");
    // B が閉じたあと、C から見える閉じたタブの下書きは、新しい中身の 1 つだけ
    expect(listOtherTabDrafts("table", "t1", "C")).toEqual([{ source: { type: "shared", tab: "B" }, content: { name: "B-new" } }]);
  });
});
