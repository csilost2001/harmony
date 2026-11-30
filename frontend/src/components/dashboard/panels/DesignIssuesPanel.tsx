/**
 * 設計の要確認パネル。設計書の「要確認事項」(画面の部品・業務フロー・帳票・権限・CRUD 等の自動検査)
 * の件数と、エラー・警告の上位を出す。クリックで設計書へ移動。`npm run check:design` と同じ検査。
 */
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { buildDesignDocument, type DocIssue } from "@harmony/shared";
import { useWorkspacePath } from "../../../hooks/useWorkspacePath";
import { mcpBridge } from "../../../mcp/mcpBridge";
import { loadDesignInput } from "../../document/loadDesignInput";
import { referrerRoute } from "../../../utils/references";
import { showToast } from "../../../utils/toast";
import { reportFailure } from "../../../utils/failureToast";
import { issueBreakdown } from "../../../utils/issueBreakdown";
import { loadFailureText } from "../../../utils/errorText";

const SHOWN = 6;
const RELOAD_EVENTS = [
  "projectChanged", "screenChanged", "screenItemsChanged", "processFlowChanged", "tableChanged", "businessFlowChanged", "reportChanged", "layoutComponentsChanged", "designCheckChanged",
] as const;

const SEV_ICON: Record<DocIssue["severity"], string> = { error: "bi-x-octagon-fill", warning: "bi-exclamation-triangle-fill", info: "bi-info-circle" };
const SEV_COLOR: Record<DocIssue["severity"], string> = { error: "var(--hm-danger)", warning: "var(--hm-warning)", info: "var(--hm-fg-muted)" };

export function DesignIssuesPanel() {
  const navigate = useNavigate();
  const { wsPath } = useWorkspacePath();
  const [issues, setIssues] = useState<DocIssue[] | null>(null);
  const [skipped, setSkipped] = useState<string[]>([]);
  const [suppressed, setSuppressed] = useState(0);
  const [empty, setEmpty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [maintenance, setMaintenance] = useState<{ registry: boolean; uuid: boolean }>({ registry: false, uuid: false });
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reload = async () => {
      try {
        const { input, skipped: sk } = await loadDesignInput();
        const doc = buildDesignDocument(input);
        // 保守の案内 (一覧の食い違い・uuid 未保存)。取れなくても、要確認の表示は続ける
        const health = await mcpBridge.request("workspace.getHealth").then((r) => (r as { issues?: Array<{ code?: string }> }).issues ?? []).catch(() => []);
        if (!cancelled) {
          setMaintenance({ registry: health.some((i) => i.code === "registry-missing-file" || i.code === "registry-unregistered" || i.code === "registry-legacy-keys"), uuid: health.some((i) => i.code === "uuid-unsaved") });
          setIssues(doc.issues); setSkipped(sk); setSuppressed(doc.suppression?.suppressed.length ?? 0); setError(null);
          setEmpty(input.screens.length + input.flows.length + input.tables.length + (input.businessFlows?.length ?? 0) + (input.reports?.length ?? 0) === 0);
        }
      } catch (e) {
        if (!cancelled) setError(loadFailureText("設計を検査", e));
      }
    };
    // 保存が続けて起きても、読み直しは 1 回にまとめる
    const later = () => { clearTimeout(timer); timer = setTimeout(reload, 400); };
    reload();
    const unsubs = RELOAD_EVENTS.map((ev) => mcpBridge.onBroadcast(ev, later));
    const unsubStatus = mcpBridge.onStatusChange((s) => { if (s === "connected") later(); });
    return () => { cancelled = true; clearTimeout(timer); unsubs.forEach((u) => u()); unsubStatus(); };
  }, [reloadTick]);

  const counts = useMemo(() => ({
    error: (issues ?? []).filter((i) => i.severity === "error").length + skipped.length,
    warning: (issues ?? []).filter((i) => i.severity === "warning").length,
    info: (issues ?? []).filter((i) => i.severity === "info").length,
  }), [issues, skipped]);

  const breakdown = useMemo(() => issueBreakdown(issues ?? []), [issues]);
  const registryMismatch = maintenance.registry;
  const uuidUnsaved = maintenance.uuid;

  /** 保守の操作 (予行で件数を見せて、確認してから実行する)。書き込むのは、この確認のあとだけ */
  const runMaintenance = async (method: "workspace.repairRegistry" | "workspace.persistUuids", describe: (r: Record<string, unknown>) => string | null, done: string) => {
    setBusy(true);
    try {
      const plan = await mcpBridge.request(method, { apply: false }) as Record<string, unknown>;
      const text = describe(plan);
      if (!text) { showToast("直す対象はありませんでした", "info"); return; }
      if (!window.confirm(`${text}\n\n実行しますか?`)) return;
      await mcpBridge.request(method, { apply: true });
      showToast(done);
      setReloadTick((n) => n + 1);
    } catch (e) {
      reportFailure(e, "設計の要確認パネルの保守");
    } finally {
      setBusy(false);
    }
  };
  const repairRegistry = () => runMaintenance("workspace.repairRegistry", (r) => {
    const list = (v: unknown) => ((v as Array<{ kind: string; id: string }> | undefined) ?? []).map((x) => `${x.kind}:${x.id}`);
    const add = list(r.add), remove = list(r.remove);
    const removeKeys = ((r.removeKeys as string[] | undefined) ?? []);
    const show = (xs: string[]) => (xs.length > 8 ? `${xs.slice(0, 8).join("、")} ほか ${xs.length - 8} 件` : xs.join("、"));
    const refresh = ((r.refresh as Array<{ kind: string; id: string; fields: string[] }> | undefined) ?? []).map((x) => `${x.kind}:${x.id} (${x.fields.join("・")})`);
    return add.length + remove.length + removeKeys.length + refresh.length === 0 ? null
      : `プロジェクトの一覧 (harmony.json) を、ファイルに合わせて直します。\n\n一覧に足す (ファイルはあるが一覧に無い): ${add.length} 件${add.length ? `\n  ${show(add)}` : ""}\n一覧から外す (ファイルが無い): ${remove.length} 件${remove.length ? `\n  ${show(remove)}` : ""}${removeKeys.length ? `\n最上位から取り除く旧形式の項目 (v3 のスキーマに無い): ${removeKeys.join("、")}` : ""}${refresh.length ? `\n一覧の要約をテーブルのファイルに合わせて直す: ${refresh.length} 件\n  ${show(refresh)}` : ""}`;
  }, "一覧を直しました");
  const persistUuids = () => runMaintenance("workspace.persistUuids", (r) => {
    const n = (r.files as unknown[] | undefined)?.length ?? 0;
    return n === 0 ? null : `uuid がファイルに保存されていない設計 ${n} 件に、いま使っている値を書いて固定します (値は変わりません)。`;
  }, "uuid を固定しました");

  const top = useMemo(() => {
    const order = { error: 0, warning: 1, info: 2 } as const;
    return (issues ?? []).filter((i) => i.severity !== "info").sort((a, b) => order[a.severity] - order[b.severity]).slice(0, SHOWN);
  }, [issues]);

  if (error) return <div className="panel-error"><i className="bi bi-exclamation-triangle" /> {error}</div>;
  if (!issues) return <div style={{ padding: 8, color: "var(--hm-fg-muted)" }}>検査中…</div>;

  if (empty && skipped.length === 0) return <div className="design-issues-panel" data-testid="design-issues-panel" style={{ padding: 8, color: "var(--hm-fg-muted)" }}>設計がまだないため、検査するものがありません。</div>;

  const go = () => navigate(wsPath("/document"));
  const clean = counts.error === 0 && counts.warning === 0;

  return (
    <div className="design-issues-panel" data-testid="design-issues-panel" style={{ padding: 8 }}>
      <div style={{ display: "flex", gap: 14, alignItems: "baseline", flexWrap: "wrap" }}>
        {clean
          ? <span style={{ color: "var(--hm-success)", fontWeight: 600 }}><i className="bi bi-check-circle-fill me-1" />エラー・警告はありません</span>
          : <>
              <span data-testid="design-issues-error" style={{ color: SEV_COLOR.error, fontWeight: 600 }}><i className={`bi ${SEV_ICON.error} me-1`} />エラー {counts.error}</span>
              <span data-testid="design-issues-warning" style={{ color: SEV_COLOR.warning, fontWeight: 600 }}><i className={`bi ${SEV_ICON.warning} me-1`} />警告 {counts.warning}</span>
            </>}
        <span style={{ color: "var(--hm-fg-muted)", fontSize: "0.85rem" }}>情報 {counts.info}</span>
      </div>
      <div data-testid="design-issues-breakdown" style={{ marginTop: 6, display: "flex", gap: 10, flexWrap: "wrap", fontSize: "0.8rem" }}>
        {breakdown.map((b) => (
          <span key={b.label} data-testid={`design-issues-kind-${b.label}`} style={{ color: b.error > 0 ? SEV_COLOR.error : b.warning > 0 ? SEV_COLOR.warning : "var(--hm-fg-muted)" }} title={`${b.label}: エラー ${b.error} / 警告 ${b.warning}`}>
            {b.label} {b.error + b.warning}
          </span>
        ))}
      </div>
      {(registryMismatch || uuidUnsaved) && (
        <div style={{ marginTop: 8, display: "flex", gap: 8, flexWrap: "wrap" }}>
          {registryMismatch && (
            <button type="button" className="btn btn-sm btn-outline-secondary" disabled={busy} onClick={() => void repairRegistry()} data-testid="design-issues-repair-registry" title="プロジェクトの一覧 (harmony.json) とファイルの食い違いを直します">
              <i className="bi bi-wrench me-1" />一覧の食い違いを直す
            </button>
          )}
          {uuidUnsaved && (
            <button type="button" className="btn btn-sm btn-outline-secondary" disabled={busy} onClick={() => void persistUuids()} data-testid="design-issues-persist-uuids" title="ファイルに保存されていない uuid を、いま使っている値で固定します">
              <i className="bi bi-fingerprint me-1" />uuid を固定する
            </button>
          )}
        </div>
      )}
      {skipped.length > 0 && (
        <div style={{ marginTop: 6, fontSize: "0.8rem", color: SEV_COLOR.error }}>
          <i className="bi bi-file-earmark-x me-1" />読めないもの: {skipped.join(", ")}
        </div>
      )}
      {top.length > 0 && (
        <ul style={{ listStyle: "none", margin: "8px 0 0", padding: 0, fontSize: "0.82rem" }}>
          {top.map((i, k) => (
            <li key={k} style={{ display: "flex", gap: 6, padding: "2px 0" }}>
              <i className={`bi ${SEV_ICON[i.severity]}`} style={{ color: SEV_COLOR[i.severity], marginTop: 2 }} />
              <span>
                {i.ref && referrerRoute(i.ref)
                  ? <button type="button" className="dip-issue-link" onClick={() => navigate(wsPath(referrerRoute(i.ref!)!))} title="この設計を開く" data-testid="design-issue-link"><b>{i.section}</b></button>
                  : <b>{i.section}</b>}
                : {i.message}
              </span>
            </li>
          ))}
        </ul>
      )}
      {suppressed > 0 && (
        <div style={{ marginTop: 6, fontSize: "0.8rem", color: "var(--hm-fg-muted)" }} data-testid="design-issues-suppressed">
          <i className="bi bi-eye-slash me-1" />理由つきで抑制中 {suppressed} 件 (<button type="button" className="dip-issue-link" onClick={() => navigate(wsPath("/analysis"))}>設計の分析で見直す</button>)
        </div>
      )}
      <button type="button" className="dip-open" onClick={go} data-testid="design-issues-open">
        設計書で全件を見る{counts.error + counts.warning > SHOWN ? ` (ほか ${counts.error + counts.warning - SHOWN} 件)` : ""}
      </button>
    </div>
  );
}
