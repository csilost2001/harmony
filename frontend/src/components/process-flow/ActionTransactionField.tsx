import { KeyName } from "../common/KeyName";
import type { ActionDefinition } from "../../types/v3";

interface Props {
  action: ActionDefinition;
  onChange: (patch: Partial<ActionDefinition>) => void;
}

/**
 * アクションの取引の扱い (transaction)。「取引の中でだけ呼ばれる」を選ぶと `transaction: "mandatory"` になる (#1686)。
 * 共通処理 (commonProcess) として、取引 (transactionScope) の外から呼ぶと、設計の点検が error にする。
 * 生成では、取引が無いまま呼ばれたら例外にする (Spring の MANDATORY)。
 */
export function ActionTransactionField({ action, onChange }: Props) {
  const mandatory = action.transaction === "mandatory";
  return (
    <div className="form-check" style={{ margin: "8px 0" }} data-testid="action-transaction-field">
      <input
        id={`action-transaction-${String(action.id)}`}
        type="checkbox"
        className="form-check-input"
        checked={mandatory}
        onChange={(e) => onChange({ transaction: e.target.checked ? "mandatory" : undefined })}
      />
      <label className="form-check-label small" htmlFor={`action-transaction-${String(action.id)}`}>
        取引の中でだけ呼ばれる<KeyName>transaction: mandatory</KeyName>
        <span className="text-muted"> (取引の外から共通処理で呼ぶと、点検のエラーになります)</span>
      </label>
    </div>
  );
}
