/**
 * 画面項目 1 行ぶんの「詳細フィールド」展開行 (readonly・placeholder・出力設定など)。ScreenItemsView から #1611 で分けた。
 */
import { OutputFields } from "./internal/sections/OutputFields";
import type { ScreenItem, Table, View } from "../../types/v3";

interface ScreenItemDetailRowProps {
  item: ScreenItem;
  i: number;
  isReadonly: boolean;
  commit: () => void;
  tables: Table[];
  views: View[];
  handleUpdateItem: (idx: number, patch: Partial<ScreenItem>) => void;
}

export function ScreenItemDetailRow({ item, i, isReadonly, commit, tables, views, handleUpdateItem }: ScreenItemDetailRowProps) {
  return (
    <tr className="screen-items-detail-row">
      <td colSpan={11}>
        <div className="screen-items-detail-fields">
          <div className="screen-items-detail-checks">
            <label className="screen-items-detail-check">
              <input
                type="checkbox"
                className="form-check-input"
                checked={!!item.readonly}
                onChange={(e) => { handleUpdateItem(i, { readonly: e.target.checked || undefined }); commit(); }}
                aria-label="readonly"
                disabled={isReadonly}
              />
              <span className="screen-items-detail-label">readonly</span>
            </label>
            <label className="screen-items-detail-check">
              <input
                type="checkbox"
                className="form-check-input"
                checked={!!item.disabled}
                onChange={(e) => { handleUpdateItem(i, { disabled: e.target.checked || undefined }); commit(); }}
                aria-label="disabled"
                disabled={isReadonly}
              />
              <span className="screen-items-detail-label">disabled</span>
            </label>
          </div>
          <label className="screen-items-detail-field">
            <span className="screen-items-detail-label">placeholder</span>
            <input
              className="form-control form-control-sm"
              value={item.placeholder ?? ""}
              onChange={(e) => handleUpdateItem(i, { placeholder: e.target.value || undefined })}
              onBlur={commit}
              aria-label="placeholder"
              disabled={isReadonly}
            />
          </label>
          <label className="screen-items-detail-field">
            <span className="screen-items-detail-label">helperText</span>
            <input
              className="form-control form-control-sm"
              value={item.helperText ?? ""}
              onChange={(e) => handleUpdateItem(i, { helperText: e.target.value || undefined })}
              onBlur={commit}
              aria-label="helperText"
              disabled={isReadonly}
            />
          </label>
          <label className="screen-items-detail-field">
            <span className="screen-items-detail-label">visibleWhen</span>
            <input
              className="form-control form-control-sm"
              value={item.visibleWhen ?? ""}
              onChange={(e) => handleUpdateItem(i, { visibleWhen: e.target.value || undefined })}
              onBlur={commit}
              placeholder="例: @inputs.role === 'admin'"
              aria-label="visibleWhen"
              disabled={isReadonly}
            />
          </label>
          <label className="screen-items-detail-field">
            <span className="screen-items-detail-label">enabledWhen</span>
            <input
              className="form-control form-control-sm"
              value={item.enabledWhen ?? ""}
              onChange={(e) => handleUpdateItem(i, { enabledWhen: e.target.value || undefined })}
              onBlur={commit}
              placeholder="例: @inputs.status !== 'locked'"
              aria-label="enabledWhen"
              disabled={isReadonly}
            />
          </label>
          <label className="screen-items-detail-num">
            <span className="screen-items-detail-label">min</span>
            <input
              type="number"
              className="form-control form-control-sm"
              value={item.min ?? ""}
              onChange={(e) => handleUpdateItem(i, { min: e.target.value === "" ? undefined : Number(e.target.value) })}
              onBlur={commit}
              disabled={isReadonly}
            />
          </label>
          <label className="screen-items-detail-num">
            <span className="screen-items-detail-label">max</span>
            <input
              type="number"
              className="form-control form-control-sm"
              value={item.max ?? ""}
              onChange={(e) => handleUpdateItem(i, { max: e.target.value === "" ? undefined : Number(e.target.value) })}
              onBlur={commit}
              disabled={isReadonly}
            />
          </label>
          <label className="screen-items-detail-num">
            <span className="screen-items-detail-label">step</span>
            <input
              type="number"
              className="form-control form-control-sm"
              value={item.step ?? ""}
              min={0}
              onChange={(e) => handleUpdateItem(i, { step: e.target.value === "" ? undefined : Number(e.target.value) })}
              onBlur={commit}
              disabled={isReadonly}
            />
          </label>
        </div>
        {(item.direction === "out" || item.direction === "both") && (
          <OutputFields
            item={item}
            idx={i}
            onUpdate={handleUpdateItem}
            onCommit={commit}
            tables={tables}
            views={views}
            isReadonly={isReadonly}
          />
        )}
      </td>
    </tr>
  );
}
