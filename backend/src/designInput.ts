/**
 * ワークスペースから設計書の入力 (DesignDocInput) を組み立てる (backend 版)。
 * 設計書ビュー (frontend の loadDesignInput) / CLI (scripts/lib/load-workspace.mjs) と同じ内容を、
 * MCP tool (要確認事項の検査・テスト観点表) から使うために backend の読み込み関数で作る。
 */
import type { DesignDocInput } from "@harmony/shared";
import {
  readScreenEntity, readEntityReadOnly, listEntitiesReadOnly, readConventions, readExternalCatalogs,
  readLayoutComponents, listBusinessFlowsDetailed, listReportsDetailed,
} from "./projectStorage.js";
import { memoizeBySignature } from "./dataSignature.js";
import { runHeavyRead } from "./security/heavyReads.js";
import { readProjectWithUnregistered } from "./registryMerge.js";
import fs from "node:fs/promises";
import path from "node:path";
import { dropBrokenFlowParts, sanitizeBusinessFlow, sanitizeProcessFlow, sanitizeReport, sanitizeScreen, sanitizeTable, summarizeOpenApi, type ExternalSpecSummary } from "@harmony/shared";
import { createFileMemo } from "./fileMemo.js";
import { genericDefinitionsDir, resolveDataRoot } from "./storageCore.js";
import { readCheckSettings } from "./designCheckSettings.js";
import { templateStore } from "./ops/stores.js";

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export interface LoadedDesignInput {
  input: DesignDocInput;
  /** 読めなかった (壊れている・見つからない) ために入力に載らないもの */
  skipped: string[];
  counts: { screens: number; flows: number; tables: number; businessFlows: number; reports: number };
}

async function computeDesignInput(root: string): Promise<LoadedDesignInput> {
  const skipped: string[] = [];
  // 一覧 (harmony.json) に載っていない設計も、設計書・検査に含める (ファイルが原本)
  const raw = (await readProjectWithUnregistered(root)).project;
  const project = isRecord(raw) ? raw : {};
  const entities = isRecord(project.entities) ? project.entities : {};
  const meta = isRecord(project.meta) ? project.meta : {};

  const screenRefs = Array.isArray(entities.screens) ? (entities.screens as Array<{ id: string }>) : [];
  const screens: unknown[] = [];
  for (const s of screenRefs) {
    try {
      const e = (await readEntityReadOnly("screen", s.id, root)) ?? await readScreenEntity(s.id, root); // 読むだけを先に (旧形式の画面だけ、従来の読み出し)
      if (e) screens.push(e); else skipped.push(`画面「${s.id}」`);
    } catch { skipped.push(`画面「${s.id}」`); }
  }

  // 処理フロー・テーブルは、一覧の並び順 (登録簿 + 載っていないファイル) で並べる
  const registered = (list: unknown[], registry: unknown, idOf: (x: unknown) => string | undefined, label: string): unknown[] => {
    if (!Array.isArray(registry)) return list;
    const ids = (registry as Array<{ id: string }>).map((e) => e.id);
    return ids.flatMap((id) => {
      const found = list.find((x) => idOf(x) === id);
      if (!found) skipped.push(`${label}「${id}」`);
      return found ? [found] : [];
    });
  };
  const flows = registered(await listEntitiesReadOnly("processFlow", root), entities.processFlows,
    (x) => (isRecord(x) && isRecord(x.meta) ? (x.meta.id as string | undefined) : undefined), "処理フロー");
  // 壊れた工程で、設計全体の検査が止まらないように、壊れた部分を取り除く (壊れた部分はスキーマの検査が知らせる)。読み込みの使い回しの本体を直さないよう、複製に対して行う
  for (let i = 0; i < flows.length; i++) { const c = structuredClone(flows[i]); if (dropBrokenFlowParts(c) > 0) flows[i] = c; }
  const tables = registered(await listEntitiesReadOnly("table", root), entities.tables,
    (x) => (isRecord(x) ? (x.id as string | undefined) : undefined), "テーブル");

  const conventions = ((await readConventions(root).catch(() => null)) ?? {}) as Record<string, DesignDocInput["messages"] & Record<string, never>>;
  const conv = conventions as unknown as { msg?: DesignDocInput["messages"]; role?: DesignDocInput["roles"]; permission?: DesignDocInput["permissions"]; limit?: DesignDocInput["limits"]; regex?: DesignDocInput["regex"]; db?: DesignDocInput["db"] };
  const layoutComponents = (await readLayoutComponents(root).catch(() => ({ components: [] }))).components;
  const businessFlows = await listBusinessFlowsDetailed(root);
  const reports = await listReportsDetailed(root);
  for (const f of businessFlows.unreadable) skipped.push(`business-flows/${f}`);
  for (const f of reports.unreadable) skipped.push(`reports/${f}`);

  const genericDefinitions = await readGenericDefinitions(root);
  // ビュー定義 (カンバンの点検が使う。#1636)
  type ViewDef = NonNullable<DesignDocInput["viewDefinitions"]>[number];
  const viewDefinitions: ViewDef[] = (await listEntitiesReadOnly("viewDefinition", root).catch((): unknown[] => [])).filter((v): v is ViewDef => isRecord(v) && typeof v.id === "string");
  // プロジェクト共通の目録 (catalogs/external.json)。点検が関数の目録の食い違いを見る (#1648)
  const projectCatalogs = await readExternalCatalogs(root).catch(() => null);
  const checkSettings = (await readCheckSettings(root).catch(() => null))?.settings;
  const template = (await templateStore.read(root).catch(() => null))?.value;
  const input: DesignDocInput = {
    project: { id: meta.id as string | undefined, name: (meta.name as string | undefined) ?? "プロジェクト", description: meta.description as string | undefined },
    ...(isRecord(project.techStack) && isRecord(project.techStack.database) && typeof project.techStack.database.type === "string" ? { database: project.techStack.database.type } : {}),
    // 一覧であるはずの項目が文字や null になっている設計で、検査・設計書が落ちないよう、読める形にそろえる (写しを直す。崩れはスキーマの検査が原本から知らせる)
    screens: screens.map(sanitizeScreen) as unknown as DesignDocInput["screens"],
    flows: flows.map(sanitizeProcessFlow) as unknown as DesignDocInput["flows"],
    tables: tables.map(sanitizeTable) as unknown as DesignDocInput["tables"],
    transitions: (entities.screenTransitions ?? []) as DesignDocInput["transitions"],
    messages: conv.msg ?? {},
    layoutComponents: layoutComponents as unknown as DesignDocInput["layoutComponents"],
    businessFlows: businessFlows.flows.map(sanitizeBusinessFlow) as unknown as DesignDocInput["businessFlows"],
    reports: reports.reports.map(sanitizeReport) as unknown as DesignDocInput["reports"],
    roles: conv.role ?? {},
    permissions: conv.permission ?? {},
    limits: conv.limit ?? {},
    regex: conv.regex ?? {},
    db: conv.db ?? {},
    genericDefinitions,
    viewDefinitions,
    ...(checkSettings ? { checkSettings } : {}),
    ...(template ? { template } : {}),
    ...(isRecord(projectCatalogs) ? { projectCatalogs: projectCatalogs as NonNullable<DesignDocInput["projectCatalogs"]> } : {}),
  };
  return { input, skipped, counts: { screens: screens.length, flows: flows.length, tables: tables.length, businessFlows: businessFlows.flows.length, reports: reports.reports.length } };
}

/** データが変わらないあいだは、読み直さず前の結果を使う (設計書・検査・ダッシュボードが同時に求めても 1 回で済む)。結果は書き換えないこと */
export const loadDesignInputFromRoot: (root: string) => Promise<LoadedDesignInput> = memoizeBySignature((root) => runHeavyRead(() => computeDesignInput(root)));

/** 汎用定義 (全種類) を、種類と名前つきで読む。読めないものは含めない */
async function readGenericDefinitions(root: string): Promise<NonNullable<DesignDocInput["genericDefinitions"]>> {
  const out: NonNullable<DesignDocInput["genericDefinitions"]> = [];
  let dataRoot: string;
  try { dataRoot = await resolveDataRoot(root); } catch { return out; }
  let kinds: string[];
  try { kinds = (await fs.readdir(path.join(dataRoot, "generic-definitions"), { withFileTypes: true })).filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name).sort(); } catch { return out; }
  for (const kind of kinds) {
    let files: string[] = [];
    try { files = (await fs.readdir(genericDefinitionsDir(dataRoot, kind))).filter((f) => f.endsWith(".json")).sort(); } catch { continue; }
    for (const f of files) {
      try {
        const data = JSON.parse(await fs.readFile(path.join(genericDefinitionsDir(dataRoot, kind), f), "utf-8"));
        if (isRecord(data)) out.push({ ...data, kind, name: typeof data.name === "string" ? data.name : f.replace(/\.json$/, "") });
      } catch { /* 読めないものは、ファイルの健全性の検査が知らせる */ }
    }
  }
  return out;
}

// ── 外部システムの OpenAPI の定義 ───────────────────────────────────────────

/** 読む定義の大きさの上限 */
export const MAX_SPEC_BYTES = 5 * 1024 * 1024;
const specMemo = createFileMemo<ExternalSpecSummary>(200);

/** `externalSystems[].openApiSpec` の値から、照合用の要約を作る。URL は取りに行かない。ワークスペースの外 (シンボリックリンクの先を含む) は読まない。通常のファイルの JSON だけ */
export async function loadExternalSpec(root: string, source: string): Promise<ExternalSpecSummary> {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(source)) return { source, skipped: "url", operations: [] };
  const fail = (error: string): ExternalSpecSummary => ({ source, error, operations: [] });
  let dataRoot: string | null = null;
  try { dataRoot = await resolveDataRoot(root); } catch { /* データフォルダが無くても、ワークスペース直下は探せる */ }
  let base: string;
  try { base = await fs.realpath(path.resolve(root)); } catch { return fail("ワークスペースを開けません"); }
  for (const candidate of [path.resolve(root, source), ...(dataRoot ? [path.resolve(dataRoot, source)] : [])]) {
    // 先に、文字列として外を指すものを断る (存在を確かめる前に)。そのあと、リンクをたどった先も、中にあるかを確かめる
    const lexical = path.resolve(candidate);
    if (lexical !== path.resolve(root) && !lexical.startsWith(path.resolve(root) + path.sep)) return fail("ワークスペースの外のファイルは読みません");
    let real: string;
    try { real = await fs.realpath(candidate); } catch { continue; }
    if (real !== base && !real.startsWith(base + path.sep)) return fail("ワークスペースの外を指すリンクは読みません");
    if (!/\.json$/i.test(real) && !/\.json$/i.test(candidate)) return fail("JSON 形式の OpenAPI だけ読めます (YAML は照合していません)");
    return specMemo.get(real, async () => {
      const st = await fs.stat(real);
      if (!st.isFile()) return fail("通常のファイルではありません");
      if (st.size > MAX_SPEC_BYTES) return fail(`ファイルが大きすぎます (${Math.round(st.size / 1024 / 1024)} MB。${MAX_SPEC_BYTES / 1024 / 1024} MB まで)`);
      // 大きさの申告 (stat) を信じず、上限までしか読まない
      const fh = await fs.open(real, "r");
      try {
        const buf = Buffer.alloc(MAX_SPEC_BYTES + 1);
        const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
        if (bytesRead > MAX_SPEC_BYTES) return fail(`ファイルが大きすぎます (${MAX_SPEC_BYTES / 1024 / 1024} MB まで)`);
        try { return summarizeOpenApi(source, JSON.parse(buf.subarray(0, bytesRead).toString("utf-8"))); } catch { return fail("JSON として読めません"); }
      } finally { await fh.close(); }
    });
  }
  return fail("ファイルが見つかりません");
}

/**
 * 設計書の入力 + 外部システムの OpenAPI の要約。要約は、データフォルダの外のファイルも読むので、データの署名には載らない (入力そのものとは別に、毎回 stat で確かめる)。
 * 画面の「設計の分析」・MCP の分析 tool が使う。
 */
export async function loadDesignInputFull(root: string): Promise<LoadedDesignInput> {
  const base = await loadDesignInputFromRoot(root);
  const sources = new Set<string>();
  for (const f of base.input.flows) for (const e of Object.values(f.context?.catalogs?.externalSystems ?? {})) if (e?.openApiSpec?.trim()) sources.add(e.openApiSpec.trim());
  if (!sources.size) return base;
  // キーは設計の値 (openApiSpec)。`__proto__` で Object.prototype を触らないよう、プロトタイプの無いオブジェクトにする
  const externalSpecs: Record<string, ExternalSpecSummary> = Object.create(null);
  for (const src of sources) externalSpecs[src] = await loadExternalSpec(root, src);
  return { ...base, input: { ...base.input, externalSpecs } };
}

// ── 設計 1 件を差し替えた入力 (#1800) ───────────────────────────────────────

/** 差し替えて点検できる種類 (設計の点検の入力に載る種類) */
export type ReplaceableInputKind = "screen" | "processFlow" | "table" | "report" | "businessFlow" | "layoutComponent" | "genericDefinition" | "viewDefinition";

/**
 * 設計の点検の入力のうち、設計 1 件だけを doc に差し替えた写し (ほかは同じものを使う。元の入力は書き換えない)。
 * 一部だけ直す道具が、直す前と後の点検の結果を比べて、この変更で増えた要確認 (参照切れなど) を返すのに使う。載らない種類は null
 */
export function withEntityReplaced(input: DesignDocInput, kind: string, id: string, doc: unknown, definitionKind?: string): DesignDocInput | null {
  const swap = <T,>(list: T[] | undefined, match: (x: T) => boolean, next: T): T[] => {
    const xs = [...(list ?? [])];
    const i = xs.findIndex(match);
    if (i >= 0) xs[i] = next; else xs.push(next);
    return xs;
  };
  const rec = (x: unknown): Record<string, unknown> => (isRecord(x) ? x : {});
  switch (kind) {
    case "screen": return { ...input, screens: swap(input.screens, (x) => rec(x).id === id, sanitizeScreen(doc) as unknown as DesignDocInput["screens"][number]) };
    case "table": return { ...input, tables: swap(input.tables, (x) => rec(x).id === id, sanitizeTable(doc) as unknown as DesignDocInput["tables"][number]) };
    case "processFlow": {
      const c = structuredClone(doc);
      dropBrokenFlowParts(c);
      return { ...input, flows: swap(input.flows, (x) => rec(rec(x).meta).id === id, sanitizeProcessFlow(c) as unknown as DesignDocInput["flows"][number]) };
    }
    case "report": return { ...input, reports: swap(input.reports, (x) => rec(x).id === id, sanitizeReport(doc) as unknown as NonNullable<DesignDocInput["reports"]>[number]) };
    case "businessFlow": return { ...input, businessFlows: swap(input.businessFlows, (x) => rec(x).id === id, sanitizeBusinessFlow(doc) as unknown as NonNullable<DesignDocInput["businessFlows"]>[number]) };
    case "layoutComponent": return { ...input, layoutComponents: swap(input.layoutComponents, (x) => rec(x).id === id, doc as NonNullable<DesignDocInput["layoutComponents"]>[number]) };
    case "viewDefinition": return { ...input, viewDefinitions: swap(input.viewDefinitions, (x) => rec(x).id === id, { ...rec(doc), id } as NonNullable<DesignDocInput["viewDefinitions"]>[number]) };
    case "genericDefinition": return { ...input, genericDefinitions: swap(input.genericDefinitions, (x) => x.kind === definitionKind && x.name === id, { ...rec(doc), kind: definitionKind ?? "", name: id }) };
    default: return null;
  }
}
