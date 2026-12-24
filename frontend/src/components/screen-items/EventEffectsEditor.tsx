/**
 * イベントの「終わったあとにすること」(効果 `effects[]`) の編集 (#1283)。項目定義の表のイベントの行と、画面の設計の右の詳細の「動き」が使う
 * (#1768。同じものを 2 つ持たない)。種類の名前は screenEditorTerms.ts の表 (英語の名前は見出しに出さない。仕様 2.3.4)。
 */
import { ReferenceCompletionInput } from "../common/ReferenceCompletionInput";
import { convResolver } from "../../utils/reference-completer/convResolver";
import { screenHierarchicalResolver } from "../../utils/reference-completer/screenHierarchicalResolver";
import { thisResolver } from "../../utils/reference-completer/thisResolver";
import { selfResolver } from "../../utils/reference-completer/selfResolver";
import { genericDefinitionResolver } from "../../utils/reference-completer/genericDefinitionResolver";
import type { CompletionContext } from "../../utils/reference-completer/types";
import type { ScreenItemEventEffect, Identifier, TemplateString } from "../../types/v3";
import { screenEventEffectLabel } from "@harmony/shared";
import { defaultEffectFor } from "./screenItemEffects";
import { KeyName } from "../common/KeyName";

/** 種類の並び (選ぶ欄の順) */
const EFFECT_KINDS: ScreenItemEventEffect["kind"][] = ["clear", "setReadonly", "setEnabled", "setVisible", "setOptions", "showDialog", "setMessage", "refreshList", "applyAjaxResult"];

export interface EventEffectsEditorProps {
  effects: ScreenItemEventEffect[];
  /** 効果の並びを替える (空の並びは undefined)。打っている間も呼ぶ。確定は commit */
  onChange: (next: ScreenItemEventEffect[] | undefined) => void;
  commit: () => void;
  isReadonly: boolean;
  /** 対象・値の補完に使う (画面項目・規約・汎用定義) */
  completionCtx: CompletionContext;
  /** 見出しの名前 (表は「効果」、右の詳細は畳みの見出しを外で出すので無し) */
  title?: string;
}

export function EventEffectsEditor({ effects, onChange, commit, isReadonly, completionCtx, title = "効果" }: EventEffectsEditorProps) {
  const setEffects = (next: ScreenItemEventEffect[] | undefined) => onChange(next && next.length > 0 ? next : undefined);
  return (
    <div className="screen-items-event-effects">
      <div className="screen-items-event-effects-header">
        <span className="screen-items-event-label">{title}<KeyName>effects</KeyName></span>
        <button
          type="button"
          className="btn btn-sm btn-link p-0"
          onClick={() => {
            const next = [...effects, defaultEffectFor("clear")];
            setEffects(next);
            commit();
          }}
          disabled={isReadonly}
          title="効果を追加"
        >
          <i className="bi bi-plus-lg" /> 効果追加
        </button>
      </div>
      {effects.length === 0 && (
        <div className="screen-items-event-effects-empty">効果はまだありません (「効果追加」で足せます)</div>
      )}
      {effects.map((eff, fIdx) => (
        <div key={fIdx} className="screen-items-event-effect-row">
          <select
            className="form-control form-control-sm screen-items-event-effect-kind"
            value={eff.kind}
            onChange={(e) => {
              const newKind = e.target.value as ScreenItemEventEffect["kind"];
              const next = effects.map((item, ii) =>
                ii === fIdx ? defaultEffectFor(newKind) : item
              );
              setEffects(next);
              commit();
            }}
            disabled={isReadonly}
          >
            {EFFECT_KINDS.map((k) => <option key={k} value={k}>{screenEventEffectLabel(k) ?? k}</option>)}
          </select>
          {/* kind 別インライン入力 */}
          {(eff.kind === "clear" || eff.kind === "refreshList") && (
            <input
              className="form-control form-control-sm screen-items-event-effect-value"
              value={eff.target}
              onChange={(e) => {
                const next = effects.map((item, ii) =>
                  ii === fIdx ? { ...eff, target: e.target.value as Identifier } : item
                );
                setEffects(next);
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
                  const next = effects.map((item, ii) =>
                    ii === fIdx ? { ...eff, target: e.target.value as Identifier } : item
                  );
                  setEffects(next);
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
                        const next = effects.map((item, ii) =>
                          ii === fIdx ? { ...eff, value: e.target.checked } : item
                        );
                        setEffects(next);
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
                      const next = effects.map((item, ii) =>
                        ii === fIdx ? { ...eff, value: "" as TemplateString } : item
                      );
                      setEffects(next);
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
                      const next = effects.map((item, ii) =>
                        ii === fIdx ? { ...eff, value: e.target.value as TemplateString } : item
                      );
                      setEffects(next);
                    }}
                    onBlur={commit}
                    placeholder="例: @var.* / TemplateString 式"
                    disabled={isReadonly}
                  />
                  <button
                    type="button"
                    className="btn btn-sm btn-link p-0 ms-2"
                    onClick={() => {
                      const next = effects.map((item, ii) =>
                        ii === fIdx ? { ...eff, value: false } : item
                      );
                      setEffects(next);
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
                  const next = effects.map((item, ii) =>
                    ii === fIdx ? { ...eff, target: e.target.value as Identifier } : item
                  );
                  setEffects(next);
                }}
                onBlur={commit}
                placeholder="対象の項目 ID (例: customerId)"
                disabled={isReadonly}
              />
              {/* value: @options.<name> 補完対応 (#1303) */}
              <ReferenceCompletionInput
                value={eff.value}
                onValueChange={(val) => {
                  const next = effects.map((item, ii) =>
                    ii === fIdx ? { ...eff, value: val } : item
                  );
                  setEffects(next);
                }}
                onCommit={commit}
                resolvers={[screenHierarchicalResolver, thisResolver, selfResolver, genericDefinitionResolver, convResolver]}
                ctx={completionCtx}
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
                  const next = effects.map((item, ii) =>
                    ii === fIdx ? { ...eff, target: val } : item
                  );
                  setEffects(next);
                }}
                onCommit={commit}
                resolvers={[screenHierarchicalResolver, thisResolver, selfResolver, genericDefinitionResolver, convResolver]}
                ctx={completionCtx}
                className="form-control form-control-sm screen-items-event-effect-value"
                placeholder={eff.kind === "showDialog" ? "例: @dialog.<name>" : "例: @messageArea.<name>"}
                disabled={isReadonly}
              />
              <input
                className="form-control form-control-sm screen-items-event-effect-value"
                value={eff.value ?? ""}
                onChange={(e) => {
                  const next = effects.map((item, ii) =>
                    ii === fIdx ? { ...eff, value: e.target.value || undefined } : item
                  );
                  setEffects(next);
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
                    const next = effects.map((item, ii) =>
                      ii === fIdx ? { ...eff, mapping: { ...currentMapping, "": "" as Identifier } } : item
                    );
                    setEffects(next);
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
                      const next = effects.map((item, ii) =>
                        ii === fIdx ? { ...eff, mapping: nextMap } : item
                      );
                      setEffects(next);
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
                      const next = effects.map((item, ii) =>
                        ii === fIdx ? { ...eff, mapping: nextMap } : item
                      );
                      setEffects(next);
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
                      const next = effects.map((item, ii) =>
                        ii === fIdx ? { ...eff, mapping: nextMap } : item
                      );
                      setEffects(next);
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
              const next = effects.filter((_, ii) => ii !== fIdx);
              setEffects(next.length > 0 ? next : undefined);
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
  );
}
