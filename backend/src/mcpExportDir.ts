/**
 * MCP の道具がファイルを書き出す先 (#1804)。作業先のワークスペースの `.harmony-exports/` だけに書く。
 *
 * - 書き先は、この 1 か所だけ (道具の引数で、ほかの場所を選ばせない。設計のフォルダ・業務アプリのソースを書き換えない)
 * - 引数は、ファイル名だけ (フォルダを含まない。英数字・. _ - の 120 文字まで)。違えば、直し方つきで断る
 * - フォルダは、ほかの作業用のフォルダと同じ作り方 (workDirs.ts の ensureWorkDir。自分の `.gitignore` (`*`) を置き、業務アプリの git に載らない)
 *
 * 書き出す道具: designer__export_design_document (設計書の Word・Excel・HTML)・designer__solution_pack (処理フローの束の zip)。
 * includeContent: true なら、小さいファイル (INLINE_EXPORT_MAX_BYTES = 1 MB まで。base64 で約 1.4 百万文字。応答の上限 200 万文字の内) は返りでも中身を渡す (ファイルを読める所に居ない AI のため)。
 * 取り込む道具 (designer__solution_unpack) は、ここに置いたファイルを名前で読む。
 * 仕様: docs/spec/mcp-design-access.md「書き出す道具の書き先」
 */
import path from "node:path";
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import { ensureWorkDir } from "./workDirs.js";

export const EXPORT_DIR_NAME = ".harmony-exports";

/** 作業先の書き出しのフォルダ (絶対の道) */
export const exportDirOf = (root: string): string => path.join(root, EXPORT_DIR_NAME);

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;

/**
 * 書き出しのフォルダの中のファイル (絶対の道)。name はファイル名だけ。ext (例: ".zip") が無ければ足す。
 * 引数の名前 (argName) で、断りの文を作る
 */
export function exportFileOf(root: string, name: string, ext: string, argName = "fileName"): string {
  const withExt = name.toLowerCase().endsWith(ext) ? name : `${name}${ext}`;
  if (!NAME_RE.test(withExt) || withExt.includes("..")) {
    throw new McpError(
      ErrorCode.InvalidParams,
      `${argName} は、ファイル名だけ (英数字・. _ - の 120 文字まで。フォルダは含めない。例: order-flows${ext}) で指定してください: ${JSON.stringify(name)}。書き先は作業先の ${EXPORT_DIR_NAME}/ だけです (ほかの場所には書きません)`,
    );
  }
  return path.join(exportDirOf(root), withExt);
}

/** 書き出しのフォルダを作る (自分の .gitignore つき) */
export async function ensureExportDir(root: string): Promise<string> {
  const dir = exportDirOf(root);
  await ensureWorkDir(dir);
  return dir;
}

/** 返りに出す、ワークスペースからの道 (例: .harmony-exports/design.docx) */
export const exportRelPath = (root: string, abs: string): string => path.relative(root, abs).split(path.sep).join("/");

/** 返りで中身も渡すときの上限 (バイト)。超えたら、書いた場所だけを返す (返りが重くなりすぎないように。応答の上限 HARMONY_MCP_MAX_RESPONSE_CHARS より十分小さく) */
export const INLINE_EXPORT_MAX_BYTES = 1024 * 1024;

/**
 * 書き出したファイルの中身を、返りに入れる形 (MCP の埋め込みの resource。blob は base64)。
 * ファイルを読める所に居ない AI (コンテナの外など) のため。上限を超えたら null (場所だけを返す)
 */
export function inlineExport(root: string, abs: string, bytes: Uint8Array, mimeType: string): { type: "resource"; resource: { uri: string; mimeType: string; blob: string } } | null {
  if (bytes.byteLength > INLINE_EXPORT_MAX_BYTES) return null;
  const uri = `harmony://exports/${encodeURIComponent(path.basename(abs))}`;
  void root;
  return { type: "resource", resource: { uri, mimeType, blob: Buffer.from(bytes).toString("base64") } };
}

export const EXPORT_MIME: Record<string, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  html: "text/html",
  zip: "application/zip",
};
