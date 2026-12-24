/**
 * 要確認の「種類ごと」(#1805)。指摘を、同じ直し方で直せる種類にまとめ、種類の名前・件数・深刻さ・入った版・代表の 1 件・直し方を出す。
 * 多い順に並べ、増えた検査 (指定の日より後に入った種類。無ければ、いちばん新しい点検の版の種類) を先に分ける。
 * 「この種類を見る」で、下の 1 件ずつの一覧をその種類に絞る。同じ種類が多いときは、理由を 1 つ書いて、まとめて抑制できる。
 * 何も覚えない (同じ設計・同じ版なら、いつ開いても同じ並び)。
 */
import { useMemo, useState } from "react";
import { BULK_THRESHOLD, CHECKS_VERSION, summarizeIssueKinds, type DocIssue } from "@harmony/shared";
import { AnTable, Section, SeverityBadge } from "../ui";

export function IssueKindsSection({ issues, selected, onSelect, onBulkSuppress, busy }: {
  issues: readonly DocIssue[];
  selected: string | null;
  onSelect: (kind: string | null) => void;
  /** まとめて抑制 (同じ理由)。印の無い指摘 (読めなかったファイル) は渡さない */
  onBulkSuppress: (items: DocIssue[], reason: string, expiresOn: string) => Promise<void>;
  busy: boolean;
}) {
  const [since, setSince] = useState("");
  const [bulkKind, setBulkKind] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [expiresOn, setExpiresOn] = useState("");
  const result = useMemo(() => summarizeIssueKinds(issues, since ? { since } : {}), [issues, since]);
  if (!result.kinds.length) return null;
  const n = result.newChecks;
  return (
    <Section title={`種類ごと (${result.kinds.length} 種)`} testId="an-issue-kinds"
      hint={<>同じ直し方で直せる指摘をまとめています。多い順に並び、増えた検査を先に出します。点検の版 {CHECKS_VERSION}</>}
      actions={<label className="an-hint">増えた検査とみなす日 (この日より後に入った検査)
        <input type="date" className="an-input" value={since} onChange={(e) => setSince(e.target.value)} aria-label="増えた検査とみなす日" data-testid="an-issue-kinds-since" />
      </label>}>
      {n.kinds > 0 && (
        <p className="an-hint" data-testid="an-issue-kinds-new">この版から増えた検査: {n.kinds} 種・{n.issues} 件 ({result.newAfter} より後に入った検査。前からの指摘と分けて、先に並べています)</p>
      )}
      <AnTable testId="an-issue-kinds-table" headers={["重大度", "種類", "件数", "代表の 1 件", "直し方", ""]} rows={result.kinds.map((k) => {
        const suppressible = issues.filter((i) => i.kind === k.kind && i.key);
        return [
          <SeverityBadge key="s" severity={k.severity} />,
          <span key="k" data-testid="an-issue-kind" data-kind={k.kind}>
            {k.name}
            <br /><span className="an-hint">入った版 {k.since}{k.isNew ? "・増えた検査" : ""}</span>
          </span>,
          `${k.count} 件`,
          <span key="e">{k.example.section}: {k.example.message}</span>,
          <span key="h">
            {k.howTo}
            {k.count >= BULK_THRESHOLD && k.bulk && <><br /><span className="an-hint">まとめて: {k.bulk}</span></>}
            {bulkKind === k.kind && (
              <form className="an-suppress-form" onSubmit={(e) => { e.preventDefault(); void onBulkSuppress(suppressible, reason, expiresOn).then(() => { setBulkKind(null); setReason(""); setExpiresOn(""); }); }}>
                <label>この種類の {suppressible.length} 件を抑制する理由 (必須。1 件ずつ同じ理由で残ります)
                  <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} required data-testid="an-kind-suppress-reason" />
                </label>
                <label>期限 (任意。過ぎると、また出ます)
                  <input type="date" value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} />
                </label>
                <span className="an-row">
                  <button type="submit" className="an-btn primary" disabled={busy || !reason.trim()} data-testid="an-kind-suppress-submit">まとめて抑制する</button>
                  <button type="button" className="an-btn" onClick={() => setBulkKind(null)}>やめる</button>
                </span>
              </form>
            )}
          </span>,
          <span key="b" className="an-row">
            <button type="button" className="an-btn" aria-pressed={selected === k.kind} onClick={() => onSelect(selected === k.kind ? null : k.kind)} data-testid="an-issue-kind-open">
              {selected === k.kind ? "絞りを外す" : "この種類を見る"}
            </button>
            {suppressible.length > 1 && bulkKind !== k.kind && (
              <button type="button" className="an-btn" onClick={() => { setBulkKind(k.kind); setReason(""); setExpiresOn(""); }} data-testid="an-kind-suppress-open">まとめて抑制…</button>
            )}
          </span>,
        ];
      })} />
    </Section>
  );
}
