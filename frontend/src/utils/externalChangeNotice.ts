/**
 * 設計ファイルが backend の外 (エディタ・git・別の AI など) で書き換えられたときの知らせ。
 * 開いている編集画面の読み直し・「他で更新されました」の帯は、各画面が `<種類>Changed` で行う。ここは、その全体の通知 (トースト)。
 * 仕様: docs/spec/external-change-detection.md
 */
import { mcpBridge } from "../mcp/mcpBridge";
import { showToast } from "./toast";
import { isWorkspaceFormatRefusal } from "@harmony/shared";

/** 変わったファイル (データフォルダからの相対パス) の通知文 */
export function externalChangeText(paths: readonly string[]): string {
  const names = paths.map((p) => p.replace(/\.design\.json$/, ".json"));
  const uniq = [...new Set(names)];
  const head = uniq.slice(0, 2).join("、");
  const rest = uniq.length > 2 ? ` ほか ${uniq.length - 2} 件` : "";
  return `設計ファイルが外部で更新されました: ${head}${rest}`;
}

let installed = false;
export function installExternalChangeNotice(): void {
  if (installed) return;
  installed = true;
  mcpBridge.onBroadcast("externalFilesChanged", (data) => {
    const paths = (data as { paths?: unknown } | null)?.paths;
    if (!Array.isArray(paths) || paths.length === 0) return;
    showToast(externalChangeText(paths.filter((p): p is string => typeof p === "string")), "info");
  });
  // 開いているあいだに、外 (git の取り込みなど) で harmony.json の保存の形の印が、この版の知らないものに変わった。
  // backend は次の保存を断る。何が起きたか・どうすればよいかを、失敗の通知で知らせる (通知の履歴にも残る。#1828)
  mcpBridge.onBroadcast("workspaceFormatUnsupported", (data) => {
    const message = (data as { message?: unknown } | null)?.message;
    showToast(workspaceFormatUnsupportedText(typeof message === "string" ? message : ""), "error");
  });
}

/**
 * URL で直接開いた・再読込で開き直したワークスペースが、知らない保存の形として断られたときの文 (選択画面へ渡して出す。
 * 選択画面へ戻るだけだと、なぜ開けないかが分からない)。断りの文でなければ null (今までどおり黙って選択画面へ戻る)。
 * 通知の履歴にも残す。#1828
 */
export function workspaceOpenRefusal(err: unknown): string | null {
  const message = err instanceof Error ? err.message : err;
  if (!isWorkspaceFormatRefusal(message)) return null;
  showToast(message, "error");
  return message;
}

/** 保存の形の印が読めない形に変わったときの通知文 */
export function workspaceFormatUnsupportedText(message: string): string {
  return `このワークスペースは保存できなくなりました (外で新しい形に変わりました)。${message || "Harmony を新しくするか、新しい版の Harmony で前の形へ戻してください。"}`;
}
