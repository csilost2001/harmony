// Phase-2 (#1145): StepCard.tsx の `step.kind === "compute"` body を抽出。

import { fromEditorTextAs, toEditorText } from "@harmony/shared";
import { useMultilineForm } from "../../../../hooks/useMultilineForm";
import type { ComputeStep } from "../../../../types/v3";
import { ConvCompletionInput } from "../../../common/ConvCompletionInput";
import { ReferenceCompletionTextarea } from "../../../common/ReferenceCompletionTextarea";
import { EXPRESSION_RESOLVERS, expressionCtx } from "../../../../utils/reference-completer/expressionPreset";
import type {
  StepCardBodyBaseProps,
  StepCardBodyCatalogProps,
} from "./types";

export interface ComputeStepCardBodyProps
  extends StepCardBodyBaseProps<ComputeStep>,
    Pick<StepCardBodyCatalogProps, "conventions" | "group"> {}

export function ComputeStepCardBody({
  step,
  onChange,
  onCommit,
  conventions,
  group,
}: ComputeStepCardBodyProps) {
  // 行の配列・改行を含む文字列は複数行の欄で見せ、空にしたあとも、書かれた形を保つ (#1686)
  const { form, area } = useMultilineForm(step.id, step.expression);
  return (
    <div className="row g-2 mb-2" data-field-path="expression">
      <div className="col-12">
        <label className="form-label">
          <i className="bi bi-calculator me-1" />
          代入式 (expression)
        </label>
        {area ? (
          // 改行を保てる複数行の欄で見せ・直す
          <ReferenceCompletionTextarea
            className="form-control form-control-sm"
            value={toEditorText(step.expression)}
            onValueChange={(v) => onChange({ expression: fromEditorTextAs(form, v) ?? "" })}
            onCommit={onCommit}
            resolvers={EXPRESSION_RESOLVERS}
            ctx={expressionCtx({ conventions: conventions ?? null, flow: group, stepId: step.id })}
            rows={4}
            expression
            style={{ fontFamily: "monospace" }}
          />
        ) : (
          <ConvCompletionInput
            className="form-control form-control-sm"
            value={toEditorText(step.expression)}
            onValueChange={(v) => onChange({ expression: fromEditorTextAs(form, v) ?? "" })}
            onCommit={onCommit}
            conventions={conventions ?? null}
            flow={group}
            stepId={step.id}
            placeholder="例: Math.floor(@subtotal * 0.10) / @subtotal + @taxAmount"
            style={{ fontFamily: "monospace" }}
          />
        )}
      </div>
    </div>
  );
}
