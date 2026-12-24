/**
 * 見せる機能の範囲 (「基本だけ / すべて」#1766)。ブラウザごとの表示の設定で、設計の原本には関係しない。
 *
 * - 「すべて」: 今までどおり全部を出す (既定。覚えた値が無いときも「すべて」なので、すでに使っている人の見え方は変わらない)
 * - 「基本だけ」: メニューはよく使う 8 項目 + 「すべての機能…」、処理フローのブロックは 8 種 + 「すべてのブロック」、
 *   画面デザイナのめったに使わない設定は「詳しい設定」に畳む。機能は消さない (Ctrl+K はいつも全部を探せる)
 *
 * 「基本だけ」で始まるのは、初めて使うブラウザで、画面から新しいワークスペースを作ったときだけ (`noteWorkspaceCreated`)。
 * 初めて使うブラウザ = このモジュールを読んだとき、Harmony の保存値が 1 つも無い (印 `harmony.freshBrowser` を残し、
 * 作る前に読み直しても初めてのまま扱う)。値は localStorage (`harmony.featureLevel`) に持つ。
 * 仕様: docs/spec/ui-terms.md 4 章
 */
import { useSyncExternalStore } from "react";

export type FeatureLevel = "basic" | "all";

export const FEATURE_LEVEL_LABELS: Record<FeatureLevel, string> = { basic: "基本だけ", all: "すべて" };

export const FEATURE_LEVEL_KEY = "harmony.featureLevel";
export const FRESH_BROWSER_KEY = "harmony.freshBrowser";

/** Harmony が localStorage に書く名前の頭 (これが 1 つでもあれば、このブラウザで使ったことがある) */
const APP_KEY_PREFIXES = ["harmony", "list-view-mode:", "dashboard-", "v3-", "designer-", "flow-project", "gjs-"];

/** 覚えた値を読む。無い・知らない値は null (そのときは「すべて」) */
export function parseFeatureLevel(raw: string | null): FeatureLevel | null {
  return raw === "basic" || raw === "all" ? raw : null;
}

/** 保存値の名前の一覧から、このブラウザで使ったことがあるかを見る (起動の合図の印は数えない) */
export function hasUsedBefore(keys: readonly string[]): boolean {
  return keys.some((k) => k !== FRESH_BROWSER_KEY && APP_KEY_PREFIXES.some((p) => k.startsWith(p)));
}

function storageKeys(): string[] {
  try {
    const out: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k) out.push(k);
    }
    return out;
  } catch {
    return [];
  }
}

function readStored(): FeatureLevel | null {
  try { return parseFeatureLevel(localStorage.getItem(FEATURE_LEVEL_KEY)); } catch { return null; }
}

const listeners = new Set<() => void>();
let current: FeatureLevel = "all";

/** 起動時 (モジュールを読んだとき) に 1 回: 覚えた値を読み、初めてのブラウザなら印を残す */
function init(): void {
  const stored = readStored();
  current = stored ?? "all";
  if (stored) return;
  try {
    if (!hasUsedBefore(storageKeys())) localStorage.setItem(FRESH_BROWSER_KEY, "1");
  } catch {
    /* 保存できないブラウザでは印を残さない (「すべて」のまま) */
  }
}
if (typeof window !== "undefined") init();

function emit(): void { listeners.forEach((l) => l()); }

export function getFeatureLevel(): FeatureLevel { return current; }

/** 「表示の設定」から選ぶ。選んだ値を覚える (初めての印は外す) */
export function setFeatureLevel(level: FeatureLevel): void {
  current = level;
  try {
    localStorage.setItem(FEATURE_LEVEL_KEY, level);
    localStorage.removeItem(FRESH_BROWSER_KEY);
  } catch {
    /* 保存できなくても表示は切り替える */
  }
  emit();
}

/**
 * 画面から新しいワークスペースを作ったときに呼ぶ。初めて使うブラウザで、まだ値を覚えていなければ「基本だけ」にする。
 * それ以外 (使ったことがあるブラウザ・値を覚えている) は何もしない。
 */
export function noteWorkspaceCreated(): void {
  let fresh = false;
  try { fresh = localStorage.getItem(FRESH_BROWSER_KEY) === "1" && readStored() === null; } catch { fresh = false; }
  if (fresh) setFeatureLevel("basic");
}

/**
 * 「すべて表示」「すべてのブロック」を押したか (このタブを開いているあいだだけ覚える。表示の設定は書き換えない)。
 * key: "menu" (メニュー)・"blocks" (処理フローのブロック)
 */
const showAllThisSession = new Set<string>();
export function isShownAllThisSession(key: "menu" | "blocks"): boolean { return showAllThisSession.has(key); }
export function markShownAllThisSession(key: "menu" | "blocks"): void { showAllThisSession.add(key); }
/** 試験用: 「すべて表示」を押す前に戻す */
export function __resetShownAllForTest(): void { showAllThisSession.clear(); }

/**
 * ワークスペースに入ったときに呼ぶ (作った直後を除く。作る道は、入る前に noteWorkspaceCreated を呼ぶ)。
 * サンプル・既にあるワークスペース (共有の backend の 2 人目など) を開いて使い始めたブラウザは、初めてではない:
 * 初めての印を外し、あとで新しいワークスペースを作っても「すべて」のまま (すでに使っている人の見え方を変えない)
 */
export function noteWorkspaceEntered(): void {
  try { localStorage.removeItem(FRESH_BROWSER_KEY); } catch { /* 保存できなくても動作は妨げない */ }
}

/** 試験用: 保存値から読み直す (モジュールの初期化と同じ) */
export function __reinitFeatureLevelForTest(): void { init(); emit(); }

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

export function useFeatureLevel(): FeatureLevel {
  return useSyncExternalStore(subscribe, getFeatureLevel, getFeatureLevel);
}

/** 「基本だけ」か */
export function useBasicOnly(): boolean {
  return useFeatureLevel() === "basic";
}
