/**
 * 業務部品デザイナの左パネル。
 * - 部品: パレット (ドラッグで配置 / クリックで選択中の部品の後ろに追加)
 * - 画面項目: 未配置の項目をドラッグで配置
 * - テーブル: テーブル列をドラッグすると、型・桁・必須を引き継いだ入力項目を作って配置
 * - 構成: 部品の木 (クリックで選択)
 */
import { useMemo, useState, type DragEvent } from "react";
import { LAYOUT_NODE_LABELS, collectExpandedItemRefs, type LayoutComponentDef, type LayoutNode, type LayoutNodeType } from "@harmony/shared";
import type { ScreenItem } from "../../types/v3/screen-item";
import type { Table } from "../../types/v3/table";
import { DND_MIME, setDragPayload, type DragPayload } from "./layoutDnd";
import { nodeTypeForItem } from "./layoutModel";
import { GROUPS } from "./layoutPaletteGroups";
import { useWorkspacePath } from "../../hooks/useWorkspacePath";
import { componentPart, loadRecentParts, nodePart, rememberPart } from "../../utils/recentParts";
import { normalizeForMatch } from "../../utils/textMatch";

function startDrag(e: DragEvent, payload: DragPayload) {
  setDragPayload(payload);
  e.dataTransfer.setData(DND_MIME, JSON.stringify(payload));
  e.dataTransfer.effectAllowed = "copyMove";
}

type Tab = "parts" | "items" | "tables" | "outline";

export interface LayoutPaletteProps {
  editable: boolean;
  nodes: LayoutNode[];
  items: ScreenItem[];
  tables: Table[];
  selectedId: string | null;
  onAdd: (type: LayoutNodeType) => void;
  onPlaceItem: (itemId: string) => void;
  onAddColumn: (tableId: string, columnId: string) => void;
  onSelect: (id: string) => void;
  /** プロジェクト独自部品 (パレットに並べる) */
  components?: LayoutComponentDef[];
  onAddComponent?: (componentId: string) => void;
  /** 独自部品の管理 (一覧・新規作成・編集・削除) を開く */
  onManageComponents?: () => void;
  /** 未配置の画面項目を、種類に応じた容器へ自動で配置する */
  onAutoPlace?: () => void;
}

export function LayoutPalette({ editable, nodes, items, tables, selectedId, onAdd, onPlaceItem, onAddColumn, onSelect, components = [], onAddComponent, onManageComponents, onAutoPlace }: LayoutPaletteProps) {
  const [tab, setTab] = useState<Tab>("parts");
  const [tableId, setTableId] = useState<string>("");
  // 部品の検索と、最近使った部品 (続編 第 8 弾 #144)
  const { wsId } = useWorkspacePath();
  const [partQuery, setPartQuery] = useState("");
  const [recent, setRecent] = useState<string[]>(() => loadRecentParts(wsId));
  const remember = (part: string) => setRecent(rememberPart(wsId, part));
  const q = normalizeForMatch(partQuery.trim());
  const allTypes = GROUPS.flatMap((g) => g.types);
  const typeMatches = (t: { type: LayoutNodeType; hint: string }) => !q || normalizeForMatch(`${LAYOUT_NODE_LABELS[t.type]} ${t.hint} ${t.type}`).includes(q);
  const compMatches = (c: LayoutComponentDef) => !q || normalizeForMatch(`${c.label} ${c.description ?? ""} ${c.id}`).includes(q);
  const recentTypes = recent.filter((p) => p.startsWith("node:")).map((p) => allTypes.find((t) => t.type === p.slice(5))).filter((t): t is (typeof allTypes)[number] => !!t);
  const recentComps = recent.filter((p) => p.startsWith("component:")).map((p) => components.find((c) => c.id === p.slice(10))).filter((c): c is LayoutComponentDef => !!c);
  // 独自部品の中 (args 経由) で使われている項目も「配置済み」に数える
  const placed = useMemo(() => collectExpandedItemRefs(nodes, components), [nodes, components]);
  const unplaced = items.filter((i) => !placed.has(i.id as string) && !i.nonVisual);
  const hidden = items.filter((i) => !placed.has(i.id as string) && i.nonVisual);
  const table = tables.find((t) => t.id === tableId) ?? tables[0];

  return (
    <aside className="sld-left" aria-label="部品パネル">
      <div className="sld-tabs" role="tablist">
        {([["parts", "部品"], ["items", `未配置 (${unplaced.length})`], ["tables", "テーブル"], ["outline", "構成"]] as Array<[Tab, string]>).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "active" : ""} onClick={() => setTab(k)} data-testid={`layout-palette-tab-${k}`}>{l}</button>
        ))}
      </div>

      {tab === "parts" && (
        <div className="sld-left-body">
          {!editable && <p className="sld-hint">「編集開始」すると部品を置けます。</p>}
          <div className="sld-part-search">
            <i className="bi bi-search" aria-hidden="true" />
            <input type="search" value={partQuery} onChange={(e) => setPartQuery(e.target.value)} placeholder="例: ボタン、表、見出し" aria-label="部品を検索" data-testid="layout-part-search" />
          </div>
          {!q && (recentTypes.length > 0 || recentComps.length > 0) && (
            <section data-testid="layout-recent-parts">
              <h2 className="sld-group-title">最近使った</h2>
              <div className="sld-parts">
                {recentTypes.map((t) => (
                  <button key={t.type} type="button" className="sld-part" disabled={!editable} onClick={() => { remember(nodePart(t.type)); onAdd(t.type); }} title={`${t.hint}（クリックで選択中の部品の後ろに追加）`} data-testid={`layout-recent-${t.type}`}>
                    <i className={`bi ${t.icon}`} /><span>{LAYOUT_NODE_LABELS[t.type]}</span>
                  </button>
                ))}
                {recentComps.map((c) => (
                  <button key={c.id} type="button" className="sld-part sld-part-component" disabled={!editable} onClick={() => { remember(componentPart(c.id)); onAddComponent?.(c.id); }} title={c.description ?? c.label} data-testid={`layout-recent-component-${c.id}`}>
                    <i className="bi bi-puzzle" /><span>{c.label}</span>
                  </button>
                ))}
              </div>
            </section>
          )}
          {q && !allTypes.some(typeMatches) && !components.some(compMatches) && <p className="sld-hint" data-testid="layout-part-search-empty">「{partQuery.trim()}」に合う部品がありません。</p>}
          {GROUPS.map((g) => g.types.some(typeMatches) && (
            <section key={g.title}>
              <h2 className="sld-group-title">{g.title}</h2>
              <div className="sld-parts">
                {g.types.filter(typeMatches).map((t) => (
                  <button
                    key={t.type}
                    type="button"
                    className="sld-part"
                    draggable={editable}
                    disabled={!editable}
                    onDragStart={(e) => startDrag(e, { kind: "new-node", nodeType: t.type })}
                    onDragEnd={() => { setDragPayload(null); remember(nodePart(t.type)); }}
                    onClick={() => { remember(nodePart(t.type)); onAdd(t.type); }}
                    title={`${t.hint}（ドラッグで配置 / クリックで選択中の部品の後ろに追加）`}
                    data-testid={`layout-part-${t.type}`}
                  >
                    <i className={`bi ${t.icon}`} />
                    <span>{LAYOUT_NODE_LABELS[t.type]}</span>
                  </button>
                ))}
              </div>
            </section>
          ))}
          {(components.length > 0 || onManageComponents) && (!q || components.some(compMatches)) && (
            <section data-testid="layout-components-section">
              <h2 className="sld-group-title">独自部品</h2>
              {components.length === 0 && <p className="sld-hint">このワークスペース専用の部品はまだありません。画面の部品を選んで「独自部品として登録」すると、ここに並びます。</p>}
              <div className="sld-parts">
                {components.filter(compMatches).map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className="sld-part sld-part-component"
                    draggable={editable}
                    disabled={!editable}
                    onDragStart={(e) => startDrag(e, { kind: "new-component", componentId: c.id, nodeType: "component" })}
                    onDragEnd={() => { setDragPayload(null); remember(componentPart(c.id)); }}
                    onClick={() => { remember(componentPart(c.id)); onAddComponent?.(c.id); }}
                    title={`${c.description ?? c.label}（ドラッグで配置 / クリックで選択中の部品の後ろに追加）`}
                    data-testid={`layout-component-${c.id}`}
                  >
                    <i className={c.implementation?.kind === "handwritten" ? "bi bi-pencil-square" : "bi bi-puzzle"} />
                    <span>{c.label}</span>
                    {c.implementation?.kind === "handwritten" && <span className="sld-chip-static" title="生成せず、手書きの部品を置く">手書き</span>}
                  </button>
                ))}
              </div>
              {onManageComponents && (
                <button type="button" className="sld-btn sld-manage-components" onClick={onManageComponents} data-testid="layout-manage-components">
                  <i className="bi bi-gear" /> 独自部品の管理…
                </button>
              )}
            </section>
          )}
        </div>
      )}

      {tab === "items" && (
        <div className="sld-left-body">
          <p className="sld-hint">未配置の画面項目 {unplaced.length} 件。ドラッグかクリックで画面に置きます。</p>
          {onAutoPlace && unplaced.length > 0 && (
            <button type="button" className="sld-btn" disabled={!editable} onClick={onAutoPlace} data-testid="layout-auto-place"
              title="入力は入力フォーム (「…Filter」は検索条件)、表示専用は項目を持つ区画、ボタンはボタン群、一覧は最後に置きます。置いたあとで動かせます">
              <i className="bi bi-magic" /> 未配置の項目を自動で配置 ({unplaced.length})
            </button>
          )}
          <ul className="sld-list">
            {unplaced.map((i) => (
              <li key={i.id}>
                <button
                  type="button"
                  className="sld-list-item"
                  draggable={editable}
                  disabled={!editable}
                  onDragStart={(e) => startDrag(e, { kind: "place-item", itemId: i.id as string, nodeType: nodeTypeForItem(i) })}
                  onDragEnd={() => setDragPayload(null)}
                  onClick={() => onPlaceItem(i.id as string)}
                  data-testid={`layout-unplaced-${i.id}`}
                >
                  <span>{i.label || i.id}</span>
                  <code>{i.id}</code>
                </button>
              </li>
            ))}
          </ul>
          {hidden.length > 0 && (
            <>
              <h2 className="sld-group-title">画面に表示しない項目</h2>
              <p className="sld-hint">画面の内部状態・隠し値。クリックで画面に置くと、右パネルで「画面に表示しない」を外せます。</p>
              <ul className="sld-list sld-list-muted">
                {hidden.map((i) => (
                  <li key={i.id}>
                    <button type="button" className="sld-list-item" disabled={!editable} onClick={() => onPlaceItem(i.id as string)} data-testid={`layout-hidden-${i.id}`}>
                      <span>{i.label || i.id}</span>
                      <code>{i.id}</code>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          <h2 className="sld-group-title">配置済み</h2>
          <ul className="sld-list sld-list-muted">
            {items.filter((i) => placed.has(i.id as string)).map((i) => (
              <li key={i.id}><span>{i.label || i.id}</span><code>{i.id}</code></li>
            ))}
          </ul>
        </div>
      )}

      {tab === "tables" && (
        <div className="sld-left-body">
          {tables.length === 0 ? <p className="sld-hint">テーブルがまだありません。「テーブル一覧」でテーブルを作ると、ここからカラムを画面に置けます。</p> : (
            <>
              <label className="sld-field-label" htmlFor="sld-table-select">テーブル</label>
              <select id="sld-table-select" className="sld-input" value={table?.id ?? ""} onChange={(e) => setTableId(e.target.value)}>
                {tables.map((t) => <option key={t.id} value={t.id}>{t.name}（{t.physicalName}）</option>)}
              </select>
              <p className="sld-hint">列をドラッグすると、型・桁数・必須を引き継いだ入力項目を作って配置します。</p>
              <ul className="sld-list">
                {(table?.columns ?? []).map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      className="sld-list-item"
                      draggable={editable}
                      disabled={!editable}
                      onDragStart={(e) => table && startDrag(e, { kind: "table-column", tableId: table.id, columnId: c.id, nodeType: "field" })}
                      onDragEnd={() => setDragPayload(null)}
                      onClick={() => table && onAddColumn(table.id, c.id)}
                      data-testid={`layout-column-${c.physicalName}`}
                    >
                      <span>{c.name}</span>
                      <code>{c.physicalName} {String(c.dataType)}{c.length ? `(${c.length})` : ""}</code>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      {tab === "outline" && (
        <div className="sld-left-body">
          <Outline nodes={nodes} depth={0} selectedId={selectedId} onSelect={onSelect} items={items} components={components} />
          {nodes.length === 0 && <p className="sld-hint">部品がまだありません。「部品」タブから中央の画面へドラッグして置くと、ここに構成が出ます。</p>}
        </div>
      )}
    </aside>
  );
}

function Outline({ nodes, depth, selectedId, onSelect, items, components }: { nodes: LayoutNode[]; depth: number; selectedId: string | null; onSelect: (id: string) => void; items: ScreenItem[]; components: LayoutComponentDef[] }) {
  return (
    <ul className="sld-outline" style={{ paddingLeft: depth ? 12 : 0 }}>
      {nodes.map((n) => {
        const item = n.itemRef ? items.find((i) => i.id === n.itemRef) : undefined;
        const caption = n.type === "component"
          ? (components.find((c) => c.id === n.componentRef)?.label ?? n.componentRef ?? "")
          : (item?.label ?? n.props?.title ?? n.props?.text ?? n.props?.label ?? "");
        return (
          <li key={n.id}>
            <button type="button" className={`sld-outline-row${selectedId === n.id ? " active" : ""}`} onClick={() => onSelect(n.id)} data-testid={`layout-outline-${n.id}`}>
              <span className="sld-outline-type">{LAYOUT_NODE_LABELS[n.type]}</span>
              <span className="sld-outline-caption">{caption}</span>
            </button>
            {n.children && n.children.length > 0 && <Outline nodes={n.children} depth={depth + 1} selectedId={selectedId} onSelect={onSelect} items={items} components={components} />}
          </li>
        );
      })}
    </ul>
  );
}
