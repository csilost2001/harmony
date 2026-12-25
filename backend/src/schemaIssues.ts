/**
 * 設計の原本がスキーマに合っていない点を、読み込み時に集める (「要確認」に出す)。
 * 以前は保存のたびに違反を原本の authoring.markers へ書き込んでいたが、機械が出した警告で原本が汚れ、
 * 差分にも混じるため、書き込まず、ここで計算して示す。draft-state: 違反があっても保存は妨げない。
 */
import { readConventionsStore } from "./conventionsStorage.js";
import { collectionStorageIssues } from "./collectionStorage.js";
import { memoizeBySignature } from "./dataSignature.js";
import { scanWorkspaceHealth } from "./workspaceHealth.js";
import { runHeavyRead } from "./security/heavyReads.js";
import { readProjectWithUnregistered } from "./registryMerge.js";
import { ajvWhereHuman, describeAjvError } from "./ajvMessages.js";
import path from "node:path";
import fs from "node:fs/promises";
import { readProjectRaw, entityDirOf, harmonyFile, listEntitiesReadOnly, readLayoutComponentsStore, readScreenEntity, resolveDataRoot, validateDocSchema, validateEntitySchema, validateGenericDefinitionSchema, type DocSchemaKind } from "./projectStorage.js";
import { readJSON } from "./storageCore.js";
import { synthesizeEntityLists } from "./registryFiles.js";
import { createFileMemo } from "./fileMemo.js";
import { readCheckSettings } from "./designCheckSettings.js";
import { conventionsStorageDocIssues, entityListStorageDocIssues, isEntityListsSplit, attachIssueKind, describePointer, isTemporaryId, layoutComponentStorageDocIssues, sanitizeBusinessFlow, sanitizeReport, shapeProblems, temporaryIdMessage, type IssueLocation } from "@harmony/shared";
import { listBusinessFlowsDetailed, listReportsDetailed } from "./docStore.js";
import { collectOpsIssues } from "./ops/opsIssues.js";
import { collectScaffoldIssues } from "./ops/scaffold.js";

export interface SchemaIssue {
  severity: "error" | "warning" | "info";
  /** 「テーブル 顧客」のような、設計書の要確認と同じ形の対象名 */
  section: string;
  /** 人向けの文 (場所は表示名の言葉)。設計書の要確認と同じ */
  message: string;
  /** 機械向けの文 (場所は JSON Pointer)。抑制の印と直し方の案内はこちらから引く (#1785)。無いものは、設計書が message をそのまま使う */
  detail?: string;
  /** 機械向けの位置 */
  location?: IssueLocation;
  ref?: { kind: "screen" | "table" | "processFlow" | "businessFlow" | "report"; id: string };
}

type AjvErr = Parameters<typeof describeAjvError>[0];
/** スキーマ違反 1 件の、人向けの文・機械向けの文・位置 (同じ違反から作る) */
function schemaText(err: AjvErr, data: unknown, branches: readonly string[] = []): Pick<SchemaIssue, "message" | "detail" | "location"> {
  const p = (err.params ?? {}) as Record<string, unknown>;
  const prop = p.missingProperty ?? p.additionalProperty ?? p.unevaluatedProperty;
  const path = err.instancePath || "/";
  const field = typeof prop === "string" ? prop : path.split("/").filter((x) => x && !/^\d+$/.test(x)).pop();
  return {
    message: `スキーマ: ${describeAjvError(err, ajvWhereHuman(err, describePointer(data, err.instancePath || "")))}${branches.length ? ` (候補ごと: ${branches.join(" / ")})` : ""}`,
    detail: `スキーマ: ${describeAjvError(err)}`,
    location: { path: typeof prop === "string" ? `${path === "/" ? "" : path}/${prop}` : path, ...(field ? { field } : {}) },
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * oneOf / anyOf (形の候補) の違反は、候補ごとの「型が違います」などと、候補のどれにも当てはまらない 1 件が、同じ場所に並ぶ (#1805)。
 * 候補ごとの違反 (schemaPath が oneOf / anyOf の下) を外し、「どの形式にも当てはまりません」の 1 件にまとめる。
 * 外した候補ごとの理由は、その 1 件の人向けの文に短く添える (機械向けの文は前のまま。抑制の印が変わらない)
 */
export function collapseBranchErrors<E extends AjvErr & { schemaPath?: string }>(errors: readonly E[]): Array<{ err: E; branches: string[] }> {
  const parents = errors.filter((e) => e.keyword === "oneOf" || e.keyword === "anyOf");
  const branchOf = (e: E): E | undefined => parents.find((p) => p !== e && typeof p.schemaPath === "string" && typeof e.schemaPath === "string"
    && e.schemaPath.startsWith(`${p.schemaPath}/`) && ((e.instancePath ?? "") === (p.instancePath ?? "") || (e.instancePath ?? "").startsWith(`${p.instancePath ?? ""}/`)));
  const out = new Map<E, string[]>();
  const kept: E[] = [];
  for (const e of errors) {
    const p = branchOf(e);
    if (p) {
      const list = out.get(p) ?? [];
      const sub = (e.instancePath ?? "").slice((p.instancePath ?? "").length).split("/").filter(Boolean).pop();
      const t = describeAjvError(e, sub ? `「${sub}」` : "この欄");
      if (!list.includes(t) && list.length < 3) list.push(t);
      out.set(p, list);
      continue;
    }
    kept.push(e);
  }
  return kept.map((err) => ({ err, branches: out.get(err) ?? [] }));
}

/** ファイルごとの検査結果 (ファイルの状態が変わらないあいだ使い回す。1 件の保存で、全件を検査し直さない) */
const issueMemo = createFileMemo<SchemaIssue[]>();

async function computeSchemaIssues(root: string): Promise<SchemaIssue[]> {
  const out: SchemaIssue[] = [];
  const dataRoot = await resolveDataRoot(root);
  const issuesOf = async (kind: "screen" | "table" | "processFlow", label: string, id: string, name: string | undefined, data: unknown): Promise<SchemaIssue[]> =>
    collapseBranchErrors(await validateEntitySchema(kind, data)).map(({ err, branches }) => ({ severity: "warning" as const, section: `${label} ${name || id}`, ...schemaText(err, data, branches), ref: { kind, id } }));
  const fileOf = (kind: "screen" | "table" | "processFlow", id: string) => path.join(entityDirOf(kind, dataRoot), `${id}.json`);

  const project = (await readProjectWithUnregistered(root)).project;
  const screens = isRecord(project) && isRecord(project.entities) && Array.isArray(project.entities.screens) ? project.entities.screens as Array<{ id: string }> : [];
  for (const s of screens) {
    // 旧形式の画面は、旧デザイン・画面項目のファイルと、登録簿 (harmony.json の名前) からも組み立てるので、それらの状態も印に入れる
    const file = fileOf("screen", s.id);
    const extras = [path.join(path.dirname(file), `${s.id}.design.json`), path.join(dataRoot, "screen-items", `${s.id}.json`), harmonyFile(root)];
    out.push(...await issueMemo.get(file, async () => {
      const e = await readScreenEntity(s.id, root).catch(() => null);
      return isRecord(e) ? issuesOf("screen", "画面", s.id, e.name as string | undefined, e) : [];
    }, extras));
  }
  // 点検は読み取り: フォルダを作らず、uuid の補完も書かない読み方で一覧にする (#1805。前は、データのフォルダが無いワークスペースに空のフォルダを作っていた)
  for (const t of await listEntitiesReadOnly("table", root)) {
    if (isRecord(t) && typeof t.id === "string") out.push(...await issueMemo.get(fileOf("table", t.id), () => issuesOf("table", "テーブル", t.id as string, t.name as string | undefined, t)));
  }
  for (const f of await listEntitiesReadOnly("processFlow", root)) {
    if (isRecord(f) && isRecord(f.meta) && typeof f.meta.id === "string") {
      const id = f.meta.id;
      out.push(...await issueMemo.get(fileOf("processFlow", id), () => issuesOf("processFlow", "処理フロー", id, f.meta && isRecord(f.meta) ? f.meta.name as string | undefined : undefined, f)));
    }
  }
  out.push(...await computeOtherSchemaIssues(dataRoot));
  return out;
}

/** 画面・テーブル・処理フロー以外の設計 (#1638)。種類 → フォルダ・表示名 */
const OTHER_DOCS: Array<{ kind: DocSchemaKind; dir: string; label: string; ref?: "businessFlow" | "report" }> = [
  { kind: "sequence", dir: "sequences", label: "シーケンス" },
  { kind: "view", dir: "views", label: "DB ビュー" },
  { kind: "viewDefinition", dir: "view-definitions", label: "ビュー定義" },
  { kind: "pageLayout", dir: "page-layouts", label: "ページレイアウト" },
  { kind: "businessFlow", dir: "business-flows", label: "業務フロー", ref: "businessFlow" },
  { kind: "report", dir: "reports", label: "帳票", ref: "report" },
];

const listJsonFiles = async (dir: string): Promise<string[]> => {
  try { return (await fs.readdir(dir)).filter((f) => f.endsWith(".json")).sort().map((f) => path.join(dir, f)); } catch { return []; }
};

/**
 * シーケンス・DB ビュー・ビュー定義・ページレイアウト・業務フロー・帳票・汎用定義のスキーマ違反 (#1638)。
 * ファイルを読むだけ (原本は書き換えない)。読めない (壊れた) ファイルは、ファイルの健全性の検査が出すので、ここでは飛ばす。
 */
async function computeOtherSchemaIssues(dataRoot: string): Promise<SchemaIssue[]> {
  const out: SchemaIssue[] = [];
  const nameOf = (d: Record<string, unknown>, fallback: string) => typeof d.name === "string" && d.name ? d.name : typeof d.id === "string" && d.id ? d.id : fallback;
  for (const o of OTHER_DOCS) {
    for (const file of await listJsonFiles(path.join(dataRoot, o.dir))) {
      out.push(...await issueMemo.get(file, async () => {
        const d = await readJSON<unknown>(file).catch(() => null);
        if (!isRecord(d)) return [];
        const id = typeof d.id === "string" ? d.id : path.basename(file, ".json");
        return collapseBranchErrors(await validateDocSchema(o.kind, d)).map(({ err, branches }) => ({
          severity: "warning" as const, section: `${o.label} ${nameOf(d, id)}`, ...schemaText(err, d, branches),
          ...(o.ref ? { ref: { kind: o.ref, id } } : {}),
        }));
      }));
    }
  }
  const genRoot = path.join(dataRoot, "generic-definitions");
  let kinds: string[] = [];
  try { kinds = (await fs.readdir(genRoot, { withFileTypes: true })).filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name).sort(); } catch { /* 汎用定義なし */ }
  for (const kind of kinds) {
    for (const file of await listJsonFiles(path.join(genRoot, kind))) {
      out.push(...await issueMemo.get(file, async () => {
        const d = await readJSON<unknown>(file).catch(() => null);
        if (!isRecord(d)) return [];
        const section = `汎用定義 ${kind}/${nameOf(d, path.basename(file, ".json"))}`;
        const errs = await validateGenericDefinitionSchema(kind, d);
        if (errs === null) return [{ severity: "warning" as const, section, message: `スキーマ: 汎用定義の種類「${kind}」(フォルダの名前) のスキーマがありません。種類の綴りを確かめてください` }];
        return collapseBranchErrors(errs).map(({ err, branches }) => ({ severity: "warning" as const, section, ...schemaText(err, d, branches) }));
      }));
    }
  }
  return out;
}

/** データが変わらないあいだは、検査し直さず前の結果を使う (大きなプロジェクトでは、検査に数秒かかる) */
export const collectSchemaIssues: (root: string) => Promise<SchemaIssue[]> = memoizeBySignature((root) => runHeavyRead(() => computeSchemaIssues(root)));

/**
 * 帳票・業務フローの、形の崩れ (一覧であるはずの項目が一覧でない・項目でないものが入っている)。
 * この 2 種類は、スキーマ違反の検査 (上) の対象でなく、点検には、読める形にそろえた写し (sanitize*) が渡る。
 * そのままだと、崩れが黙って消える (#1611 のレビュー) ので、原本とそろえた写しの違いを、要確認に出す
 */
export async function collectDocShapeIssues(root: string): Promise<SchemaIssue[]> {
  const out: SchemaIssue[] = [];
  const add = (label: string, kind: "businessFlow" | "report", doc: Record<string, unknown>, fixed: unknown): void => {
    const problems = shapeProblems(doc, fixed);
    if (problems.length === 0) return;
    const id = typeof doc.id === "string" ? doc.id : "?";
    out.push({ severity: "error", section: `${label} ${typeof doc.name === "string" && doc.name ? doc.name : id}`, message: `形の違う項目があります (${problems.join(" / ")})。読むときは、その部分を読み飛ばしています (図・一覧・検査に出ません)。get_${kind === "report" ? "report" : "business_flow"} で原本を読み、直して保存してください`, ...(id !== "?" ? { ref: { kind, id } } : {}) });
  };
  for (const f of (await listBusinessFlowsDetailed(root).catch(() => ({ flows: [] as Array<Record<string, unknown>> }))).flows) add("業務フロー", "businessFlow", f, sanitizeBusinessFlow(f));
  for (const r of (await listReportsDetailed(root).catch(() => ({ reports: [] as Array<Record<string, unknown>> }))).reports) add("帳票", "report", r, sanitizeReport(r));
  return out;
}

/**
 * 設計書・設計の点検 (check_design) の「要確認」に足す、設計の外で検出した点:
 * スキーマ違反 (collectSchemaIssues) + ファイルの健全性 (読めない・大きすぎる・ファイル名と id の食い違い・一覧にあるのにファイルが無い。workspaceHealth)。
 * 保守の案内 (uuid 未保存・一覧に載っていない) は含めない (RPC `workspace.getHealth` で、ダッシュボードの保守ボタンに出す)。
 */
export async function collectExtraIssues(root: string): Promise<SchemaIssue[]> {
  // 保守の案内 (uuid 未保存・一覧に載っていない) は、設計の内容の問題ではないので、設計書の要確認には出さない
  const health = (await scanWorkspaceHealth(root)).filter((i) => !i.maintenance).map(({ maintenance: _m, code: _c, ...rest }) => { void _m; void _c; return rest; });
  // 点検の設定 (design-check.json) の読めない項目・JSON の誤り。読めないまま黙っていると、抑制・独自ルールが効かないことに気づけない
  const settingsProblems = (await readCheckSettings(root).catch(() => ({ problems: [] as string[] }))).problems
    .map((message): SchemaIssue => ({ severity: "warning", section: "読み込み", message }));
  // 検査の種類 (#1805) も付ける (設計書・点検の入口でも付くが、ここで付けると、種類の決まらない指摘に試験の中で気づける)
  return [...await collectSchemaIssues(root), ...await collectDocShapeIssues(root), ...health, ...settingsProblems, ...await collectOpsIssues(root), ...await collectScaffoldIssues(root), ...await collectTemporaryIdIssues(root), ...await collectLayoutComponentStorageIssues(root), ...await collectEntityListStorageIssues(root), ...await collectConventionsStorageIssues(root), ...await collectDiagramStorageIssues(root)].map((x) => attachIssueKind(x));
}

/**
 * 独自部品の保存の形の指摘 (#1801): 両方の形がある (移しかけ)・中身の食い違い・読めないファイル・ファイル名と id の違い・並びの無いファイル。
 * 読み出しのまとめ (shared の mergeLayoutComponentSources) が見つけたものを、そのまま要確認にする
 */
export async function collectLayoutComponentStorageIssues(root: string): Promise<SchemaIssue[]> {
  const store = await readLayoutComponentsStore(root).catch(() => null);
  return store ? layoutComponentStorageDocIssues(store.issues) : [];
}

/**
 * 画面の遷移・画面フローの配置・ER 図の配置の保存の形の指摘 (#1831): 両方の形・値の食い違い・読めない 1 件のファイル・名前と中の id の食い違い・
 * 並びの無いファイル・前の形の片付け忘れ (区分「画面の遷移・図の配置の保存」)
 */
export async function collectDiagramStorageIssues(root: string): Promise<SchemaIssue[]> {
  return (await collectionStorageIssues(root).catch(() => [])) as SchemaIssue[];
}

/**
 * 規約の保存の形の指摘 (#1830): 両方の形がある・値の食い違い・読めないファイル・形の違うファイル・名前・並びの無いファイル・前の形の片付け忘れ。
 * 読み出しのまとめ (shared の mergeConventionsSources) が見つけたものを、そのまま要確認にする (区分「規約の保存」)
 */
export async function collectConventionsStorageIssues(root: string): Promise<SchemaIssue[]> {
  const store = await readConventionsStore(root).catch(() => null);
  return store ? conventionsStorageDocIssues(store.issues) : [];
}

/**
 * 設計の一覧の保存の形の指摘 (#1829): 一覧を持たない形で、読めない設計のファイル・両方の形 (harmony.json にも一覧がある)。
 * 一覧を作るまとめ (shared の assembleEntityList) が見つけたものを、そのまま要確認にする。前の形では何も出さない
 */
export async function collectEntityListStorageIssues(root: string): Promise<SchemaIssue[]> {
  const raw = await readProjectRaw(root).catch(() => null);
  if (!isEntityListsSplit(raw)) return [];
  const dataRoot = await resolveDataRoot(root).catch(() => null);
  if (!dataRoot) return [];
  const { issues } = await synthesizeEntityLists(raw, root, dataRoot);
  return entityListStorageDocIssues(issues);
}

/**
 * 仮の ID (作成の窓の「仮の ID を付ける」の `sequence-001` など) が残っている、設計書の入力に入らない種類 (シーケンス・DB ビュー・ページレイアウト) の情報 (#1763)。
 * 画面・テーブル・処理フロー・業務フロー・帳票・ビュー定義は、点検 (shared の designLint) が見る。見分けは shared の isTemporaryId (1 か所の決まり)
 */
export async function collectTemporaryIdIssues(root: string): Promise<SchemaIssue[]> {
  const out: SchemaIssue[] = [];
  const kinds = [["sequence", "シーケンス"], ["view", "DB ビュー"], ["pageLayout", "ページレイアウト"]] as const;
  for (const [kind, label] of kinds) {
    for (const e of await listEntitiesReadOnly(kind, root).catch((): unknown[] => [])) {
      const r = e as { id?: unknown; name?: unknown };
      if (typeof r?.id === "string" && isTemporaryId(r.id)) out.push({ severity: "info", section: `${label} ${typeof r.name === "string" && r.name ? r.name : r.id}`, message: temporaryIdMessage(r.id) });
    }
  }
  return out;
}
