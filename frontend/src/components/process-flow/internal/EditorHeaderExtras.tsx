// Phase-3 (#1145): ProcessFlowEditor.tsx の EditorHeader.extraRight に渡す検証バッジ (エラー・警告の件数) を抽出。
// AI 生成・AI レビュー・描画は「… その他」へ、編集セッションの切り替え (正規版) は見出しの右の編集の所へ移した (#1765)。

import type { ValidationError } from "../../../utils/actionValidation";

export interface EditorHeaderExtrasProps {
  showWarningsPanel: boolean;
  validationErrors: ValidationError[];
  onToggleWarnings: () => void;
}

export function EditorHeaderExtras({
  showWarningsPanel,
  validationErrors,
  onToggleWarnings,
}: EditorHeaderExtrasProps) {
  const errorCount = validationErrors.filter((e) => e.severity === "error").length;
  const warningCount = validationErrors.filter((e) => e.severity === "warning").length;

  return (
    <>
      {errorCount > 0 && (
        <span
          className="validation-badge error"
          title={validationErrors
            .filter((e) => e.severity === "error")
            .map((e) => (e.path ? `[${e.path}] ${e.message}` : e.message))
            .join("\n")}
        >
          <i className="bi bi-x-circle-fill" />
          {errorCount} エラー
        </span>
      )}
      {warningCount > 0 && (
        <span
          className="validation-badge warning clickable"
          title={validationErrors
            .filter((e) => e.severity === "warning")
            .slice(0, 20)
            .map((e) => (e.path ? `[${e.path}] ${e.message}` : e.message))
            .join("\n")}
          onClick={onToggleWarnings}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") onToggleWarnings();
          }}
        >
          <i className="bi bi-exclamation-triangle-fill" />
          {warningCount} 警告
          <i className={`bi bi-chevron-${showWarningsPanel ? "up" : "down"} ms-1`} />
        </span>
      )}
    </>
  );
}
