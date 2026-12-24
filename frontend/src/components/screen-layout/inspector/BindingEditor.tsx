/**
 * 「データ」の「値の出所と保存先」(項目の結び `binding`。#1768 仕様 5.1・5.2)。入出力に関わらず、入力の項目にも出す。
 *
 * - 種類 (5.1 の名前) を選び、テーブルの列ならテーブル → 列を選ぶ
 * - 列を選ぶと、項目に**まだ入っていない**型・最大桁・必須を列から入れ、何を入れたかを知らせる (すでに入っている値は変えない)
 * - 結びの書式の手がかり・出所のメモ (`formatHint`・`sourceNote`) は読むだけで出す。種類を替えると消えるので、その前に知らせる (U-08)
 * - 結びは宣言で、処理は作らない (保存するのは押したときの処理フローの工程)。その旨を入力の項目に添える
 */
import { SCREEN_ITEM_BINDING_KIND_LABELS } from "@harmony/shared";
import type { ScreenItem, ScreenItemBinding, ScreenItemBindingKind, Table, View, TableColumnRef, ViewColumnRef, TableId, LocalId, ViewId, PhysicalName, ProcessFlowId } from "../../../types/v3";
import { fillFromColumn } from "../../../utils/itemColumnMismatch";
import { withBindingRef } from "../../../utils/bindingRef";
import { showToast } from "../../../utils/toast";
import { Row, TextInput } from "./inspectorFields";

const KINDS = Object.keys(SCREEN_ITEM_BINDING_KIND_LABELS) as ScreenItemBindingKind[];

function bindingWith(kind: ScreenItemBindingKind): ScreenItemBinding {
  if (kind === "tableColumn") return { kind, ref: { tableId: "" as TableId, columnId: "" as LocalId } };
  if (kind === "viewColumn") return { kind, ref: { viewId: "" as ViewId, columnPhysicalName: "" as PhysicalName } };
  return { kind, path: "" };
}

export interface BindingEditorProps {
  item: ScreenItem;
  editable: boolean;
  tables: readonly Table[];
  views: readonly View[];
  processFlows: ReadonlyArray<{ id: string; name: string }>;
  /** commit=false は入力中 (元に戻すの履歴に積まない) */
  onItemChange: (fn: (i: ScreenItem) => ScreenItem, commit: boolean) => void;
  onCommit: () => void;
}

export function BindingEditor({ item, editable, tables, views, processFlows, onItemChange, onCommit }: BindingEditorProps) {
  const b = item.binding;
  const kind = b?.kind ?? "";
  const extra = b as unknown as { formatHint?: unknown; sourceNote?: unknown } | undefined;
  const hasExtra = !!extra && (extra.formatHint !== undefined || extra.sourceNote !== undefined);
  const setBinding = (next: ScreenItemBinding | undefined, commit = true) =>
    onItemChange((i) => { const n = { ...i }; if (next) n.binding = next; else delete n.binding; return n; }, commit);
  const patch = (p: Partial<ScreenItemBinding>, commit = true) =>
    onItemChange((i) => (i.binding ? { ...i, binding: { ...i.binding, ...p } as ScreenItemBinding } : i), commit);
  /** 同じ種類の中で、テーブル・列・ビュー・ビューの列を選び直す (結びのほかの欄・ref のほかの欄は残す) */
  const setRef = (k: "tableColumn" | "viewColumn", refPatch: Record<string, string>, fill: Partial<ScreenItem> = {}) =>
    onItemChange((i) => ({ ...i, ...fill, binding: withBindingRef(i.binding, k, refPatch) }), true);

  const changeKind = (k: string) => {
    if (hasExtra && !window.confirm("種類を替えると、今の結びの「書式の手がかり」「出所のメモ」は消えます (元に戻すで戻せます)。替えますか?")) return;
    setBinding(k ? bindingWith(k as ScreenItemBindingKind) : undefined);
  };

  const pickColumn = (tableId: string, columnId: string) => {
    const table = tables.find((t) => t.id === tableId);
    const col = table?.columns.find((c) => c.id === columnId);
    const { patch: fill, filled } = col ? fillFromColumn(item, col) : { patch: {}, filled: [] as string[] };
    setRef("tableColumn", { tableId, columnId }, fill);
    if (col && filled.length) showToast(`列から入りました: ${filled.join("・")} (あとで変えられます)`, "info");
  };

  const ref = (b?.ref ?? {}) as Partial<TableColumnRef & ViewColumnRef>;
  const table = tables.find((t) => t.id === ref.tableId);
  const view = views.find((v) => v.id === ref.viewId);
  const isInput = (item.direction ?? "in") === "in";

  return (
    <div className="sld-binding" data-detail-field="binding" data-testid="detail-binding">
      <Row label="値の出所と保存先" htmlFor="sld-binding-kind" keyName="binding">
        <select id="sld-binding-kind" className="sld-input" value={kind} disabled={!editable} onChange={(e) => changeKind(e.target.value)} data-testid="detail-binding-kind">
          <option value="">（結ばない）</option>
          {KINDS.map((k) => <option key={k} value={k}>{SCREEN_ITEM_BINDING_KIND_LABELS[k]}</option>)}
        </select>
      </Row>
      {kind === "tableColumn" && (
        <div className="sld-row-2">
          <Row label="テーブル" htmlFor="sld-binding-table">
            <select id="sld-binding-table" className="sld-input" value={ref.tableId ?? ""} disabled={!editable} data-testid="detail-binding-table"
              onChange={(e) => setRef("tableColumn", { tableId: e.target.value, columnId: "" })}>
              <option value="">（選ぶ）</option>
              {tables.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </Row>
          <Row label="列" htmlFor="sld-binding-column">
            <select id="sld-binding-column" className="sld-input" value={ref.columnId ?? ""} disabled={!editable || !table} data-testid="detail-binding-column"
              onChange={(e) => pickColumn(ref.tableId ?? "", e.target.value)}>
              <option value="">（選ぶ）</option>
              {table?.columns.map((c) => <option key={c.id} value={c.id}>{c.name || c.physicalName}</option>)}
            </select>
          </Row>
        </div>
      )}
      {kind === "viewColumn" && (
        <div className="sld-row-2">
          <Row label="ビュー" htmlFor="sld-binding-view">
            <select id="sld-binding-view" className="sld-input" value={ref.viewId ?? ""} disabled={!editable}
              onChange={(e) => setRef("viewColumn", { viewId: e.target.value, columnPhysicalName: "" })}>
              <option value="">（選ぶ）</option>
              {views.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select>
          </Row>
          <Row label="ビューの列" htmlFor="sld-binding-view-column">
            <select id="sld-binding-view-column" className="sld-input" value={ref.columnPhysicalName ?? ""} disabled={!editable || !view}
              onChange={(e) => setRef("viewColumn", { columnPhysicalName: e.target.value })}>
              <option value="">（選ぶ）</option>
              {view?.outputColumns.map((c) => <option key={c.physicalName} value={c.physicalName}>{c.name ?? c.physicalName}</option>)}
            </select>
          </Row>
        </div>
      )}
      {kind === "flowVariable" && (
        <div className="sld-row-2">
          <Row label="処理フロー" htmlFor="sld-binding-flow">
            <select id="sld-binding-flow" className="sld-input" value={(b?.processFlowId as string | undefined) ?? ""} disabled={!editable}
              onChange={(e) => patch({ processFlowId: (e.target.value || undefined) as ProcessFlowId | undefined })}>
              <option value="">（指定しない）</option>
              {processFlows.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
              {b?.processFlowId && !processFlows.some((f) => f.id === b.processFlowId) && <option value={b.processFlowId}>{b.processFlowId} (見つかりません)</option>}
            </select>
          </Row>
          <Row label="処理フローの変数の道" htmlFor="sld-binding-path">
            <TextInput id="sld-binding-path" mono value={b?.path ?? ""} disabled={!editable} placeholder="例: createdOrder.order_number" onLive={(v) => patch({ path: v }, false)} onDone={onCommit} />
          </Row>
        </div>
      )}
      {kind && kind !== "tableColumn" && kind !== "viewColumn" && kind !== "flowVariable" && kind !== "queryParam" && (
        <Row label={kind === "expression" ? "計算式" : "道"} htmlFor="sld-binding-path" keyName="path">
          <TextInput id="sld-binding-path" mono value={b?.path ?? ""} disabled={!editable} testId="detail-binding-path"
            placeholder={kind === "expression" ? "例: @inputs.price * @inputs.qty" : "例: orderForm.fieldName"}
            onLive={(v) => patch({ path: v }, false)} onDone={onCommit} />
        </Row>
      )}
      {hasExtra && (
        <p className="sld-hint" data-testid="detail-binding-extra">
          この画面では直せない欄 (読むだけ): {extra!.formatHint !== undefined && <>書式の手がかり <code>{String(extra!.formatHint)}</code> </>}
          {extra!.sourceNote !== undefined && <>出所のメモ <code>{String(extra!.sourceNote)}</code></>}
        </p>
      )}
      {isInput && kind === "tableColumn" && (
        <p className="sld-hint">入力の項目の結びは「値の保存先」の宣言です。保存するのは「動き」の押したときの処理フローの工程で、値を処理に渡すのはイベントの「渡す値」です。</p>
      )}
      {isInput && !kind && (
        <p className="sld-hint">入力の項目でも、あとから列を選べます。選ぶと、まだ入っていない型・最大桁・必須が列から入ります。</p>
      )}
    </div>
  );
}
