/**
 * 業務部品デザイナの右パネル。選択中の部品の属性と、部品が参照する画面項目の定義を編集する。
 * 何も選択していないときは、画面全体の検証結果 (要確認事項) を表示する。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { LAYOUT_NODE_LABELS, findNode, isHandwritten, type DocIssue, type LayoutComponentDef, type LayoutComponentParam, type LayoutIssue, type LayoutNode, type LayoutNodeProps, type ScreenStream } from "@harmony/shared";
import type { ScreenItem } from "../../types/v3/screen-item";
import type { Table, View } from "../../types/v3";
import { parseRefreshInterval } from "./layoutModel";
import { isPlainEnter } from "../../utils/imeKeys";
import { AdvancedFold } from "../common/AdvancedFold";
import { showToast } from "../../utils/toast";
import { ScreenStreamEditor } from "./ScreenStreamEditor";
import { itemColumnMismatches } from "../../utils/itemColumnMismatch";
import { locateDetailField, markJumpField } from "../../utils/issueJump";
import { collectCheckEntries, detailTabs, usableTab, type DetailTab, type DetailTarget } from "./inspector/inspectorModel";
import type { ScreenRefs } from "./inspector/behaviorModel";
import { LookTab, type LookTabProps } from "./inspector/LookTab";
import { DataTab } from "./inspector/DataTab";
import { BehaviorTab } from "./inspector/BehaviorTab";
import { CheckTab } from "./inspector/CheckTab";
import { Row, TextInput } from "./inspector/inspectorFields";

export interface LayoutInspectorProps {
  editable: boolean;
  node: LayoutNode | null;
  nodes: LayoutNode[];
  items: ScreenItem[];
  issues: LayoutIssue[];
  /** 画面の一覧 (path はリンクの引数の欄が行き先の道の :名前 を出すのに使う) */
  screens: Array<{ id: string; name: string; path?: string }>;
  /** commit=false は入力中 (undo 履歴に積まない)、true で確定 */
  onNodeChange: (id: string, fn: (n: LayoutNode) => LayoutNode, commit: boolean) => void;
  onItemChange: (itemId: string, fn: (i: ScreenItem) => ScreenItem, commit: boolean) => void;
  onRenameNode: (oldId: string, newId: string) => void;
  onMove: (dir: -1 | 1) => void;
  /** 親の外へ出す / 直前の兄弟の中へ入れる (できなければ false) */
  onOutdent?: () => boolean;
  onIndent?: () => boolean;
  onDuplicate: () => void;
  onDelete: () => void;
  onAddChild: (type: "column" | "tab") => void;
  onSelect: (id: string | null) => void;
  onCommit: () => void;
  /** プロジェクト独自部品の定義 (参照部品の差し込み口の表示に使う) */
  components?: LayoutComponentDef[];
  /** 参照部品の差し込み値を変更する (空文字で取り除く) */
  onSetArg?: (nodeId: string, paramId: string, value: string, commit: boolean) => void;
  /** 参照している独自部品の定義を編集する */
  onEditComponent?: (componentId: string) => void;
  /** 参照部品を展開して通常の部品に戻す */
  onDetachComponent?: () => void;
  /** 選択中の部品を独自部品として登録する */
  onRegisterComponent?: () => void;
  /** 独自部品の定義を編集しているとき: 文言に差し込める差し込み口 */
  paramChips?: LayoutComponentParam[];
  /** 画面項目の定義欄 (型・桁数等) を出さない (独自部品の定義編集では項目は差し込み口のため) */
  hideItemEditor?: boolean;
  /** 画面の読み直しの間隔 (秒)。onRefreshIntervalChange があるときだけ「画面の設定」に出す (#1635) */
  refreshIntervalSeconds?: number;
  onRefreshIntervalChange?: (v: number | undefined) => void;
  /** 画面の流し (#1635 の 2 段目)。onStreamChange があるときだけ「画面の設定」に出す */
  stream?: ScreenStream;
  onStreamChange?: (v: ScreenStream | undefined) => void;
  /** 画面の経路 (流しのつなぐ道の :名前 の点検に使う) */
  screenPath?: string;
  // ── 右の詳細の 4 つのタブ (#1768 仕様 2.2)。省略すると、部品の中で覚える (独自部品の定義の編集) ──
  /** この画面の ID (渡す値の補完・候補) */
  screenId?: string;
  /** 開いているタブ (部品を選び替えても保つ) */
  tab?: DetailTab;
  onTabChange?: (t: DetailTab) => void;
  /** 「動き」で開いているイベントの行 */
  openEvent?: number | null;
  onOpenEventChange?: (i: number | null) => void;
  /** 欄へ移る頼み (seq が変わるたびに、その欄に印を付ける) */
  focus?: { field: string; seq: number } | null;
  /** チェックの「直す」: タブを開いて欄に移る */
  onFix?: (t: DetailTarget) => void;
  /** 「ほかの部品の指摘」・何も選ばないときの要確認: その部品を選び、チェックを開く */
  onSelectForCheck?: (nodeId: string) => void;
  /** 「処理を呼ぶ…」: 項目の無いボタンに項目を足して割り当てる */
  onAddItemToNode?: (nodeId: string, item: ScreenItem) => void;
  /** 「列を選ぶ」: ほかの項目の欄へ移る */
  onGotoItemField?: (itemId: string, field: string) => void;
  /** 処理フロー・規約・汎用定義・画面 (「動き」の選ぶ欄と補完) */
  refs?: ScreenRefs;
  tables?: readonly Table[];
  views?: readonly View[];
  /** 設計の点検 (この画面の分) と、読み込み中か */
  designIssues?: readonly DocIssue[];
  designLoading?: boolean;
  /** `@conv` の参照の誤り */
  convIssues?: ReadonlyArray<{ path: string; message: string; value?: string }>;
  // ── 表で見るから使うとき (#1768 仕様 2.4) ──
  /** 画面に置いていない項目 (部品は仮のもの): 部品の欄を出さず、「デザインに置く」を出す */
  itemOnly?: LookTabProps["itemOnly"];
  /** 部品の並べの操作 (前へ・後ろへ・中へ・外へ・複製) を出さない (表で見るでは、行の並べ替えと行の操作を使う) */
  hideNodeOps?: boolean;
  /** 頭の項目 ID を押したとき: 項目 ID を打つ欄へ移る (表で見るの ID の列と同じ動き。仕様 2.6) */
  onEditItemId?: (itemId: string) => void;
  /** 頭の項目 ID の横の「自動の ID に戻す」(表で見るの行の操作と同じ。7 章 D-15) */
  onResetItemId?: (itemId: string) => void;
  /** 項目名の欄を離れたとき (ID・型・最大桁を埋める。7 章 D-18) */
  onItemLabelDone?: (itemId: string) => void;
}

/** 読み直しの間隔の欄。入力中は下書きを持ち、確定 (フォーカスを外す・Enter) で反映する。誤った値は反映せず元に戻す */
function RefreshIntervalField({ value, editable, onChange }: { value: number | undefined; editable: boolean; onChange: (v: number | undefined) => void }) {
  const shown = value === undefined ? "" : String(value);
  const [draft, setDraft] = useState(shown);
  const [lastValue, setLastValue] = useState(value);
  if (lastValue !== value) { setLastValue(value); setDraft(shown); }
  const invalid = draft.trim() !== "" && parseRefreshInterval(draft) === undefined;
  const done = () => {
    if (invalid) {
      // 誤った値のまま保存されて、保存された値と欄の表示が食い違わないよう、元の値に戻す
      showToast(`読み直しの間隔「${draft.trim()}」は使えません。1 以上の整数で入れてください (元の値に戻しました)`, "info");
      setDraft(shown);
      return;
    }
    const v = parseRefreshInterval(draft);
    if (v !== value) onChange(v);
  };
  return (
    <div className="sld-row">
      <label className="sld-field-label" htmlFor="sld-refresh-interval">読み直しの間隔 (秒)</label>
      <input id="sld-refresh-interval" data-testid="screen-refresh-interval" type="text" inputMode="numeric"
        className="sld-input sld-num" value={draft} disabled={!editable} placeholder="例: 30"
        aria-invalid={invalid || undefined}
        onChange={(e) => setDraft(e.target.value)} onBlur={done}
        onKeyDown={(e) => { if (isPlainEnter(e)) done(); }} />
      {invalid
        ? <p className="sld-hint sld-hint-error" role="alert">1 以上の整数で入れてください (空欄は読み直さない)</p>
        : <p className="sld-hint">画面を開いている間、表示する値をこの間隔で読み直します。入力中の値は消しません。画面が見えていない間は止めます。空欄は読み直しません。</p>}
    </div>
  );
}

export function LayoutInspector(props: LayoutInspectorProps) {
  const { node } = props;
  return (
    <aside className="sld-right" aria-label="詳細">
      {node ? <NodePanel key={node.id} {...props} node={node} /> : <ScreenPanel {...props} />}
    </aside>
  );
}

function ScreenPanel({ issues, onSelect, onSelectForCheck, items, nodes, editable, refreshIntervalSeconds, onRefreshIntervalChange, stream, onStreamChange, components = [], screenPath }: LayoutInspectorProps) {
  // 流しの置き換え先: 画面項目・部品・独自部品 (手書きの部品を含む) の差し込み口 (「部品の ID.差し込み口の ID」)
  const targets = useMemo(() => {
    const out: Array<{ id: string; label: string }> = items.map((i) => ({ id: i.id as string, label: `項目: ${i.label || i.id} (${i.id})` }));
    const seen = new Set(out.map((t) => t.id));
    const walkNodes = (ns: LayoutNode[]) => ns.forEach((n) => {
      if (!seen.has(n.id) && !n.itemRef) { seen.add(n.id); out.push({ id: n.id, label: `部品: ${LAYOUT_NODE_LABELS[n.type] ?? n.type} (${n.id})` }); }
      if (n.type === "component") {
        const def = components.find((c) => c.id === n.componentRef);
        for (const p of def?.params ?? []) out.push({ id: `${n.id}.${p.id}`, label: `部品: ${def!.label} の ${p.label} (${n.id}.${p.id})` });
      }
      if (n.children) walkNodes(n.children);
    });
    walkNodes(nodes);
    return out;
  }, [items, nodes, components]);
  const sev = { error: issues.filter((i) => i.severity === "error"), warning: issues.filter((i) => i.severity === "warning"), info: issues.filter((i) => i.severity === "info") };
  let count = 0;
  const walk = (ns: LayoutNode[]) => ns.forEach((n) => { count++; if (n.children) walk(n.children); });
  walk(nodes);
  return (
    <div className="sld-right-body">
      <h2 className="sld-panel-title">画面の状態</h2>
      <div className="sld-stats">
        <div><b>{count}</b><span>部品</span></div>
        <div><b>{items.length}</b><span>画面項目</span></div>
        <div className={sev.error.length ? "is-error" : ""}><b>{sev.error.length}</b><span>エラー</span></div>
        <div className={sev.warning.length ? "is-warning" : ""}><b>{sev.warning.length}</b><span>警告</span></div>
      </div>
      <p className="sld-hint">部品をクリックすると、ここで「見た目・データ・動き・チェック」を編集できます。要確認の行を押すと、その部品の「チェック」を開きます。</p>
      {onRefreshIntervalChange && (
        <>
          <h2 className="sld-group-title">画面の設定</h2>
          {/* 「基本だけ」: 読み直しの間隔・サーバの流し (SSE) は「詳しい設定」に畳む。値があれば開いて出す (#1766) */}
          <AdvancedFold filled={(refreshIntervalSeconds !== undefined ? 1 : 0) + (stream ? 1 : 0)} testId="layout-screen-advanced">
            <RefreshIntervalField value={refreshIntervalSeconds} editable={editable} onChange={onRefreshIntervalChange} />
            {onStreamChange && <ScreenStreamEditor value={stream} editable={editable} targets={targets} hasRefreshInterval={refreshIntervalSeconds !== undefined} screenPath={screenPath} onChange={onStreamChange} />}
          </AdvancedFold>
        </>
      )}
      {issues.length > 0 && <h2 className="sld-group-title">要確認</h2>}
      <ul className="sld-issues" data-testid="layout-issues">
        {[...sev.error, ...sev.warning, ...sev.info].map((i, k) => (
          <li key={k} className={`sld-issue sld-issue-${i.severity}`}>
            <button type="button" disabled={!i.nodeId} onClick={() => i.nodeId && (onSelectForCheck ? onSelectForCheck(i.nodeId) : onSelect(i.nodeId))}>
              <i className={`bi ${i.severity === "error" ? "bi-x-circle" : i.severity === "warning" ? "bi-exclamation-triangle" : "bi-info-circle"}`} />
              {i.message}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function NodePanel(props: LayoutInspectorProps & { node: LayoutNode }) {
  const { node, nodes, items, editable, onNodeChange, onItemChange, onMove, onOutdent, onIndent, onDuplicate, onDelete, onSelect, onCommit, screens, components = [] } = props;
  const item = node.itemRef ? items.find((i) => i.id === node.itemRef) : undefined;
  const itemIndex = item ? items.indexOf(item) : -1;
  const tabs = useMemo(() => detailTabs(node, item, { hideItemEditor: props.hideItemEditor }), [node, item, props.hideItemEditor]);
  const [ownTab, setOwnTab] = useState<DetailTab>("look");
  const wanted = props.tab ?? ownTab;
  const tab = usableTab(tabs, wanted);
  const setTab = (t: DetailTab) => { if (props.onTabChange) props.onTabChange(t); else setOwnTab(t); };
  const [ownOpenEvent, setOwnOpenEvent] = useState<number | null>(null);
  const openEvent = props.onOpenEventChange ? (props.openEvent ?? null) : ownOpenEvent;
  const setOpenEvent = props.onOpenEventChange ?? setOwnOpenEvent;

  const setProp = <K extends keyof LayoutNodeProps>(k: K, v: LayoutNodeProps[K] | undefined, commit = true) =>
    onNodeChange(node.id, (n) => {
      const next = { ...(n.props ?? {}) };
      if (v === undefined || v === "") delete next[k]; else next[k] = v;
      return { ...n, props: next };
    }, commit);
  const setItem = <K extends keyof ScreenItem>(k: K, v: ScreenItem[K] | undefined, commit = true) => {
    if (!item) return;
    onItemChange(item.id as string, (i) => { const next = { ...i }; if (v === undefined || (v as unknown) === "") delete next[k]; else next[k] = v; return next; }, commit);
  };
  const nodeChange = (fn: (n: LayoutNode) => LayoutNode, commit: boolean) => onNodeChange(node.id, fn, commit);
  const itemChange = (fn: (i: ScreenItem) => ScreenItem, commit: boolean) => { if (item) onItemChange(item.id as string, fn, commit); };

  // チェック: この部品・項目の指摘 (画面の点検・設計の点検・規約の参照・列との食い違い)
  const mismatches = useMemo(() => (item ? itemColumnMismatches([item], props.tables ?? []).flatMap((r) => r.mismatches) : []), [item, props.tables]);
  const entries = useMemo(() => collectCheckEntries({
    node, item, itemIndex, layoutIssues: props.issues, designIssues: props.designIssues ?? [], convIssues: props.convIssues ?? [], mismatches,
  }), [node, item, itemIndex, props.issues, props.designIssues, props.convIssues, mismatches]);
  const others = useMemo(() => {
    const m = new Map<string, number>();
    for (const i of props.issues) if (i.nodeId && i.nodeId !== node.id && i.severity !== "info") m.set(i.nodeId, (m.get(i.nodeId) ?? 0) + 1);
    return [...m].map(([nodeId, count]) => {
      const n = findNode(nodes, nodeId);
      const it = n?.itemRef ? items.find((i) => i.id === n.itemRef) : undefined;
      return { nodeId, count, label: (it?.label as string | undefined) || n?.props?.label || n?.props?.title || n?.props?.text || nodeId };
    });
  }, [props.issues, node.id, nodes, items]);

  // 欄へ移る (チェックの「直す」・「列を選ぶ」): タブを開いて描き終わったら、欄に印を付ける
  const panelRef = useRef<HTMLDivElement>(null);
  const focus = props.focus;
  useEffect(() => {
    if (!focus?.field) return;
    const id = requestAnimationFrame(() => {
      const el = panelRef.current?.parentElement ? locateDetailField(panelRef.current.parentElement, focus.field) : null;
      if (el) markJumpField(el);
    });
    return () => cancelAnimationFrame(id);
  }, [focus?.seq, focus?.field]);
  const fix = (t: DetailTarget) => { if (props.onFix) props.onFix(t); else setTab(t.tab); };

  const head = item ? { name: (item.label as string) || (item.id as string), id: item.id as string } : { name: (node.props?.label || node.props?.title || node.props?.text || "") as string, id: node.id };
  const inline = entries.filter((e) => e.target.tab === tab && tab !== "check");
  const componentDef = node.type === "component" ? components.find((c) => c.id === node.componentRef) : undefined;
  const refs: ScreenRefs = props.refs ?? EMPTY_REFS;

  return (
    <div className="sld-right-body" data-testid="layout-inspector" data-node-id={node.id} data-deeplink={item ? `item:${item.id}` : undefined} ref={panelRef}>
      <div className="sld-node-head">
        <div className="sld-node-title">
          <span className="sld-node-type">{props.itemOnly ? "画面項目" : LAYOUT_NODE_LABELS[node.type]}{head.name ? <span className="sld-node-name">「{head.name}」</span> : null}</span>
          {item && props.onEditItemId ? (
            <button type="button" className="sld-node-id-tag sld-node-id-edit" data-detail-field="itemId" data-testid="detail-head-id" disabled={!editable}
              title={editable ? "画面項目の ID。押すと打ち替えられます (表で見るの ID の欄と同じ。部品の ID は「見た目」の「その他」)" : "画面項目の ID (部品の ID は「見た目」の「その他」)"}
              onClick={() => props.onEditItemId!(item.id as string)}>
              <code>{head.id}</code>{editable && <i className="bi bi-pencil" aria-hidden="true" />}
            </button>
          ) : (
            <code className="sld-node-id-tag" data-detail-field={item ? "itemId" : "nodeId"} data-testid="detail-head-id" title={item ? "画面項目の ID (部品の ID は「見た目」の「その他」)" : "部品の ID"}>{head.id}</code>
          )}
          {item && props.onResetItemId && editable && (
            <button type="button" className="sld-link-btn" data-testid="detail-head-reset-id" title="ID を自動の ID (自動採番の形) に戻す (表で見るの行の操作と同じ)"
              onClick={() => props.onResetItemId!(item.id as string)}><i className="bi bi-arrow-counterclockwise" /> 自動の ID</button>
          )}
        </div>
        <div className="sld-node-actions">
          {!props.hideNodeOps && (<>
          <button type="button" className="sld-icon-btn" title="前へ (Alt+↑)" disabled={!editable} onClick={() => onMove(-1)}><i className="bi bi-arrow-up" /></button>
          <button type="button" className="sld-icon-btn" title="後ろへ (Alt+↓)" disabled={!editable} onClick={() => onMove(1)}><i className="bi bi-arrow-down" /></button>
          {onOutdent && <button type="button" className="sld-icon-btn" title="親の外へ出す (Alt+←)" aria-label="親の外へ出す" disabled={!editable} onClick={() => { onOutdent(); }} data-testid="layout-outdent"><i className="bi bi-box-arrow-in-left" /></button>}
          {onIndent && <button type="button" className="sld-icon-btn" title="直前の部品の中へ入れる (Alt+→)" aria-label="直前の部品の中へ入れる" disabled={!editable} onClick={() => { onIndent(); }} data-testid="layout-indent"><i className="bi bi-box-arrow-in-right" /></button>}
          <button type="button" className="sld-icon-btn" title="複製 (Ctrl+D)" disabled={!editable} onClick={onDuplicate}><i className="bi bi-copy" /></button>
          </>)}
          <button type="button" className="sld-icon-btn danger" title="削除 (Delete)" disabled={!editable} onClick={onDelete} data-testid="layout-delete-node"><i className="bi bi-trash" /></button>
          <button type="button" className="sld-icon-btn" title="選択を解除 (Esc)" onClick={() => onSelect(null)}><i className="bi bi-x-lg" /></button>
        </div>
      </div>

      {/* F6 で巡回する領域。← → でタブを移る (無効のタブは飛ばす) */}
      <div className="sld-detail-tabs" role="tablist" aria-label="詳細の区分" data-testid="detail-tabs" data-region="右の詳細のタブ"
        onKeyDown={(e) => {
          if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
          const usable = tabs.filter((t) => !t.disabledReason);
          const at = usable.findIndex((t) => t.id === tab);
          const next = usable[(at + (e.key === "ArrowRight" ? 1 : usable.length - 1)) % usable.length];
          if (!next) return;
          e.preventDefault();
          setTab(next.id);
          requestAnimationFrame(() => document.getElementById(`sld-detail-tab-${next.id}`)?.focus());
        }}>
        {tabs.map((t) => (
          <button key={t.id} type="button" role="tab" id={`sld-detail-tab-${t.id}`} aria-selected={tab === t.id} aria-controls="sld-detail-panel"
            className={tab === t.id ? "active" : ""} disabled={!!t.disabledReason} title={t.disabledReason} data-testid={`detail-tab-${t.id}`} tabIndex={tab === t.id ? 0 : -1}
            onClick={() => setTab(t.id)}>
            {t.label}
            {t.id === "check" && entries.length > 0 && <span className={`sld-tab-count sld-issue-${entries[0].severity}`} data-testid="detail-check-count">{entries.length}</span>}
          </button>
        ))}
      </div>

      <div role="tabpanel" id="sld-detail-panel" aria-labelledby={`sld-detail-tab-${tab}`} className="sld-detail-panel" data-tab={tab}>
        {inline.map((e) => <div key={e.key} className={`sld-inline-issue sld-issue-${e.severity}`}>{e.text}</div>)}
        {tab === "look" && (
          <LookTab node={node} item={item} nodes={nodes} editable={editable} setProp={setProp} setItem={setItem} onNodeChange={nodeChange} screens={screens}
            onRenameNode={props.onRenameNode} onAddChild={props.onAddChild} onSelect={onSelect} onCommit={onCommit} paramChips={props.paramChips}
            hideItemEditor={props.hideItemEditor} onRegisterComponent={props.itemOnly ? undefined : props.onRegisterComponent} itemOnly={props.itemOnly} onItemLabelDone={props.onItemLabelDone}
            componentPanel={node.type === "component" ? <ComponentArgsPanel node={node} def={componentDef} items={items} screens={screens} editable={editable} onSetArg={props.onSetArg} onEditComponent={props.onEditComponent} onDetachComponent={props.onDetachComponent} onCommit={onCommit} /> : null} />
        )}
        {tab === "data" && (
          <DataTab node={node} item={item} items={items} nodes={nodes} editable={editable} tables={props.tables ?? []} views={props.views ?? []}
            processFlows={refs.workspace.processFlows} hideItemEditor={props.hideItemEditor} itemOnly={!!props.itemOnly} conventions={refs.conventions} onNodeChange={nodeChange} onItemChange={itemChange} setItem={setItem} onCommit={onCommit} />
        )}
        {tab === "behavior" && (
          <BehaviorTab node={node} item={props.hideItemEditor ? undefined : item} items={items} editable={editable} screens={screens} screenPath={props.screenPath} screenId={props.screenId} refs={refs}
            onNodeChange={nodeChange} onItemChange={onItemChange} setProp={setProp} onCommit={onCommit} openEvent={openEvent} setOpenEvent={setOpenEvent}
            onAddItemToNode={(it) => props.onAddItemToNode?.(node.id, it)} onGotoItemField={(id, f) => props.onGotoItemField?.(id, f)} paramChips={props.paramChips} />
        )}
        {tab === "check" && (
          <CheckTab entries={entries} editable={editable} onFix={fix} others={others} onSelectOther={(id) => props.onSelectForCheck ? props.onSelectForCheck(id) : onSelect(id)}
            designLoading={props.designLoading}
            onApplyFix={(e) => { if (e.fix && item) onItemChange(item.id as string, (i) => ({ ...i, ...e.fix!.patch }), true); }} />
        )}
      </div>
    </div>
  );
}

const EMPTY_REFS: ScreenRefs = {
  workspace: { screens: [], tables: [], viewDefinitions: [], processFlows: [], components: [], exceptionTypes: [], modelEndpoints: [], secrets: [], events: [] },
  conventions: null, genericDefinitionsByKind: {}, screens: [],
};

function ComponentArgsPanel({ node, def, items, screens, editable, onSetArg, onEditComponent, onDetachComponent, onCommit }: {
  node: LayoutNode; def: LayoutComponentDef | undefined; items: ScreenItem[]; screens: Array<{ id: string; name: string }>; editable: boolean;
  onSetArg: LayoutInspectorProps["onSetArg"]; onEditComponent: LayoutInspectorProps["onEditComponent"];
  onDetachComponent: LayoutInspectorProps["onDetachComponent"]; onCommit: () => void;
}) {
  if (!def) {
    return <div className="sld-inline-issue sld-issue-error">独自部品「{node.componentRef ?? "?"}」の定義が見つかりません。削除された可能性があります。</div>;
  }
  return (
    <div className="sld-component-panel" data-testid="layout-component-panel">
      <h2 className="sld-group-title"><i className="bi bi-puzzle" /> 独自部品「{def.label}」</h2>
      {isHandwritten(def) && (
        <p className="sld-hint" data-testid="layout-component-handwritten">
          <i className="bi bi-pencil-square" /> 手書きの部品 (生成しない): <code>{def.implementation?.module}</code>{def.implementation?.export ? ` の ${def.implementation.export}` : ""}
        </p>
      )}
      {def.description && <p className="sld-hint">{def.description}</p>}
      {def.params.length === 0 && <p className="sld-hint">この独自部品には差し込み口がありません。</p>}
      {def.params.map((q) => {
        const value = node.args?.[q.id] ?? "";
        const id = `sld-arg-${q.id}`;
        return (
          <Row key={q.id} label={q.label} htmlFor={id}>
            {q.kind === "item" ? (
              <select id={id} className="sld-input" value={value} disabled={!editable} onChange={(e) => onSetArg?.(node.id, q.id, e.target.value, true)} data-testid={`layout-arg-${q.id}`}>
                <option value="">（未割当）</option>
                {items.map((i) => <option key={i.id} value={i.id}>{i.label || i.id}（{i.id}）</option>)}
              </select>
            ) : q.kind === "screen" ? (
              <select id={id} className="sld-input" value={value} disabled={!editable} onChange={(e) => onSetArg?.(node.id, q.id, e.target.value, true)} data-testid={`layout-arg-${q.id}`}>
                <option value="">{q.default ? `（既定: ${screens.find((s) => s.id === q.default)?.name ?? q.default}）` : "（なし）"}</option>
                {screens.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            ) : (
              <TextInput id={id} value={value} disabled={!editable} placeholder={q.default ? `既定: ${q.default}` : undefined} onLive={(v) => onSetArg?.(node.id, q.id, v, false)} onDone={onCommit} />
            )}
          </Row>
        );
      })}
      <div className="sld-btn-row">
        {onEditComponent && <button type="button" className="sld-btn" onClick={() => onEditComponent(def.id)} data-testid="layout-edit-component"><i className="bi bi-pencil-square" /> 定義を編集</button>}
        {onDetachComponent && !isHandwritten(def) && <button type="button" className="sld-btn" disabled={!editable} onClick={onDetachComponent} data-testid="layout-detach-component" title="定義とのつながりを切って、通常の部品として個別に編集できるようにします"><i className="bi bi-box-arrow-up-right" /> 展開して通常の部品にする</button>}
      </div>
    </div>
  );
}
