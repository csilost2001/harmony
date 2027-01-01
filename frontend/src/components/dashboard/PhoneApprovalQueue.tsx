/**
 * スマホ (768px 未満) のホームの先頭: 確認を待つ設計 (承認待ち・承認後の変更) と、最近承認したもの (#1858)。
 * 押すと、承認の確認 (変わった所を見て、印を付け、承認か差し戻し) を開く。PC・タブレットの幅では何も出さない (見た目を変えない)。
 */
import { useEffect, useState } from "react";
import { OPS_ENTITY_LABELS, summarizeApprovalChanges } from "@harmony/shared";
import { useIsPhone } from "../../hooks/useIsPhone";
import { mcpBridge } from "../../mcp/mcpBridge";
import { APPROVALS_CHANGED_EVENT, openApprovalReview } from "../../utils/approvalReviewBus";
import { opsApi, type ApprovalRow } from "../../utils/opsApi";
import "../../styles/approvalReview.css";

interface Card { row: ApprovalRow; count: number | null; reason?: string; who?: string; at?: string }
const MAX_CARDS = 10;

const ago = (iso?: string): string => {
  if (!iso) return "";
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (!Number.isFinite(m)) return "";
  if (m < 1) return "いま";
  if (m < 60) return `${m} 分前`;
  if (m < 60 * 24) return `${Math.round(m / 60)} 時間前`;
  return `${Math.round(m / 60 / 24)} 日前`;
};

export function PhoneApprovalQueue() {
  const phone = useIsPhone();
  const [cards, setCards] = useState<Card[] | null>(null);
  const [approved, setApproved] = useState<ApprovalRow[]>([]);

  useEffect(() => {
    if (!phone) return;
    let cancelled = false;
    const load = async () => {
      try {
        const { rows } = await opsApi.approvalsLoad();
        const pending = rows.filter((r) => r.status === "review" || r.status === "stale").slice(0, MAX_CARDS);
        const out: Card[] = [];
        // 確認を待つ設計は少ない (多くても 10 件だけ数える)。件数は、承認の確認と同じ数え方
        for (const row of pending) {
          const req = [...row.history].reverse().find((h) => h.state === "review");
          let count: number | null = null;
          try { const d = await opsApi.approvalDiff(row.kind, row.id); count = d.basis === "none" ? null : summarizeApprovalChanges(row.kind, d.before, d.after).changes.length; } catch { /* 数えられなくても出す */ }
          out.push({ row, count, reason: row.status === "review" ? req?.note : undefined, who: req?.ai ? "AI" : req?.by, at: row.history.at(-1)?.at });
        }
        if (cancelled) return;
        setCards(out);
        setApproved(rows.filter((r) => r.status === "approved").sort((a, b) => String(b.history.at(-1)?.at ?? "").localeCompare(String(a.history.at(-1)?.at ?? ""))).slice(0, 3));
      } catch { if (!cancelled) setCards([]); }
    };
    void load();
    const un = mcpBridge.onBroadcast("opsChanged", () => void load());
    window.addEventListener(APPROVALS_CHANGED_EVENT, load);
    return () => { cancelled = true; un(); window.removeEventListener(APPROVALS_CHANGED_EVENT, load); };
  }, [phone]);

  if (!phone || cards === null) return null;
  return (
    <section className="paq" aria-label="確認を待つ設計" data-testid="phone-approval-queue">
      <h2 className="paq-title">{cards.length ? <>変わった設計が {cards.length} 件、確認を待っています</> : "確認を待つ設計はありません"}</h2>
      {cards.length > 0 && (
        <ul className="paq-list">
          {cards.map((c) => (
            <li key={`${c.row.kind}:${c.row.id}`}>
              <button type="button" className="paq-card" onClick={() => openApprovalReview(c.row.kind, c.row.id)} data-testid="phone-approval-card">
                <b>{c.row.name}</b>
                <span className="paq-reason">{c.reason ?? (c.row.status === "stale" ? "承認のあとに変わりました" : `${OPS_ENTITY_LABELS[c.row.kind]}の承認を頼まれています`)}</span>
                <small>
                  {c.count !== null && c.count > 0 ? <span className="paq-count">{c.count} か所</span> : c.count === null ? <span>前の版の控えなし</span> : null}
                  {c.who ? ` ${c.who} ・ ${ago(c.at)}` : ` ${ago(c.at)}`}
                </small>
              </button>
            </li>
          ))}
        </ul>
      )}
      {approved.length > 0 && (
        <>
          <h3 className="paq-sub">承認したもの</h3>
          <ul className="paq-list">
            {approved.map((r) => (
              <li key={`${r.kind}:${r.id}`}>
                <button type="button" className="paq-card is-done" onClick={() => openApprovalReview(r.kind, r.id)}>
                  <b>{r.name}</b><small>{ago(r.history.at(-1)?.at)}、承認</small>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
