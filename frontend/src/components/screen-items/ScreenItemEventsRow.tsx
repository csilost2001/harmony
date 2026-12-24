/**
 * 画面項目 1 行ぶんの「イベント」展開行 (イベント・引数対応・効果の編集)。ScreenItemsView から #1611 で分けた。
 */
import { ReferenceCompletionInput } from "../common/ReferenceCompletionInput";
import { handlerFlowIdResolver, handlerActionIdResolver } from "../../utils/reference-completer/workspaceResolver";
import { convResolver } from "../../utils/reference-completer/convResolver";
import { screenHierarchicalResolver } from "../../utils/reference-completer/screenHierarchicalResolver";
import { thisResolver } from "../../utils/reference-completer/thisResolver";
import { selfResolver } from "../../utils/reference-completer/selfResolver";
import { useWorkspaceReferences } from "../../hooks/useWorkspaceReferences";
import type { ConventionsCatalog } from "../../schemas/conventionsValidator";
import type { ScreenItemsDocument } from "../../store/screenItemsStore";
import type {
  ScreenItem,
  ScreenItemEvent,
  Identifier,
  ProcessFlowId,
  LocalId,
  TemplateString,
} from "../../types/v3";
import { EventEffectsEditor } from "./EventEffectsEditor";
import { KeyName } from "../common/KeyName";

interface ScreenItemEventsRowProps {
  item: ScreenItem;
  i: number;
  file: ScreenItemsDocument | null | undefined;
  screenId: string | undefined;
  isReadonly: boolean;
  commit: () => void;
  workspace: ReturnType<typeof useWorkspaceReferences>;
  conventions: ConventionsCatalog | null;
  genericDefinitionsByKind: Record<string, { name: string }[]>;
  hiddenBySection: (item: ScreenItem) => boolean;
  handleUpdateEvent: (idx: number, eventIdx: number, patch: Partial<ScreenItemEvent>) => void;
  handleRemoveEvent: (idx: number, eventIdx: number) => void;
  handleAddEvent: (idx: number) => void;
}

export function ScreenItemEventsRow({
  item, i, file, screenId, isReadonly, commit, workspace, conventions, genericDefinitionsByKind,
  hiddenBySection, handleUpdateEvent, handleRemoveEvent, handleAddEvent,
}: ScreenItemEventsRowProps) {
  return (
    <tr className="screen-items-event-row" style={hiddenBySection(item) ? { display: "none" } : undefined}>
      <td colSpan={11}>
        <div className="screen-items-event-list">
          {(item.events ?? []).map((ev, eIdx) => {
            const argEntries = Object.entries(ev.argumentMapping ?? {});
            return (
              <div key={eIdx} className="screen-items-event-card">
                <div className="screen-items-event-grid">
                  <label className="screen-items-event-field">
                    <span className="screen-items-event-label">id</span>
                    <input
                      className="form-control form-control-sm"
                      value={ev.id}
                      onChange={(e) => handleUpdateEvent(i, eIdx, { id: e.target.value })}
                      onBlur={commit}
                      placeholder="例: click"
                      disabled={isReadonly}
                    />
                  </label>
                  <label className="screen-items-event-field">
                    <span className="screen-items-event-label">表示名<KeyName>label</KeyName></span>
                    <input
                      className="form-control form-control-sm"
                      value={ev.label ?? ""}
                      onChange={(e) => handleUpdateEvent(i, eIdx, { label: e.target.value || undefined })}
                      onBlur={commit}
                      placeholder="例: クリック"
                      disabled={isReadonly}
                    />
                  </label>
                  <label className="screen-items-event-field">
                    <span className="screen-items-event-label">呼ぶ処理フロー<KeyName>handlerFlowId</KeyName></span>
                    <ReferenceCompletionInput
                      value={ev.handlerFlowId ?? ""}
                      onValueChange={(v) => handleUpdateEvent(i, eIdx, { handlerFlowId: v as ProcessFlowId })}
                      onCommit={commit}
                      resolvers={[handlerFlowIdResolver]}
                      ctx={{ fieldKind: "handlerFlowId", workspace }}
                      className="form-control form-control-sm"
                      placeholder="例: ProcessFlow ID"
                      disabled={isReadonly}
                    />
                  </label>
                  <label className="screen-items-event-field">
                    <span className="screen-items-event-label">呼ぶアクション<KeyName>handlerActionId</KeyName></span>
                    <ReferenceCompletionInput
                      value={ev.handlerActionId ?? ""}
                      onValueChange={(v) => handleUpdateEvent(i, eIdx, { handlerActionId: (v || undefined) as LocalId | undefined })}
                      onCommit={commit}
                      resolvers={[handlerActionIdResolver]}
                      ctx={{ fieldKind: "handlerActionId", workspace, handlerFlowId: ev.handlerFlowId }}
                      className="form-control form-control-sm"
                      placeholder="action ID (省略時 actions[0])"
                      disabled={isReadonly}
                    />
                  </label>
                </div>
                <div className="screen-items-event-mapping">
                  <div className="screen-items-event-mapping-header">
                    <span className="screen-items-event-label">引数の受け渡し<KeyName>argumentMapping</KeyName></span>
                    <button
                      type="button"
                      className="btn btn-sm btn-link p-0"
                      onClick={() => {
                        const current = ev.argumentMapping ?? {};
                        if ("" in current) return; // 既に空キー行がある場合は追加しない
                        handleUpdateEvent(i, eIdx, { argumentMapping: { ...current, ["" as Identifier]: "" as TemplateString } });
                      }}
                      disabled={isReadonly}
                      title="マッピング行を追加"
                    >
                      <i className="bi bi-plus-lg" /> 追加
                    </button>
                  </div>
                  {argEntries.length === 0 && (
                    <div className="screen-items-event-mapping-empty">引数の受け渡しはまだありません (「追加」で足せます)</div>
                  )}
                  {argEntries.map(([k, v], aIdx) => (
                    <div key={aIdx} className="screen-items-event-mapping-row">
                      <input
                        className="form-control form-control-sm"
                        value={k}
                        onChange={(e) => {
                          const newKey = e.target.value;
                          // 自身以外の既存 key と衝突する場合は rename を拒否 (silent rollback)
                          const collision = argEntries.some(([kk, _vv], ii) => ii !== aIdx && kk === newKey && newKey !== "");
                          if (collision) return;
                          const next: Record<string, TemplateString> = {};
                          argEntries.forEach(([kk, vv], ii) => {
                            next[ii === aIdx ? newKey : kk] = vv;
                          });
                          handleUpdateEvent(i, eIdx, { argumentMapping: next });
                        }}
                        onBlur={commit}
                        placeholder="action 引数名 (Identifier)"
                        disabled={isReadonly}
                      />
                      <span className="screen-items-event-mapping-eq">=</span>
                      {/* #1282: input → ReferenceCompletionInput (@screen.<id>.item.<id> / @conv 補完) */}
                      {/* #1301: @this/@self resolver 追加 */}
                      <ReferenceCompletionInput
                        value={v}
                        onValueChange={(val) => {
                          const next = { ...(ev.argumentMapping ?? {}) };
                          next[k as Identifier] = val as TemplateString;
                          handleUpdateEvent(i, eIdx, { argumentMapping: next });
                        }}
                        onCommit={commit}
                        resolvers={[screenHierarchicalResolver, thisResolver, selfResolver, convResolver]}
                        ctx={{
                          workspace,
                          conventions,
                          currentScreenId: screenId,
                          currentScreenItems: (file?.items ?? []).map((it) => ({ id: it.id, label: it.label, selectable: it.presentation?.selection === "single" })),
                          currentDocumentKind: "screen",
                          currentSelfRef: file?.items[i]
                            ? { kind: "screenItem", id: file.items[i].id }
                            : undefined,
                        }}
                        className="form-control form-control-sm"
                        placeholder="例: @screen.<screenId>.item.<itemId>"
                        disabled={isReadonly}
                      />
                      <button
                        type="button"
                        className="btn btn-sm btn-link text-danger p-0"
                        onClick={() => {
                          const next = { ...(ev.argumentMapping ?? {}) };
                          delete next[k as Identifier];
                          handleUpdateEvent(i, eIdx, { argumentMapping: Object.keys(next).length > 0 ? next : undefined });
                        }}
                        disabled={isReadonly}
                        title="マッピング行を削除"
                      >
                        <i className="bi bi-x" />
                      </button>
                    </div>
                  ))}
                </div>
                {/* effects[] 編集 UI (#1283)。右の詳細の「動き」と同じもの */}
                <EventEffectsEditor
                  effects={ev.effects ?? []}
                  onChange={(next) => handleUpdateEvent(i, eIdx, { effects: next })}
                  commit={commit}
                  isReadonly={isReadonly}
                  completionCtx={{
                    workspace,
                    conventions,
                    currentScreenId: screenId,
                    currentScreenItems: (file?.items ?? []).map((it) => ({ id: it.id, label: it.label, selectable: it.presentation?.selection === "single" })),
                    currentDocumentKind: "screen",
                    currentSelfRef: file?.items[i] ? { kind: "screenItem", id: file.items[i].id } : undefined,
                    genericDefinitionsByKind,
                  }}
                />
                <div className="screen-items-event-actions">
                  <button
                    type="button"
                    className="btn btn-sm btn-link text-danger p-0"
                    onClick={() => handleRemoveEvent(i, eIdx)}
                    disabled={isReadonly}
                    title="イベントを削除"
                  >
                    <i className="bi bi-x" /> イベント削除
                  </button>
                </div>
              </div>
            );
          })}
          <button
            type="button"
            className="btn btn-sm btn-outline-primary"
            onClick={() => handleAddEvent(i)}
            disabled={isReadonly}
          >
            <i className="bi bi-plus-lg me-1" /> イベント追加
          </button>
        </div>
      </td>
    </tr>
  );
}
