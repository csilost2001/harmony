/**
 * 編集セッションの対象の原本のファイルの「版」(中身の SHA-256) (#1775)。
 *
 * 編集を始めたとき (または画面が読み直す直前・その編集で保存したとき) の版を覚えておき、保存の前に今の版と比べる。
 * 違っていて、しかも編集セッションの保存が書いた版でもなければ、編集セッションを通らない書き込み
 * (AI の MCP・取り込み・別の操作など) があったとみなし、上書き確認を出す。
 *
 * 更新日時でなく中身で比べるのは、同じ中身の書き直し (触っただけ) で余計な確認を出さないため。
 * 画面フロー (`flow`) は `harmony.json` のうち画面フローが書き戻す部分の写しで比べる (flowProjection.ts)。
 * ER 図 (`er-layout`) も調べる (#1804 で、AI が MCP で配置を書けるようになった: designer__save_er_layout・patch_design の kind: "erLayout")。
 * `er-layout.json` の中身の版で比べ、人が ER 図を編集している間に AI が配置を書くと、人の保存は上書き確認になる。
 * 仕様: docs/spec/edit-session-protocol.md 9.3.1
 */
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { locateEntityFile } from "../fileVersions.js";
import { conventionsFile, erLayoutFile, extensionsDir, genericDefinitionsDir, harmonyFile, resolveDataRoot } from "../storageCore.js";
import { EXTENSION_FILE_NAMES } from "../projectStorageSchema.js";
import { assertKind, assertSafeName } from "../security/idValidator.js";
import { projectionFromHarmony, type FlowProjection } from "./flowProjection.js";

/** サーバが編集セッションの保存で原本を書く種類のうち、設計 1 件が 1 ファイルのもの */
const LOCATABLE = new Set([
  "table", "process-flow", "view", "view-definition", "sequence", "business-flow", "report", "page-layout", "screen-item",
]);
/** 画面の側が本体を書く種類のうち、調べるもの (AI の MCP も書けるため。ER 図の配置は #1804 から) */
const FRONTEND_WRITTEN = new Set(["flow", "convention", "extension", "er-layout"]);

/** 調べる種類か */
export function isVersionedResourceType(resourceType: string): boolean {
  return LOCATABLE.has(resourceType) || resourceType === "generic-definition" || FRONTEND_WRITTEN.has(resourceType);
}

/** 画面の側が本体を書く種類か (保存の記録 (commit) のときに、書いたあとの版を覚える) */
export function isFrontendWrittenResourceType(resourceType: string): boolean {
  return FRONTEND_WRITTEN.has(resourceType);
}

async function resourceFilePath(root: string, resourceType: string, resourceId: string): Promise<string | undefined> {
  if (LOCATABLE.has(resourceType)) return (await locateEntityFile(root, resourceType, resourceId)).absPath;
  if (resourceType === "generic-definition") {
    const sep = resourceId.indexOf("__");
    if (sep < 0) return undefined;
    const kind = resourceId.slice(0, sep);
    const name = resourceId.slice(sep + 2);
    assertKind(kind, "generic-definition kind");
    assertSafeName(name, "generic-definition name");
    const dataRoot = await resolveDataRoot(root);
    return path.join(genericDefinitionsDir(dataRoot, kind), `${name}.json`);
  }
  if (resourceType === "convention") return conventionsFile(await resolveDataRoot(root));
  if (resourceType === "er-layout") return erLayoutFile(await resolveDataRoot(root));
  if (resourceType === "extension") {
    const fileName = (EXTENSION_FILE_NAMES as Record<string, string>)[resourceId];
    if (!fileName) return undefined;
    return path.join(extensionsDir(await resolveDataRoot(root)), fileName);
  }
  return undefined;
}

const sha = (buf: string | Buffer) => createHash("sha256").update(buf).digest("hex");

/** 画面フローが書き戻す部分の写し。`harmony.json` が読めなければ undefined */
export async function readFlowProjection(root: string): Promise<FlowProjection | undefined> {
  try {
    // 一覧を持たない形 (#1829) でも、画面フローが書き戻す一覧を含めて比べる (読み出しが設計のファイルから一覧を作る)
    const { readProject } = await import("../projectStorage.js");
    const project = await readProject(root);
    if (project === null) throw new Error("harmony.json が読めません");
    return projectionFromHarmony(project);
  } catch {
    return undefined;
  }
}

/** 写しの版 (キーの順に並べて SHA-256) */
export function flowProjectionVersion(p: FlowProjection): string {
  return sha(JSON.stringify(Object.keys(p).sort().map((k) => [k, p[k]])));
}

/**
 * 原本のファイルの版。種類が調べられない・場所が引けない・読めないときは undefined。ファイルが無ければ null
 */
export async function readResourceFileVersion(root: string, resourceType: string, resourceId: string): Promise<string | null | undefined> {
  if (resourceType === "flow") {
    const p = await readFlowProjection(root);
    return p ? flowProjectionVersion(p) : undefined;
  }
  // ER 図の配置を 1 つ 1 ファイルに分けた形 (#1831) も、まとめた全体の版
  if (resourceType === "er-layout") {
    const { isCollectionSplitAt, readCollectionVersion } = await import("../collectionStorage.js");
    const { ER_LAYOUT_DEF } = await import("@harmony/shared");
    if (await isCollectionSplitAt(ER_LAYOUT_DEF, root).catch(() => false)) return readCollectionVersion(ER_LAYOUT_DEF, root).catch(() => undefined);
  }
  // 拡張を 1 件 1 ファイルに分けた形 (#1832) は、種別ごとのまとめた全体の版
  if (resourceType === "extension") {
    const { isCollectionSplitAt, readCollectionVersion } = await import("../collectionStorage.js");
    const { EXTENSION_SPLIT_DEFS } = await import("../projectStorage.js");
    const def = (EXTENSION_SPLIT_DEFS as Record<string, import("@harmony/shared").CollectionSplitDef | undefined>)[resourceId];
    if (def && await isCollectionSplitAt(def, root).catch(() => false)) return readCollectionVersion(def, root).catch(() => undefined);
  }
  // 規約を 1 件 1 ファイルに分けた形 (#1830) は、まとめた全体の版 (どの 1 件のファイルが変わっても変わる)
  if (resourceType === "convention") {
    const { isConventionsSplitAt, readConventionsVersion } = await import("../conventionsStorage.js");
    if (await isConventionsSplitAt(root).catch(() => false)) return readConventionsVersion(root).catch(() => undefined);
  }
  let file: string | undefined;
  try {
    file = await resourceFilePath(root, resourceType, resourceId);
  } catch {
    return undefined;
  }
  if (!file) return undefined;
  try {
    return sha(await fs.readFile(file));
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    return undefined;
  }
}
