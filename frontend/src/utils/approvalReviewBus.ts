/**
 * 承認の確認 (変わった所を見て、承認か差し戻し。#1856) を開く合図。ホームの今日やること・連携と運用・レビューのパネルから、同じ画面を開く。
 * URL の `?approval=<種類>:<id>` でも開く (リンク・スマホの入口)。
 */
import type { OpsEntityKind } from "@harmony/shared";

export const APPROVAL_REVIEW_EVENT = "harmony:approval-review";
/** この画面で承認の状態を変えた (ほかの画面へは、サーバの opsChanged が届く。自分の画面には届かないので、これで知らせる) */
export const APPROVALS_CHANGED_EVENT = "harmony:approvals-changed";
export interface ApprovalReviewTarget { kind: OpsEntityKind; id: string }

export function openApprovalReview(kind: OpsEntityKind, id: string): void {
  window.dispatchEvent(new CustomEvent<ApprovalReviewTarget>(APPROVAL_REVIEW_EVENT, { detail: { kind, id } }));
}

/** `?approval=screen:product-search` → { kind, id } */
export function parseApprovalParam(v: string | null): ApprovalReviewTarget | null {
  if (!v) return null;
  const i = v.indexOf(":");
  if (i <= 0) return null;
  const kind = v.slice(0, i) as OpsEntityKind;
  if (!["screen", "table", "processFlow", "businessFlow", "report", "sequence", "view", "viewDefinition"].includes(kind)) return null;
  return { kind, id: v.slice(i + 1) };
}
