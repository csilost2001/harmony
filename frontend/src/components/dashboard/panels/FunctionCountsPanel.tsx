/**
 * 機能別定義数パネル
 *
 * プロジェクト内の主要リソース（画面 / テーブル / 処理フロー / FK 関係）の
 * 総数を集計してカード形式で表示する。
 */
import { useEffect, useState } from "react";
import { fetchFunctionCounts, type FunctionCounts } from "../../../store/listLoaders";
import { mcpBridge } from "../../../mcp/mcpBridge";
import { loadFailureText } from "../../../utils/errorText";

const INITIAL: FunctionCounts = { screens: 0, tables: 0, processFlows: 0, foreignKeys: 0 };

export function FunctionCountsPanel() {
  const [counts, setCounts] = useState<FunctionCounts>(INITIAL);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    const reload = async () => {
      try {
        const c = await fetchFunctionCounts();
        if (!cancelled) {
          setCounts(c);
          setError(null);
        }
      } catch (e) {
        if (!cancelled) setError(loadFailureText("機能ごとの件数を集計", e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    reload();

    // プロジェクト変更 / テーブル変更 / 処理フロー変更で再集計
    const unsubProject = mcpBridge.onBroadcast("projectChanged", reload);
    const unsubTable = mcpBridge.onBroadcast("tableChanged", reload);
    const unsubAction = mcpBridge.onBroadcast("processFlowChanged", reload);
    const unsubStatus = mcpBridge.onStatusChange((s) => {
      if (s === "connected") reload();
    });

    return () => {
      cancelled = true;
      unsubProject();
      unsubTable();
      unsubAction();
      unsubStatus();
    };
  }, []);

  if (error) {
    return <div className="panel-error"><i className="bi bi-exclamation-triangle" /> {error}</div>;
  }

  const items: Array<{ label: string; value: number; icon: string; color: string }> = [
    { label: "画面", value: counts.screens, icon: "bi-window", color: "color-mix(in srgb, var(--hm-hue-blue) 80%, var(--hm-fg))" },
    { label: "テーブル", value: counts.tables, icon: "bi-table", color: "color-mix(in srgb, var(--hm-hue-blue) 80%, var(--hm-fg))" },
    { label: "処理フロー", value: counts.processFlows, icon: "bi-lightning-charge", color: "color-mix(in srgb, var(--hm-hue-orange) 80%, var(--hm-fg))" },
    { label: "FK 関係", value: counts.foreignKeys, icon: "bi-share", color: "color-mix(in srgb, var(--hm-hue-green) 80%, var(--hm-fg))" },
  ];

  return (
    <div className="function-counts-panel">
      {items.map((it) => (
        <div key={it.label} className="count-card" style={{ borderLeftColor: it.color }}>
          <i className={`bi ${it.icon}`} style={{ color: it.color }} />
          <div className="count-body">
            <div className="count-value">{loading ? "…" : it.value}</div>
            <div className="count-label">{it.label}</div>
          </div>
        </div>
      ))}
    </div>
  );
}
