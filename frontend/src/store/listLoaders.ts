/**
 * 一覧の画面 (処理フロー・テーブル・シーケンス・ビュー・ビュー定義) とダッシュボードの件数の読み込み (#1698)。
 *
 * どれも harmony.json (と画面フローの位置) を 1 回だけ読む。一覧の関数 (`listTables()` など) は中で
 * `loadProject()` するので、その前にもう 1 回 `loadProject()` すると、一覧を開くたびに backend への往復が
 * 直列に倍になり、混んでいるときに行が出るのが遅れる。往復の数は `listLoaders.test.ts` が見張る。
 * 一覧の画面は、ここの関数を useListEditor の load にそのまま渡す (画面の側で読み込みを足さない)。
 */
import { mcpBridge } from "../mcp/mcpBridge";
import { loadProject } from "./flowStore";
import { loadAllTables } from "./tableStore";
import { listSequences } from "./sequenceStore";
import { listViews } from "./viewStore";
import { listViewDefinitions } from "./viewDefinitionStore";
import type { ProcessFlowEntry, SequenceEntry, TableEntry, ViewDefinitionEntry, ViewEntry } from "../types/v3";

/** 処理フロー一覧の画面の紐付けの候補 (画面の id と名前) */
export type ScreenOption = { id: string; name: string };

/**
 * 処理フロー一覧の読み込み (useListEditor の load にそのまま渡す)。
 * 一覧と同じ 1 回の読み込みから、画面の紐付けの候補を onScreens に渡す。
 */
export function processFlowListLoader(onScreens: (screens: ScreenOption[]) => void): () => Promise<ProcessFlowEntry[]> {
  return async () => {
    mcpBridge.startWithoutEditor();
    const p = await loadProject();
    onScreens(p.screens.map((s) => ({ id: s.id, name: s.name })));
    return (p.processFlows ?? []) as ProcessFlowEntry[];
  };
}

/** テーブル一覧の読み込み (useListEditor の load にそのまま渡す)。同じ 1 回の読み込みから、プロジェクト名を onProjectName に渡す */
export function tableListLoader(onProjectName: (name: string) => void): () => Promise<TableEntry[]> {
  return async () => {
    mcpBridge.startWithoutEditor();
    const p = await loadProject();
    onProjectName(p.name);
    return p.tables ?? [];
  };
}

/** シーケンス一覧の読み込み (useListEditor の load にそのまま渡す) */
export async function loadSequenceListItems(): Promise<SequenceEntry[]> {
  mcpBridge.startWithoutEditor();
  return listSequences();
}

/** ビュー一覧の読み込み (useListEditor の load にそのまま渡す) */
export async function loadViewListItems(): Promise<ViewEntry[]> {
  mcpBridge.startWithoutEditor();
  return listViews();
}

/** ビュー定義一覧の読み込み (useListEditor の load にそのまま渡す) */
export async function loadViewDefinitionListItems(): Promise<ViewDefinitionEntry[]> {
  mcpBridge.startWithoutEditor();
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
