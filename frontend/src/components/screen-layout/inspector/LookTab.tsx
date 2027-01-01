/**
 * 右の詳細の「見た目」(画面に出る文字と、部品の見え方。#1768 仕様 2.2)。
 * 項目名・表示文言・入力例・補足説明・部品ごとの見え方・この幅では出さない・メモ。部品 ID と独自部品として登録は「その他」(最初は畳む)
 */
import { useState, type ReactNode } from "react";
import { WIDTH_CLASSES, WIDTH_CLASS_LABELS, type LayoutComponentParam, type LayoutNode, type LayoutNodeProps, type WidthClass } from "@harmony/shared";
import type { ScreenItem } from "../../../types/v3/screen-item";
import { isValidNodeId } from "../layoutModel";
import { AdvancedFold } from "../../common/AdvancedFold";
import { DraftField, NumberInput, Row, TextInput } from "./inspectorFields";
import { showItemField } from "./inspectorModel";
import { SemanticPropsEditor } from "./SemanticPropsEditor";

export interface LookTabProps {
  node: LayoutNode;
  item: ScreenItem | undefined;
  nodes: LayoutNode[];
  editable: boolean;
  setProp: <K extends keyof LayoutNodeProps>(k: K, v: LayoutNodeProps[K] | undefined, commit?: boolean) => void;
  setItem: <K extends keyof ScreenItem>(k: K, v: ScreenItem[K] | undefined, commit?: boolean) => void;
  onNodeChange: (fn: (n: LayoutNode) => LayoutNode, commit: boolean) => void;
  onRenameNode: (oldId: string, newId: string) => void;
  onAddChild: (type: "column" | "tab") => void;
  onSelect: (id: string | null) => void;
  onCommit: () => void;
  /** 独自部品の定義を編集しているとき: 文言に差し込める差し込み口 */
  paramChips?: LayoutComponentParam[];
  /** 独自部品の差し込み値・定義を編集・展開 (独自部品のとき) */
  componentPanel?: ReactNode;
  onRegisterComponent?: () => void;
  hideItemEditor?: boolean;
  /**
   * 画面に置いていない項目 (表で見る。#1768 仕様 2.2・2.4): 部品の欄 (表示文言・強調・部品ごとの見え方・この幅では出さない・設計メモ・部品 ID) を出さず、
   * 頭に「画面に置いていない」と「デザインに置く」を出す
   */
  itemOnly?: { nonVisual: boolean; onPlace?: () => void; placeDisabledReason?: string };
  /**
   * 項目名の欄を離れたとき (まだ決めていない項目 ID・型・最大桁を埋める。表の項目名と同じ動き。7 章 D-18)。無ければ確定だけ。
   * 表で見るの右の詳細だけが渡す。デザインでは渡さない (あとで列に結んだとき、列の最大桁・必須が入るように。条件 8・E2E-8)
   */
  onItemLabelDone?: (itemId: string) => void;
  /** 画面の一覧 (空のときの次の操作の行き先を選ぶ。#1859) */
  screens?: ReadonlyArray<{ id: string; name: string }>;
}

export function LookTab(props: LookTabProps) {
  return props.itemOnly ? <ItemOnlyLook {...props} itemOnly={props.itemOnly} /> : <NodeLook {...props} />;
}

function NodeLook(props: LookTabProps) {
  const { node, item, nodes, editable, setProp, setItem, onNodeChange, onRenameNode, onAddChild, onSelect, onCommit, paramChips, hideItemEditor } = props;
  const p = node.props ?? {};
  const [idError, setIdError] = useState<string | null>(null);
  const showItem = !!item && !hideItemEditor;
  const isTable = node.type === "table";

  /** 独自部品の定義編集中: 文言の入力欄の下に、差し込み口を {{id}} として入れるボタンを出す */
  const textParams = (paramChips ?? []).filter((q) => q.kind === "text");
  const chips = (prop: "title" | "text" | "label" | "alt") => (textParams.length > 0 && editable ? (
    <div className="sld-chips sld-param-chips" aria-label="差し込み口を使う">
      {textParams.map((q) => (
        <button key={q.id} type="button" className="sld-chip" title={`「${q.label}」を差し込む`} data-testid={`layout-param-chip-${prop}-${q.id}`}
          onClick={() => setProp(prop, `${(p[prop] as string | undefined) ?? ""}{{${q.id}}}`)}>
          <i className="bi bi-braces" /> {q.label}
        </button>
      ))}
    </div>
  ) : null);

  // ボタンの表示文言: 項目のあるボタンでは、項目名と同じなら出さず、違う値が入っているときだけ「表示文言 (項目名と違う)」として出す (仕様 2.2 【仮の決め】)
  const buttonWithItem = node.type === "button" && showItem;
  const showButtonText = (node.type === "button" || node.type === "link") && (!buttonWithItem || (!!p.label && p.label !== item?.label));

  return (
    <>
      {showItem && (
        <Row label="項目名 (画面に出る名前)" htmlFor="sld-item-label" field="label" keyName="label">
          <TextInput id="sld-item-label" value={(item!.label as string) ?? ""} disabled={!editable} onLive={(v) => setItem("label", v as ScreenItem["label"], false)} onDone={() => { onCommit(); props.onItemLabelDone?.(item!.id as string); }} />
        </Row>
      )}
      {showButtonText && (
        <Row label={buttonWithItem ? "表示文言 (項目名と違う)" : "表示文言"} htmlFor="sld-label" field="buttonText">
          <TextInput id="sld-label" value={p.label ?? ""} disabled={!editable} onLive={(v) => setProp("label", v, false)} onDone={onCommit} placeholder={item?.label ? `既定: ${item.label}` : undefined} />
          {chips("label")}
        </Row>
      )}
      {node.type === "button" && (
        <Row label="強調" htmlFor="sld-bvariant" field="look">
          <select id="sld-bvariant" className="sld-input" value={p.variant ?? "secondary"} disabled={!editable} onChange={(e) => setProp("variant", e.target.value as LayoutNodeProps["variant"])}>
            <option value="primary">主ボタン</option><option value="secondary">通常</option><option value="danger">危険 (削除等)</option><option value="link">リンク風</option>
          </select>
        </Row>
      )}
      {showItem && !isTable && showItemField("placeholder", item!, isTable) && node.type !== "button" && (
        <Row label="入力例" htmlFor="sld-item-ph" field="placeholder" keyName="placeholder">
          <TextInput id="sld-item-ph" value={(item!.placeholder as string) ?? ""} disabled={!editable} onLive={(v) => setItem("placeholder", v as ScreenItem["placeholder"], false)} onDone={onCommit} />
        </Row>
      )}
      {showItem && node.type !== "button" && (
        <Row label="補足説明 (入力欄の下に出す)" htmlFor="sld-item-help" field="helperText" keyName="helperText">
          <TextInput id="sld-item-help" value={(item!.helperText as string) ?? ""} disabled={!editable} onLive={(v) => setItem("helperText", v as ScreenItem["helperText"], false)} onDone={onCommit} />
        </Row>
      )}

      {props.componentPanel}

      {/* ── 種別ごとの見え方 ── */}
      {node.type === "heading" && (
        <>
          <Row label="見出し" htmlFor="sld-text" field="look"><TextInput id="sld-text" value={p.text ?? ""} disabled={!editable} onLive={(v) => setProp("text", v, false)} onDone={onCommit} />{chips("text")}</Row>
          <Row label="階層" htmlFor="sld-level">
            <select id="sld-level" className="sld-input" value={p.level ?? 2} disabled={!editable} onChange={(e) => setProp("level", Number(e.target.value) as 1 | 2 | 3)}>
              <option value={1}>1 (画面見出し)</option><option value={2}>2 (区画見出し)</option><option value={3}>3 (小見出し)</option>
            </select>
          </Row>
        </>
      )}
      {node.type === "text" && (
        <>
          <Row label="文章" htmlFor="sld-text" field="look"><TextInput id="sld-text" multiline value={p.text ?? ""} disabled={!editable} onLive={(v) => setProp("text", v, false)} onDone={onCommit} />{chips("text")}</Row>
          <Row label="調子" htmlFor="sld-tone">
            <select id="sld-tone" className="sld-input" value={p.tone ?? "normal"} disabled={!editable} onChange={(e) => setProp("tone", e.target.value as LayoutNodeProps["tone"])}>
              <option value="normal">通常</option><option value="muted">補足 (淡色)</option><option value="note">注記</option><option value="warning">注意</option>
            </select>
          </Row>
        </>
      )}
      {(node.type === "section" || node.type === "form" || node.type === "search-panel" || node.type === "tab") && (
        <Row label="表題" htmlFor="sld-title" field="look"><TextInput id="sld-title" value={p.title ?? ""} disabled={!editable} onLive={(v) => setProp("title", v, false)} onDone={onCommit} placeholder={node.type === "search-panel" ? "既定: 検索条件" : ""} />{chips("title")}</Row>
      )}
      {node.type === "table" && (
        // 一覧の表題: 今まで紙面のその場の直しだけだった (仕様 7 章 U-10)
        <Row label="一覧の表題" htmlFor="sld-title" field="look"><TextInput id="sld-title" value={p.title ?? ""} disabled={!editable} testId="detail-table-title" onLive={(v) => setProp("title", v, false)} onDone={onCommit} />{chips("title")}</Row>
      )}
      {node.type === "section" && (
        <Row label="外枠" htmlFor="sld-variant">
          <select id="sld-variant" className="sld-input" value={p.variant ?? "card"} disabled={!editable} onChange={(e) => setProp("variant", e.target.value as LayoutNodeProps["variant"])}>
            <option value="card">カード</option><option value="panel">パネル</option><option value="plain">枠なし</option>
          </select>
        </Row>
      )}
      {(node.type === "form" || node.type === "search-panel") && (
        <Row label="列数" htmlFor="sld-columns">
          <div className="sld-segmented" id="sld-columns">
            {[1, 2, 3, 4].map((n) => (
              <button key={n} type="button" disabled={!editable} className={(p.columns ?? 1) === n ? "active" : ""} onClick={() => setProp("columns", n as 1 | 2 | 3 | 4)}>{n}</button>
            ))}
          </div>
        </Row>
      )}
      {node.type === "column" && (
        <Row label="幅 (12 分割)" htmlFor="sld-span"><NumberInput id="sld-span" value={p.span} min={1} max={12} disabled={!editable} onChange={(v) => setProp("span", v)} /></Row>
      )}
      {node.type === "columns" && (
        <div className="sld-row">
          <span className="sld-field-label">段 ({node.children?.length ?? 0})</span>
          <div className="sld-chips">{(node.children ?? []).map((c) => <button key={c.id} type="button" className="sld-chip" onClick={() => onSelect(c.id)}>{c.id} ({c.props?.span ?? "-"})</button>)}</div>
          <button type="button" className="sld-btn" disabled={!editable} onClick={() => onAddChild("column")}><i className="bi bi-plus" /> 段を追加</button>
        </div>
      )}
      {node.type === "tabs" && (
        <div className="sld-row">
          <span className="sld-field-label">タブ ({node.children?.length ?? 0})</span>
          <div className="sld-chips">{(node.children ?? []).map((c) => <button key={c.id} type="button" className="sld-chip" onClick={() => onSelect(c.id)}>{c.props?.title ?? c.id}</button>)}</div>
          <button type="button" className="sld-btn" disabled={!editable} onClick={() => onAddChild("tab")}><i className="bi bi-plus" /> タブを追加</button>
        </div>
      )}
      {node.type === "button-bar" && (
        <Row label="配置" htmlFor="sld-align">
          <select id="sld-align" className="sld-input" value={p.align ?? "left"} disabled={!editable} onChange={(e) => setProp("align", e.target.value as LayoutNodeProps["align"])}>
            <option value="left">左寄せ</option><option value="center">中央</option><option value="right">右寄せ</option><option value="between">両端</option>
          </select>
        </Row>
      )}
      {node.type === "image" && (
        <>
          <Row label="画像の参照先" htmlFor="sld-src" field="look"><TextInput id="sld-src" value={p.src ?? ""} disabled={!editable} onLive={(v) => setProp("src", v, false)} onDone={onCommit} mono /></Row>
          <Row label="代替テキスト" htmlFor="sld-alt"><TextInput id="sld-alt" value={p.alt ?? ""} disabled={!editable} onLive={(v) => setProp("alt", v, false)} onDone={onCommit} />{chips("alt")}</Row>
        </>
      )}
      {node.type === "html" && (
        <>
          <p className="sld-hint">旧形式から業務部品に変換できなかった部分です。可能なら業務部品に置き換えてください。</p>
          <Row label="HTML" htmlFor="sld-html" field="look"><TextInput id="sld-html" multiline mono value={p.html ?? ""} disabled={!editable} onLive={(v) => setProp("html", v, false)} onDone={onCommit} /></Row>
        </>
      )}

      <SemanticPropsEditor node={node} editable={editable} setProp={setProp} onCommit={onCommit} screens={props.screens ?? []} />

      {node.type !== "column" && node.type !== "tab" && (
        // 「基本だけ」: 幅ごとに隠す設定は「詳しい設定」に畳む。値があれば開いて出す (#1766)
        <AdvancedFold filled={p.hideOn?.length ? 1 : 0} testId="layout-node-advanced">
          <div className="sld-row" data-detail-field="hideOn">
            <span className="sld-field-label">この幅では出さない</span>
            <div className="sld-checks sld-checks-wrap" data-testid="layout-hide-on">
              {WIDTH_CLASSES.map((w) => (
                <label key={w}><input type="checkbox" checked={!!p.hideOn?.includes(w)} disabled={!editable} data-testid={`layout-hide-on-${w}`}
                  onChange={(e) => {
                    const cur = new Set<WidthClass>(p.hideOn ?? []);
                    if (e.target.checked) cur.add(w); else cur.delete(w);
                    const next = WIDTH_CLASSES.filter((x) => cur.has(x));
                    setProp("hideOn", next.length ? next : undefined);
                  }} /> {WIDTH_CLASS_LABELS[w]}</label>
              ))}
            </div>
          </div>
        </AdvancedFold>
      )}

      <h2 className="sld-group-title">メモ</h2>
      {showItem && (
        <Row label="説明 (設計書用)" htmlFor="sld-item-desc" field="description" keyName="description">
          <TextInput id="sld-item-desc" multiline value={(item!.description as string) ?? ""} disabled={!editable} onLive={(v) => setItem("description", v as ScreenItem["description"], false)} onDone={onCommit} />
        </Row>
      )}
      <Row label="設計メモ" htmlFor="sld-note" field="note">
        <TextInput id="sld-note" multiline value={node.note ?? ""} disabled={!editable} placeholder="AI・開発者への補足 (任意)"
          onLive={(v) => onNodeChange((n) => { const next = { ...n }; if (v) next.note = v; else delete next.note; return next; }, false)} onDone={onCommit} />
      </Row>

      {/* その他: 部品 ID (項目のある部品では、画面項目の ID だけを見せ、部品の ID はここ。決まったこと 5) と、独自部品として登録 */}
      <details className="sld-other" data-testid="detail-look-other" open={!showItem || undefined}>
        <summary className="sld-other-summary">その他 (部品 ID{props.onRegisterComponent ? "・独自部品として登録" : ""})</summary>
        <div className="sld-other-body">
          <div className="sld-row" data-detail-field="nodeId">
            <label className="sld-field-label" htmlFor="sld-node-id">部品 ID</label>
            <DraftField key={node.id} value={node.id} onCommit={(v) => { if (!isValidNodeId(v, nodes, node.id)) onRenameNode(node.id, v); setIdError(null); }}
              render={({ value, onChange, onBlur }) => (
                <input id="sld-node-id" className="sld-input sld-mono" value={value} disabled={!editable}
                  onChange={(e) => { onChange(e.target.value); setIdError(isValidNodeId(e.target.value, nodes, node.id)); }}
                  onBlur={() => { if (idError) { onChange(node.id); setIdError(null); } onBlur(); }} />
              )} />
            {idError && <div className="sld-error-text">{idError}</div>}
            {/* 部品の ID が項目の ID と違う: 知らせて、合わせる道を出す。開いただけでは合わせない。同じ項目のほかの部品が項目の ID を持つときは出さない (仕様 2.6) */}
            {item && node.id !== item.id && !isValidNodeId(item.id as string, nodes, node.id) && (
              <div className="sld-hint" data-testid="detail-node-id-differs">
                部品の ID が項目の ID ({item.id as string}) と違います。
                <button type="button" className="sld-btn sld-btn-inline" disabled={!editable} onClick={() => onRenameNode(node.id, item.id as string)} data-testid="detail-node-id-align">項目の ID に合わせる</button>
              </div>
            )}
          </div>
          {props.onRegisterComponent && node.type !== "component" && node.type !== "column" && node.type !== "tab" && (
            <div className="sld-row">
              <button type="button" className="sld-btn" disabled={!editable} onClick={props.onRegisterComponent} data-testid="layout-register-component"
                title="この部品 (と中の部品) を、ほかの画面でも使える独自部品として登録します">
                <i className="bi bi-puzzle" /> 独自部品として登録…
              </button>
            </div>
          )}
        </div>
      </details>
    </>
  );
}

/** 画面に置いていない項目の「見た目」: 項目の欄だけと、「デザインに置く」(#1768 仕様 2.4) */
function ItemOnlyLook({ item, editable, setItem, onCommit, itemOnly, onItemLabelDone }: LookTabProps & { itemOnly: NonNullable<LookTabProps["itemOnly"]> }) {
  if (!item) return null;
  return (
    <>
      <div className="sld-unplaced-note" data-testid="detail-unplaced-note">
        <span className="sld-unplaced-badge">{itemOnly.nonVisual ? "画面に表示しない" : "画面に置いていない"}</span>
        {itemOnly.nonVisual
          ? <span className="sld-hint">この項目は画面に出しません (データの「画面に表示しない」)。値の受け渡しにだけ使います。</span>
          : <span className="sld-hint">この項目は、まだ画面のどの部品にもなっていません。</span>}
        {itemOnly.onPlace && !itemOnly.nonVisual && (
          <button type="button" className="sld-btn" disabled={!editable || !!itemOnly.placeDisabledReason} title={!editable ? "編集を始めると置けます" : itemOnly.placeDisabledReason}
            onClick={itemOnly.onPlace} data-testid="detail-place-in-design">
            <i className="bi bi-box-arrow-in-down" /> デザインに置く
          </button>
        )}
      </div>
      <Row label="項目名 (画面に出る名前)" htmlFor="sld-item-label" field="label" keyName="label">
        <TextInput id="sld-item-label" value={(item.label as string) ?? ""} disabled={!editable} onLive={(v) => setItem("label", v as ScreenItem["label"], false)} onDone={() => { onCommit(); onItemLabelDone?.(item.id as string); }} />
      </Row>
      {showItemField("placeholder", item, false) && (
        <Row label="入力例" htmlFor="sld-item-ph" field="placeholder" keyName="placeholder">
          <TextInput id="sld-item-ph" value={(item.placeholder as string) ?? ""} disabled={!editable} onLive={(v) => setItem("placeholder", v as ScreenItem["placeholder"], false)} onDone={onCommit} />
        </Row>
      )}
      <Row label="補足説明 (入力欄の下に出す)" htmlFor="sld-item-help" field="helperText" keyName="helperText">
        <TextInput id="sld-item-help" value={(item.helperText as string) ?? ""} disabled={!editable} onLive={(v) => setItem("helperText", v as ScreenItem["helperText"], false)} onDone={onCommit} />
      </Row>
      <h2 className="sld-group-title">メモ</h2>
      <Row label="説明 (設計書用)" htmlFor="sld-item-desc" field="description" keyName="description">
        <TextInput id="sld-item-desc" multiline value={(item.description as string) ?? ""} disabled={!editable} onLive={(v) => setItem("description", v as ScreenItem["description"], false)} onDone={onCommit} />
      </Row>
    </>
  );
}
