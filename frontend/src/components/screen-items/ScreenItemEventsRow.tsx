/**
 * 画面項目 1 行ぶんの「イベント」展開行 (イベント・引数対応・効果の編集)。ScreenItemsView から #1611 で分けた。
 */
import { ReferenceCompletionInput } from "../common/ReferenceCompletionInput";
import { handlerFlowIdResolver, handlerActionIdResolver } from "../../utils/reference-completer/workspaceResolver";
import { convResolver } from "../../utils/reference-completer/convResolver";
import { screenHierarchicalResolver } from "../../utils/reference-completer/screenHierarchicalResolver";
import { thisResolver } from "../../utils/reference-completer/thisResolver";
import { selfResolver } from "../../utils/reference-completer/selfResolver";
import { genericDefinitionResolver } from "../../utils/reference-completer/genericDefinitionResolver";
import { useWorkspaceReferences } from "../../hooks/useWorkspaceReferences";
import type { ConventionsCatalog } from "../../schemas/conventionsValidator";
import type { ScreenItemsDocument } from "../../store/screenItemsStore";
import type {
  ScreenItem,
  ScreenItemEvent,
  ScreenItemEventEffect,
  Identifier,
  ProcessFlowId,
  LocalId,
  TemplateString,
} from "../../types/v3";
import { defaultEffectFor } from "./screenItemEffects";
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
                {/* effects[] 編集 UI (#1283) */}
                <div className="screen-items-event-effects">
                  <div className="screen-items-event-effects-header">
                    <span className="screen-items-event-label">効果<KeyName>effects</KeyName></span>
                    <button
                      type="button"
                      className="btn btn-sm btn-link p-0"
                      onClick={() => {
                        const next = [...(ev.effects ?? []), defaultEffectFor("clear")];
                        handleUpdateEvent(i, eIdx, { effects: next });
                        commit();
                      }}
                      disabled={isReadonly}
                      title="効果を追加"
                    >
                      <i className="bi bi-plus-lg" /> 効果追加
                    </button>
                  </div>
                  {(ev.effects ?? []).length === 0 && (
                    <div className="screen-items-event-effects-empty">効果はまだありません (「効果追加」で足せます)</div>
                  )}
                  {(ev.effects ?? []).map((eff, fIdx) => (
                    <div key={fIdx} className="screen-items-event-effect-row">
                      <select
                        className="form-control form-control-sm screen-items-event-effect-kind"
                        value={eff.kind}
                        onChange={(e) => {
                          const newKind = e.target.value as ScreenItemEventEffect["kind"];
                          const next = (ev.effects ?? []).map((item, ii) =>
                            ii === fIdx ? defaultEffectFor(newKind) : item
                          );
                          handleUpdateEvent(i, eIdx, { effects: next });
                          commit();
                        }}
                        disabled={isReadonly}
                      >
                        <option value="clear">値を消す (clear)</option>
                        <option value="setReadonly">読み取り専用にする (setReadonly)</option>
                        <option value="setEnabled">使える・使えないを切り替える (setEnabled)</option>
                        <option value="setVisible">表示・非表示を切り替える (setVisible)</option>
                        <option value="setOptions">選択肢を入れ替える (setOptions)</option>
                        <option value="showDialog">ダイアログを出す (showDialog)</option>
                        <option value="setMessage">メッセージを出す (setMessage)</option>
                        <option value="refreshList">一覧を読み直す (refreshList)</option>
                        <option value="applyAjaxResult">通信の結果を反映する (applyAjaxResult)</option>
                      </select>
                      {/* kind 別インライン入力 */}
                      {(eff.kind === "clear" || eff.kind === "refreshList") && (
                        <input
                          className="form-control form-control-sm screen-items-event-effect-value"
                          value={eff.target}
                          onChange={(e) => {
                            const next = (ev.effects ?? []).map((item, ii) =>
                              ii === fIdx ? { ...eff, target: e.target.value as Identifier } : item
                            );
                            handleUpdateEvent(i, eIdx, { effects: next });
                          }}
                          onBlur={commit}
                          placeholder="対象の項目 ID (例: customerId)"
                          disabled={isReadonly}
                        />
                      )}
                      {(eff.kind === "setReadonly" || eff.kind === "setEnabled" || eff.kind === "setVisible") && (
                        <>
                          <input
                            className="form-control form-control-sm screen-items-event-effect-value"
                            value={eff.target}
                            onChange={(e) => {
                              const next = (ev.effects ?? []).map((item, ii) =>
                                ii === fIdx ? { ...eff, target: e.target.value as Identifier } : item
                              );
                              handleUpdateEvent(i, eIdx, { effects: next });
                            }}
                            onBlur={commit}
                            placeholder="対象の項目 ID (例: customerId)"
                            disabled={isReadonly}
                          />
                          {/* value 編集 — boolean / expression 切替 (#1303 課題 1) */}
                          {typeof eff.value === "boolean" ? (
                            <span className="screen-items-event-effect-value-boolean">
                              <label className="form-check-label d-flex align-items-center gap-1">
                                <input
                                  type="checkbox"
                                  className="form-check-input m-0"
                                  checked={eff.value}
                                  onChange={(e) => {
                                    const next = (ev.effects ?? []).map((item, ii) =>
                                      ii === fIdx ? { ...eff, value: e.target.checked } : item
                                    );
                                    handleUpdateEvent(i, eIdx, { effects: next });
                                    commit();
                                  }}
                                  disabled={isReadonly}
                                />
                                {eff.value ? "true" : "false"}
                              </label>
                              <button
                                type="button"
                                className="btn btn-sm btn-link p-0 ms-2"
                                onClick={() => {
                                  const next = (ev.effects ?? []).map((item, ii) =>
                                    ii === fIdx ? { ...eff, value: "" as TemplateString } : item
                                  );
                                  handleUpdateEvent(i, eIdx, { effects: next });
                                  commit();
                                }}
                                disabled={isReadonly}
                                title="式モードに切替"
                              >
                                式に切替
                              </button>
                            </span>
                          ) : (
                            <span className="screen-items-event-effect-value-expression">
                              <input
                                className="form-control form-control-sm screen-items-event-effect-value"
                                value={eff.value as string}
                                onChange={(e) => {
                                  const next = (ev.effects ?? []).map((item, ii) =>
                                    ii === fIdx ? { ...eff, value: e.target.value as TemplateString } : item
                                  );
                                  handleUpdateEvent(i, eIdx, { effects: next });
                                }}
                                onBlur={commit}
                                placeholder="例: @var.* / TemplateString 式"
                                disabled={isReadonly}
                              />
                              <button
                                type="button"
                                className="btn btn-sm btn-link p-0 ms-2"
                                onClick={() => {
                                  const next = (ev.effects ?? []).map((item, ii) =>
                                    ii === fIdx ? { ...eff, value: false } : item
                                  );
                                  handleUpdateEvent(i, eIdx, { effects: next });
                                  commit();
                                }}
                                disabled={isReadonly}
                                title="boolean モードに切替"
                              >
                                boolean に戻す
                              </button>
                            </span>
                          )}
                        </>
                      )}
                      {eff.kind === "setOptions" && (
                        <>
                          <input
                            className="form-control form-control-sm screen-items-event-effect-value"
                            value={eff.target}
                            onChange={(e) => {
                              const next = (ev.effects ?? []).map((item, ii) =>
                                ii === fIdx ? { ...eff, target: e.target.value as Identifier } : item
                              );
                              handleUpdateEvent(i, eIdx, { effects: next });
                            }}
                            onBlur={commit}
                            placeholder="対象の項目 ID (例: customerId)"
                            disabled={isReadonly}
                          />
                          {/* value: @options.<name> 補完対応 (#1303) */}
                          <ReferenceCompletionInput
                            value={eff.value}
                            onValueChange={(val) => {
                              const next = (ev.effects ?? []).map((item, ii) =>
                                ii === fIdx ? { ...eff, value: val } : item
                              );
                              handleUpdateEvent(i, eIdx, { effects: next });
                            }}
                            onCommit={commit}
                            resolvers={[screenHierarchicalResolver, thisResolver, selfResolver, genericDefinitionResolver, convResolver]}
                            ctx={{
                              workspace,
                              conventions,
                              currentScreenId: screenId,
                              currentScreenItems: (file?.items ?? []).map((it) => ({ id: it.id, label: it.label, selectable: it.presentation?.selection === "single" })),
                              currentDocumentKind: "screen",
                              currentSelfRef: file?.items[i]
                                ? { kind: "screenItem", id: file.items[i].id }
                                : undefined,
                              genericDefinitionsByKind,
                            }}
                            className="form-control form-control-sm screen-items-event-effect-value"
                            placeholder="例: @options.<name> / catalogRef / 式"
                            disabled={isReadonly}
                          />
                        </>
                      )}
                      {(eff.kind === "showDialog" || eff.kind === "setMessage") && (
                        <>
                          {/* target: @dialog.<name> / @messageArea.<name> 補完対応 (#1303) */}
                          <ReferenceCompletionInput
                            value={eff.target}
                            onValueChange={(val) => {
                              const next = (ev.effects ?? []).map((item, ii) =>
                                ii === fIdx ? { ...eff, target: val } : item
                              );
                              handleUpdateEvent(i, eIdx, { effects: next });
                            }}
                            onCommit={commit}
                            resolvers={[screenHierarchicalResolver, thisResolver, selfResolver, genericDefinitionResolver, convResolver]}
                            ctx={{
                              workspace,
                              conventions,
                              currentScreenId: screenId,
                              currentScreenItems: (file?.items ?? []).map((it) => ({ id: it.id, label: it.label, selectable: it.presentation?.selection === "single" })),
                              currentDocumentKind: "screen",
                              currentSelfRef: file?.items[i]
                                ? { kind: "screenItem", id: file.items[i].id }
                                : undefined,
                              genericDefinitionsByKind,
                            }}
                            className="form-control form-control-sm screen-items-event-effect-value"
                            placeholder={eff.kind === "showDialog" ? "例: @dialog.<name>" : "例: @messageArea.<name>"}
                            disabled={isReadonly}
                          />
                          <input
                            className="form-control form-control-sm screen-items-event-effect-value"
                            value={eff.value ?? ""}
                            onChange={(e) => {
                              const next = (ev.effects ?? []).map((item, ii) =>
                                ii === fIdx ? { ...eff, value: e.target.value || undefined } : item
                              );
                              handleUpdateEvent(i, eIdx, { effects: next });
                            }}
                            onBlur={commit}
                            placeholder="値 (省略可)"
                            disabled={isReadonly}
                          />
                        </>
                      )}
                      {eff.kind === "applyAjaxResult" && (
                        <div className="screen-items-event-effect-mapping-block">
                          <div className="screen-items-event-effect-mapping-header">
                            <span className="screen-items-event-label">応答の受け取り<KeyName>mapping</KeyName></span>
                            <button
                              type="button"
                              className="btn btn-sm btn-link p-0"
                              onClick={() => {
                                const currentMapping = { ...(eff.mapping ?? {}) };
                                if ("" in currentMapping) return;
                                const next = (ev.effects ?? []).map((item, ii) =>
                                  ii === fIdx ? { ...eff, mapping: { ...currentMapping, "": "" as Identifier } } : item
                                );
                                handleUpdateEvent(i, eIdx, { effects: next });
                                commit();
                              }}
                              disabled={isReadonly}
                              title="mapping 行を追加"
                            >
                              <i className="bi bi-plus-lg" /> 追加
                            </button>
                          </div>
                          {Object.entries(eff.mapping ?? {}).map(([mk, mv], mIdx) => (
                            <div key={`${mIdx}-${mk}`} className="screen-items-event-effect-mapping-row">
                              <input
                                className="form-control form-control-sm"
                                value={mk}
                                onChange={(e) => {
                                  const newKey = e.target.value;
                                  const entries = Object.entries(eff.mapping ?? {});
                                  const collision = entries.some(([kk], ii) => ii !== mIdx && kk === newKey && newKey !== "");
                                  if (collision) return;
                                  const nextMap: Record<string, Identifier> = {};
                                  entries.forEach(([kk, vv], ii) => {
                                    nextMap[ii === mIdx ? newKey : kk] = vv;
                                  });
                                  const next = (ev.effects ?? []).map((item, ii) =>
                                    ii === fIdx ? { ...eff, mapping: nextMap } : item
                                  );
                                  handleUpdateEvent(i, eIdx, { effects: next });
                                }}
                                onBlur={commit}
                                placeholder="応答の中の場所 (例: data.cities)"
                                disabled={isReadonly}
                              />
                              <span className="screen-items-event-effect-mapping-eq">=</span>
                              <input
                                className="form-control form-control-sm"
                                value={mv}
                                onChange={(e) => {
                                  const nextMap = { ...(eff.mapping ?? {}), [mk]: e.target.value as Identifier };
                                  const next = (ev.effects ?? []).map((item, ii) =>
                                    ii === fIdx ? { ...eff, mapping: nextMap } : item
                                  );
                                  handleUpdateEvent(i, eIdx, { effects: next });
                                }}
                                onBlur={commit}
                                placeholder="反映先の項目 ID (例: cityId)"
                                disabled={isReadonly}
                              />
                              <button
                                type="button"
                                className="btn btn-sm btn-link text-danger p-0"
                                onClick={() => {
                                  const nextMap = { ...(eff.mapping ?? {}) };
                                  delete nextMap[mk];
                                  const next = (ev.effects ?? []).map((item, ii) =>
                                    ii === fIdx ? { ...eff, mapping: nextMap } : item
                                  );
                                  handleUpdateEvent(i, eIdx, { effects: next });
                                  commit();
                                }}
                                disabled={isReadonly}
                                title="mapping 行を削除"
                              >
                                <i className="bi bi-x" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                      {/* 削除ボタン */}
                      <button
                        type="button"
                        className="btn btn-sm btn-link text-danger p-0"
                        onClick={() => {
                          const next = (ev.effects ?? []).filter((_, ii) => ii !== fIdx);
                          handleUpdateEvent(i, eIdx, { effects: next.length > 0 ? next : undefined });
                          commit();
                        }}
                        disabled={isReadonly}
                        title="効果を削除"
                      >
                        <i className="bi bi-x" />
                      </button>
                    </div>
                  ))}
                </div>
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
