/**
 * 表で見るの 1 行 (選ぶ・番号・ID・項目名・型・入出力・必須・最小桁・最大桁・入力書式・説明・操作)。ScreenItemsView から #1611 で分けた。
 * 行を開く欄 (詳細・エラーメッセージ・イベント) は #1768 でやめた。行を選ぶ (番号か入力欄でない所を押す・行の中の欄に入る) と、右の詳細で開く (仕様 2.4)
 */
import React from "react";
import { anchorPathItem } from "@harmony/shared";
import { ReferenceCompletionInput } from "../common/ReferenceCompletionInput";
import { ConvCompletionInput } from "../common/ConvCompletionInput";
import { FieldHint } from "../common/FieldHint";
import { isStructuredType, parseTypeText, screenItemTypeResolver, typeText } from "./screenItemTypeResolver";
import { asciiFieldProps } from "../../utils/fieldNormalize";
import { identifierHint, isValidIdentifier } from "../../utils/identifierHints";
import type { useRowDragReorder } from "../../hooks/useRowDragReorder";
import type { LoadedExtensions } from "../../schemas/loadExtensions";
import type { ConventionsCatalog, ConventionIssue } from "../../schemas/conventionsValidator";
import type { ScreenItem, FieldType } from "../../types/v3";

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
  /** 項目 ID の欄を打ち替えたとき */
  handleTypeId: (idx: number, value: string) => void;
  extensions: LoadedExtensions | undefined;
  conventions: ConventionsCatalog | null;
  /** 画面に置いているか (番号の横の札。noLayout はデザインがまだ無い画面で、札を出さない) */
  placement: "placed" | "unplaced" | "nonVisual" | "noLayout";
  /** 項目 ID の欄の下の知らせ (使えない ID・重なる ID。7 章 H-08) */
  idNotice?: string;
  /** 「説明 (設計書用)」の列を出すか (右の詳細が開いている間はたたむ) */
  showDescription?: boolean;
  handleToggleRow: (idx: number) => void;
  /** 行を選ぶ (右の詳細で開く) */
  handleSelectRow: (idx: number, field?: "description") => void;
  handleUpdateItem: (idx: number, patch: Partial<ScreenItem>) => void;
  handleIdBlur: (idx: number, e: React.FocusEvent<HTMLInputElement>) => void;
  handleLabelBlur: (idx: number) => void;
  handleResetItems: (indices: number[]) => void;
  handleRemoveItem: (idx: number) => void;
}

export function ScreenItemMainRow({
  item, i, isReadonly, commit, hiddenBySection, selectedIndices, rowDrag, lintByRow, itemMarkerCounts, openMarkers,
  handleTypeId, extensions, conventions, placement, idNotice, showDescription = true, handleToggleRow, handleSelectRow,
  handleUpdateItem, handleIdBlur, handleLabelBlur, handleResetItems, handleRemoveItem,
}: ScreenItemMainRowProps) {
  return (
    <tr style={hiddenBySection(item) ? { display: "none" } : undefined} className={`${selectedIndices.has(i) ? "screen-items-row-selected" : ""} ${rowDrag.rowClass(i)}`.trim()} data-grid-row={i} data-deeplink={item.id ? `item:${item.id}` : undefined} data-issue={lintByRow.has(i) ? "" : undefined} data-placement={placement}
      aria-selected={selectedIndices.has(i)}
      onFocus={(e) => {
        // 行の中の入力欄に入ったら、その行を選ぶ。ボタン (自動の ID・削除・マーカー) と選ぶの列は除く: ボタンを押し下げた時に選ぶと、
        // 右の詳細が開いて「説明」の列がたたまれ、指を離す前にボタンがずれて押せない
        const t = e.target as Element;
        // 「説明」の欄に入ったときは、選ぶと列がたたまれて欄が消えるので、右の詳細の同じ欄へ移す (選んだ側で行う)
        if (t.getAttribute("type") !== "checkbox" && !t.closest("button, [role=button]")) handleSelectRow(i, t.closest("[data-col=description]") ? "description" : undefined);
      }}
      onClick={(e) => {
        // 行の番号 (行のつまみを含む)・入力欄でない所を押したら、その行を選ぶ。ボタン・リンク・入力欄は、それぞれの動きだけ
        const t = e.target as HTMLElement;
        if (t.closest(".row-grip") || !t.closest("input, select, textarea, button, a, [role=button]")) handleSelectRow(i);
      }}
      {...rowDrag.rowProps(i)}>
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
        {(placement === "unplaced" || placement === "nonVisual") && (
          <span className={`screen-items-place-badge${placement === "nonVisual" ? " is-nonvisual" : ""}`} data-testid={`item-placement-${i}`}
            title={placement === "nonVisual" ? "この項目は画面に出しません (値の受け渡しにだけ使います)" : "この項目は、まだ画面に置いていません。行を選ぶと、右の詳細の「見た目」から「デザインに置く」で置けます"}>
            {placement === "nonVisual" ? "画面に表示しない" : "画面に置いていない"}
          </span>
        )}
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
          onChange={(e) => handleTypeId(i, e.target.value)}
          onBlur={(e) => handleIdBlur(i, e)}
          placeholder="例: email"
          data-testid="item-id-input"
          {...asciiFieldProps}
          aria-invalid={item.id !== "" && !isValidIdentifier(item.id as string, "camel") ? true : undefined}
          aria-label={`行${i + 1}の項目 ID`}
          disabled={isReadonly}
        />
        <FieldHint hint={item.id ? identifierHint(item.id as string, "camel") : null} testId={`item-id-hint-${i}`} />
        {idNotice && <div className="field-hint" role="alert" data-testid={`item-id-notice-${i}`}>{idNotice}</div>}
      </td>
      <td>
        <input
          className="form-control form-control-sm"
          value={item.label}
          onChange={(e) => handleUpdateItem(i, { label: e.target.value })}
          onBlur={() => { handleLabelBlur(i); commit(); }}
          placeholder="例: メールアドレス"
          aria-label={`行${i + 1}の項目名`}
          disabled={isReadonly}
        />
      </td>
      <td>
        <ReferenceCompletionInput
          className="form-control form-control-sm"
          value={typeText(item.type)}
          onValueChange={(v) => {
            // 基本の型は日本語の名前 (文字・整数…) で出す。設計データの名前 (string など) で打っても同じ型になる (#1768 仕様 2.5)
            const t = parseTypeText(v);
            if (!t) handleUpdateItem(i, { type: "string" });
            else if ("primitive" in t) handleUpdateItem(i, { type: t.primitive as FieldType });
            else handleUpdateItem(i, { type: { kind: "extension", extensionRef: t.extensionRef } });
          }}
          onCommit={commit}
          resolvers={[screenItemTypeResolver]}
          ctx={{ fieldKind: "extensionRef", extensions }}
          placeholder="例: 文字"
          disabled={isReadonly || isStructuredType(item.type)}
          title={isStructuredType(item.type) ? "構造の型は、ここでは読むだけです (行を選ぶと、右の詳細の「データ」で見られます)" : undefined}
        />
      </td>
      <td>
        <select
          className="form-select form-select-sm"
          value={item.direction ?? "in"}
          onChange={(e) => handleUpdateItem(i, { direction: e.target.value as "in" | "out" | "both" })}
          onBlur={commit}
          aria-label={`行${i + 1}の入出力`}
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
          aria-label={`行${i + 1}の最小桁`}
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
          aria-label={`行${i + 1}の最大桁`}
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
      {showDescription && (
      <td data-col="description">
        <input
          className="form-control form-control-sm"
          value={item.description ?? ""}
          onChange={(e) => handleUpdateItem(i, { description: e.target.value || undefined })}
          onBlur={commit}
          aria-label={`行${i + 1}の説明 (設計書用)`}
          disabled={isReadonly}
        />
      </td>
      )}
      <td className="text-center screen-items-actions-cell">
        {/* 行の操作は「自動の ID に戻す」と「削除」の 2 つ (#1768 仕様 2.4。行を開く欄はやめ、行を選ぶと右の詳細) */}
        <button
          type="button"
          className="btn btn-sm btn-link p-0 screen-items-row-reset"
          onClick={() => handleResetItems([i])}
          title={isReadonly ? "編集を始めてから使えます" : "ID を自動の ID (自動採番の形) に戻す"}
          aria-label={`行${i + 1}の ID を自動の ID に戻す`}
          disabled={isReadonly}
          data-testid="item-row-reset-id"
        >
          <i className="bi bi-arrow-counterclockwise" /> 自動の ID
        </button>
        <button
          type="button"
          className="btn btn-sm btn-link text-danger p-0 screen-items-row-delete"
          onClick={() => handleRemoveItem(i)}
          title="この行を削除"
          aria-label={`行${i + 1}を削除`}
          disabled={isReadonly}
          data-testid="item-row-delete"
        >
          <i className="bi bi-x" /> 削除
        </button>
      </td>
    </tr>
  );
}
