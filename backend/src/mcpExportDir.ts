/**
 * MCP の道具がファイルを書き出す先 (#1804)。作業先のワークスペースの `.harmony-exports/` だけに書く。
 *
 * - 書き先は、この 1 か所だけ (道具の引数で、ほかの場所を選ばせない。設計のフォルダ・業務アプリのソースを書き換えない)
 * - 引数は、ファイル名だけ (フォルダを含まない。英数字・. _ - の 120 文字まで)。違えば、直し方つきで断る
 * - フォルダには、ほかの作業用のフォルダと同じく自分の `.gitignore` (`*`) を置く (業務アプリの git に載らない。workDirs.ts)
 *
 * 書き出す道具: designer__export_design_document (設計書の Word・Excel・HTML)・designer__solution_pack (処理フローの束の zip)。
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
