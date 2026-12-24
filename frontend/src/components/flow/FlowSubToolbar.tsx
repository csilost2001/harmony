import { useState, useRef, useEffect } from "react";
import type { ReactNode } from "react";
import { EditorHeader } from "../common/EditorHeader";
import { isImeComposing } from "../../utils/imeKeys";

interface Props {
  projectName: string;
  screenCount: number;
  zoomLevel: number;
  onAddScreen: () => void;
  /** 画面遷移を、画面を選んで追加する (線を引く代わりのキーボード操作) */
  onAddTransition?: () => void;
  onAddGroup: () => void;
  onRenameProject: (name: string) => void;
  onClearAll: () => void;
  onExportJSON: () => void;
  onImportJSON: (json: string) => void;
  onCopyMermaid: () => void;
  onExportMarkdown: () => void;
  onZoomChange: (zoom: number) => void;
  onFitView: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  isDirty?: boolean;
  isSaving?: boolean;
  onSave?: () => void;
  onReset?: () => void;
  /** マーカーパネルを開く */
  onToggleMarkerPanel?: () => void;
  /** マーカーパネルが開いているか */
  markerPanelOpen?: boolean;
  /** 閲覧中 / 編集開始・保存などと、編集の切り替え (頁の見出しの右の端に置く #1765) */
  editMode?: ReactNode;
}

export function FlowSubToolbar({
  projectName, screenCount, zoomLevel,
  onAddScreen, onAddTransition, onAddGroup, onRenameProject, onClearAll,
  onExportJSON, onImportJSON, onCopyMermaid, onExportMarkdown,
  onZoomChange, onFitView,
  onUndo, onRedo, canUndo, canRedo,
  isDirty, isSaving, onSave, onReset,
  onToggleMarkerPanel, markerPanelOpen, editMode,
}: Props) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(projectName);
  const [menuOpen, setMenuOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  useEffect(() => {
    if (!menuOpen) return;
    const close = () => setMenuOpen(false);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [menuOpen]);

  const commitRename = () => {
    const trimmed = draft.trim();
    if (trimmed && trimmed !== projectName) {
      onRenameProject(trimmed);
    } else {
      setDraft(projectName);
    }
    setEditing(false);
  };

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        onImportJSON(reader.result);
      }
    };
    reader.readAsText(file);
    e.target.value = "";
  };

  return (
    <EditorHeader
      variant="light"
      crumbOf="screen-flow"
      editMode={editMode}
      title={
        editing ? (
          <input
            ref={inputRef}
            className="flow-topbar-title-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !isImeComposing(e)) commitRename();
              if (e.key === "Escape") { setDraft(projectName); setEditing(false); }
            }}
          />
        ) : (
          <span
            className="flow-topbar-title flow-topbar-title-editable"
            onClick={() => { setDraft(projectName); setEditing(true); }}
            title="クリックしてワークスペース名を編集"
          >
            {projectName} <i className="bi bi-pencil flow-topbar-edit-icon" />
          </span>
        )
      }
      centerTools={
        <>
          <span className="flow-topbar-screen-count">{screenCount} 画面</span>
          <span className="flow-zoom-separator" />
          <div className="flow-zoom-control">
            <button
              className="flow-zoom-btn"
              onClick={() => onZoomChange(zoomLevel - 0.1)}
              title="縮小"
            >
              <i className="bi bi-dash" />
            </button>
            <input
              type="range"
              className="flow-zoom-slider"
              min={0.25} max={2} step={0.05}
              value={zoomLevel}
              onChange={(e) => onZoomChange(parseFloat(e.target.value))}
              title={`${Math.round(zoomLevel * 100)}%`}
            />
            <button
              className="flow-zoom-btn"
              onClick={() => onZoomChange(zoomLevel + 0.1)}
              title="拡大"
            >
              <i className="bi bi-plus" />
            </button>
            <span className="flow-zoom-label">{Math.round(zoomLevel * 100)}%</span>
          </div>
          <button
            className="flow-btn flow-btn-ghost flow-fit-view-btn"
            onClick={onFitView}
            title="全体表示"
          >
            <i className="bi bi-arrows-fullscreen" />
          </button>
        </>
      }
      undoRedo={onUndo && onRedo ? { onUndo, onRedo, canUndo: !!canUndo, canRedo: !!canRedo } : undefined}
      extraRight={
        <>
          <div style={{ position: "relative" }}>
            <button
              className="flow-btn flow-btn-secondary"
              onClick={(e) => { e.stopPropagation(); setMenuOpen((v) => !v); }}
            >
              <i className="bi bi-three-dots-vertical" /> ファイル
            </button>
            {menuOpen && (
              <div className="flow-file-menu" onClick={(e) => e.stopPropagation()}>
                <button className="flow-file-menu-item" onClick={() => { onExportJSON(); setMenuOpen(false); }}>
                  <i className="bi bi-download" /> JSON エクスポート
                </button>
                <button className="flow-file-menu-item" onClick={() => { fileRef.current?.click(); setMenuOpen(false); }}>
                  <i className="bi bi-upload" /> JSON インポート
                </button>
                <div className="flow-context-menu-separator" />
                <button className="flow-file-menu-item" onClick={() => { onExportMarkdown(); setMenuOpen(false); }}>
                  <i className="bi bi-file-earmark-text" /> Markdown エクスポート
                </button>
                <button className="flow-file-menu-item" onClick={() => { onCopyMermaid(); setMenuOpen(false); }}>
                  <i className="bi bi-clipboard" /> Mermaid をコピー
                </button>
                <div className="flow-context-menu-separator" />
                <button
                  className="flow-file-menu-item danger"
                  onClick={() => { onClearAll(); setMenuOpen(false); }}
                  disabled={screenCount === 0}
                >
                  <i className="bi bi-trash" /> 全クリア
                </button>
              </div>
            )}
            <input
              ref={fileRef}
              type="file"
              accept=".json"
              style={{ display: "none" }}
              onChange={handleImportFile}
            />
          </div>

          {onToggleMarkerPanel && (
            <button
              className={`flow-btn ${markerPanelOpen ? "flow-btn-primary" : "flow-btn-secondary"}`}
              onClick={onToggleMarkerPanel}
              title="マーカーパネルを開く"
              data-testid="marker-panel-toggle-btn"
            >
              <i className="bi bi-megaphone" /> マーカー
            </button>
          )}
          {onAddTransition && (
            <button className="flow-btn flow-btn-secondary" onClick={onAddTransition} title="遷移を追加: 遷移元と遷移先の画面を選んで、画面遷移を追加 (線を引く代わりのキーボード操作)" aria-label="遷移を追加" data-testid="add-transition-btn">
              <i className="bi bi-arrow-right-circle" />
            </button>
          )}
          <button className="flow-btn flow-btn-secondary" onClick={onAddGroup} title="グループを追加">
            <i className="bi bi-collection" /> グループ
          </button>
          <button className="flow-btn flow-btn-primary" onClick={onAddScreen}>
            <i className="bi bi-plus-lg" /> 画面を追加
          </button>
        </>
      }
      saveReset={onSave && onReset ? { isDirty: !!isDirty, isSaving: !!isSaving, onSave, onReset } : undefined}
    />
  );
}
