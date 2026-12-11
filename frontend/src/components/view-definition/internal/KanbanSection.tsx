/**
 * KanbanSection — カンバン (kind = kanban) の列と、カードを引いて動かす設定 (#1636)
 *
 * - 列の元にする状態遷移 (汎用定義 state-machine)・列 (状態をまとめた見出し)・鍵の列・版の列・状態を変える共通の口 (moveAction)
 * - カード全体のリンク (cardLink)・読むだけのカード (readOnlyWhen)・携帯の幅の並べ方 (narrowLayout。stack / scroll / tabs) (#1684・#1691)
 * - 設定から決まる「引いて動かせる動き」と、その呼び先・指摘 (shared の buildKanbanPlan。check_design と同じ判定) を下に出す
 * 仕様: docs/spec/view-definition.md「カンバン」
 */
import { useEffect, useMemo, useState } from "react";
import { buildKanbanPlan, paramsForNewTarget, screenPathParamSpecs, type DesignDocInput } from "@harmony/shared";
import type { KanbanLane, KanbanNarrowLayout, KanbanSettings, ViewDefinition } from "../../../types/v3/view-definition";
import type { Identifier } from "../../../types/v3/common";
import type { GenericDefinition } from "../../../types/v3/generic-definition";
import type { ProcessFlow } from "../../../types/v3/process-flow";
import { listGenericDefinitions, loadGenericDefinition } from "../../../store/genericDefinitionStore";
import { loadAllProcessFlows } from "../../../store/processFlowStore";
import { loadProject } from "../../../store/flowStore";
import { loadAllTables } from "../../../store/tableStore";
import { reportFailure } from "../../../utils/failureToast";
import { formatReadOnlyValues, parseReadOnlyValues, sameReadOnlyValues } from "./kanbanReadOnlyValues";

interface Props {
  viewDefinition: ViewDefinition;
  columnNames: string[];
  isReadonly: boolean;
  updateWithDraft: (fn: (s: ViewDefinition) => void) => void;
}

/** カードのリンク先の候補にする画面 (id・名前・path・用途) */
interface ScreenRef { id: string; name: string; path: string; purpose?: string }

/** 状態遷移の一覧と、選んだ状態遷移の中身・処理フロー・テーブル (呼び先の入力を分けるのに使う)・画面 (カードのリンク先) */
function useKanbanReferences(stateMachine: string | undefined) {
  const [machines, setMachines] = useState<string[]>([]);
  const [loaded, setLoaded] = useState<{ name: string; def: GenericDefinition | null } | null>(null);
  const [flows, setFlows] = useState<ProcessFlow[]>([]);
  const [tables, setTables] = useState<DesignDocInput["tables"]>([]);
  const [screens, setScreens] = useState<ScreenRef[]>([]);
  useEffect(() => {
    let cancelled = false;
    Promise.all([listGenericDefinitions("state-machine"), loadAllProcessFlows(), loadAllTables(), loadProject()])
      .then(([ms, fs, ts, project]) => {
        if (cancelled) return;
        setMachines(ms.map((m) => m.name));
        setFlows([...fs.values()]);
        setTables(ts as unknown as DesignDocInput["tables"]);
        setScreens(project.screens.map((x) => ({ id: x.id, name: x.name, path: x.path, ...(x.purpose ? { purpose: x.purpose } : {}) })));
      })
      .catch((e) => reportFailure(e, "ビュー定義のカンバンの読み込み"));
    return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    let cancelled = false;
    if (!stateMachine) return;
    loadGenericDefinition("state-machine", stateMachine)
      .then((m) => { if (!cancelled) setLoaded({ name: stateMachine, def: m }); })
      .catch((e) => reportFailure(e, "ビュー定義のカンバンの状態遷移の読み込み"));
    return () => { cancelled = true; };
  }, [stateMachine]);
  const machine = stateMachine && loaded?.name === stateMachine ? loaded.def : null;
  return { machines, machine, flows, tables, screens };
}

/** 読むだけにする値の入力。打っている途中の文字 (末尾のカンマなど) を保つため、文字は自分で持ち、読めた値を設計へ入れる */
function ReadOnlyValuesInput({ values, disabled, onChange }: { values: ReadonlyArray<string | number | boolean> | undefined; disabled: boolean; onChange: (v: Array<string | number | boolean>) => void }) {
  const [text, setText] = useState(() => formatReadOnlyValues(values));
  // 設計の値が外から変わったとき (元に戻す・やり直し・リセット) は、文字も合わせ直す。打っている途中の文字は、読んだ値が同じなら保つ
  const [seen, setSeen] = useState(values);
  if (seen !== values) {
    setSeen(values);
    if (!sameReadOnlyValues(parseReadOnlyValues(text), values ?? [])) setText(formatReadOnlyValues(values));
  }
  return (
    <input aria-label="読むだけにする値" value={text} disabled={disabled} placeholder="空なら、値が真のとき。例: Done, 7, true"
      onChange={(e) => { setText(e.target.value); onChange(parseReadOnlyValues(e.target.value)); }} />
  );
}

/** 問い合わせの引数 1 行 (名前と列)。名前は、打っている途中の文字を保つ (空・重なりは設計へ入れない) */
function QueryParamRow({ index, name, column, columnNames, names, disabled, onRename, onColumn, onRemove }: {
  index: number; name: string; column: string; columnNames: string[]; names: string[]; disabled: boolean;
  onRename: (to: string) => void; onColumn: (c: string) => void; onRemove: () => void;
}) {
  const [text, setText] = useState(name);
  // 名前が外から変わったとき (別の行を消した・付け替えた) は、打っている文字を合わせ直す
  const [seen, setSeen] = useState(name);
  if (seen !== name) { setSeen(name); setText(name); }
  // 設計へ入れられない名前は、入力欄の直下に理由を出す
  const problem = text === name ? null
    : !text ? "名前を入れてください"
      : !/^[A-Za-z_][A-Za-z0-9_]*$/.test(text) ? "名前は英字か _ で始め、英数字と _ だけにしてください"
        : names.includes(text) ? "同じ名前の引数があります (道の引数と同じ名前も使えません)" : null;
  return (
    <li className="vd-kanban-query-param">
      <input aria-label={`問い合わせの引数 ${index + 1} の名前`} value={text} disabled={disabled} placeholder="例: from"
        onChange={(e) => {
          const v = e.target.value;
          setText(v);
          if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(v) && (v === name || !names.includes(v))) onRename(v);
        }} aria-invalid={problem ? true : undefined} />
      <span> ← </span>
      <select aria-label={`問い合わせの引数 ${index + 1} の列`} value={column} disabled={disabled} onChange={(e) => onColumn(e.target.value)}>
        {!columnNames.includes(column) && <option value={column}>{column} (無い列)</option>}
        {columnNames.map((c) => <option key={c} value={c}>{c}</option>)}
      </select>
      <button type="button" className="tbl-btn-icon danger" title="引数を消す" aria-label={`問い合わせの引数 ${index + 1} を消す`} disabled={disabled} onClick={onRemove}>
        <i className="bi bi-trash" />
      </button>
      {problem && <small className="vd-editor-issue vd-editor-issue--error vd-kanban-query-param-problem" role="alert">{problem}</small>}
    </li>
  );
}

export function KanbanSection({ viewDefinition, columnNames, isReadonly, updateWithDraft }: Props) {
  const k = viewDefinition.kanban;
  const { machines, machine, flows, tables, screens } = useKanbanReferences(k?.stateMachine);
  const states = useMemo(() => (machine?.states ?? []).map((s) => ({ name: s.name, label: s.label ?? s.name })), [machine]);

  const plan = useMemo(() => {
    if (!k?.stateMachine) return null;
    const input: DesignDocInput = {
      project: { name: "" },
      screens: screens.map((x) => ({ id: x.id, name: x.name, path: x.path })),
      tables,
      flows: flows as unknown as DesignDocInput["flows"],
      genericDefinitions: machine ? [{ ...(machine as unknown as Record<string, unknown>), kind: "state-machine", name: machine.name }] : [],
      viewDefinitions: [viewDefinition as unknown as NonNullable<DesignDocInput["viewDefinitions"]>[number]],
    };
    return buildKanbanPlan(input, input.viewDefinitions![0]);
  }, [k, machine, flows, tables, screens, viewDefinition]);

  const set = (fn: (kb: KanbanSettings) => void) => updateWithDraft((d) => {
    if (!d.kanban) return;
    fn(d.kanban);
  });
  const setLane = (li: number, fn: (l: KanbanLane) => void) => set((kb) => { if (kb.lanes?.[li]) fn(kb.lanes[li]); });
  const moveFlow = flows.find((f) => f.meta.id === k?.moveAction?.processFlowId);
  const laneLabel = (id: string) => plan?.lanes.find((l) => l.id === id)?.label ?? id;
  const link = k?.cardLink;
  const linkScreen = screens.find((x) => x.id === link?.screenId);
  const linkPathNames = screenPathParamSpecs(linkScreen?.path).map((x) => x.name);
  const linkQueryParams = Object.entries(link?.params ?? {}).filter(([n]) => !linkPathNames.includes(n));
  /** params を書き換える (空になれば params ごと消す) */
  const setParams = (fn: (p: Record<string, Identifier>) => Record<string, Identifier>) => set((kb) => {
    if (!kb.cardLink) return;
    const next = fn({ ...(kb.cardLink.params ?? {}) });
    if (Object.keys(next).length) kb.cardLink.params = next; else delete kb.cardLink.params;
  });
  const stateLabel = (n: string) => states.find((s) => s.name === n)?.label ?? n;

  return (
    <section className="seq-editor-section" data-testid="vd-kanban-section">
      <h3 className="seq-editor-section-title">カンバン (列と、引いて動かす)</h3>
      <div className="seq-editor-grid">
        <label className="tbl-field">
          <span>列の元にする状態遷移</span>
          <select
            aria-label="列の元にする状態遷移"
            value={k?.stateMachine ?? ""}
            onChange={(e) => updateWithDraft((d) => {
              const v = e.target.value;
              if (!v) { delete d.kanban; return; }
              d.kanban = { ...(d.kanban ?? {}), stateMachine: v };
            })}
            disabled={isReadonly}
          >
            <option value="">— なし (groupBy の値ごとの列で、動かさない) —</option>
            {[...new Set([...machines, ...(k?.stateMachine ? [k.stateMachine] : [])])].map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </label>
        {k && (
          <>
            <label className="tbl-field">
              <span>鍵の列 (カードの行を指す)</span>
              <select aria-label="鍵の列" value={k.keyColumn ?? ""} disabled={isReadonly}
                onChange={(e) => set((kb) => { kb.keyColumn = (e.target.value || undefined) as Identifier | undefined; })}>
                <option value="">— 選ぶ —</option>
                {columnNames.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
            <label className="tbl-field">
              <span>版の列 (合わなければ 409)</span>
              <select aria-label="版の列" value={k.versionColumn ?? ""} disabled={isReadonly}
                onChange={(e) => set((kb) => { kb.versionColumn = (e.target.value || undefined) as Identifier | undefined; })}>
                <option value="">— なし —</option>
                {columnNames.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
            <label className="tbl-field">
              <span>状態を変える共通の口 (処理フロー)</span>
              <select aria-label="状態を変える共通の口" value={k.moveAction?.processFlowId ?? ""} disabled={isReadonly}
                onChange={(e) => set((kb) => { kb.moveAction = e.target.value ? { processFlowId: e.target.value } : undefined; if (!kb.moveAction) delete kb.moveAction; })}>
                <option value="">— なし (遷移ごとの処理フローだけ) —</option>
                {flows.map((f) => <option key={f.meta.id} value={f.meta.id}>{f.meta.name ?? f.meta.id}</option>)}
              </select>
            </label>
            {moveFlow && moveFlow.actions.length > 1 && (
              <label className="tbl-field">
                <span>アクション</span>
                <select aria-label="共通の口のアクション" value={k.moveAction?.actionId ?? ""} disabled={isReadonly}
                  onChange={(e) => set((kb) => { if (kb.moveAction) kb.moveAction.actionId = e.target.value || undefined; })}>
                  <option value="">— 選ぶ —</option>
                  {moveFlow.actions.map((a) => <option key={a.id} value={a.id}>{a.name ?? a.id}</option>)}
                </select>
              </label>
            )}
          </>
        )}
      </div>

      {k && (
        <>
          <h4 className="vd-kanban-subtitle">カード (リンク・読むだけ・携帯の幅)</h4>
          <div className="seq-editor-grid">
            <label className="tbl-field">
              <span>カード全体のリンク先の画面</span>
              <select aria-label="カードのリンク先の画面" value={link?.screenId ?? ""} disabled={isReadonly}
                onChange={(e) => set((kb) => {
                  const id = e.target.value;
                  if (!id) { delete kb.cardLink; return; }
                  const next = screens.find((x) => x.id === id);
                  const params = paramsForNewTarget(kb.cardLink?.params, linkScreen?.path, next?.path, true);
                  kb.cardLink = { screenId: id, ...(params ? { params: params as Record<string, Identifier> } : {}) };
                })}>
                <option value="">— なし (カードはリンクにしない) —</option>
                {screens.filter((x) => x.purpose !== "gadget" || x.id === link?.screenId).map((x) => <option key={x.id} value={x.id}>{x.name} ({x.path})</option>)}
                {link?.screenId && !screens.some((x) => x.id === link.screenId) && <option value={link.screenId}>{link.screenId} (無い画面)</option>}
              </select>
            </label>
            {link && screenPathParamSpecs(linkScreen?.path).map((sp) => (
              <label key={sp.name} className="tbl-field">
                <span>道の引数 :{sp.name}{sp.optional ? " (省ける)" : ""} の列</span>
                <select aria-label={`道の引数 :${sp.name} の列`} value={link.params?.[sp.name] ?? ""} disabled={isReadonly}
                  onChange={(e) => setParams((p) => { if (e.target.value) p[sp.name] = e.target.value as Identifier; else delete p[sp.name]; return p; })}>
                  <option value="">{columnNames.includes(sp.name) ? `— 同じ名前の列 (${sp.name}) —` : sp.optional ? "— 渡さない —" : "— 選ぶ —"}</option>
                  {link.params?.[sp.name] && !columnNames.includes(link.params[sp.name] as string) && <option value={link.params[sp.name]}>{link.params[sp.name]} (無い列)</option>}
                  {columnNames.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </label>
            ))}
            <label className="tbl-field">
              <span>読むだけにする列 (動かせないカード)</span>
              <select aria-label="読むだけにする列" value={k.readOnlyWhen?.column ?? ""} disabled={isReadonly}
                onChange={(e) => set((kb) => {
                  if (!e.target.value) { delete kb.readOnlyWhen; return; }
                  kb.readOnlyWhen = { ...(kb.readOnlyWhen ?? {}), column: e.target.value as Identifier };
                })}>
                <option value="">— なし (すべて動かせる) —</option>
                {k.readOnlyWhen?.column && !columnNames.includes(k.readOnlyWhen.column) && <option value={k.readOnlyWhen.column}>{k.readOnlyWhen.column} (無い列)</option>}
                {columnNames.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
            {k.readOnlyWhen && (
              <div className="tbl-field">
                <span>読むだけにする値 (カンマ区切り。true / false・数・"…" で囲む文字)</span>
                <ReadOnlyValuesInput values={k.readOnlyWhen.values} disabled={isReadonly}
                  onChange={(vs) => set((kb) => { if (!kb.readOnlyWhen) return; if (vs.length) kb.readOnlyWhen.values = vs; else delete kb.readOnlyWhen.values; })} />
                <small>
                  {k.readOnlyWhen.values?.length
                    ? "値が、並べたどれかと等しいとき、読むだけになります。"
                    : "値が真 (空の文字・0・false・未設定以外) のとき、読むだけになります。"}
                  {" "}読むだけのカードは、引けず・「移す先」が出ず・錠の印が付きます (リンクは付きます)。守りは呼び先の処理フローで行います。
                </small>
              </div>
            )}
            <label className="tbl-field">
              <span>携帯の幅での列の並べ方</span>
              <select aria-label="携帯の幅での列の並べ方" value={k.narrowLayout ?? "stack"} disabled={isReadonly}
                onChange={(e) => set((kb) => { const v = e.target.value; if (v === "scroll" || v === "tabs") kb.narrowLayout = v as KanbanNarrowLayout; else delete kb.narrowLayout; })}>
                <option value="stack">縦に積む (既定)</option>
                <option value="scroll">横に並べて、横に送る</option>
                <option value="tabs">列の名前のタブで、1 列ずつ切り替える</option>
              </select>
            </label>
          </div>
          {link && (
            <div className="vd-kanban-query-params">
              <h4 className="vd-kanban-subtitle">問い合わせの引数 (画面の道に無い引数。?名前=値 としてリンクに付く)</h4>
              {linkQueryParams.length > 0 && (
                <ul className="vd-kanban-moves" aria-label="問い合わせの引数">
                  {linkQueryParams.map(([name, col], i) => (
                    <QueryParamRow key={i} index={i} name={name} column={col} columnNames={columnNames} names={[...Object.keys(link.params ?? {}), ...linkPathNames]} disabled={isReadonly}
                      onRename={(to) => setParams((p) => Object.fromEntries(Object.entries(p).map(([n, c]) => [n === name ? to : n, c])) as Record<string, Identifier>)}
                      onColumn={(c) => setParams((p) => { p[name] = c as Identifier; return p; })}
                      onRemove={() => setParams((p) => { delete p[name]; return p; })} />
                  ))}
                </ul>
              )}
              <div className="vd-kanban-actions">
                <button type="button" className="tbl-btn tbl-btn-ghost" disabled={isReadonly || columnNames.length === 0}
                  onClick={() => setParams((p) => {
                    let n = 1;
                    while (`param${n}` in p) n++;
                    p[`param${n}`] = columnNames[0] as Identifier;
                    return p;
                  })}>
                  <i className="bi bi-plus-lg" /> 問い合わせの引数を足す
                </button>
              </div>
            </div>
          )}

          <h4 className="vd-kanban-subtitle">列 (1 列に複数の状態をまとめられます。無ければ状態 1 つにつき 1 列。列の中の順は、落としたときに先にする状態の順)</h4>
          {(k.lanes ?? []).length > 0 && (
            <table className="vd-editor-sub-table" aria-label="カンバンの列">
              <thead><tr><th>見出し</th><th>id</th><th>まとめる状態</th><th>操作</th></tr></thead>
              <tbody>
                {(k.lanes ?? []).map((lane, li) => (
                  <tr key={li}>
                    <td><input aria-label={`列 ${li + 1} の見出し`} value={lane.label} disabled={isReadonly} placeholder="例: 人の手が要る"
                      onChange={(e) => setLane(li, (l) => { l.label = e.target.value; })} /></td>
                    <td><input aria-label={`列 ${li + 1} の id`} value={lane.id} disabled={isReadonly} placeholder="例: needsHuman"
                      onChange={(e) => setLane(li, (l) => { l.id = e.target.value as Identifier; })} /></td>
                    <td>
                      <div className="vd-kanban-states">
                        {states.map((s) => (
                          <label key={s.name} className="vd-kanban-state">
                            <input type="checkbox" aria-label={`列 ${li + 1} に ${s.label}`} checked={lane.states.includes(s.name)} disabled={isReadonly}
                              onChange={(e) => setLane(li, (l) => {
                                const on = e.target.checked;
                                // 書いた順を保つ (チェックした状態は後ろへ足す。列の中の順は、落としたときの先の選び方に効く)
                                l.states = on ? [...l.states.filter((n) => n !== s.name), s.name] : l.states.filter((n) => n !== s.name);
                              })} />
                            {s.label}
                          </label>
                        ))}
                        {lane.states.filter((n) => !states.some((s) => s.name === n)).map((n) => <span key={n} className="vd-kanban-state vd-editor-issue--error">{n} (無い状態)</span>)}
                      </div>
                      {lane.states.length > 1 && (
                        <div className="vd-kanban-order" aria-label={`列 ${li + 1} の状態の順`}>
                          <span className="vd-kanban-order-label">順:</span>
                          {lane.states.map((n, si) => (
                            <span key={n} className="vd-kanban-order-item">
                              {si > 0 && (
                                <button type="button" className="tbl-btn-icon" disabled={isReadonly} aria-label={`列 ${li + 1} の ${stateLabel(n)} を前へ`} title="前へ"
                                  onClick={() => setLane(li, (l) => { const i = l.states.indexOf(n); if (i > 0) l.states.splice(i - 1, 2, l.states[i], l.states[i - 1]); })}>
                                  <i className="bi bi-chevron-left" />
                                </button>
                              )}
                              {stateLabel(n)}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="vd-kanban-lane-ops">
                      <button type="button" className="tbl-btn-icon" title="上へ" aria-label={`列 ${li + 1} を上へ`} disabled={isReadonly || li === 0}
                        onClick={() => set((kb) => { const ls = kb.lanes ?? []; [ls[li - 1], ls[li]] = [ls[li], ls[li - 1]]; })}>
                        <i className="bi bi-arrow-up" />
                      </button>
                      <button type="button" className="tbl-btn-icon" title="下へ" aria-label={`列 ${li + 1} を下へ`} disabled={isReadonly || li === (k.lanes ?? []).length - 1}
                        onClick={() => set((kb) => { const ls = kb.lanes ?? []; [ls[li], ls[li + 1]] = [ls[li + 1], ls[li]]; })}>
                        <i className="bi bi-arrow-down" />
                      </button>
                      <button type="button" className="tbl-btn-icon danger" title="列を消す" aria-label={`列 ${li + 1} を消す`} disabled={isReadonly}
                        onClick={() => set((kb) => { kb.lanes = (kb.lanes ?? []).filter((_, i) => i !== li); if (!kb.lanes.length) delete kb.lanes; })}>
                        <i className="bi bi-trash" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div className="vd-kanban-actions">
            <button type="button" className="tbl-btn tbl-btn-ghost" disabled={isReadonly}
              onClick={() => set((kb) => { const n = (kb.lanes ?? []).length + 1; kb.lanes = [...(kb.lanes ?? []), { id: `lane${n}` as Identifier, label: `列 ${n}`, states: [] }]; })}>
              <i className="bi bi-plus-lg" /> 列を足す
            </button>
            {!(k.lanes ?? []).length && states.length > 0 && (
              <button type="button" className="tbl-btn tbl-btn-ghost" disabled={isReadonly}
                onClick={() => set((kb) => { kb.lanes = states.map((s) => ({ id: s.name as Identifier, label: s.label, states: [s.name] })); })}>
                <i className="bi bi-layout-three-columns" /> 状態ごとの列から始める
              </button>
            )}
          </div>

          {plan && (
            <div className="vd-kanban-plan" data-testid="vd-kanban-plan">
              {plan.cardLink && (
                <p className="vd-kanban-cardlink" data-testid="vd-kanban-cardlink">
                  カードのリンク: <code className="vd-kanban-call">{plan.cardLink.path}</code>
                  {plan.cardLink.args.length > 0 && <> ({plan.cardLink.args.map((a) => `${a.name} ← ${a.column}`).join("、")})</>}
                </p>
              )}
              <h4 className="vd-kanban-subtitle">引いて動かせる動き ({plan.moves.length} 件。人が起こせる遷移 (manual) だけ)</h4>
              {plan.moves.length > 0 && (
                <ul className="vd-kanban-moves">
                  {plan.moves.map((m) => (
                    <li key={`${m.from}>${m.lane}`}>
                      {stateLabel(m.from)} → 列「{laneLabel(m.lane)}」({stateLabel(m.to)}): {m.trigger}
                      {m.call ? <code className="vd-kanban-call">{m.call.method} {m.call.path}</code> : <span className="vd-editor-issue--error"> 呼び先が決まりません</span>}
                    </li>
                  ))}
                </ul>
              )}
              {plan.problems.length > 0 && (
                <div className="vd-editor-issue-hints">
                  {plan.problems.map((p, i) => (
                    <small key={i} className={`vd-editor-issue vd-editor-issue--${p.severity}`}>
                      <i className={`bi ${p.severity === "error" ? "bi-x-circle-fill" : p.severity === "warning" ? "bi-exclamation-triangle-fill" : "bi-info-circle"}`} />{" "}{p.message}
                    </small>
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
