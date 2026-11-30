import { isConnectionError } from "./connectionError";

/** 失敗の理由を、利用者に見せる文字にする (Error: の接頭辞を付けない)。理由が無ければ空 */
export function errorMessage(e: unknown): string {
  const raw = e instanceof Error ? e.message : typeof e === "string" ? e : e == null ? "" : String(e);
  return raw.replace(/^(?:\w*Error): /, "").trim();
}

/**
 * 一覧・パネルの読み込みに失敗したときの、画面に出す文 (原因と次の手つき)。
 * 例: `loadFailureText("設計を検査", e)` → 接続できないとき「設計を検査できませんでした。サーバにつながっているか確かめて、ページを読み込み直してください (詳しく: …)」。
 * 接続のほかの失敗 (設計のファイルが壊れている・画面の側の処理の失敗) には、接続の案内を出さない (原因は「詳しく」の文)
 */
export function loadFailureText(what: string, e: unknown): string {
  const detail = errorMessage(e);
  const tail = detail ? ` (詳しく: ${detail})` : "";
  return isConnectionError(e)
    ? `${what}できませんでした。サーバにつながっているか確かめて、ページを読み込み直してください${tail}`
    : `${what}できませんでした${tail}。ページを読み込み直しても変わらなければ、「詳しく」の内容を確かめてください`;
}

/**
 * 画面フローのプロジェクトの読み込み (インポート) に失敗したときの文。
 * JSON として読めないファイルは、英語の構文エラーをそのまま見せず、選び直しを案内する (原文は後ろに添える)
 */
export function projectImportFailureText(e: unknown): string {
  const detail = e instanceof Error ? e.message : String(e);
  const guide = "Harmony の画面フローから書き出した JSON ファイルを選んでください";
  if (e instanceof SyntaxError) return `ファイルを読めませんでした。${guide} (詳しく: ${detail})`;
  return detail === "不正なプロジェクトファイルです" ? `${detail}。${guide}` : detail;
}
