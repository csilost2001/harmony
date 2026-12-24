/**
 * 「基本だけ / すべて」(#1766): 覚えた値がある・無い、初めて使うブラウザかどうかで、どちらで始まるか。
 */
import { describe, it, expect, beforeEach } from "vitest";
import {
  FEATURE_LEVEL_KEY, FRESH_BROWSER_KEY, __reinitFeatureLevelForTest, getFeatureLevel, hasUsedBefore, noteWorkspaceCreated, noteWorkspaceEntered, parseFeatureLevel, setFeatureLevel,
} from "./featureLevelStore";

beforeEach(() => { localStorage.clear(); });

describe("見せる機能の範囲 (基本だけ / すべて)", () => {
  it("覚えた値が無ければ「すべて」(すでに使っている人の見え方は変わらない)", () => {
    localStorage.setItem("harmony-open-tabs", "[]");
    __reinitFeatureLevelForTest();
    expect(getFeatureLevel()).toBe("all");
    expect(localStorage.getItem(FRESH_BROWSER_KEY)).toBeNull();
    noteWorkspaceCreated();
    expect(getFeatureLevel()).toBe("all");
    expect(localStorage.getItem(FEATURE_LEVEL_KEY)).toBeNull();
  });

  it("初めて使うブラウザで新しいワークスペースを作ると「基本だけ」で始まり、それを覚える", () => {
    __reinitFeatureLevelForTest();
    expect(getFeatureLevel()).toBe("all");
    expect(localStorage.getItem(FRESH_BROWSER_KEY)).toBe("1");
    // 作る前にほかの保存値が書かれても (タブ・接続など)、印があれば初めてのまま
    localStorage.setItem("harmony-open-tabs", "[]");
    __reinitFeatureLevelForTest();
    noteWorkspaceCreated();
    expect(getFeatureLevel()).toBe("basic");
    expect(localStorage.getItem(FEATURE_LEVEL_KEY)).toBe("basic");
    expect(localStorage.getItem(FRESH_BROWSER_KEY)).toBeNull();
    // 読み直しても「基本だけ」
    __reinitFeatureLevelForTest();
    expect(getFeatureLevel()).toBe("basic");
  });

  it("初めてのブラウザでも、サンプル・既にあるワークスペースを開いて使ったあとに作ったときは「すべて」のまま", () => {
    __reinitFeatureLevelForTest();
    expect(localStorage.getItem(FRESH_BROWSER_KEY)).toBe("1");
    noteWorkspaceEntered();
    expect(localStorage.getItem(FRESH_BROWSER_KEY)).toBeNull();
    // 何週間か使ったあと (読み直しても印は戻らない。ほかの保存値があるため)
    localStorage.setItem("harmony-open-tabs", "[]");
    __reinitFeatureLevelForTest();
    noteWorkspaceCreated();
    expect(getFeatureLevel()).toBe("all");
    expect(localStorage.getItem(FEATURE_LEVEL_KEY)).toBeNull();
  });

  it("覚えた値があれば、初めての印があっても変えない (2 つ目のワークスペースを作っても「すべて」のまま)", () => {
    localStorage.setItem(FEATURE_LEVEL_KEY, "all");
    localStorage.setItem(FRESH_BROWSER_KEY, "1");
    __reinitFeatureLevelForTest();
    noteWorkspaceCreated();
    expect(getFeatureLevel()).toBe("all");
  });

  it("表示の設定で選んだ値を覚え、初めての印は外す", () => {
    __reinitFeatureLevelForTest();
    setFeatureLevel("basic");
    expect(localStorage.getItem(FEATURE_LEVEL_KEY)).toBe("basic");
    setFeatureLevel("all");
    expect(localStorage.getItem(FEATURE_LEVEL_KEY)).toBe("all");
    expect(localStorage.getItem(FRESH_BROWSER_KEY)).toBeNull();
    noteWorkspaceCreated();
    expect(getFeatureLevel()).toBe("all");
  });

  it("保存値の読み方: 知らない値は覚えていない扱い。使ったことの判定は Harmony の名前だけを見る", () => {
    expect(parseFeatureLevel("basic")).toBe("basic");
    expect(parseFeatureLevel("everything")).toBeNull();
    expect(parseFeatureLevel(null)).toBeNull();
    expect(hasUsedBefore([])).toBe(false);
    expect(hasUsedBefore([FRESH_BROWSER_KEY, "other-app"])).toBe(false);
    expect(hasUsedBefore(["harmony.display"])).toBe(true);
    expect(hasUsedBefore(["list-view-mode:screen-list"])).toBe(true);
  });
});
