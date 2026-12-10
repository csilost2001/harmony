/**
 * KanbanSection — カンバン (kind = kanban) の列と、カードを引いて動かす設定 (#1636)
 *
 * - 列の元にする状態遷移 (汎用定義 state-machine)・列 (状態をまとめた見出し)・鍵の列・版の列・状態を変える共通の口 (moveAction)
 * - 設定から決まる「引いて動かせる動き」と、その呼び先・指摘 (shared の buildKanbanPlan。check_design と同じ判定) を下に出す
 * 仕様: docs/spec/view-definition.md「カンバン」
 */
import { useEffect, useMemo, useState } from "react";
import { buildKanbanPlan, type DesignDocInput } from "@harmony/shared";
import type { KanbanLane, KanbanSettings, ViewDefinition } from "../../../types/v3/view-definition";
import type { Identifier } from "../../../types/v3/common";
import type { GenericDefinition } from "../../../types/v3/generic-definition";
import type { ProcessFlow } from "../../../types/v3/process-flow";
import { listGenericDefinitions, loadGenericDefinition } from "../../../store/genericDefinitionStore";
import { loadAllProcessFlows } from "../../../store/processFlowStore";
import { loadAllTables } from "../../../store/tableStore";
import { reportFailure } from "../../../utils/failureToast";

interface Props {
  viewDefinition: ViewDefinition;
  columnNames: string[];
  isReadonly: boolean;
  updateWithDraft: (fn: (s: ViewDefinition) => void) => void;
}

/** 状態遷移の一覧と、選んだ状態遷移の中身・処理フロー・テーブル (呼び先の入力を分けるのに使う) */
function useKanbanReferences(stateMachine: string | undefined) {
  const [machines, setMachines] = useState<string[]>([]);
  const [loaded, setLoaded] = useState<{ name: string; def: GenericDefinition | null } | null>(null);
  const [flows, setFlows] = useState<ProcessFlow[]>([]);
  const [tables, setTables] = useState<DesignDocInput["tables"]>([]);
  useEffect(() => {
    let cancelled = false;
    Promise.all([listGenericDefinitions("state-machine"), loadAllProcessFlows(), loadAllTables()])
      .then(([ms, fs, ts]) => {
        if (cancelled) return;
        setMachines(ms.map((m) => m.name));
        setFlows([...fs.values()]);
        setTables(ts as unknown as DesignDocInput["tables"]);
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
  return { machines, machine, flows, tables };
}

export function KanbanSection({ viewDefinition, columnNames, isReadonly, updateWithDraft }: Props) {
  const k = viewDefinition.kanban;
  const { machines, machine, flows, tables } = useKanbanReferences(k?.stateMachine);
  const states = useMemo(() => (machine?.states ?? []).map((s) => ({ name: s.name, label: s.label ?? s.name })), [machine]);

  const plan = useMemo(() => {
    if (!k?.stateMachine) return null;
    const input: DesignDocInput = {
      project: { name: "" },
      screens: [],
      tables,
      flows: flows as unknown as DesignDocInput["flows"],
      genericDefinitions: machine ? [{ ...(machine as unknown as Record<string, unknown>), kind: "state-machine", name: machine.name }] : [],
      viewDefinitions: [viewDefinition as unknown as NonNullable<DesignDocInput["viewDefinitions"]>[number]],
    };
    return buildKanbanPlan(input, input.viewDefinitions![0]);
  }, [k, machine, flows, tables, viewDefinition]);

  const set = (fn: (kb: KanbanSettings) => void) => updateWithDraft((d) => {
    if (!d.kanban) return;
    fn(d.kanban);
  });
  const setLane = (li: number, fn: (l: KanbanLane) => void) => set((kb) => { if (kb.lanes?.[li]) fn(kb.lanes[li]); });
  const moveFlow = flows.find((f) => f.meta.id === k?.moveAction?.processFlowId);
  const laneLabel = (id: string) => plan?.lanes.find((l) => l.id === id)?.label ?? id;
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
