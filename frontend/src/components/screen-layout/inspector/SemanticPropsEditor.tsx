/**
 * 部品の意味の欄 (#1859): 空のとき (文と次の操作)・読み込み中・長い文・大事さ。
 * 色や大きさは書かない (プロジェクトの見た目の決めごと = 汎用定義 design-tokens が決める)。
 * その部品の種類で使える欄だけを出す (SEMANTIC_PROP_TYPES)。紙面の「表示」の「状態」(データなし・読み込み中) と
 * 「サンプル」(長い値) で、書いた結果を確かめられる。
 */
import { SEMANTIC_PROP_TYPES, type LayoutNode, type LayoutNodeProps } from "@harmony/shared";
import { NumberInput, Row, TextInput } from "./inspectorFields";

export interface SemanticPropsEditorProps {
  node: LayoutNode;
  editable: boolean;
  setProp: <K extends keyof LayoutNodeProps>(k: K, v: LayoutNodeProps[K] | undefined, commit?: boolean) => void;
  onCommit: () => void;
  screens: ReadonlyArray<{ id: string; name: string }>;
}

/** この部品で、意味の欄を 1 つでも使えるか */
function hasSemanticProps(type: LayoutNode["type"]): boolean {
  return Object.values(SEMANTIC_PROP_TYPES).some((s) => s.has(type));
}

export function SemanticPropsEditor({ node, editable, setProp, onCommit, screens }: SemanticPropsEditorProps) {
  const p = node.props ?? {};
  const can = (k: keyof typeof SEMANTIC_PROP_TYPES) => SEMANTIC_PROP_TYPES[k].has(node.type);
  if (!hasSemanticProps(node.type)) return null;
  const act = p.emptyAction;
  const setAction = (patch: Partial<NonNullable<LayoutNodeProps["emptyAction"]>>, commit = true) => {
    const next = { ...(act ?? { label: "" }), ...patch };
    if (!next.screenRef) delete next.screenRef;
    // 文言も行き先も無ければ欄ごと消す (文言だけが必須)
    setProp("emptyAction", next.label || next.screenRef ? next : undefined, commit);
  };
  return (
    <div data-testid="layout-semantic-props">
      <h2 className="sld-group-title">状態と大事さ</h2>
      <p className="sld-hint">意味だけを書きます。色や大きさは、プロジェクトの「見た目の決めごと」(汎用定義) が決めます。上の「表示」の状態・サンプルで確かめられます。</p>
      {can("emptyText") && (
        <>
          <Row label="空のときの文" htmlFor="sld-empty-text" field="emptyText">
            <TextInput id="sld-empty-text" value={p.emptyText ?? ""} disabled={!editable} placeholder="例: まだ取引がありません" onLive={(v) => setProp("emptyText", v || undefined, false)} onDone={onCommit} />
          </Row>
          <Row label="空のときの次の操作" htmlFor="sld-empty-action" field="emptyAction">
            <TextInput id="sld-empty-action" value={act?.label ?? ""} disabled={!editable} placeholder="例: 取引を入力する (ボタンの文言)" onLive={(v) => setAction({ label: v }, false)} onDone={onCommit} />
            <select className="sld-input" aria-label="空のときの次の操作の行き先" data-testid="layout-empty-action-screen" value={act?.screenRef ?? ""} disabled={!editable || !act?.label}
              onChange={(e) => setAction({ screenRef: e.target.value || undefined })}>
              <option value="">（行き先なし）</option>
              {screens.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              {act?.screenRef && !screens.some((s) => s.id === act.screenRef) && <option value={act.screenRef}>{act.screenRef} (見つかりません)</option>}
            </select>
          </Row>
        </>
      )}
      {can("loading") && (
        <Row label="読み込み中" htmlFor="sld-loading" field="loading">
          <select id="sld-loading" className="sld-input" value={p.loading ?? ""} disabled={!editable} onChange={(e) => setProp("loading", (e.target.value || undefined) as LayoutNodeProps["loading"])}>
            <option value="">（書かない = 骨組み）</option>
            <option value="skeleton">骨組み (形だけ)</option>
            <option value="spinner">回る印</option>
          </select>
          <TextInput id="sld-loading-text" ariaLabel="読み込み中に添える文" value={p.loadingText ?? ""} disabled={!editable} placeholder="例: 読み込んでいます (添える文)" onLive={(v) => setProp("loadingText", v || undefined, false)} onDone={onCommit} />
        </Row>
      )}
      {can("longText") && (
        <Row label="長い文" htmlFor="sld-long-text" field="longText">
          <select id="sld-long-text" className="sld-input" value={p.longText ?? (p.maxLines ? "clamp" : "")} disabled={!editable}
            onChange={(e) => {
              const v = (e.target.value || undefined) as LayoutNodeProps["longText"];
              setProp("longText", v);
              if (v !== "clamp") setProp("maxLines", undefined);
            }}>
            <option value="">（書かない）</option>
            <option value="wrap">折り返して全部出す</option>
            <option value="clamp">行数で切る (続きは …)</option>
          </select>
          {(p.longText === "clamp" || (p.longText === undefined && p.maxLines !== undefined)) && (
            <label className="sld-inline-label">切る行数 (既定: 2)
              <NumberInput id="sld-max-lines" testId="layout-max-lines" value={p.maxLines} min={1} max={20} disabled={!editable}
                onChange={(v) => setProp("maxLines", v === undefined || Number.isNaN(v) ? undefined : Math.min(20, Math.max(1, Math.round(v))))} />
            </label>
          )}
        </Row>
      )}
      {can("importance") && (
        <Row label="大事さ" htmlFor="sld-importance" field="importance">
          <select id="sld-importance" className="sld-input" value={p.importance ?? ""} disabled={!editable} onChange={(e) => setProp("importance", (e.target.value || undefined) as LayoutNodeProps["importance"])}>
            <option value="">（書かない = ふつう）</option>
            <option value="high">目立たせる</option>
            <option value="normal">ふつう</option>
            <option value="low">控えめ</option>
          </select>
        </Row>
      )}
    </div>
  );
}
