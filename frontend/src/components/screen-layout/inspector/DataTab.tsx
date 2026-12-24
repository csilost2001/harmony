/**
 * 右の詳細の「データ」(項目の値の決まり。#1768 仕様 2.2)。画面項目の割り当て・型・入出力・値の出所と保存先・入力の決まり・選択肢・
 * 表示書式・状態・入力の誤りのときの文・一覧の列・その他の欄 (読むだけ)。欄の名前は 2.5 (デザインと表で同じ)
 */
import { SCREEN_ITEM_ERROR_MESSAGE_LABELS, SCREEN_ITEM_TYPE_LABELS, type LayoutNode } from "@harmony/shared";
import type { ScreenItem, ScreenItemPresentationColumn, Table, View } from "../../../types/v3";
import { AttrClipboardBar } from "../AttrClipboardBar";
import { applyAttrs } from "../../../utils/itemAttrs";
import { AdvancedFold } from "../../common/AdvancedFold";
import { ConvCompletionInput } from "../../common/ConvCompletionInput";
import { DISPLAY_FORMAT_PRESETS } from "../../screen-items/internal/screenItemsConstants";
import type { ConventionsCatalog } from "../../../schemas/conventionsValidator";
import { queryHintKind } from "../layoutQueryHint";
import { BindingEditor } from "./BindingEditor";
import { DraftField, NumberInput, Row, TextInput } from "./inspectorFields";
import { hasValue, ITEM_HOST_TYPES, readOnlyItemFields, showItemField } from "./inspectorModel";

const PRIMITIVES = Object.entries(SCREEN_ITEM_TYPE_LABELS);
/** 入力の誤りのときの文の 5 つ (原本のキーの名前は、表で見るの欄の名前と同じ) */
const ERROR_KEYS = Object.keys(SCREEN_ITEM_ERROR_MESSAGE_LABELS);
/** 既定の文の下書き (表で見るの「メッセージの下書き」と同じ言い方) */
const errorDraft = (key: string, label: string): string => ({
  required: `${label}を入力してください`, minLength: `${label}が短すぎます`, maxLength: `${label}が長すぎます`, pattern: `${label}の形式が正しくありません`, range: `${label}が範囲の外です`,
} as Record<string, string>)[key] ?? "";

export interface DataTabProps {
  node: LayoutNode;
  item: ScreenItem | undefined;
  items: ScreenItem[];
  nodes: LayoutNode[];
  editable: boolean;
  tables: readonly Table[];
  views: readonly View[];
  processFlows: ReadonlyArray<{ id: string; name: string }>;
  hideItemEditor?: boolean;
  onNodeChange: (fn: (n: LayoutNode) => LayoutNode, commit: boolean) => void;
  onItemChange: (fn: (i: ScreenItem) => ScreenItem, commit: boolean) => void;
  setItem: <K extends keyof ScreenItem>(k: K, v: ScreenItem[K] | undefined, commit?: boolean) => void;
  onCommit: () => void;
  /** 画面に置いていない項目 (表で見る): 部品の欄 (画面項目の割り当て) を出さない (#1768 仕様 2.2) */
  itemOnly?: boolean;
  /** 規約 (入力書式・入力の誤りのときの文の @conv の補完) */
  conventions?: ConventionsCatalog | null;
}

export function DataTab(props: DataTabProps) {
  const { node, item, items, nodes, editable, onNodeChange, hideItemEditor, itemOnly } = props;
  return (
    <>
      {ITEM_HOST_TYPES.has(node.type) && !itemOnly && (
        <Row label="画面項目 (この部品が表す項目)" htmlFor="sld-itemref" field="itemRef">
          <select id="sld-itemref" className="sld-input" value={node.itemRef ?? ""} disabled={!editable}
            onChange={(e) => onNodeChange((n) => { const next = { ...n }; if (e.target.value) next.itemRef = e.target.value; else delete next.itemRef; return next; }, true)}>
            <option value="">（未割当）</option>
            {items.map((i) => <option key={i.id} value={i.id}>{i.label || i.id}（{i.id}）</option>)}
            {node.itemRef && !items.some((i) => i.id === node.itemRef) && <option value={node.itemRef}>{node.itemRef} (見つかりません)</option>}
          </select>
        </Row>
      )}
      {item && !hideItemEditor && <ItemData {...props} item={item} nodes={nodes} />}
      {!item && ITEM_HOST_TYPES.has(node.type) && <p className="sld-hint">画面項目を割り当てると、型・入出力・値の出所と保存先・入力の決まりをここで決められます。</p>}
    </>
  );
}

function ItemData({ node, item, items, nodes, editable, tables, views, processFlows, onItemChange, setItem, onCommit, conventions }: DataTabProps & { item: ScreenItem }) {
  const id = item.id as string;
  const isTable = node.type === "table";
  const primitive = typeof item.type === "string" ? item.type : "";
  const show = (f: Parameters<typeof showItemField>[0]) => showItemField(f, item, isTable);
  const optionsText = (item.options ?? []).map((o) => (o.value === o.label ? o.value : `${o.value}:${o.label}`)).join("\n");
  const queryHint = queryHintKind(item as { binding?: { kind?: string } }, node.id, nodes, items as Array<{ id: string; binding?: { kind?: string } }>);
  const errors = (item.errorMessages ?? {}) as Record<string, string | undefined>;
  const otherErrorKeys = Object.keys(errors).filter((k) => !ERROR_KEYS.map(errKey).includes(k));
  const readOnly = readOnlyItemFields(item);
  const label = String(item.label || item.id);

  return (
    <div className="sld-item-editor" data-testid="layout-item-editor">
      <AttrClipboardBar editable={editable} source={item} targetCount={1} onPaste={(snap, keys) => onItemChange((i) => applyAttrs(i, snap, keys), true)} />
      {(show("type") || show("direction")) && (
        <div className="sld-row-2">
          {show("type") && (
            <Row label="型" htmlFor="sld-item-type" field="type" keyName="type">
              {primitive || item.type === undefined ? (
                <select id="sld-item-type" className="sld-input" value={primitive} disabled={!editable} onChange={(e) => setItem("type", (e.target.value || undefined) as ScreenItem["type"])}>
                  {!primitive && <option value="">（決めていない）</option>}
                  {PRIMITIVES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              ) : (
                // 構造の型・拡張の型は名前を出して読むだけ (表で見るの型の欄で、拡張の型は補完で打てる。仕様 7 章 U-11)
                <input id="sld-item-type" className="sld-input sld-mono" value={JSON.stringify(item.type)} disabled readOnly title="構造の型・拡張の型は、表で見るの「型」で打てます" />
              )}
            </Row>
          )}
          {show("direction") && (
            <Row label="入出力" htmlFor="sld-item-dir" field="direction" keyName="direction">
              <select id="sld-item-dir" className="sld-input" value={item.direction ?? "in"} disabled={!editable} onChange={(e) => setItem("direction", e.target.value as ScreenItem["direction"])}>
                <option value="in">入力</option><option value="out">表示</option><option value="both">入力と表示</option>
              </select>
            </Row>
          )}
        </div>
      )}

      <BindingEditor item={item} editable={editable} tables={tables} views={views} processFlows={processFlows} onItemChange={onItemChange} onCommit={onCommit} />
      {(!item.binding || item.binding.kind === "queryParam") && !isTable && (item.direction ?? "in") !== "out" && (
        <Row label="一覧の絞り込み (問い合わせの名前)" htmlFor="sld-item-query">
          <TextInput id="sld-item-query" mono value={item.binding?.kind === "queryParam" ? (item.binding.path ?? "") : ""} disabled={!editable}
            placeholder="例: cardId (一覧を読むアクションの入力の名前)"
            onLive={(v) => setItem("binding", (v.trim() ? { ...(item.binding ?? {}), kind: "queryParam", path: v.trim() } : undefined) as ScreenItem["binding"], false)} onDone={onCommit} />
          <p className="sld-hint">入れると、この欄の値を ?名前=値 で URL に持ち、画面を開いたときに読むアクションの同じ名前の入力に渡します (一覧の絞り込み)。値の出所と保存先は「一覧の絞り込み」になります。</p>
        </Row>
      )}
      {queryHint && (
        // 検索条件の中の項目か、同じ画面に絞り込みが既にあるときだけ出す。経路・セッションの結びつきは対象外 (#1650。layoutQueryHint.ts)
        <div className="sld-row" data-testid="sld-item-query-hint">
          <p className="sld-hint">一覧の絞り込みに使うときは、下のボタンで値の出所と保存先を「一覧の絞り込み」(名前は項目の ID) に付け替えます (いまの結び: {queryHint})。付け替えると、いまの結びの道・書式の手がかりなどは消えます (元に戻すで戻せます)。</p>
          <button type="button" className="sld-btn" disabled={!editable} data-testid="sld-item-query-apply"
            onClick={() => setItem("binding", { kind: "queryParam", path: item.id } as ScreenItem["binding"])}>
            <i className="bi bi-funnel" /> 一覧の絞り込みにする
          </button>
        </div>
      )}

      <div className="sld-checks sld-checks-wrap">
        {show("required") && <label data-detail-field="required"><input type="checkbox" checked={!!item.required} disabled={!editable} onChange={(e) => setItem("required", e.target.checked || undefined)} data-testid="detail-required" /> 必須</label>}
        <label data-detail-field="nonVisual" title="画面の内部状態・隠し値。部品として置かず、未配置の警告・自動配置の対象外にする"><input type="checkbox" checked={!!item.nonVisual} disabled={!editable} onChange={(e) => setItem("nonVisual", e.target.checked || undefined)} data-testid="layout-item-non-visual" /> 画面に表示しない</label>
      </div>
      {(show("minLength") || show("maxLength")) && (primitive === "string" || primitive === "" || hasValue(item.minLength) || hasValue(item.maxLength)) && (
        <div className="sld-row-2">
          <Row label="最小桁" htmlFor="sld-item-minl" field="minLength" keyName="minLength"><NumberInput id="sld-item-minl" value={item.minLength} min={0} disabled={!editable} onChange={(v) => setItem("minLength", v)} /></Row>
          <Row label="最大桁" htmlFor="sld-item-maxl" field="maxLength" keyName="maxLength"><NumberInput id="sld-item-maxl" value={item.maxLength} min={1} disabled={!editable} onChange={(v) => setItem("maxLength", v)} testId="detail-max-length" /></Row>
        </div>
      )}
      {(show("min") || show("max")) && (primitive === "integer" || primitive === "number" || hasValue(item.min) || hasValue(item.max) || hasValue(item.step)) && (
        <div className="sld-row-2">
          <Row label="最小値" htmlFor="sld-item-min" field="min" keyName="min"><NumberInput id="sld-item-min" value={item.min as number | undefined} disabled={!editable} onChange={(v) => setItem("min", v as ScreenItem["min"])} /></Row>
          <Row label="最大値" htmlFor="sld-item-max" field="max" keyName="max"><NumberInput id="sld-item-max" value={item.max as number | undefined} disabled={!editable} onChange={(v) => setItem("max", v as ScreenItem["max"])} /></Row>
          <Row label="刻み" htmlFor="sld-item-step" field="step" keyName="step"><NumberInput id="sld-item-step" value={item.step as number | undefined} min={0} disabled={!editable} onChange={(v) => setItem("step", v as ScreenItem["step"])} /></Row>
        </div>
      )}
      {show("options") && (
        <Row label="選択肢 (1 行 1 件、値:表示名)" htmlFor="sld-item-options" field="options" keyName="options">
          <DraftField key={id} value={optionsText} onCommit={(text) => {
            const opts = text.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => {
              const k = l.indexOf(":");
              return k > 0 ? { value: l.slice(0, k).trim(), label: l.slice(k + 1).trim() } : { value: l, label: l };
            });
            setItem("options", opts.length ? (opts as ScreenItem["options"]) : undefined);
          }} render={({ value, onChange, onBlur }) => (
            <textarea id="sld-item-options" className="sld-input sld-mono" rows={3} value={value} disabled={!editable} data-testid="detail-options"
              onChange={(e) => onChange(e.target.value)} onBlur={onBlur} />
          )} />
        </Row>
      )}

      {/* 「基本だけ」: めったに使わない欄は「詳しい設定」に畳む。値があれば開いて出す (#1766) */}
      <AdvancedFold filled={[item.pattern, item.displayFormat, item.readonly, item.disabled, item.visibleWhen, item.enabledWhen].filter(hasValue).length} testId="layout-item-advanced">
        {show("pattern") && (
          <Row label="入力書式 (正規表現 / 規約の参照)" htmlFor="sld-item-pattern" field="pattern" keyName="pattern">
            <ConvCompletionInput id="sld-item-pattern" className="sld-input sld-mono" value={(item.pattern as string) ?? ""} disabled={!editable} placeholder="例: @conv.regex.postalCode" conventions={conventions ?? null} onValueChange={(v) => setItem("pattern", v as ScreenItem["pattern"], false)} onCommit={onCommit} />
          </Row>
        )}
        <Row label="表示書式" htmlFor="sld-item-format" field="displayFormat" keyName="displayFormat">
          <TextInput id="sld-item-format" list="sld-item-format-presets" value={(item.displayFormat as string) ?? ""} disabled={!editable} placeholder="例: YYYY/MM/DD" onLive={(v) => setItem("displayFormat", v as ScreenItem["displayFormat"], false)} onDone={onCommit} />
          {/* 候補 (前の項目定義の詳細の「表示フォーマット」と同じ。7 章 E-10) */}
          <datalist id="sld-item-format-presets">{DISPLAY_FORMAT_PRESETS.map((f) => <option key={f} value={f} />)}</datalist>
        </Row>
        <div className="sld-checks sld-checks-wrap">
          {show("readonly") && <label data-detail-field="readonly"><input type="checkbox" checked={!!item.readonly} disabled={!editable} onChange={(e) => setItem("readonly", e.target.checked || undefined)} /> 読み取り専用</label>}
          <label data-detail-field="disabled"><input type="checkbox" checked={!!item.disabled} disabled={!editable} onChange={(e) => setItem("disabled", e.target.checked || undefined)} /> 使えない</label>
        </div>
        <Row label="表示する条件" htmlFor="sld-item-visible" field="visibleWhen" keyName="visibleWhen">
          <TextInput id="sld-item-visible" mono value={(item.visibleWhen as string) ?? ""} disabled={!editable} placeholder="例: @inputs.role === 'admin'" onLive={(v) => setItem("visibleWhen", v as ScreenItem["visibleWhen"], false)} onDone={onCommit} />
        </Row>
        <Row label="使える条件" htmlFor="sld-item-enabled" field="enabledWhen" keyName="enabledWhen">
          <TextInput id="sld-item-enabled" mono value={(item.enabledWhen as string) ?? ""} disabled={!editable} placeholder="例: @inputs.status !== 'locked'" onLive={(v) => setItem("enabledWhen", v as ScreenItem["enabledWhen"], false)} onDone={onCommit} />
        </Row>
      </AdvancedFold>

      {!isTable && ((item.direction ?? "in") !== "out" || Object.keys(errors).length > 0) && (
        <AdvancedFold filled={Object.values(errors).filter(hasValue).length} testId="layout-item-errors" label="入力の誤りのときの文">
          <div className="sld-errors" data-detail-field="errorMessages">
            {ERROR_KEYS.map((k) => (
              <Row key={k} label={SCREEN_ITEM_ERROR_MESSAGE_LABELS[k]} htmlFor={`sld-item-err-${k}`} field={`errorMessages.${k}`} keyName={k === "pattern" ? "invalidFormat" : k === "range" ? "outOfRange" : k}>
                <div className="sld-row-inline">
                  {/* 規約 (@conv.msg.*) の補完つき (前の項目定義のエラーメッセージの欄と同じ。F12 で規約へ。7 章 F-01) */}
                  <ConvCompletionInput id={`sld-item-err-${k}`} className="sld-input" value={errors[errKey(k)] ?? ""} disabled={!editable} placeholder={`例: ${errorDraft(k, label)}`} conventions={conventions ?? null}
                    onValueChange={(v) => onItemChange((i) => setError(i, errKey(k), v), false)} onCommit={onCommit} />
                  {editable && !errors[errKey(k)] && (
                    <button type="button" className="sld-icon-btn" title="下書きを入れる" aria-label={`入力の誤りのときの文 (${SCREEN_ITEM_ERROR_MESSAGE_LABELS[k]}) に下書きを入れる`}
                      onClick={() => onItemChange((i) => setError(i, errKey(k), errorDraft(k, label)), true)}><i className="bi bi-magic" /></button>
                  )}
                </div>
              </Row>
            ))}
            {otherErrorKeys.length > 0 && (
              <p className="sld-hint">ほかの文 (この画面では直せない。読むだけ): {otherErrorKeys.map((k) => <span key={k}><code>{k}</code> {errors[k]} </span>)}</p>
            )}
          </div>
        </AdvancedFold>
      )}

      {isTable && <ColumnsEditor item={item} editable={editable} onItemChange={onItemChange} onCommit={onCommit} />}

      {readOnly.length > 0 && (
        <div className="sld-row" data-detail-field="otherFields" data-testid="detail-other-fields">
          <span className="sld-field-label">その他の欄 (この画面では直せない。読むだけで、保存しても消えません)</span>
          <ul className="sld-readonly-list">
            {readOnly.map(([l, key, v]) => <li key={key}>{l} <code>{v}</code></li>)}
          </ul>
        </div>
      )}
    </div>
  );
}

/** 画面の名前 (2.5) と原本のキー: 「形式の誤り」は invalidFormat、「範囲の外」は outOfRange (表で見るの欄と同じキーに書く) */
const errKey = (k: string) => (k === "pattern" ? "invalidFormat" : k === "range" ? "outOfRange" : k);

function setError(i: ScreenItem, key: string, v: string): ScreenItem {
  const em = { ...((i.errorMessages ?? {}) as Record<string, string>) };
  if (v) em[key] = v; else delete em[key];
  const next = { ...i } as ScreenItem;
  if (Object.keys(em).length) next.errorMessages = em as ScreenItem["errorMessages"]; else delete next.errorMessages;
  return next;
}

function ColumnsEditor({ item, editable, onItemChange, onCommit }: { item: ScreenItem; editable: boolean; onItemChange: DataTabProps["onItemChange"]; onCommit: () => void }) {
  const cols = item.presentation?.columns ?? [];
  const setCols = (next: ScreenItemPresentationColumn[], commit = true) =>
    onItemChange((i) => ({ ...i, presentation: { ...(i.presentation ?? { kind: "table" }), kind: i.presentation?.kind ?? "table", columns: next } }), commit);
  if (item.presentation?.viewDefinitionId && cols.length === 0) {
    return <p className="sld-hint" data-detail-field="columns">列はビュー定義「{item.presentation.viewDefinitionId}」で定義されています。</p>;
  }
  return (
    <div className="sld-row" data-detail-field="columns">
      <span className="sld-field-label">一覧の列 ({cols.length})</span>
      <table className="sld-cols-table">
        <thead><tr><th>見出し</th><th>値の参照</th><th aria-label="操作" /></tr></thead>
        <tbody>
          {cols.map((c, k) => (
            <tr key={c.id} title={[c.type && `型: ${c.type}`, c.format && `書式: ${c.format}`, c.width && `幅: ${c.width}`].filter(Boolean).join(" / ") || undefined}>
              <td><input className="sld-input" value={c.label as string} disabled={!editable} aria-label={`列 ${k + 1} の見出し`}
                onChange={(e) => setCols(cols.map((x, j) => (j === k ? { ...x, label: e.target.value as typeof x.label } : x)), false)} onBlur={onCommit} /></td>
              <td><input className="sld-input sld-mono" value={c.path} disabled={!editable} aria-label={`列 ${k + 1} の値の参照`}
                onChange={(e) => setCols(cols.map((x, j) => (j === k ? { ...x, path: e.target.value } : x)), false)} onBlur={onCommit} /></td>
              <td><button type="button" className="sld-icon-btn danger" disabled={!editable} title="列を削除" onClick={() => setCols(cols.filter((_, j) => j !== k))}><i className="bi bi-x" /></button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" className="sld-btn" disabled={!editable} onClick={() => {
        let n = cols.length + 1;
        while (cols.some((c) => c.id === `col${n}`)) n++;
        setCols([...cols, { id: `col${n}` as ScreenItemPresentationColumn["id"], label: `列 ${n}` as ScreenItemPresentationColumn["label"], path: `col${n}`, type: "string" }]);
      }}><i className="bi bi-plus" /> 列を追加</button>
    </div>
  );
}
