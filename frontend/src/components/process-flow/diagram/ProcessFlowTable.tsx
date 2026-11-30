/**
 * 処理記述表 (日本の処理設計書の形式)。No / 処理 / 対象 / 条件・備考。
 * 入れ子は字下げ、トランザクション内は帯、異常終了は赤で示す。
 */
import { useMemo } from "react";
import type { ActionDefinition } from "../../../types/v3";
import { buildVarLabels, conditionText, noteWithWords } from "@harmony/shared";
import { buildOutline, type FlowContext } from "./flowStructure";

export interface ProcessFlowTableProps {
  action: ActionDefinition;
  ctx: FlowContext;
  selectedStepIds: ReadonlySet<string>;
  onSelectStep: (stepId: string) => void;
  onOpenStep: (stepId: string) => void;
}

export function ProcessFlowTable({ action, ctx, selectedStepIds, onSelectStep, onOpenStep }: ProcessFlowTableProps) {
  const rows = useMemo(() => buildOutline(action.steps ?? [], action, ctx), [action, ctx]);
  const labels = useMemo(() => buildVarLabels(action), [action]);
  return (
    <div className="pft-scroll" data-testid="process-flow-table">
      <table className="pft-table">
        <caption className="pft-caption">
          {action.name}（{action.httpRoute ? `${action.httpRoute.method} ${action.httpRoute.path}` : action.trigger}）
          <span>入力 {action.inputs?.length ?? 0} 件 / 出力 {action.outputs?.length ?? 0} 件</span>
        </caption>
        <thead>
          <tr>
            <th scope="col" className="pft-no">No</th>
            <th scope="col" className="pft-kind">区分</th>
            <th scope="col">処理内容</th>
            <th scope="col" className="pft-target">対象</th>
            <th scope="col" className="pft-note">条件・備考</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const sel = r.step && selectedStepIds.has(r.step.id);
            return (
              <tr
                key={r.no}
                className={`pft-row pft-${r.type}${r.inTx ? " is-tx" : ""}${r.isError ? " is-error" : ""}${sel ? " is-selected" : ""}`}
                onClick={r.step ? () => onSelectStep(r.step!.id) : undefined}
                onDoubleClick={r.step ? () => onOpenStep(r.step!.id) : undefined}
                data-testid={r.step ? `pft-row-${r.step.id}` : undefined}
              >
                <td className="pft-no">{r.no}</td>
                <td className="pft-kind">{r.kind}</td>
                <td><span style={{ paddingLeft: r.depth * 16 }} className="pft-text">{r.type === "branch-arm" ? `▸ ${r.text}` : r.text}</span></td>
                <td className="pft-target">{r.target}</td>
                <td className="pft-note">{r.type === "branch-arm" && r.condition !== undefined ? <ConditionNote cond={r.condition} words={conditionText(r.condition, labels)} raw={r.note} /> : <StepNote note={r.note} runIf={r.runIf} labels={labels} />}</td>
              </tr>
            );
          })}
          {rows.length === 0 && (
            <tr><td colSpan={5} className="pft-empty">工程がまだありません。上の表示の切り替えで「カード」にすると、工程を足せます。</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

/** 分岐の条件: 人が読む言葉と、(式のときは) もとの式 */
function ConditionNote({ cond, words, raw }: { cond: unknown; words: string; raw: string }) {
  if (!words) return <>{raw}</>;
  const isExpr = (cond as { kind?: string } | undefined)?.kind === "expression";
  return (
    <>
      <span>{words}</span>
      {isExpr && words !== raw && <code className="pft-raw">{raw}</code>}
    </>
  );
}

/** 工程の「条件・備考」: 実行条件の式は、言葉 + もとの式 */
function StepNote({ note, runIf, labels }: { note: string; runIf?: string; labels: Parameters<typeof noteWithWords>[2] }) {
  const n = noteWithWords(note, runIf, labels);
  return <>{n.text}{n.raw && <code className="pft-raw">{n.raw}</code>}</>;
}
