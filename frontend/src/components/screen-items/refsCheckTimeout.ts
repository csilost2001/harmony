/**
 * 項目 ID の参照の確かめ (checkScreenItemRefs) を待つ長さ (#1768)。答えが来ない (通信が切れた・サーバが遅い) まま、切り替え・保存が
 * 固まらないようにする。過ぎたら、改名せずに ID を元に戻す (ScreenItemsView)
 */
/** 項目 ID の参照の確かめを待つ長さ。これを過ぎても答えが来なければ、改名せずに ID を元に戻す */
export const REFS_CHECK_TIMEOUT_MS = 10_000;
/** 待っていることを出すまでの長さ */
export const REFS_WAIT_NOTE_MS = 800;
let refsCheckTimeoutOverride: number | null = null;
export function refsCheckTimeoutMs(): number { return refsCheckTimeoutOverride ?? REFS_CHECK_TIMEOUT_MS; }
/** 試験用: 参照の確かめを待つ長さを変える (null で戻す) */
export function __setRefsCheckTimeoutForTest(ms: number | null): void { refsCheckTimeoutOverride = ms; }
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("参照の確かめの答えが来ません")), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

