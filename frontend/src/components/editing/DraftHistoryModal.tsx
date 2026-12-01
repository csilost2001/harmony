/**
 * DraftHistoryModal.tsx (#893)
 *
 * EditSession の draft history (discard / transferEdit / save 時のスナップショット)
 * を一覧表示し、選択したスナップショットから新規 EditSession を作成 (復元) する modal。
 *
 * props:
 *   - resourceType: リソース種別 (process-flow / table 等)
 *   - resourceId: リソース ID
 *   - isOpen: 表示フラグ
 *   - onClose: 閉じるコールバック
 *   - onRestore: 復元完了後の callback (新規 editSessionId を受け取る)
 *
 * z-index は 1055 (edit-mode-modal-backdrop の 1050 より上) を使用 (#890 で揃えた階層)。
 */
import { useEffect, useState, useCallback, useRef } from "react";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { DRAFT_HISTORY_RETENTION_DAYS } from "@harmony/shared";
import { mcpBridge } from "../../mcp/mcpBridge";
import type { DraftResourceType } from "../../types/draft";
import "../../styles/editMode.css";
import { friendlyLabel } from "../../utils/participantLabel";

// ── 型 ──────────────────────────────────────────────────────────────────────

type DraftHistoryReason = "discard" | "transferEdit" | "save";

interface DraftHistoryEntry {
  historyId: string;
  timestamp: string;
  editSessionId: string;
  ownerSessionId: string;
  ownerLabel: string;
  reason: DraftHistoryReason;
  resourceType: string;
  resourceId: string;
  snapshot: unknown;
}

/** 保存前の版 (上書きされる前のファイルの内容。backend の fileBackup) */
interface FileVersion { id: string; savedAt: string; size: number }

/** 保存前の版を引ける設計の種類 (backend の fileVersions.VERSIONED_RESOURCE_TYPES と同じ) */
const VERSIONED_TYPES = new Set(["table", "process-flow", "view", "view-definition", "sequence", "business-flow", "report", "page-layout"]);

function formatSize(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export interface DraftHistoryModalProps {
  resourceType: DraftResourceType;
  resourceId: string;
  isOpen: boolean;
  onClose: () => void;
  /** 復元完了後の callback。新規作成された editSessionId を渡す */
  onRestore: (editSessionId: string) => void;
  /**
   * 保存前の版 (上書きされる前の内容) を、開いている編集画面の編集状態へ読み込む。渡されたときだけ、保存前の版の一覧を出す
   * (編集画面の中から開いたとき)。読み込んだ内容は未保存の変更になり、保存するまで原本は変わらない。
   */
  onApplyVersion?: (snapshot: unknown) => void;
}

// ── ユーティリティ ────────────────────────────────────────────────────────────

function relativeTime(isoString: string): string {
  const diffMs = Date.now() - new Date(isoString).getTime();
  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 60) return `${diffSec} 秒前`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 時間前`;
  const diffDay = Math.floor(diffHour / 24);
  return `${diffDay} 日前`;
}

function reasonLabel(reason: DraftHistoryReason): string {
  switch (reason) {
    case "discard":
      return "破棄";
    case "transferEdit":
      return "引継";
    case "save":
      return "保存";
    default:
      return reason;
  }
}

function reasonBadgeClass(reason: DraftHistoryReason): string {
  switch (reason) {
    case "discard":
      return "bg-danger";
    case "transferEdit":
      return "bg-warning text-dark";
    case "save":
      return "bg-success";
    default:
      return "bg-secondary";
  }
}

/**
 * snapshot の簡易プレビューを 1 行で生成する。
 * resourceType ごとに主要フィールドを表示。
 */
function snapshotPreview(snapshot: unknown, resourceType: string): string {
  if (snapshot === null || snapshot === undefined) return "(空)";
  if (typeof snapshot !== "object") return String(snapshot).slice(0, 60);

  const obj = snapshot as Record<string, unknown>;

  switch (resourceType) {
    case "process-flow": {
      const name = typeof obj.name === "string" ? obj.name : "";
      const actions = Array.isArray(obj.actions) ? obj.actions.length : "?";
      return name ? `「${name}」 actions: ${actions} 件` : `actions: ${actions} 件`;
    }
    case "table": {
      const name = typeof obj.name === "string" ? obj.name : "";
      const columns = Array.isArray(obj.columns) ? obj.columns.length : "?";
      return name ? `「${name}」 columns: ${columns} 件` : `columns: ${columns} 件`;
    }
    case "business-flow":
    case "report":
    case "view-definition": {
      const name = typeof obj.name === "string" ? obj.name : "";
      const id = typeof obj.id === "string" ? obj.id : "";
      return name || id || "(スナップショット)";
    }
    default: {
      const keys = Object.keys(obj).slice(0, 3).join(", ");
      return keys ? `{${keys}}` : "(スナップショット)";
    }
  }
}

// ── DraftHistoryModal コンポーネント ──────────────────────────────────────────

export function DraftHistoryModal({
  resourceType,
  resourceId,
  isOpen,
  onClose,
  onRestore,
  onApplyVersion,
}: DraftHistoryModalProps) {
  const [history, setHistory] = useState<DraftHistoryEntry[]>([]);
  const [versions, setVersions] = useState<FileVersion[]>([]);
  const [loading, setLoading] = useState(false);
  const [restoring, setRestoring] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, isOpen);

  // ── 一覧取得 ────────────────────────────────────────────────────────────────
  const fetchHistory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await mcpBridge.request("editSession.listHistory", {
        resourceType,
        resourceId,
      }) as { history: DraftHistoryEntry[] };
      setHistory(result.history ?? []);
      // 保存前の版 (上書きされる前の内容)。対応しない種類・取得に失敗したときは、出さないだけ (draft 履歴は出す)
      if (onApplyVersion && VERSIONED_TYPES.has(resourceType)) {
        try {
          const v = await mcpBridge.request("fileVersions.list", { resourceType, resourceId }) as { versions: FileVersion[] };
          setVersions(v.versions ?? []);
        } catch (e) {
          console.warn("[DraftHistoryModal] fileVersions.list failed:", e);
          setVersions([]);
        }
      } else {
        setVersions([]);
      }
    } catch (e) {
      console.warn("[DraftHistoryModal] listHistory failed:", e);
      setError("履歴の取得に失敗しました。");
      setHistory([]);
    } finally {
      setLoading(false);
    }
  }, [resourceType, resourceId, onApplyVersion]);

  useEffect(() => {
    if (!isOpen) return;
    // async IIFE で await を挟んで effect body 内同期 setState を回避する
    // (react-hooks/set-state-in-effect #1385)。
    let cancelled = false;
    void (async () => {
      await fetchHistory();
      if (cancelled) return;
    })();
    return () => { cancelled = true; };
  }, [isOpen, fetchHistory]);

  // ── Esc キーで閉じる ────────────────────────────────────────────────────────
  useEffect(() => {
    if (!isOpen) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (isOpen) dialogRef.current?.focus();
  }, [isOpen]);

  // ── 復元 ─────────────────────────────────────────────────────────────────────
  const handleRestore = useCallback(
    async (entry: DraftHistoryEntry) => {
      if (!window.confirm("この時点の内容から新しい編集セッションを作って復元しますか?\n(画面を開き直すため、いまの画面の未保存の変更は失われます)")) {
        return;
      }
      setRestoring(entry.historyId);
      try {
        // ownerLabel を displayLabel として渡し、復元後の EditSession owner 表示を継承する
        const displayLabel = entry.ownerLabel || `restored-${entry.editSessionId.slice(0, 8)}`;
        const result = await mcpBridge.request("editSession.restoreFromHistory", {
          historyId: entry.historyId,
          displayLabel,
        }) as { editSession: { id: string } };
        const newEditSessionId = result.editSession?.id;
        if (!newEditSessionId) throw new Error("editSession.id が返りませんでした");
        onClose();
        onRestore(newEditSessionId);
      } catch (e) {
        console.error("[DraftHistoryModal] restoreFromHistory failed:", e);
        setError("復元に失敗しました: " + (e instanceof Error ? e.message : String(e)));
      } finally {
        setRestoring(null);
      }
    },
    [onClose, onRestore],
  );

  // ── 保存前の版を、編集画面へ読み込む (保存するまで原本は変わらない) ─────────────────
  const handleApplyVersion = useCallback(
    async (v: FileVersion) => {
      if (!onApplyVersion) return;
      if (!window.confirm("この版の内容を編集画面に読み込みますか? (いまの編集内容は置き換わります。保存するまで、原本は変わりません)")) return;
      setRestoring(v.id);
      try {
        const res = await mcpBridge.request("fileVersions.get", { resourceType, resourceId, versionId: v.id }) as { snapshot: unknown };
        onClose();
        onApplyVersion(res.snapshot);
      } catch (e) {
        console.error("[DraftHistoryModal] apply version failed:", e);
        setError("読み込みに失敗しました: " + (e instanceof Error ? e.message : String(e)));
      } finally {
        setRestoring(null);
      }
    },
    [resourceType, resourceId, onApplyVersion, onClose],
  );

  if (!isOpen) return null;

  return (
    <div
      className="edit-mode-modal-backdrop"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      role="presentation"
      style={{ zIndex: 1055 }}
      data-testid="draft-history-modal"
    >
      <div
        className="edit-mode-modal"
        style={{ maxWidth: 640, maxHeight: "80vh", display: "flex", flexDirection: "column" }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="draft-history-modal-title"
        tabIndex={-1}
        ref={dialogRef}
      >
        {/* ヘッダー */}
        <div className="edit-mode-modal-header">
          <h5 id="draft-history-modal-title" className="edit-mode-modal-title">
            <i className="bi bi-clock-history me-2" />
            draft 履歴 (過去 {DRAFT_HISTORY_RETENTION_DAYS} 日間)
          </h5>
          <button
            type="button"
            className="btn-close"
            onClick={onClose}
            aria-label="閉じる"
          />
        </div>

        {/* ボディ */}
        <div className="edit-mode-modal-body" style={{ overflowY: "auto", flex: 1 }}>
          {loading && (
            <div className="text-center py-3 text-muted">
              <span className="spinner-border spinner-border-sm me-2" role="status" />
              読み込み中...
            </div>
          )}

          {error && (
            <div className="alert alert-danger py-2 mb-2" role="alert">
              {error}
            </div>
          )}

          {!loading && !error && history.length === 0 && versions.length === 0 && (
            <p className="text-muted text-center py-3">
              <i className="bi bi-inbox me-2" />
              戻せる版はまだありません。編集を破棄・保存・引き継ぎしたときの内容が、ここに残ります。
            </p>
          )}

          {!loading && history.length > 0 && (
            <ul className="list-group list-group-flush">
              {history.map((entry) => (
                <li
                  key={entry.historyId}
                  className="list-group-item px-2 py-2"
                  data-testid={`draft-history-entry-${entry.historyId}`}
                >
                  <div className="d-flex align-items-start gap-2">
                    {/* reason バッジ */}
                    <span className={`badge ${reasonBadgeClass(entry.reason)} flex-shrink-0`}>
                      {reasonLabel(entry.reason)}
                    </span>

                    {/* メイン情報 */}
                    <div className="flex-grow-1 min-w-0">
                      <div className="d-flex align-items-center gap-2 flex-wrap">
                        <span className="fw-semibold small text-truncate" title={friendlyLabel(entry.ownerLabel)}>
                          {friendlyLabel(entry.ownerLabel)}
                        </span>
                        <span className="text-muted small">
                          {relativeTime(entry.timestamp)}
                        </span>
                      </div>
                      <div className="text-muted small text-truncate mt-1" title={snapshotPreview(entry.snapshot, resourceType)}>
                        {snapshotPreview(entry.snapshot, resourceType)}
                      </div>
                    </div>

                    {/* 復元ボタン */}
                    <button
                      type="button"
                      className="btn btn-sm btn-outline-primary flex-shrink-0"
                      onClick={() => void handleRestore(entry)}
                      disabled={restoring !== null}
                      title="このスナップショットから復元"
                      data-testid={`draft-history-restore-btn-${entry.historyId}`}
                    >
                      {restoring === entry.historyId ? (
                        <span className="spinner-border spinner-border-sm" role="status" />
                      ) : (
                        <>
                          <i className="bi bi-arrow-counterclockwise me-1" />
                          復元
                        </>
                      )}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* 保存前の版 */}
        {!loading && !!onApplyVersion && versions.length > 0 && (
          <div className="edit-mode-modal-body" style={{ overflowY: "auto", borderTop: "1px solid var(--hm-border)" }} data-testid="file-versions">
            <h6 className="small fw-semibold mb-1">
              <i className="bi bi-archive me-1" />保存前の版 (上書きされる前の内容。直近 {versions.length} 件)
            </h6>
            <ul className="list-group list-group-flush">
              {versions.map((v) => (
                <li key={v.id} className="list-group-item px-2 py-2" data-testid={`file-version-${v.id}`}>
                  <div className="d-flex align-items-center gap-2">
                    <span className="small flex-grow-1" title={new Date(v.savedAt).toLocaleString()}>
                      {relativeTime(v.savedAt)}に上書きされた内容
                      <span className="text-muted ms-2">{formatSize(v.size)}</span>
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm btn-outline-primary flex-shrink-0"
                      onClick={() => void handleApplyVersion(v)}
                      disabled={restoring !== null}
                      title="この版の内容を編集画面に読み込む"
                      data-testid={`file-version-restore-${v.id}`}
                    >
                      {restoring === v.id ? (
                        <span className="spinner-border spinner-border-sm" role="status" />
                      ) : (
                        <>
                          <i className="bi bi-arrow-counterclockwise me-1" />
                          この版を読み込む
                        </>
                      )}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* フッター */}
        <div className="edit-mode-modal-footer">
          <button
            type="button"
            className="btn btn-sm btn-secondary"
            onClick={onClose}
          >
            閉じる
          </button>
        </div>
      </div>
    </div>
  );
}
