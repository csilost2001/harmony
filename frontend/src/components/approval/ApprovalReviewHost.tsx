/**
 * 承認の確認 (#1856) を、どの画面の上にも開く入れ物。openApprovalReview の合図と、URL の `?approval=<種類>:<id>` で開く。
 * 本体 (図を描く) は、開くときに読み込む (最初に読む JS を増やさない)。
 */
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { OpsEntityKind } from "@harmony/shared";
import { useWorkspacePath } from "../../hooks/useWorkspacePath";
import { APPROVAL_REVIEW_EVENT, APPROVALS_CHANGED_EVENT, parseApprovalParam, type ApprovalReviewTarget } from "../../utils/approvalReviewBus";
import { opsApi } from "../../utils/opsApi";

const ApprovalReview = lazy(() => import("./ApprovalReview").then((m) => ({ default: m.ApprovalReview })));

/** 設計を開く経路 */
const DESIGN_ROUTE: Record<OpsEntityKind, (id: string) => string> = {
  screen: (id) => `/screen/design/${encodeURIComponent(id)}`, table: (id) => `/table/edit/${encodeURIComponent(id)}`, processFlow: (id) => `/process-flow/edit/${encodeURIComponent(id)}`,
  businessFlow: (id) => `/business-flow/edit/${encodeURIComponent(id)}`, report: (id) => `/report/edit/${encodeURIComponent(id)}`, sequence: (id) => `/sequence/edit/${encodeURIComponent(id)}`,
  view: (id) => `/view/edit/${encodeURIComponent(id)}`, viewDefinition: (id) => `/view-definition/edit/${encodeURIComponent(id)}`,
};

export function ApprovalReviewHost() {
  const [target, setTarget] = useState<ApprovalReviewTarget | null>(null);
  const [queue, setQueue] = useState<ApprovalReviewTarget[]>([]);
  const location = useLocation();
  const navigate = useNavigate();
  const { wsPath } = useWorkspacePath();

  useEffect(() => {
    const on = (e: Event) => setTarget((e as CustomEvent<ApprovalReviewTarget>).detail);
    window.addEventListener(APPROVAL_REVIEW_EVENT, on);
    return () => window.removeEventListener(APPROVAL_REVIEW_EVENT, on);
  }, []);
  useEffect(() => {
    const t = parseApprovalParam(new URLSearchParams(location.search).get("approval"));
    if (t) setTarget(t);
  }, [location.search]);

  const refreshQueue = useCallback(() => {
    opsApi.approvalsLoad().then((r) => setQueue(r.rows.filter((x) => x.status === "review" || x.status === "stale").map((x) => ({ kind: x.kind, id: x.id })))).catch(() => setQueue([]));
  }, []);
  useEffect(() => { if (target) refreshQueue(); }, [target, refreshQueue]);

  const close = useCallback(() => {
    setTarget(null);
    const sp = new URLSearchParams(location.search);
    if (sp.has("approval")) { sp.delete("approval"); navigate({ pathname: location.pathname, search: sp.toString() ? `?${sp}` : "" }, { replace: true }); }
  }, [location.pathname, location.search, navigate]);
  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [target, close]);

  if (!target) return null;
  const rest = queue.filter((q) => !(q.kind === target.kind && q.id === target.id));
  return (
    <div className="apr-overlay" data-testid="approval-review">
      <Suspense fallback={<div className="apr-root"><p className="apr-hint apr-pad">読み込んでいます…</p></div>}>
        <ApprovalReview
          key={`${target.kind}:${target.id}`}
          kind={target.kind}
          id={target.id}
          onClose={close}
          onHome={() => { close(); navigate(wsPath("/")); }}
          nextCount={rest.length}
          onNext={rest.length ? () => setTarget(rest[0]) : undefined}
          onChanged={() => { refreshQueue(); window.dispatchEvent(new Event(APPROVALS_CHANGED_EVENT)); }}
          onOpenDesign={() => { const t = target; close(); navigate(wsPath(DESIGN_ROUTE[t.kind](t.id))); }}
        />
      </Suspense>
    </div>
  );
}
