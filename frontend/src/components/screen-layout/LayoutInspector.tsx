/**
 * 業務部品デザイナの右パネル。選択中の部品の属性と、部品が参照する画面項目の定義を編集する。
 * 何も選択していないときは、画面全体の検証結果 (要確認事項) を表示する。
 */
import { useMemo, useState, type ReactNode } from "react";
import { LAYOUT_NODE_LABELS, WIDTH_CLASSES, WIDTH_CLASS_LABELS, isHandwritten, paramsForNewTarget, type WidthClass, type LayoutComponentDef, type LayoutComponentParam, type LayoutIssue, type LayoutNode, type LayoutNodeProps, type ScreenStream } from "@harmony/shared";
import type { ScreenItem, ScreenItemPresentationColumn } from "../../types/v3/screen-item";
import { isValidNodeId, parseRefreshInterval } from "./layoutModel";
import { AttrClipboardBar } from "./AttrClipboardBar";
import { applyAttrs } from "../../utils/itemAttrs";
import { isPlainEnter } from "../../utils/imeKeys";
import { AdvancedFold } from "../common/AdvancedFold";
import { showToast } from "../../utils/toast";
import { ScreenStreamEditor } from "./ScreenStreamEditor";
import { NavParamsEditor } from "./NavParamsEditor";
import { queryHintKind } from "./layoutQueryHint";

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

const PRIMITIVES: Array<[string, string]> = [
  ["string", "文字"], ["integer", "整数"], ["number", "数値"], ["date", "日付"], ["datetime", "日時"], ["boolean", "真偽 (チェック)"], ["json", "JSON"],
];

function Row({ label, children, htmlFor }: { label: string; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="sld-row">
      <label className="sld-field-label" htmlFor={htmlFor}>{label}</label>
      {children}
    </div>
  );
}

/** 入力中は onLive、フォーカスを外すと onDone を呼ぶテキスト入力 */
function TextInput({ id, value, onLive, onDone, disabled, multiline, placeholder, mono }: {
  id: string; value: string; onLive: (v: string) => void; onDone: () => void; disabled: boolean; multiline?: boolean; placeholder?: string; mono?: boolean;
}) {
  const cls = `sld-input${mono ? " sld-mono" : ""}`;
  return multiline ? (
    <textarea id={id} className={cls} rows={4} value={value} disabled={disabled} placeholder={placeholder}
      onChange={(e) => onLive(e.target.value)} onBlur={onDone} />
  ) : (
    <input id={id} className={cls} value={value} disabled={disabled} placeholder={placeholder}
      onChange={(e) => onLive(e.target.value)} onBlur={onDone} />
  );
}

function NumberInput({ id, value, onChange, disabled, min, max }: { id: string; value: number | undefined; onChange: (v: number | undefined) => void; disabled: boolean; min?: number; max?: number }) {
  return (
    <input id={id} type="number" className="sld-input sld-num" value={value ?? ""} min={min} max={max} disabled={disabled}
      onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))} />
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

function ScreenPanel({ issues, onSelect, items, nodes, editable, refreshIntervalSeconds, onRefreshIntervalChange, stream, onStreamChange, components = [], screenPath }: LayoutInspectorProps) {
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
      <p className="sld-hint">部品をクリックすると、ここで詳細と画面項目の定義を編集できます。</p>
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
            <button type="button" disabled={!i.nodeId} onClick={() => i.nodeId && onSelect(i.nodeId)}>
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
  const { node, nodes, items, editable, onNodeChange, onItemChange, onRenameNode, onMove, onOutdent, onIndent, onDuplicate, onDelete, onAddChild, onCommit, screens, onSelect, components = [], paramChips } = props;
  const p = node.props ?? {};
  const item = node.itemRef ? items.find((i) => i.id === node.itemRef) : undefined;
  // 部品が切り替わると NodePanel は key で作り直されるため、下書き状態の同期は不要
  const [idDraft, setIdDraft] = useState(node.id);
  const [idError, setIdError] = useState<string | null>(null);

  const setProp = <K extends keyof LayoutNodeProps>(k: K, v: LayoutNodeProps[K] | undefined, commit = true) =>
    onNodeChange(node.id, (n) => {
      const next = { ...(n.props ?? {}) };
      if (v === undefined || v === "") delete next[k]; else next[k] = v;
      return { ...n, props: next };
    }, commit);

  const nodeIssues = props.issues.filter((i) => i.nodeId === node.id);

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
  const componentDef = node.type === "component" ? components.find((c) => c.id === node.componentRef) : undefined;

  return (
    <div className="sld-right-body" data-testid="layout-inspector">
      <div className="sld-node-head">
        <span className="sld-node-type">{LAYOUT_NODE_LABELS[node.type]}</span>
        <div className="sld-node-actions">
          <button type="button" className="sld-icon-btn" title="前へ (Alt+↑)" disabled={!editable} onClick={() => onMove(-1)}><i className="bi bi-arrow-up" /></button>
          <button type="button" className="sld-icon-btn" title="後ろへ (Alt+↓)" disabled={!editable} onClick={() => onMove(1)}><i className="bi bi-arrow-down" /></button>
          {onOutdent && <button type="button" className="sld-icon-btn" title="親の外へ出す (Alt+←)" aria-label="親の外へ出す" disabled={!editable} onClick={() => { onOutdent(); }} data-testid="layout-outdent"><i className="bi bi-box-arrow-in-left" /></button>}
          {onIndent && <button type="button" className="sld-icon-btn" title="直前の部品の中へ入れる (Alt+→)" aria-label="直前の部品の中へ入れる" disabled={!editable} onClick={() => { onIndent(); }} data-testid="layout-indent"><i className="bi bi-box-arrow-in-right" /></button>}
          <button type="button" className="sld-icon-btn" title="複製 (Ctrl+D)" disabled={!editable} onClick={onDuplicate}><i className="bi bi-copy" /></button>
          <button type="button" className="sld-icon-btn danger" title="削除 (Delete)" disabled={!editable} onClick={onDelete} data-testid="layout-delete-node"><i className="bi bi-trash" /></button>
          <button type="button" className="sld-icon-btn" title="選択を解除 (Esc)" onClick={() => onSelect(null)}><i className="bi bi-x-lg" /></button>
        </div>
      </div>

      {nodeIssues.map((i, k) => <div key={k} className={`sld-inline-issue sld-issue-${i.severity}`}>{i.message}</div>)}

      <Row label="部品 ID" htmlFor="sld-node-id">
        <input id="sld-node-id" className="sld-input sld-mono" value={idDraft} disabled={!editable}
          onChange={(e) => { setIdDraft(e.target.value); setIdError(isValidNodeId(e.target.value, nodes, node.id)); }}
          onBlur={() => { if (!idError && idDraft !== node.id) onRenameNode(node.id, idDraft); else { setIdDraft(node.id); setIdError(null); } }} />
        {idError && <div className="sld-error-text">{idError}</div>}
      </Row>

      {node.type === "component" && (
        <ComponentArgsPanel node={node} def={componentDef} items={items} screens={screens} editable={editable} onSetArg={props.onSetArg} onEditComponent={props.onEditComponent} onDetachComponent={props.onDetachComponent} onCommit={onCommit} />
      )}

      {/* ── 種別ごとの属性 ── */}
      {node.type === "heading" && (
        <>
          <Row label="見出し" htmlFor="sld-text"><TextInput id="sld-text" value={p.text ?? ""} disabled={!editable} onLive={(v) => setProp("text", v, false)} onDone={onCommit} />{chips("text")}</Row>
          <Row label="階層" htmlFor="sld-level">
            <select id="sld-level" className="sld-input" value={p.level ?? 2} disabled={!editable} onChange={(e) => setProp("level", Number(e.target.value) as 1 | 2 | 3)}>
              <option value={1}>1 (画面見出し)</option><option value={2}>2 (区画見出し)</option><option value={3}>3 (小見出し)</option>
            </select>
          </Row>
        </>
      )}
      {node.type === "text" && (
        <>
          <Row label="文章" htmlFor="sld-text"><TextInput id="sld-text" multiline value={p.text ?? ""} disabled={!editable} onLive={(v) => setProp("text", v, false)} onDone={onCommit} />{chips("text")}</Row>
          <Row label="調子" htmlFor="sld-tone">
            <select id="sld-tone" className="sld-input" value={p.tone ?? "normal"} disabled={!editable} onChange={(e) => setProp("tone", e.target.value as LayoutNodeProps["tone"])}>
              <option value="normal">通常</option><option value="muted">補足 (淡色)</option><option value="note">注記</option><option value="warning">注意</option>
            </select>
          </Row>
        </>
      )}
      {(node.type === "section" || node.type === "form" || node.type === "search-panel" || node.type === "tab") && (
        <Row label="表題" htmlFor="sld-title"><TextInput id="sld-title" value={p.title ?? ""} disabled={!editable} onLive={(v) => setProp("title", v, false)} onDone={onCommit} placeholder={node.type === "search-panel" ? "既定: 検索条件" : ""} />{chips("title")}</Row>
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
      {(node.type === "button" || node.type === "link") && (
        <>
          <Row label="表示文言" htmlFor="sld-label"><TextInput id="sld-label" value={p.label ?? ""} disabled={!editable} onLive={(v) => setProp("label", v, false)} onDone={onCommit} placeholder={item?.label ? `既定: ${item.label}` : undefined} />{chips("label")}</Row>
          {node.type === "button" && (
            <Row label="強調" htmlFor="sld-bvariant">
              <select id="sld-bvariant" className="sld-input" value={p.variant ?? "secondary"} disabled={!editable} onChange={(e) => setProp("variant", e.target.value as LayoutNodeProps["variant"])}>
                <option value="primary">主ボタン</option><option value="secondary">通常</option><option value="danger">危険 (削除等)</option><option value="link">リンク風</option>
              </select>
            </Row>
          )}
          <Row label="遷移先画面" htmlFor="sld-screen">
            <select id="sld-screen" className="sld-input" value={p.screenRef ?? ""} disabled={!editable} onChange={(e) => {
              // 行き先を替えたら、前の行き先の道の引数を落とす。行き先を外したら引数も消す (#1650)
              const next = e.target.value || undefined;
              const pathOf = (id: string | undefined) => props.screens.find((s) => s.id === id)?.path;
              onNodeChange(node.id, (n) => {
                const np = { ...(n.props ?? {}) };
                if (next) np.screenRef = next; else delete np.screenRef;
                const params = paramsForNewTarget(n.props?.params, pathOf(n.props?.screenRef), pathOf(next), !!next);
                if (params) np.params = params; else delete np.params;
                return { ...n, props: np };
              }, true);
            }}>
              <option value="">（なし）</option>
              {(paramChips ?? []).filter((q) => q.kind === "screen").map((q) => <option key={`{{${q.id}}}`} value={`{{${q.id}}}`}>差し込み口: {q.label}</option>)}
              {props.screens.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </Row>
          {p.screenRef && !p.screenRef.startsWith("{{") && (
            <NavParamsEditor idPrefix="layout-link" targetPath={props.screens.find((s) => s.id === p.screenRef)?.path} screenPath={props.screenPath}
              params={p.params} editable={editable} items={navItems(props.items)} onChange={(v, commit) => setProp("params", v, commit)} />
          )}
        </>
      )}
      {node.type === "image" && (
        <>
          <Row label="画像の参照先" htmlFor="sld-src"><TextInput id="sld-src" value={p.src ?? ""} disabled={!editable} onLive={(v) => setProp("src", v, false)} onDone={onCommit} mono /></Row>
          <Row label="代替テキスト" htmlFor="sld-alt"><TextInput id="sld-alt" value={p.alt ?? ""} disabled={!editable} onLive={(v) => setProp("alt", v, false)} onDone={onCommit} />{chips("alt")}</Row>
        </>
      )}
      {node.type === "html" && (
        <>
          <p className="sld-hint">旧形式から業務部品に変換できなかった部分です。可能なら業務部品に置き換えてください。</p>
          <Row label="HTML" htmlFor="sld-html"><TextInput id="sld-html" multiline mono value={p.html ?? ""} disabled={!editable} onLive={(v) => setProp("html", v, false)} onDone={onCommit} /></Row>
        </>
      )}

      {(node.type === "field" || node.type === "table" || node.type === "button") && (
        <Row label="画面項目" htmlFor="sld-itemref">
          <select id="sld-itemref" className="sld-input" value={node.itemRef ?? ""} disabled={!editable}
            onChange={(e) => onNodeChange(node.id, (n) => { const next = { ...n }; if (e.target.value) next.itemRef = e.target.value; else delete next.itemRef; return next; }, true)}>
            <option value="">（未割当）</option>
            {items.map((i) => <option key={i.id} value={i.id}>{i.label || i.id}（{i.id}）</option>)}
          </select>
        </Row>
      )}

      {item && !props.hideItemEditor && <ItemEditor key={item.id as string} item={item} editable={editable} onItemChange={onItemChange} onCommit={onCommit} isTable={node.type === "table"} screens={screens} screenPath={props.screenPath} nodeId={node.id} nodes={props.nodes} allItems={props.items} />}

      {props.onRegisterComponent && node.type !== "component" && node.type !== "column" && node.type !== "tab" && (
        <div className="sld-row">
          <button type="button" className="sld-btn" disabled={!editable} onClick={props.onRegisterComponent} data-testid="layout-register-component"
            title="この部品 (と中の部品) を、他の画面でも使えるプロジェクト独自部品として登録します">
            <i className="bi bi-puzzle" /> 独自部品として登録…
          </button>
        </div>
      )}

      {node.type !== "column" && node.type !== "tab" && (
        // 「基本だけ」: 幅ごとに隠す設定は「詳しい設定」に畳む。値があれば開いて出す (#1766)
        <AdvancedFold filled={p.hideOn?.length ? 1 : 0} testId="layout-node-advanced">
        <div className="sld-row">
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

      <Row label="設計メモ" htmlFor="sld-note">
        <TextInput id="sld-note" multiline value={node.note ?? ""} disabled={!editable} placeholder="AI・開発者への補足 (任意)"
          onLive={(v) => onNodeChange(node.id, (n) => { const next = { ...n }; if (v) next.note = v; else delete next.note; return next; }, false)} onDone={onCommit} />
      </Row>
      {screens.length === 0 && null}
    </div>
  );
}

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

/** リンクの引数の欄の補完に渡す画面項目 (行を選べる一覧には selectedRow を補う) */
const navItems = (items: ScreenItem[]) => items.map((i) => ({ id: i.id as string, label: i.label as string | undefined, selectable: i.presentation?.selection === "single" }));

function ItemEditor({ item, editable, onItemChange, onCommit, isTable, screens, screenPath, nodeId, nodes, allItems }: {
  item: ScreenItem; editable: boolean; isTable: boolean; screens: Array<{ id: string; name: string; path?: string }>; screenPath?: string;
  nodeId: string; nodes: LayoutNode[]; allItems: ScreenItem[];
  onItemChange: LayoutInspectorProps["onItemChange"]; onCommit: () => void;
}) {
  const id = item.id as string;
  const queryHint = queryHintKind(item as { binding?: { kind?: string } }, nodeId, nodes, allItems as Array<{ id: string; binding?: { kind?: string } }>);
  const set = <K extends keyof ScreenItem>(k: K, v: ScreenItem[K] | undefined, commit = true) =>
    onItemChange(id, (i) => { const next = { ...i }; if (v === undefined || (v as unknown) === "") delete next[k]; else next[k] = v; return next; }, commit);
  const primitive = typeof item.type === "string" ? item.type : "";
  const optionsText = (item.options ?? []).map((o) => (o.value === o.label ? o.value : `${o.value}:${o.label}`)).join("\n");
  const [optDraft, setOptDraft] = useState(optionsText);

  return (
    <div className="sld-item-editor" data-testid="layout-item-editor">
      <h2 className="sld-group-title">画面項目の定義 <code>{id}</code></h2>
      <AttrClipboardBar editable={editable} source={item} targetCount={1} onPaste={(snap, keys) => onItemChange(id, (i) => applyAttrs(i, snap, keys), true)} />
      <Row label="項目名" htmlFor="sld-item-label"><TextInput id="sld-item-label" value={(item.label as string) ?? ""} disabled={!editable} onLive={(v) => set("label", v as ScreenItem["label"], false)} onDone={onCommit} /></Row>
      {!isTable && (
        <div className="sld-row-2">
          <Row label="型" htmlFor="sld-item-type">
            <select id="sld-item-type" className="sld-input" value={primitive} disabled={!editable || !primitive} onChange={(e) => set("type", e.target.value as ScreenItem["type"])}>
              {!primitive && <option value="">（構造型）</option>}
              {PRIMITIVES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </Row>
          <Row label="入出力" htmlFor="sld-item-dir">
            <select id="sld-item-dir" className="sld-input" value={item.direction ?? "in"} disabled={!editable} onChange={(e) => set("direction", e.target.value as ScreenItem["direction"])}>
              <option value="in">入力</option><option value="out">表示</option><option value="both">入力・表示</option>
            </select>
          </Row>
        </div>
      )}
      <div className="sld-checks">
        <label title="画面の内部状態・隠し値。部品として置かず、未配置の警告・自動配置の対象外にする"><input type="checkbox" checked={!!item.nonVisual} disabled={!editable} onChange={(e) => set("nonVisual", e.target.checked || undefined)} data-testid="layout-item-non-visual" /> 画面に表示しない</label>
      </div>
      {!isTable && item.direction !== "out" && (
        <>
          <div className="sld-checks">
            <label><input type="checkbox" checked={!!item.required} disabled={!editable} onChange={(e) => set("required", e.target.checked || undefined)} /> 必須</label>
            <label><input type="checkbox" checked={!!item.readonly} disabled={!editable} onChange={(e) => set("readonly", e.target.checked || undefined)} /> 読み取り専用</label>
          </div>
          {(primitive === "string" || primitive === "") && (
            <div className="sld-row-2">
              <Row label="最小桁" htmlFor="sld-item-minl"><NumberInput id="sld-item-minl" value={item.minLength} min={0} disabled={!editable} onChange={(v) => set("minLength", v)} /></Row>
              <Row label="最大桁" htmlFor="sld-item-maxl"><NumberInput id="sld-item-maxl" value={item.maxLength} min={1} disabled={!editable} onChange={(v) => set("maxLength", v)} /></Row>
            </div>
          )}
          {(primitive === "integer" || primitive === "number") && (
            <div className="sld-row-2">
              <Row label="最小値" htmlFor="sld-item-min"><NumberInput id="sld-item-min" value={item.min as number | undefined} disabled={!editable} onChange={(v) => set("min", v as ScreenItem["min"])} /></Row>
              <Row label="最大値" htmlFor="sld-item-max"><NumberInput id="sld-item-max" value={item.max as number | undefined} disabled={!editable} onChange={(v) => set("max", v as ScreenItem["max"])} /></Row>
            </div>
          )}
          {/* 「基本だけ」: 入力書式・一覧の絞り込みは「詳しい設定」に畳む。値があれば開いて出す (#1766) */}
          <AdvancedFold filled={(item.pattern ? 1 : 0) + (item.binding?.kind === "queryParam" && item.binding.path ? 1 : 0)} testId="layout-item-advanced">
          <Row label="入力書式 (正規表現 / @conv 参照)" htmlFor="sld-item-pattern"><TextInput id="sld-item-pattern" mono value={(item.pattern as string) ?? ""} disabled={!editable} placeholder="例: @conv.regex.postalCode" onLive={(v) => set("pattern", v as ScreenItem["pattern"], false)} onDone={onCommit} /></Row>
          {(!item.binding || item.binding.kind === "queryParam") && (
            <Row label="一覧の絞り込み (問い合わせの名前)" htmlFor="sld-item-query">
              <TextInput id="sld-item-query" mono value={item.binding?.kind === "queryParam" ? (item.binding.path ?? "") : ""} disabled={!editable}
                placeholder="例: cardId (一覧を読むアクションの入力の名前)"
                onLive={(v) => set("binding", (v.trim() ? { ...(item.binding ?? {}), kind: "queryParam", path: v.trim() } : undefined) as ScreenItem["binding"], false)} onDone={onCommit} />
              <p className="sld-hint">入れると、この欄の値を ?名前=値 で URL に持ち、画面を開いたときに読むアクションの同じ名前の入力に渡します (一覧の絞り込み)。</p>
            </Row>
          )}
          {queryHint && (
            // 検索条件の中の項目か、同じ画面に絞り込みが既にあるときだけ出す。経路・セッションの結びつきは対象外 (#1650。layoutQueryHint.ts)
            <div className="sld-row" data-testid="sld-item-query-hint">
              <p className="sld-hint">一覧の絞り込みに使うときは、下のボタンで Binding 設定を「問い合わせ」(queryParam。名前は項目の ID) に付け替えます (いまの Binding 設定: {queryHint})。付け替えると、いまの Binding 設定の path・formatHint などは消えます (元に戻すで戻せます)。</p>
              <button type="button" className="sld-btn" disabled={!editable} data-testid="sld-item-query-apply"
                onClick={() => set("binding", { kind: "queryParam", path: item.id } as ScreenItem["binding"])}>
                <i className="bi bi-funnel" /> 一覧の絞り込みにする
              </button>
            </div>
          )}
          </AdvancedFold>
          <Row label="入力例 (プレースホルダ)" htmlFor="sld-item-ph"><TextInput id="sld-item-ph" value={(item.placeholder as string) ?? ""} disabled={!editable} onLive={(v) => set("placeholder", v as ScreenItem["placeholder"], false)} onDone={onCommit} /></Row>
          <Row label="選択肢 (1 行 1 件、値:表示名)" htmlFor="sld-item-options">
            <textarea id="sld-item-options" className="sld-input sld-mono" rows={3} value={optDraft} disabled={!editable}
              onChange={(e) => setOptDraft(e.target.value)}
              onBlur={() => {
                const opts = optDraft.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => {
                  const k = l.indexOf(":");
                  return k > 0 ? { value: l.slice(0, k).trim(), label: l.slice(k + 1).trim() } : { value: l, label: l };
                });
                set("options", opts.length ? (opts as ScreenItem["options"]) : undefined);
              }} />
          </Row>
        </>
      )}
      {isTable && <ColumnsEditor item={item} editable={editable} onItemChange={onItemChange} />}
      {isTable && <RowNavEditor item={item} editable={editable} onItemChange={onItemChange} screens={screens} screenPath={screenPath} allItems={allItems} />}
      <Row label="補足説明 (入力欄の下に表示)" htmlFor="sld-item-help"><TextInput id="sld-item-help" value={(item.helperText as string) ?? ""} disabled={!editable} onLive={(v) => set("helperText", v as ScreenItem["helperText"], false)} onDone={onCommit} /></Row>
      <Row label="説明 (設計書用)" htmlFor="sld-item-desc"><TextInput id="sld-item-desc" multiline value={(item.description as string) ?? ""} disabled={!editable} onLive={(v) => set("description", v as ScreenItem["description"], false)} onDone={onCommit} /></Row>
    </div>
  );
}

function ColumnsEditor({ item, editable, onItemChange }: { item: ScreenItem; editable: boolean; onItemChange: LayoutInspectorProps["onItemChange"] }) {
  const cols = item.presentation?.columns ?? [];
  const id = item.id as string;
  const setCols = (next: ScreenItemPresentationColumn[]) =>
    onItemChange(id, (i) => ({ ...i, presentation: { ...(i.presentation ?? { kind: "table" }), kind: i.presentation?.kind ?? "table", columns: next } }), true);
  if (item.presentation?.viewDefinitionId && cols.length === 0) {
    return <p className="sld-hint">列はビュー定義「{item.presentation.viewDefinitionId}」で定義されています。</p>;
  }
  return (
    <div className="sld-row">
      <span className="sld-field-label">一覧の列 ({cols.length})</span>
      <table className="sld-cols-table">
        <thead><tr><th>見出し</th><th>値の参照</th><th aria-label="操作" /></tr></thead>
        <tbody>
          {cols.map((c, k) => (
            <tr key={c.id}>
              <td><input className="sld-input" value={c.label as string} disabled={!editable} aria-label={`列 ${k + 1} の見出し`}
                onChange={(e) => setCols(cols.map((x, j) => (j === k ? { ...x, label: e.target.value as typeof x.label } : x)))} /></td>
              <td><input className="sld-input sld-mono" value={c.path} disabled={!editable} aria-label={`列 ${k + 1} の値の参照`}
                onChange={(e) => setCols(cols.map((x, j) => (j === k ? { ...x, path: e.target.value } : x)))} /></td>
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

/** 一覧の行の選択と行のリンク (#1650。presentation.selection / rowLink) */
function RowNavEditor({ item, editable, onItemChange, screens, screenPath, allItems }: {
  item: ScreenItem; editable: boolean; onItemChange: LayoutInspectorProps["onItemChange"]; screens: Array<{ id: string; name: string; path?: string }>; screenPath?: string; allItems: ScreenItem[];
}) {
  const id = item.id as string;
  const pr = item.presentation;
  const setPr = (fn: (p: NonNullable<ScreenItem["presentation"]>) => NonNullable<ScreenItem["presentation"]>, commit = true) =>
    onItemChange(id, (i) => ({ ...i, presentation: fn({ ...(i.presentation ?? { kind: "table" }), kind: i.presentation?.kind ?? "table" }) }), commit);
  const rl = pr?.rowLink;
  const cols = pr?.columns ?? [];
  return (
    <>
      <div className="sld-checks">
        <label title={`1 行を選べるようにします。同じ画面のボタンのイベントでは @this.item.${item.id}.selectedRow.<道> で、この一覧で選んだ行の値を渡せます`}>
          <input type="checkbox" checked={pr?.selection === "single"} disabled={!editable} data-testid="layout-row-selection"
            onChange={(e) => setPr((p) => { const n = { ...p }; if (e.target.checked) n.selection = "single"; else delete n.selection; return n; })} /> 行を選べる (ボタンからは selectedRow)
        </label>
      </div>
      <Row label="行のリンク (行き先の画面)" htmlFor="sld-row-link">
        <select id="sld-row-link" className="sld-input" value={rl?.screenRef ?? ""} disabled={!editable} data-testid="layout-row-link"
          onChange={(e) => setPr((p) => {
            const n = { ...p };
            if (!e.target.value) { delete n.rowLink; return n; }
            // 行き先を替えたら、前の行き先の道の引数を落とす (#1650)
            const pathOf = (id: string | undefined) => screens.find((s) => s.id === id)?.path;
            const params = paramsForNewTarget(p.rowLink?.params, pathOf(p.rowLink?.screenRef), pathOf(e.target.value), true);
            const rl: NonNullable<typeof p.rowLink> = { screenRef: e.target.value, ...(params ? { params } : {}), ...(p.rowLink?.column ? { column: p.rowLink.column } : {}) };
            n.rowLink = rl;
            return n;
          })}>
          <option value="">（なし）</option>
          {screens.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </Row>
      {rl && (
        <>
          {cols.length > 0 && (
            <Row label="リンクにする列" htmlFor="sld-row-link-col">
              <select id="sld-row-link-col" className="sld-input" value={rl.column ?? ""} disabled={!editable} data-testid="layout-row-link-column"
                onChange={(e) => setPr((p) => { const r = { ...p.rowLink! }; if (e.target.value) r.column = e.target.value; else delete r.column; return { ...p, rowLink: r }; })}>
                <option value="">（行全体）</option>
                {cols.map((c) => <option key={c.id} value={c.id}>{(c.label as string) || c.id}</option>)}
              </select>
            </Row>
          )}
          <NavParamsEditor idPrefix="layout-row-link" forRow targetPath={screens.find((s) => s.id === rl.screenRef)?.path} screenPath={screenPath}
            params={rl.params} editable={editable} items={navItems(allItems)}
            onChange={(v, commit) => setPr((p) => { const r = { ...p.rowLink! }; if (v) r.params = v; else delete r.params; return { ...p, rowLink: r }; }, commit)} />
        </>
      )}
    </>
  );
}
