/**
 * 保存の状態の見える化 (UI 改善提案 第 5 弾 #83)。編集中の内容は、サーバに「下書き」として置かれ、「保存」で初めて原本に書かれる。
 * 下書きを最後にサーバへ送った時刻と、原本を最後に保存した時刻を、画面の保存ボタンのそばに出すための記録。
 * 原本を勝手に書き換える自動保存ではない (明示保存モデルのまま)。
 */
import { useSyncExternalStore } from "react";

export interface SaveStatus {
  /** 下書きを最後にサーバへ送った時刻 (ms)。まだ送っていなければ null */
  draftAt: number | null;
  /** 原本を最後に保存した時刻 (ms) */
  savedAt: number | null;
  /** 下書きを送るのに失敗している (次の成功まで) */
  draftFailed: boolean;
}

let state: SaveStatus = { draftAt: null, savedAt: null, draftFailed: false };
const listeners = new Set<() => void>();
// 通知は、少し遅らせる (応答を受け取った処理の中で、画面を同期して描き直さない。直接 listeners を呼ぶと、保存の直後のドラッグ操作などが乱れた)
const emit = (next: SaveStatus) => { state = next; setTimeout(() => listeners.forEach((l) => l()), 0); };

export const saveStatus = {
  draftSynced(at = Date.now()): void { emit({ ...state, draftAt: at, draftFailed: false }); },
  draftFailed(): void { if (!state.draftFailed) emit({ ...state, draftFailed: true }); },
  /** 原本を保存した (下書きの記録は、新しい編集が始まるまで空にする) */
  saved(at = Date.now()): void { emit({ draftAt: null, savedAt: at, draftFailed: false }); },
  reset(): void { emit({ draftAt: null, savedAt: null, draftFailed: false }); },
  get(): SaveStatus { return state; },
};

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useSaveStatus = (): SaveStatus => useSyncExternalStore(subscribe, () => state, () => state);

/** 「12:03」のような時刻 */
export function clockLabel(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * 保存ボタンのそばに出す、状態の文。
 * 接続が切れているあいだ (connected が false) は、「保存済み」「原本と同じ」と出さない (#1764。打った変更は、このブラウザの下書きに残り、
 * つなぎ直すとサーバへ送り直す。保存は、つなぎ直してから)
 */
export function describeSaveStatus(dirty: boolean | undefined, s: SaveStatus, connected = true): { text: string; tone: "ok" | "warn" | "muted" } {
  if (!connected) {
    return dirty === false
      ? { text: "サーバとの接続が切れています (つなぎ直しています…)", tone: "warn" }
      : { text: "サーバとの接続が切れています / 変更はこのブラウザに残っています (つなぎ直すと送ります)", tone: "warn" };
  }
  if (dirty === false) return { text: s.savedAt ? `原本と同じ (${clockLabel(s.savedAt)} に保存)` : "原本と同じ", tone: "muted" };
  if (s.draftFailed) return { text: "原本に未反映 / 下書きをサーバへ送れていません", tone: "warn" };
  if (s.draftAt) return { text: `原本に未反映 / 下書きは ${clockLabel(s.draftAt)} にサーバへ保存済み`, tone: "ok" };
  return { text: "原本に未反映 / 下書きを送っています…", tone: "muted" };
}
