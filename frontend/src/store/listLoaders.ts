/**
 * 一覧の画面 (処理フロー・テーブル・シーケンス・ビュー・ビュー定義) とダッシュボードの件数の読み込み (#1698)。
 *
 * どれも harmony.json (と画面フローの位置) を 1 回だけ読む。一覧の関数 (`listTables()` など) は中で
 * `loadProject()` するので、その前にもう 1 回 `loadProject()` すると、一覧を開くたびに backend への往復が
 * 直列に倍になり、混んでいるときに行が出るのが遅れる。往復の数は `listLoaders.test.ts` が見張る。
 */
import { loadProject } from "./flowStore";
import { loadAllTables } from "./tableStore";
import { listSequences } from "./sequenceStore";
import { listViews } from "./viewStore";
import { listViewDefinitions } from "./viewDefinitionStore";
import type { ProcessFlowEntry, SequenceEntry, TableEntry, ViewDefinitionEntry, ViewEntry } from "../types/v3";

/** 処理フロー一覧: 一覧と、画面の紐付けの候補 (画面の id と名前) */
export async function loadProcessFlowListData(): Promise<{ items: ProcessFlowEntry[]; screens: { id: string; name: string }[] }> {
  const p = await loadProject();
  return {
    items: (p.processFlows ?? []) as ProcessFlowEntry[],
    screens: p.screens.map((s) => ({ id: s.id, name: s.name })),
  };
}

/** テーブル一覧: 一覧と、プロジェクト名 */
export async function loadTableListData(): Promise<{ items: TableEntry[]; projectName: string }> {
  const p = await loadProject();
  return { items: p.tables ?? [], projectName: p.name };
}

export function loadSequenceListItems(): Promise<SequenceEntry[]> {
  return listSequences();
}

export function loadViewListItems(): Promise<ViewEntry[]> {
  return listViews();
}

export function loadViewDefinitionListItems(): Promise<ViewDefinitionEntry[]> {
  return listViewDefinitions();
}

/** ダッシュボードの「機能別定義数」(FunctionCountsPanel) の集計 */
export interface FunctionCounts {
  screens: number;
  tables: number;
  processFlows: number;
  foreignKeys: number;
}

export async function fetchFunctionCounts(): Promise<FunctionCounts> {
  // プロジェクトと全テーブルを同時に問い合わせる。全テーブルは 1 回の問い合わせでまとめて読む (1 件ずつ尋ねると、テーブルの数だけ往復する)。
  // テーブルの数は読んだプロジェクトから数える (listTables() はもう一度 loadProject() するので、往復が直列に重なる。#1698)
  const [project, allTables] = await Promise.all([
    loadProject(),
    loadAllTables().catch(() => []),
  ]);
  const screens = project.screens?.length ?? 0;
  const processFlows = project.processFlows?.length ?? 0;
  const tables = project.tables?.length ?? 0;

  // FK 数は各テーブル定義の Constraint.foreignKey を集計 (v3 で Column.foreignKey は廃止)
  let foreignKeys = 0;
  for (const td of allTables) {
    for (const c of td.constraints ?? []) {
      if (c.kind === "foreignKey") foreignKeys += c.columnIds.length;
    }
  }

  return { screens, tables, processFlows, foreignKeys };
}
