/**
 * DesignerTabHost — 画面の設計のタブ (1 つの画面に 1 つ。#1768)。
 *
 * AppShell の designTabs.map() で render される。デザイン (業務部品デザイナ) と表で見る (項目定義の表) を、
 * 同じ 1 つの編集 (ScreenEditor) で描き分ける。旧エディタ (GrapesJS / Puck) は廃止済みで、
 * 旧形式のデザインを持つ画面は業務部品デザイナの開始画面から自動変換する。
 */
import { ScreenEditor } from "./screen-editor/ScreenEditor";
import type { ScreenEditorView } from "../store/tabStore";

export interface DesignerTabHostProps {
  screenId: string;
  screenName?: string;
  isActive?: boolean;
  view?: ScreenEditorView;
}

export function DesignerTabHost({ screenId, screenName, isActive, view }: DesignerTabHostProps) {
  return <ScreenEditor screenId={screenId} screenName={screenName} isActive={isActive} view={view} />;
}
