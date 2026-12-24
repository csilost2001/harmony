/**
 * 表で見るの右の詳細 (#1768 仕様 2.4)。行を選ぶと、デザインと同じ右の詳細 (`LayoutInspector`。見た目 / データ / 動き / チェック) で、その項目を開く。
 *
 * - 画面に置いた項目: その項目を参照する部品のうち、見た目の順で最初の部品を開く (デザインで選んだときと同じ欄・同じ書き方)
 * - 画面に置いていない項目: 仮の部品で開き、部品の欄は出さない。「見た目」に「デザインに置く」
 * - 複数の行を選んだとき: デザインの複数選択と同じ欄 (入出力・必須・読み取り専用をまとめて・属性の貼り付け) と「一括変更…」
 */
import { useMemo } from "react";
import { updateNode, walkLayout, type LayoutComponentDef, type LayoutIssue, type LayoutNode } from "@harmony/shared";
import type { ScreenItem } from "../../types/v3/screen-item";
import type { Table, View } from "../../types/v3";
import type { ScreenItemsDocument } from "../../store/screenItemsStore";
import { LayoutInspector } from "../screen-layout/LayoutInspector";
import { nodeForDetail } from "./itemsDetailModel";
import { renameStreamTargets } from "@harmony/shared";
import { AttrClipboardBar } from "../screen-layout/AttrClipboardBar";
import { applyAttrs } from "../../utils/itemAttrs";
import { fieldKeyTarget, type DetailTab, type DetailTarget } from "../screen-layout/inspector/inspectorModel";
import type { ScreenRefs } from "../screen-layout/inspector/behaviorModel";
import type { DocIssue } from "@harmony/shared";
import "../../styles/screenLayout.css";

export interface ItemsDetailPanelProps {
  doc: ScreenItemsDocument;
  editable: boolean;
  /** 選んだ行の項目 (主の 1 つ)。null なら画面の状態 */
  item: ScreenItem | null;
  /** 選んだ行の数 (2 つ以上なら複数選択の欄) */
  selectedItems: readonly ScreenItem[];
  screenId: string;
  screens: Array<{ id: string; name: string; path?: string }>;
  components: LayoutComponentDef[];
  issues: LayoutIssue[];
  designIssues?: readonly DocIssue[];
  designLoading?: boolean;
  convIssues?: ReadonlyArray<{ path: string; message: string; value?: string }>;
  refs: ScreenRefs;
  tables: readonly Table[];
  views: readonly View[];
  tab: DetailTab;
  onTabChange: (t: DetailTab) => void;
  openEvent: number | null;
  onOpenEventChange: (i: number | null) => void;
  focus: { field: string; seq: number } | null;
  onFix: (t: DetailTarget) => void;
  /** 書き込み (commit=false は打っている間) */
  apply: (fn: (d: ScreenItemsDocument) => void, commit: boolean) => void;
  onCommit: () => void;
  /** 選びを外す / 部品の指摘から別の項目を選ぶ (部品 ID → その部品の項目) */
  onSelectItem: (itemId: string | null) => void;
  onDeleteItem: (itemId: string) => void;
  onEditItemId: (itemId: string) => void;
  onItemLabelDone?: (itemId: string) => void;
  onResetItemId?: (itemId: string) => void;
  onPlaceInDesign?: (itemId: string) => void;
  placeDisabledReason?: string;
  onBulkEdit: () => void;
}

export function ItemsDetailPanel(props: ItemsDetailPanelProps) {
  const { doc, editable, item, selectedItems, apply } = props;
  const nodes = useMemo(() => doc.layout?.nodes ?? [], [doc.layout]);
  const items = doc.items;
  const target = useMemo(() => (item ? nodeForDetail(item, nodes) : null), [item, nodes]);

  if (selectedItems.length > 1) {
    return (
      <aside className="sld-right screen-items-detail" aria-label="詳細 (複数選択)" data-testid="items-detail-multi">
        <ItemsMultiPanel {...props} />
      </aside>
    );
  }

  const itemOfNode = (nodeId: string): string | null => {
    let found: string | null = null;
    walkLayout(nodes, (n) => { if (!found && n.id === nodeId && n.itemRef) found = n.itemRef; });
    return found;
  };
  const nodeChange = (id: string, fn: (n: LayoutNode) => LayoutNode, c: boolean) => {
    if (!target?.placed) return;
    apply((d) => { if (d.layout) d.layout = { ...d.layout, nodes: updateNode(d.layout.nodes, id, fn) }; }, c);
  };
  const itemChange = (id: string, fn: (i: ScreenItem) => ScreenItem, c: boolean) =>
    apply((d) => { d.items = d.items.map((i) => (i.id === id ? fn(i) : i)); }, c);

  // 項目 ID がまだ空の行 (足したばかり): 右の詳細は項目 ID で項目を引くので、先に ID を入れてもらう
  if (item && !item.id) {
    return (
      <div className="screen-items-detail" data-testid="items-detail">
        <aside className="sld-right" aria-label="詳細">
          <div className="sld-right-body" data-testid="items-detail-no-id">
            <div className="sld-node-head">
              <span className="sld-node-type">画面項目 (ID がまだありません)</span>
              <div className="sld-node-actions">
                <button type="button" className="sld-icon-btn" title="選択を解除 (Esc)" aria-label="選択を解除" onClick={() => props.onSelectItem(null)}><i className="bi bi-x-lg" /></button>
              </div>
            </div>
            <p className="sld-hint">表の「ID」に項目 ID を入れると、ここで見た目・データ・動き・チェックを直せます (項目名を入れて欄を出ると、ID の候補が入ります)。</p>
          </div>
        </aside>
      </div>
    );
  }

  return (
    <div className="screen-items-detail" data-testid="items-detail">
      {target?.placed && target.count > 1 && (
        <p className="sld-hint screen-items-detail-multi-note" data-testid="items-detail-many-nodes">
          この項目は {target.count} つの部品に置いてあります。項目の欄はすべての部品に効き、部品の欄は最初の部品 ({target.node.id}) に効きます。
        </p>
      )}
      <LayoutInspector
        editable={editable}
        node={target?.node ?? null}
        nodes={nodes}
        items={items}
        issues={props.issues}
        screens={props.screens}
        onNodeChange={nodeChange}
        onItemChange={itemChange}
        onRenameNode={(oldId, newId) => {
          if (!target?.placed) return;
          apply((d) => {
            if (d.layout) d.layout = { ...d.layout, nodes: updateNode(d.layout.nodes, oldId, (n) => ({ ...n, id: newId })) };
            if (d.stream) d.stream = renameStreamTargets(d.stream, { [oldId]: newId }).stream as typeof d.stream;
          }, true);
        }}
        onMove={() => undefined}
        onDuplicate={() => undefined}
        onDelete={() => { if (item) props.onDeleteItem(item.id as string); }}
        onAddChild={() => undefined}
        onSelect={(id) => props.onSelectItem(id ? itemOfNode(id) : null)}
        onCommit={props.onCommit}
        components={props.components}
        screenId={props.screenId}
        tab={props.tab}
        onTabChange={props.onTabChange}
        openEvent={props.openEvent}
        onOpenEventChange={props.onOpenEventChange}
        focus={props.focus}
        onFix={props.onFix}
        onSelectForCheck={(nodeId) => { const it = itemOfNode(nodeId); if (it) { props.onSelectItem(it); props.onTabChange("check"); } }}
        onGotoItemField={(itemId, field) => {
          props.onSelectItem(itemId);
          const t = fieldKeyTarget(field);
          if (t) props.onFix(t);
        }}
        refs={props.refs}
        tables={props.tables}
        views={props.views}
        designIssues={props.designIssues}
        designLoading={props.designLoading}
        convIssues={props.convIssues}
        screenPath={props.screens.find((x) => x.id === props.screenId)?.path}
        hideNodeOps
        onEditItemId={props.onEditItemId}
        onItemLabelDone={props.onItemLabelDone}
        onResetItemId={props.onResetItemId}
        itemOnly={target && !target.placed && item ? {
          nonVisual: !!(item as { nonVisual?: boolean }).nonVisual,
          ...(props.onPlaceInDesign ? { onPlace: () => props.onPlaceInDesign!(item.id as string) } : {}),
          ...(props.placeDisabledReason ? { placeDisabledReason: props.placeDisabledReason } : {}),
        } : undefined}
      />
    </div>
  );
}

/** 複数の行を選んだときの右の詳細 (デザインの複数選択と同じ欄。仕様 2.4) */
function ItemsMultiPanel({ editable, selectedItems, apply, onSelectItem, onBulkEdit }: ItemsDetailPanelProps) {
  const ids = selectedItems.map((i) => i.id as string);
  const inputIds = selectedItems.filter((i) => i.direction !== "out").map((i) => i.id as string);
  const patch = (targets: string[], fn: (i: ScreenItem) => ScreenItem) => apply((d) => { d.items = d.items.map((i) => (targets.includes(i.id as string) ? fn(i) : i)); }, true);
  const setFlag = (key: "required" | "readonly", on: boolean) => patch(inputIds, (i) => {
    const next = { ...i } as Record<string, unknown>;
    if (on) next[key] = true; else delete next[key];
    return next as unknown as ScreenItem;
  });
  const tri = (label: string, key: "required" | "readonly") => (
    <div className="sld-row">
      <span className="sld-field-label">{label} ({inputIds.length} 項目)</span>
      <div className="sld-segmented" role="group" aria-label={`${label}をまとめて変える`}>
        <button type="button" disabled={!editable || inputIds.length === 0} onClick={() => setFlag(key, true)} data-testid={`items-multi-${key}-on`}>する</button>
        <button type="button" disabled={!editable || inputIds.length === 0} onClick={() => setFlag(key, false)} data-testid={`items-multi-${key}-off`}>しない</button>
      </div>
    </div>
  );
  return (
    <div className="sld-right-body">
      <div className="sld-node-head">
        <span className="sld-node-type">{selectedItems.length} 件を選択中</span>
        <div className="sld-node-actions">
          <button type="button" className="sld-icon-btn" title="選択を解除 (Esc)" aria-label="選択を解除" onClick={() => onSelectItem(null)}><i className="bi bi-x-lg" /></button>
        </div>
      </div>
      <div className="sld-chips" aria-label="選んでいる項目">
        {selectedItems.map((i) => (
          <button key={i.id as string} type="button" className="sld-chip" title="この項目だけを選ぶ" onClick={() => onSelectItem(i.id as string)}>{(i.label as string) || (i.id as string)} <code>{i.id as string}</code></button>
        ))}
      </div>
      <h2 className="sld-group-title">共通の属性を、まとめて変える</h2>
      <div className="sld-row">
        <label className="sld-field-label" htmlFor="items-multi-dir">入出力 ({ids.length} 項目)</label>
        <select id="items-multi-dir" className="sld-input" value="" disabled={!editable} data-testid="items-multi-direction"
          onChange={(e) => { const v = e.target.value as ScreenItem["direction"]; if (v) patch(ids, (i) => ({ ...i, direction: v }) as ScreenItem); }}>
          <option value="">（そのまま）</option><option value="in">入力</option><option value="out">表示</option><option value="both">入力と表示</option>
        </select>
      </div>
      {tri("必須", "required")}
      {tri("読み取り専用", "readonly")}
      <AttrClipboardBar editable={editable} targetCount={ids.length} onPaste={(snap, keys) => patch(ids, (i) => applyAttrs(i, snap, keys))} />
      <div className="sld-btn-row">
        <button type="button" className="sld-btn" disabled={!editable} onClick={onBulkEdit} data-testid="items-multi-bulk">
          <i className="bi bi-sliders" /> 一括変更…
        </button>
      </div>
    </div>
  );
}
