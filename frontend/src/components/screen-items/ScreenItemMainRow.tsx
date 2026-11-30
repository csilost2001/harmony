/**
 * 画面項目 1 行ぶんの本体の行 (選択・ID・ラベル・型・方向・必須・長さ・pattern・説明・操作ボタン)。ScreenItemsView から #1611 で分けた。
 */
import React from "react";
import { anchorPathItem } from "@harmony/shared";
import { ReferenceCompletionInput } from "../common/ReferenceCompletionInput";
import { ConvCompletionInput } from "../common/ConvCompletionInput";
import { FieldHint } from "../common/FieldHint";
import { screenItemTypeResolver } from "./screenItemTypeResolver";
import { PRIMITIVE_TYPES } from "./internal/screenItemsConstants";
import { asciiFieldProps } from "../../utils/fieldNormalize";
import { identifierHint, isValidIdentifier } from "../../utils/identifierHints";
import type { useRowDragReorder } from "../../hooks/useRowDragReorder";
import type { LoadedExtensions } from "../../schemas/loadExtensions";
import type { ConventionsCatalog, ConventionIssue } from "../../schemas/conventionsValidator";
import type { ScreenItem, FieldType, Identifier } from "../../types/v3";

interface ScreenItemMainRowProps {
  item: ScreenItem;
  i: number;
  isReadonly: boolean;
  commit: () => void;
  hiddenBySection: (item: ScreenItem) => boolean;
  selectedIndices: Set<number>;
  rowDrag: ReturnType<typeof useRowDragReorder>;
  lintByRow: Map<number, ConventionIssue[]>;
  itemMarkerCounts: Map<string, number>;
  openMarkers: (anchorPath?: string) => void;
  idFocusVals: React.RefObject<Map<number, string>>;
  extensions: LoadedExtensions | undefined;
  conventions: ConventionsCatalog | null;
  expandedDetailRows: Set<number>;
  expandedErrorRows: Set<number>;
  expandedEventRows: Set<number>;
  handleToggleRow: (idx: number) => void;
  handleToggleDetailRow: (idx: number) => void;
  handleToggleErrorRow: (idx: number) => void;
  handleToggleEventRow: (idx: number) => void;
  handleUpdateItem: (idx: number, patch: Partial<ScreenItem>) => void;
  handleIdBlur: (idx: number, e: React.FocusEvent<HTMLInputElement>) => void;
  handleLabelBlur: (idx: number) => void;
  handleResetItems: (indices: number[]) => void;
  handleRemoveItem: (idx: number) => void;
}

export function ScreenItemMainRow({
  item, i, isReadonly, commit, hiddenBySection, selectedIndices, rowDrag, lintByRow, itemMarkerCounts, openMarkers,
  idFocusVals, extensions, conventions, expandedDetailRows, expandedErrorRows, expandedEventRows,
  handleToggleRow, handleToggleDetailRow, handleToggleErrorRow, handleToggleEventRow,
  handleUpdateItem, handleIdBlur, handleLabelBlur, handleResetItems, handleRemoveItem,
}: ScreenItemMainRowProps) {
  return (
    <tr style={hiddenBySection(item) ? { display: "none" } : undefined} className={`${selectedIndices.has(i) ? "screen-items-row-selected" : ""} ${rowDrag.rowClass(i)}`.trim()} data-grid-row={i} data-deeplink={item.id ? `item:${item.id}` : undefined} data-issue={lintByRow.has(i) ? "" : undefined} {...rowDrag.rowProps(i)}>
      <td className="text-center">
        <input
          type="checkbox"
          className="form-check-input"
          checked={selectedIndices.has(i)}
          onChange={() => handleToggleRow(i)}
          aria-label={`行${i + 1}を選択`}
        />
      </td>
      <td className="screen-items-no">
        {!isReadonly && <span className="row-grip" role="button" tabIndex={-1} aria-label={`行${i + 1}をドラッグして並べ替え (Alt+↑↓ でも動かせます)`} title="ドラッグして並べ替え (Alt+↑↓)" data-testid={`row-grip-${i}`} {...rowDrag.gripProps(i)}><i className="bi bi-grip-vertical" /></span>}
        {i + 1}
        {item.id && (itemMarkerCounts.get(anchorPathItem(item.id)) ?? 0) > 0 && (
          <button type="button" className="col-marker-badge" title="この項目への、未解決のマーカー (クリックで開く)" data-testid={`item-marker-badge-${item.id}`}
            onClick={() => openMarkers(anchorPathItem(item.id))}>
            <i className="bi bi-megaphone" /> {itemMarkerCounts.get(anchorPathItem(item.id))}
          </button>
        )}
        {lintByRow.has(i) && (
          <i
            className="bi bi-exclamation-circle-fill text-warning ms-1"
            title={lintByRow.get(i)!.map((e) => e.message).join("\n")}
          />
        )}
      </td>
      <td>
        <input
          className="form-control form-control-sm"
          value={item.id}
          onChange={(e) => handleUpdateItem(i, { id: e.target.value as Identifier })}
          onFocus={(e) => idFocusVals.current.set(i, e.target.value)}
          onBlur={(e) => handleIdBlur(i, e)}
          placeholder="例: email"
          {...asciiFieldProps}
          aria-invalid={item.id !== "" && !isValidIdentifier(item.id as string, "camel") ? true : undefined}
          aria-label={`行${i + 1}の項目 ID`}
          disabled={isReadonly}
        />
        <FieldHint hint={item.id ? identifierHint(item.id as string, "camel") : null} testId={`item-id-hint-${i}`} />
      </td>
      <td>
        <input
          className="form-control form-control-sm"
          value={item.label}
          onChange={(e) => handleUpdateItem(i, { label: e.target.value })}
          onBlur={() => { handleLabelBlur(i); commit(); }}
          placeholder="例: メールアドレス"
          aria-label={`行${i + 1}のラベル`}
          disabled={isReadonly}
        />
      </td>
      <td>
        <ReferenceCompletionInput
          className="form-control form-control-sm"
          value={typeof item.type === "string"
            ? item.type
            : item.type.kind === "extension"
              ? item.type.extensionRef
              : item.type.kind}
          onValueChange={(v) => {
            if (v === "") {
              handleUpdateItem(i, { type: "string" });
            } else if ((PRIMITIVE_TYPES as readonly string[]).includes(v)) {
              handleUpdateItem(i, { type: v as FieldType });
            } else {
              handleUpdateItem(i, { type: { kind: "extension", extensionRef: v } });
            }
          }}
          onCommit={commit}
          resolvers={[screenItemTypeResolver]}
          ctx={{ fieldKind: "extensionRef", extensions }}
          placeholder="例: string"
          disabled={isReadonly}
        />
      </td>
      <td>
        <select
          className="form-select form-select-sm"
          value={item.direction ?? "in"}
          onChange={(e) => handleUpdateItem(i, { direction: e.target.value as "in" | "out" | "both" })}
          onBlur={commit}
          aria-label={`行${i + 1}の方向`}
          disabled={isReadonly}
        >
          <option value="in">入力</option>
          <option value="out">表示</option>
          <option value="both">入力と表示</option>
        </select>
      </td>
      <td className="text-center">
        <input
          type="checkbox"
          className="form-check-input"
          checked={!!item.required}
          onChange={(e) => handleUpdateItem(i, { required: e.target.checked || undefined })}
          aria-label={`行${i + 1}の必須`}
          disabled={isReadonly}
        />
      </td>
      <td>
        <input
          type="number"
          className="form-control form-control-sm"
          value={item.minLength ?? ""}
          min={0}
          onChange={(e) => handleUpdateItem(i, { minLength: e.target.value === "" ? undefined : Number(e.target.value) })}
          onBlur={commit}
          aria-label={`行${i + 1}の最小長`}
          disabled={isReadonly}
        />
      </td>
      <td>
        <input
          type="number"
          className="form-control form-control-sm"
          value={item.maxLength ?? ""}
          min={0}
          onChange={(e) => handleUpdateItem(i, { maxLength: e.target.value === "" ? undefined : Number(e.target.value) })}
          onBlur={commit}
          aria-label={`行${i + 1}の最大長`}
          disabled={isReadonly}
        />
      </td>
      <td>
        <ConvCompletionInput
          value={item.pattern ?? ""}
          onValueChange={(v) => handleUpdateItem(i, { pattern: v || undefined })}
          onCommit={commit}
          conventions={conventions}
          className="form-control form-control-sm"
          placeholder="例: @conv.regex.email-simple"
          disabled={isReadonly}
        />
      </td>
      <td>
        <input
          className="form-control form-control-sm"
          value={item.description ?? ""}
          onChange={(e) => handleUpdateItem(i, { description: e.target.value || undefined })}
          onBlur={commit}
          aria-label={`行${i + 1}の説明`}
          disabled={isReadonly}
        />
      </td>
      <td className="text-center screen-items-actions-cell">
        <button
          type="button"
          className={`btn btn-sm btn-link p-0 ${expandedDetailRows.has(i) ? "text-primary" : "text-secondary"}`}
          onClick={() => handleToggleDetailRow(i)}
          title="詳細フィールドを展開"
          aria-label="詳細展開"
        >
          <i className={`bi bi-${expandedDetailRows.has(i) ? "sliders2-vertical" : "sliders"}`} />
        </button>
        <button
          type="button"
          className={`btn btn-sm btn-link p-0 ${expandedErrorRows.has(i) ? "text-primary" : "text-secondary"}`}
          onClick={() => handleToggleErrorRow(i)}
          title="エラーメッセージ欄を展開"
          aria-label="エラーメッセージ展開"
        >
          <i className={`bi bi-${expandedErrorRows.has(i) ? "chat-text-fill" : "chat-text"}`} />
        </button>
        <button
          type="button"
          className={`btn btn-sm btn-link p-0 ${expandedEventRows.has(i) ? "text-primary" : "text-secondary"}`}
          onClick={() => handleToggleEventRow(i)}
          title="イベントを展開"
          aria-label="イベント展開"
        >
          <i className={`bi bi-${expandedEventRows.has(i) ? "lightning-fill" : "lightning"}`} />
        </button>
        <button
          type="button"
          className="btn btn-sm btn-link text-secondary p-0"
          onClick={() => handleResetItems([i])}
          title="IDをリセット (自動採番形式に戻す)"
          aria-label="IDをリセット"
          disabled={isReadonly}
        >
          <i className="bi bi-arrow-counterclockwise" />
        </button>
        <button
          type="button"
          className="btn btn-sm btn-link text-danger p-0"
          onClick={() => handleRemoveItem(i)}
          title="削除"
          aria-label="削除"
          disabled={isReadonly}
        >
          <i className="bi bi-x" />
        </button>
      </td>
    </tr>
  );
}
