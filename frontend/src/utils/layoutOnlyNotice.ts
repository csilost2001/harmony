/**
 * 保存が、直していない所の欄の並びもそろえたときの知らせ (#1847)。サーバが保存した画面にだけ送る (event: layoutOnlyChanges)。
 * 通知 (toast) で「並びだけの変更も含まれる (N か所)」と出す。受け取りは 1 回だけ登録する (ToastHost が何か所にあっても、知らせは 1 つ)。
 */
import { showToast } from "./toast";

export interface LayoutOnlyChangesEvent { notice?: string; files?: Array<{ file: string; places: number }> }

/** 通知の文 (画面の利用者向け。道具の名前は出さない) */
export function layoutOnlyToastText(d: LayoutOnlyChangesEvent): string | null {
  const files = Array.isArray(d?.files) ? d.files.filter((f) => f && typeof f.file === "string" && typeof f.places === "number") : [];
  if (!files.length) return null;
  const shown = files.slice(0, 3).map((f) => `${f.file} (${f.places} か所)`).join("・");
  const more = files.length > 3 ? ` ほか ${files.length - 3} ファイル` : "";
  return `並びだけの変更も含まれます: ${shown}${more}。直していない所の欄の並びも、いまの書き方にそろいました (git の差分に並びの変更も入ります)。分けてコミットするには、直す前に、コマンド npm run format:design -- <ワークスペース> --apply か、AI に頼んで designer__format_design_files (apply: true) で並びだけをそろえてコミットしておきます (画面にはそろえる操作がありません)`;
}

let installed = false;
type Bridge = { onBroadcast: (event: string, handler: (data: unknown) => void) => () => void };

/** 一度だけ受け取りを登録する */
export function installLayoutOnlyNotice(bridge: Bridge): void {
  if (installed) return;
  installed = true;
  bridge.onBroadcast("layoutOnlyChanges", (data) => {
    const text = layoutOnlyToastText(data as LayoutOnlyChangesEvent);
    if (text) showToast(text, "info");
  });
}
