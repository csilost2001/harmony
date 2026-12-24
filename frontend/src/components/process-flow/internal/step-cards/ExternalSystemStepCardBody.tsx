// Phase-2 (#1145): StepCard.tsx の `step.kind === "externalSystem"` body を抽出。
// #1016 follow-up (2026-05-20): generic StepCardBodyBaseProps<ExternalSystemStep> で type narrow、
// 副次 silent bug fix: `protocol` field 入力欄を削除 (v3 schema 上 ExternalSystemStep.protocol 不在、
// unevaluatedProperties: false で reject される silent field だった)。
// #1260 Phase 2 sub-section B: auth 編集セクション追加 (auth.tokenRef を secretRef 補完 bind)。

import { EXTERNAL_AUTH_KIND_LABELS } from "../stepCardConstants";
import { KeyName } from "../../../common/KeyName";
import type { ExternalAuth, ExternalAuthKind, ExternalSystemStep, Identifier } from "../../../../types/v3";
import type { WorkspaceRefs } from "../../../../utils/reference-completer/types";
import { secretRefResolver } from "../../../../utils/reference-completer/workspaceResolver";
import { ReferenceCompletionInput } from "../../../common/ReferenceCompletionInput";
import { ExternalOutcomesPanel } from "../../ExternalOutcomesPanel";
import { ResponseRedactionPanel } from "../../ResponseRedactionPanel";
import { trimToUndefined } from "../stepCardConstants";
import type { StepCardBodyBaseProps, StepCardBodyCatalogProps } from "./types";

export interface ExternalSystemStepCardBodyProps extends StepCardBodyBaseProps<ExternalSystemStep>, StepCardBodyCatalogProps {
  workspace?: WorkspaceRefs;
}

export function ExternalSystemStepCardBody({
  step,
  onChange,
  onCommit,
  readOnly,
  workspace,
  group,
}: ExternalSystemStepCardBodyProps) {
  const updateAuth = (patch: Partial<ExternalAuth>) => {
    const base: ExternalAuth = step.auth ?? { kind: "none" };
    const next: ExternalAuth = { ...base, ...patch };
    // kind="none" の場合は stale tokenRef / headerName を strip して JSON ノイズを抑える
    if (next.kind === "none") {
      onChange({ auth: { kind: "none" } });
      return;
    }
    // kind 変更時は前の kind に紐づく stale フィールドをクリアして semantic consistency を保つ
    if (patch.kind !== undefined && patch.kind !== base.kind) {
      onChange({ auth: { kind: next.kind } });
      return;
    }
    onChange({ auth: next });
  };
  return (
    <>
      <div className="form-group">
        <label className="form-label">接続先</label>
        <input
          className="form-control form-control-sm"
          value={step.systemRef ?? ""}
          onChange={(e) => onChange({ systemRef: e.target.value as Identifier })}
          onBlur={onCommit}
          placeholder="システム名 (context.catalogs.externalSystems のキー)"
        />
      </div>
      {/* #1016 follow-up (2026-05-20): プロトコル入力欄を削除。
         v3 ExternalSystemStep.protocol は schema に存在せず unevaluatedProperties: false で
         silent reject されていた (実用には httpCall.method or operationRef で表現)。 */}
      <div className="row g-2 mb-2">
        <div className="col-6" data-field-path="operationRef">
          <label className="form-label">呼ぶ操作 (OpenAPI の道)<KeyName>operationRef</KeyName></label>
          <input
            className="form-control form-control-sm"
            data-field-path="operationRef"
            value={step.operationRef ?? ""}
            onChange={(e) => onChange({ operationRef: trimToUndefined(e.target.value) })}
            onBlur={onCommit}
            placeholder="例: /v1/payment_intents POST"
            style={{ fontFamily: "monospace" }}
          />
        </div>
        <div className="col-6" data-field-path="operationId">
          <label className="form-label">操作の ID<KeyName>operationId</KeyName></label>
          <input
            className="form-control form-control-sm"
            data-field-path="operationId"
            value={step.operationId ?? ""}
            onChange={(e) => onChange({ operationId: trimToUndefined(e.target.value) })}
            onBlur={onCommit}
            placeholder="例: PostPaymentIntents"
            style={{ fontFamily: "monospace" }}
          />
        </div>
      </div>
      <div className="row g-2 mb-2">
        <div className="col-6" data-field-path="requestBodyRef">
          <label className="form-label">送る本文の型<KeyName>requestBodyRef</KeyName></label>
          <input
            className="form-control form-control-sm"
            data-field-path="requestBodyRef"
            value={step.requestBodyRef ?? ""}
            onChange={(e) => onChange({ requestBodyRef: trimToUndefined(e.target.value) })}
            onBlur={onCommit}
            placeholder="例: #/components/schemas/PaymentIntentCreateParams"
            style={{ fontFamily: "monospace" }}
          />
        </div>
        <div className="col-6" data-field-path="responseRef">
          <label className="form-label">受け取る応答の型<KeyName>responseRef</KeyName></label>
          <input
            className="form-control form-control-sm"
            data-field-path="responseRef"
            value={step.responseRef ?? ""}
            onChange={(e) => onChange({ responseRef: trimToUndefined(e.target.value) })}
            onBlur={onCommit}
            placeholder="例: #/components/responses/200/content/application~1json/schema"
            style={{ fontFamily: "monospace" }}
          />
        </div>
      </div>
      <div className="row g-2 mb-2 align-items-center" style={{ fontSize: "0.85rem" }}>
        <div className="col-auto">
          <label className="form-label small mb-0">タイムアウト</label>
        </div>
        <div className="col-auto">
          <input
            type="number"
            className="form-control form-control-sm"
            value={step.timeoutMs ?? ""}
            onChange={(e) => onChange({ timeoutMs: e.target.value ? Number(e.target.value) : undefined })}
            onBlur={onCommit}
            placeholder="ms"
            style={{ width: 90 }}
          />
        </div>
        <div className="col-auto text-muted">ms</div>
        <div className="col-auto">
          <label className="form-check-label small">
            <input
              type="checkbox"
              className="form-check-input me-1"
              checked={!!step.fireAndForget}
              onChange={(e) => onChange({ fireAndForget: e.target.checked || undefined })}
            />
            fire-and-forget (同期レスポンス待たない)
          </label>
        </div>
      </div>
      <div className="row g-2 mb-2 align-items-center" style={{ fontSize: "0.8rem" }}>
        <div className="col-auto">
          <label className="form-label small mb-0">リトライ</label>
        </div>
        <div className="col-auto">
          <input
            type="number"
            className="form-control form-control-sm"
            value={step.errorHandling?.retryPolicy?.maxAttempts ?? ""}
            onChange={(e) => {
              const n = e.target.value ? Number(e.target.value) : 0;
              if (n <= 0) {
                onChange({ errorHandling: step.errorHandling ? { ...step.errorHandling, retryPolicy: undefined } : undefined });
              } else {
                onChange({
                  errorHandling: {
                    ...step.errorHandling,
                    retryPolicy: {
                      maxAttempts: n,
                      backoff: step.errorHandling?.retryPolicy?.backoff,
                      initialDelayMs: step.errorHandling?.retryPolicy?.initialDelayMs,
                    },
                  },
                });
              }
            }}
            onBlur={onCommit}
            placeholder="例: maxAttempts"
            style={{ width: 90, fontSize: "0.8rem" }}
          />
        </div>
        {step.errorHandling?.retryPolicy && (
          <>
            <div className="col-auto">
              <select
                className="form-select form-select-sm"
                value={step.errorHandling?.retryPolicy.backoff ?? ""}
                onChange={(e) => onChange({
                  errorHandling: {
                    ...step.errorHandling,
                    retryPolicy: {
                      ...step.errorHandling!.retryPolicy!,
                      backoff: e.target.value as "fixed" | "exponential" || undefined,
                    },
                  },
                })}
                style={{ width: "auto", fontSize: "0.8rem" }}
              >
                <option value="">backoff: —</option>
                <option value="fixed">fixed</option>
                <option value="exponential">exponential</option>
              </select>
            </div>
            <div className="col-auto">
              <input
                type="number"
                className="form-control form-control-sm"
                value={step.errorHandling?.retryPolicy.initialDelayMs ?? ""}
                onChange={(e) => onChange({
                  errorHandling: {
                    ...step.errorHandling,
                    retryPolicy: {
                      ...step.errorHandling!.retryPolicy!,
                      initialDelayMs: e.target.value ? Number(e.target.value) : undefined,
                    },
                  },
                })}
                onBlur={onCommit}
                placeholder="例: initialDelayMs"
                style={{ width: 120, fontSize: "0.8rem" }}
              />
            </div>
          </>
        )}
      </div>
      {/* #1260 Phase 2: auth 編集セクション (secretRef 補完 bind) */}
      <label className="form-label small">認証<KeyName>auth</KeyName></label>
      <div className="row g-2 mb-2">
        <div className="col-3">
          <select
            className="form-select form-select-sm"
            data-field-path="auth.kind"
            value={step.auth?.kind ?? "none"}
            onChange={(e) => {
              updateAuth({ kind: e.target.value as ExternalAuthKind });
            }}
            onBlur={onCommit}
            disabled={readOnly}
          >
            {Object.entries(EXTERNAL_AUTH_KIND_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div className="col-5">
          <ReferenceCompletionInput
            value={step.auth?.tokenRef ?? ""}
            onValueChange={(v) => updateAuth({ tokenRef: v || undefined })}
            onCommit={onCommit}
            resolvers={[secretRefResolver]}
            ctx={{ fieldKind: "secretRef", workspace }}
            className="form-control form-control-sm"
            placeholder="例: stripeApiKey (@secret 参照)"
            style={{ fontFamily: "monospace", fontSize: "0.85rem" }}
            disabled={readOnly || !step.auth?.kind || step.auth.kind === "none"}
          />
        </div>
        <div className="col-4">
          <input
            type="text"
            className="form-control form-control-sm"
            value={step.auth?.headerName ?? ""}
            onChange={(e) => updateAuth({ headerName: e.target.value || undefined })}
            onBlur={onCommit}
            placeholder="例: X-API-Key"
            disabled={readOnly || !step.auth?.kind || step.auth.kind === "none"}
          />
        </div>
      </div>
      {/* #1653: 応答の後処理 (秘密らしい行を伏せる) */}
      <ResponseRedactionPanel
        value={step.responseRedaction}
        readOnly={readOnly}
        onChange={(next) => onChange({ responseRedaction: next })}
        onCommit={onCommit}
      />
      <ExternalOutcomesPanel
        step={step}
        group={group}
        onChange={(patch) => onChange(patch)}
        onCommit={onCommit}
      />
    </>
  );
}
