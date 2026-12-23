import type { ReactNode } from "react";
import "../../styles/editorHeader.css";
import { SaveResetButtons } from "./SaveResetButtons";
import { UndoHistoryPanel } from "./UndoHistoryPanel";
import type { UndoHistoryView } from "../../hooks/useUndoableState";
import type { TabType } from "../../store/tabStore";
import { breadcrumbFor, type Crumb } from "../../utils/breadcrumb";
import { PageCrumbNav } from "../shell/PageBreadcrumb";
import { PageMoreMenu } from "./PageMoreMenu";
import type { ContextMenuItem } from "./ListContextMenu";

export interface EditorHeaderBackLink {
  label: string;
  onClick: () => void;
  title?: string;
  icon?: string;
}

export interface EditorHeaderUndoRedo {
  onUndo: () => void;
  onRedo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  /** 渡すと、「変更履歴」のボタンが出る (積まれている操作の一覧と、途中へ戻る操作) */
  history?: UndoHistoryView<unknown>;
  /** 履歴の「いま」の状態 (history と一緒に渡す) */
  present?: unknown;
  onJump?: (delta: number) => void;
}

export interface EditorHeaderSaveReset {
  isDirty: boolean;
  isSaving: boolean;
  onSave: () => void;
  onReset: () => void;
  resetConfirmMessage?: string;
}

export type EditorHeaderVariant = "light" | "dark";

interface Props {
  backLink?: EditorHeaderBackLink;
  /**
   * 頁の見出しとして使うときの、このタブの種類 (#1765)。渡すと、左に「区分 › 一覧 › 」のパンくずを出し、title をその最後に置く。
   * タブバーの下のパンくずの行は、この種類 (PAGE_HEADER_OWNERS) では出ない。一覧へは、パンくずの一覧の名前で 1 回で戻る
   */
  crumbOf?: TabType;
  /** パンくずの一覧の所を、この一覧に替える (汎用定義の「メッセージ一覧」のように、種類ごとの一覧へ戻すとき) */
  crumbList?: Crumb;
  title?: ReactNode;
  /** パンくず・名前のすぐ右に置くもの (処理フローのアクションの選び方など #1765) */
  leftTools?: ReactNode;
  centerTools?: ReactNode;
  undoRedo?: EditorHeaderUndoRedo;
  extraRight?: ReactNode;
  saveReset?: EditorHeaderSaveReset;
  /** よく使わない操作。「… その他」のメニューに文字つきで入る (#1765) */
  more?: ContextMenuItem[];
  /**
   * 閲覧中 / 編集開始・保存・編集を終える・保存の状態と、ほかの人の編集の知らせ (#1765)。
   * どの編集画面でも、見出しの右の端の同じ所に置く (EditModeToolbar の inline と EditSessionDropdown)
   */
  editMode?: ReactNode;
  variant?: EditorHeaderVariant;
}

export function EditorHeader({
  backLink,
  title,
  leftTools,
  centerTools,
  undoRedo,
  extraRight,
  saveReset,
  more,
  editMode,
  crumbOf,
  crumbList,
  variant = "light",
}: Props) {
  const crumbs = crumbOf ? breadcrumbFor({ type: crumbOf, label: "" }) : null;
  // 設計 1 件の画面は「区分 › 一覧 › (名前)」で、名前 (title) をパンくずの最後に置く。
  // 一覧・図の画面 (画面フロー・規約カタログなど) は「区分 › 画面名」のあとに、title を見出しとして続ける
  const titleInCrumb = !!crumbs && crumbs[crumbs.length - 1].label === "";
  return (
    <header className={`editor-header editor-header-${variant}${crumbs ? " editor-header--page" : ""}`} data-testid="editor-header">
      <div className="editor-header-left">
        {crumbOf && (
          <PageCrumbNav tabType={crumbOf} list={crumbList}
            current={titleInCrumb && title !== undefined ? <span className="editor-header-title" role="heading" aria-level={1}>{title}</span> : undefined} />
        )}
        {crumbs && !titleInCrumb && title !== undefined && (
          <div className="editor-header-title" role="heading" aria-level={1}>{title}</div>
        )}
        {backLink && (
          <button
            type="button"
            className="editor-header-back"
            onClick={backLink.onClick}
            title={backLink.title ?? backLink.label}
            data-testid="editor-header-back"
          >
            <i className={`bi ${backLink.icon ?? "bi-arrow-left"}`} />
            <span className="editor-header-back-label">{backLink.label}</span>
          </button>
        )}
        {!crumbs && title !== undefined && (
          <div className="editor-header-title" role="heading" aria-level={1}>{title}</div>
        )}
        {leftTools !== undefined && <div className="editor-header-left-tools">{leftTools}</div>}
      </div>

      {centerTools !== undefined && (
        <div className="editor-header-center">{centerTools}</div>
      )}

      <div className="editor-header-right">
        {undoRedo && (
          <div className="editor-header-undo-redo" data-testid="editor-header-undo-redo">
            <button
              type="button"
              className="editor-header-undo-btn"
              onClick={undoRedo.onUndo}
              disabled={!undoRedo.canUndo}
              title="元に戻す (Ctrl+Z)"
              data-testid="editor-header-undo"
            >
              <i className="bi bi-arrow-counterclockwise" />
            </button>
            <button
              type="button"
              className="editor-header-undo-btn"
              onClick={undoRedo.onRedo}
              disabled={!undoRedo.canRedo}
              title="やり直し (Ctrl+Y)"
              data-testid="editor-header-redo"
            >
              <i className="bi bi-arrow-clockwise" />
            </button>
            {undoRedo.history && undoRedo.onJump && <UndoHistoryPanel history={undoRedo.history} present={undoRedo.present} onJump={undoRedo.onJump} />}
          </div>
        )}
        {extraRight !== undefined && (
          <div className="editor-header-extra">{extraRight}</div>
        )}
        {saveReset && (
          <SaveResetButtons
            isDirty={saveReset.isDirty}
            isSaving={saveReset.isSaving}
            onSave={saveReset.onSave}
            onReset={saveReset.onReset}
            resetConfirmMessage={saveReset.resetConfirmMessage}
          />
        )}
        {more && <PageMoreMenu items={more} />}
        {editMode !== undefined && (
          <div className="editor-header-edit" data-testid="editor-header-edit">{editMode}</div>
        )}
      </div>
    </header>
  );
}
