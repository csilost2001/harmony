/**
 * 要確認の管理。設計の要確認事項を一覧し、「意図どおり」のものを理由つきで抑制 (期限つきにもできる) する。
 * 抑制は design-check.json に残り、抑制中・期限切れ・該当がなくなったものを、ここで見直せる。
 */
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { buildDesignDocument, issueCounts, issueFixPlace, issueJump, issueKey, localDate, matchesSeverityFilter, skippedIssues, stripFieldPaths, type DocIssue, type DesignDocInput, type IssueJumpContext, type IssueSeverityFilter, type IssueSuppression } from "@harmony/shared";
import { mcpBridge } from "../../../mcp/mcpBridge";
import { useWorkspacePath } from "../../../hooks/useWorkspacePath";
import { deepLinkHash } from "../../../utils/deepLink";
import { jumpLink, setPendingJump } from "../../../utils/issueJump";
import { reportFailure } from "../../../utils/failureToast";
import { showToast } from "../../../utils/toast";
import { getUserName } from "../../../utils/userIdentity";
import { AnTable, EntityLink, Section, SeverityBadge } from "../ui";
import { HelpHint } from "../../help/HelpHint";
import { IssueKindsSection } from "./IssueKindsSection";

/** この環境の今日 (YYYY-MM-DD)。期限は、利用者の日付で決める */
const today = () => localDate();

function IssueCell({ issue }: { issue: Pick<DocIssue, "section" | "ref"> }) {
  return issue.ref ? <EntityLink kind={issue.ref.kind} id={issue.ref.id}>{issue.section}</EntityLink> : <>{issue.section}</>;
}

/**
 * 「直す」: 指摘の位置から引いた飛び先 (shared の issueJump) を開き、直す項目・列・工程を選び、欄に印を付ける (#1767)。
 * 開くだけで、編集は始めない。開く画面の無い指摘 (ワークスペース全体の指摘) には、ボタンの代わりに、どこで直すか (ファイル・設定の名前) を短く出す
 */
function FixButton({ issue, ctx }: { issue: DocIssue; ctx: IssueJumpContext }) {
  const navigate = useNavigate();
  const { wsPath } = useWorkspacePath();
  const j = useMemo(() => issueJump(issue, ctx), [issue, ctx]);
  if (!j) return <span className="an-hint" data-testid="an-issue-fix-place">直す所: {issueFixPlace(issue, ctx)}</span>;
  const title = j.reach === "field"
    ? `${j.designLabel}を開いて、直す欄に印を付けます${j.fieldLabel ? ` (${j.fieldLabel})` : ""}`
    : `${j.designLabel}を開きます。${j.note ?? ""}`;
  const go = () => {
    const link = jumpLink(j);
    if (!link) { navigate(wsPath(j.path)); return; }
    // 理由 (欄まで届かないとき) を添えて先に置き、それから開く。欄まで届かない飛び先には欄を付けない。欄に印を付けられたときは知らせない
    setPendingJump(link, j.note);
    navigate(`${wsPath(j.path)}${deepLinkHash(link)}`);
  };
  return <button type="button" className="an-btn" onClick={go} title={title} data-testid="an-issue-fix" data-reach={j.reach}><i className="bi bi-crosshair" /> 直す</button>;
}

/**
 * 要確認の一覧 (ここが 1 か所。ダッシュボード・設計書は件数と「見る」だけ。#1785)。読めなかったファイルもエラーの行に出し、件数はどこでも同じ数え方 (issueCounts)。
 * initialSeverity: 「見る」で開いたときの絞り込み (URL の `?sev=`)
 */
export function IssuesTab({ input, skipped, reload, initialSeverity }: { input: DesignDocInput; skipped: string[]; reload: () => void; initialSeverity?: IssueSeverityFilter }) {
  const doc = useMemo(() => buildDesignDocument(input), [input]);
  const all = useMemo(() => [...skippedIssues(skipped), ...doc.issues], [skipped, doc.issues]);
  const [sev, setSev] = useState<IssueSeverityFilter>(initialSeverity ?? "all");
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [expiresOn, setExpiresOn] = useState("");
  const [busy, setBusy] = useState(false);
  // 種類ごとのまとめで選んだ種類 (#1805)。1 件ずつの一覧を、その種類に絞る
  const [kind, setKind] = useState<string | null>(null);
  const status = doc.suppression;
  // 「直す」の飛び先を決めるときに見る設計 (画面項目の入出力)
  const jumpCtx = useMemo<IssueJumpContext>(() => ({ screens: input.screens }), [input.screens]);

  const bySeverity = useMemo(() => all.filter((i) => matchesSeverityFilter(i, sev)), [all, sev]);
  const shown = useMemo(() => bySeverity.filter((i) => (!kind || i.kind === kind) && (!q || `${i.section} ${i.message}`.includes(q))), [bySeverity, kind, q]);
  const counts = issueCounts(all);

  const run = async (what: string, fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try { await fn(); showToast(done); reload(); } catch (e) { reportFailure(e, what); } finally { setBusy(false); }
  };

  const suppress = (i: DocIssue) => run("要確認の抑制", async () => {
    // 印は機械向けの文 (detail) から作る。保存する抑制は前の版と同じ形 (message = 機械向けの文)。人向けの文は表示用の控え (#1785)
    await mcpBridge.request("designCheck.suppress", { key: i.key ?? issueKey(i), reason, ...(expiresOn ? { expiresOn } : {}), by: getUserName() || undefined, severity: i.severity, section: i.section, message: i.message, detail: i.detail ?? i.message });
    setEditing(null); setReason(""); setExpiresOn("");
  }, "抑制しました");

  // 同じ種類を、同じ理由でまとめて抑制する (design-check.json には 1 件ずつ残る。#1805)
  const suppressMany = (items: DocIssue[], why: string, until: string) => run("要確認のまとめての抑制", () => mcpBridge.request("designCheck.suppress", {
    items: items.filter((i) => i.key).map((i) => ({ key: i.key!, reason: why, ...(until ? { expiresOn: until } : {}), by: getUserName() || undefined, severity: i.severity, section: i.section, message: i.message, detail: i.detail ?? i.message })),
  }), `${items.length} 件を抑制しました`);

  const unsuppress = (s: IssueSuppression) => run("抑制を外す", () => mcpBridge.request("designCheck.unsuppress", { key: s.key }), "抑制を外しました");
  const cleanup = () => run("抑制の整理", () => mcpBridge.request("designCheck.unsuppress", { keys: (status?.orphaned ?? []).map((s) => s.key) }), "整理しました");

  return (
    <div className="an-pane" data-testid="an-issues">
      {skipped.length > 0 && <p className="an-alert" role="alert"><i className="bi bi-exclamation-triangle" /> 読めないものがあるため、点検に含まれていません: {skipped.map((f) => <code key={f}>{f}</code>)}</p>}
      <IssueKindsSection issues={bySeverity} selected={kind} onSelect={setKind} onBulkSuppress={suppressMany} busy={busy} />

      <Section title={kind ? `要確認事項 (種類で絞り込み中)` : "要確認事項"} hint={<>設計の抜け・矛盾の自動検査です。意図どおりのものは、理由を残して抑制できます。<HelpHint topic="analysis.suppress" /></>} testId="an-issues-list"
        actions={<>
          <select value={sev} onChange={(e) => setSev(e.target.value as typeof sev)} aria-label="重大度で絞る" className="an-input" data-testid="an-issues-severity">
            <option value="all">すべて ({all.length})</option>
            <option value="problems">エラーと警告 ({counts.error + counts.warning})</option>
            <option value="error">エラー ({counts.error})</option>
            <option value="warning">警告 ({counts.warning})</option>
            <option value="info">情報 ({counts.info})</option>
          </select>
          <input type="search" className="an-input" placeholder="例: 顧客" aria-label="絞り込み" value={q} onChange={(e) => setQ(e.target.value)} />
          {kind && <button type="button" className="an-btn" onClick={() => setKind(null)} data-testid="an-issues-kind-clear">種類の絞りを外す</button>}
        </>}>
        <AnTable testId="an-issues-table" headers={["重大度", "対象", "内容", ""]} empty="要確認事項はありません。" rows={shown.map((i) => {
          const key = i.key ?? issueKey(i);
          return [
            <SeverityBadge key="s" severity={i.severity} />,
            <IssueCell key="t" issue={i} />,
            <div key="m">
              {i.message}{i.repeat ? <span className="an-hint"> (同じ指摘 {i.repeat} 件)</span> : null}
              {editing === key && (
                <form className="an-suppress-form" onSubmit={(e) => { e.preventDefault(); void suppress(i); }}>
                  <label>抑制する理由 (必須)
                    <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} required placeholder="例: ログアウトは誰でも実行できる操作のため" data-testid="an-suppress-reason" />
                  </label>
                  <label>期限 (任意。過ぎると、また出ます)
                    <input type="date" value={expiresOn} min={today()} onChange={(e) => setExpiresOn(e.target.value)} data-testid="an-suppress-expires" />
                  </label>
                  <span className="an-row">
                    <button type="submit" className="an-btn primary" disabled={busy || !reason.trim()} data-testid="an-suppress-submit">抑制する</button>
                    <button type="button" className="an-btn" onClick={() => setEditing(null)}>やめる</button>
                  </span>
                </form>
              )}
            </div>,
            <span key="b" className="an-row">
              <FixButton issue={i} ctx={jumpCtx} />
              {/* 読めなかったファイル (印の無い行) は、設計の指摘ではないので抑制しない */}
              {editing === key || !i.key ? null : <button type="button" className="an-btn" onClick={() => { setEditing(key); setReason(""); setExpiresOn(""); }} data-testid="an-suppress-open">抑制…</button>}
            </span>,
          ];
        })} />
      </Section>

      <Section title={`抑制中 (${status?.suppressed.length ?? 0} 件)`} hint="理由つきで止めている要確認です。期限を過ぎると、要確認に戻ります。" testId="an-suppressed">
        <AnTable testId="an-suppressed-table" headers={["対象", "内容", "理由", "期限", "抑制した人 / 日時", ""]} empty="抑制している要確認はありません。" rows={(status?.suppressed ?? []).map(({ issue, suppression: s }) => [
          <IssueCell key="t" issue={issue} />, issue.message, s.reason, s.expiresOn ?? "なし", `${s.by ?? "不明"} / ${s.at.slice(0, 10)}`,
          <button key="b" type="button" className="an-btn" disabled={busy} onClick={() => void unsuppress(s)}>外す</button>,
        ])} />
      </Section>

      {(status?.expired.length ?? 0) > 0 && (
        <Section title={`期限が切れた抑制 (${status!.expired.length} 件)`} hint="要確認に戻っています。直すか、理由を見直して、もう一度抑制してください。" testId="an-expired">
          <AnTable headers={["対象", "内容", "前の理由", "期限", ""]} rows={status!.expired.map(({ issue, suppression: s }) => [
            <IssueCell key="t" issue={issue} />, issue.message, s.reason, s.expiresOn,
            <button key="b" type="button" className="an-btn" disabled={busy} onClick={() => void unsuppress(s)}>記録を消す</button>,
          ])} />
        </Section>
      )}

      {(status?.orphaned.length ?? 0) > 0 && (
        <Section title={`該当がなくなった抑制 (${status!.orphaned.length} 件)`} hint="直したか、内容が変わったため、止める対象が無くなっています。" testId="an-orphaned"
          actions={<button type="button" className="an-btn" disabled={busy} onClick={() => void cleanup()}>まとめて整理</button>}>
          <AnTable headers={["対象", "内容 (抑制した時点)", "理由", "期限"]} rows={status!.orphaned.map((s) => [s.section, s.text ?? stripFieldPaths(s.message), s.reason, s.expiresOn ?? "なし"])} />
        </Section>
      )}
    </div>
  );
}
