/**
 * 最近編集したものパネル
 *
 * サーバー側ファイルの mtime を取得し、画面 / テーブル / 処理フローを
 * 横断した更新日時降順リストを表示。クリックで該当エディタを開く。
 */
import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { mcpBridge } from "../../../mcp/mcpBridge";
import { loadFailureText } from "../../../utils/errorText";
import { useReportPanelEmpty } from "../panelEmpty";

const MAX_ITEMS = 10;

interface RecentItem {
  kind: "screen" | "table" | "processFlow";
  id: string;
  name: string;
  mtime: number;
  route: string;
}

const KIND_META: Record<RecentItem["kind"], { label: string; icon: string; color: string; route: (id: string) => string }> = {
  screen: { label: "画面", icon: "bi-window", color: "color-mix(in srgb, var(--hm-hue-blue) 80%, var(--hm-fg))", route: (id) => `/screen/design/${id}` },
  table: { label: "テーブル", icon: "bi-table", color: "color-mix(in srgb, var(--hm-hue-blue) 80%, var(--hm-fg))", route: (id) => `/table/edit/${id}` },
  processFlow: { label: "処理フロー", icon: "bi-lightning-charge", color: "color-mix(in srgb, var(--hm-hue-orange) 80%, var(--hm-fg))", route: (id) => `/process-flow/edit/${id}` },
};

function formatRelative(mtime: number, now: number): string {
  const diff = now - mtime;
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return `${sec} 秒前`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} 分前`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} 時間前`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day} 日前`;
  return new Date(mtime).toLocaleDateString();
}

/** 最近編集した設計 (backend が更新時刻の新しい順に 1 回で返す。設計ごとに更新時刻を尋ねない) */
async function fetchAll(): Promise<RecentItem[]> {
  const res = await mcpBridge.request("recentEdits", { limit: MAX_ITEMS }) as { items?: Array<{ kind: RecentItem["kind"]; id: string; name: string; mtime: number }> } | null;
  return (res?.items ?? []).map((r) => ({ kind: r.kind, id: r.id, name: r.name, mtime: r.mtime, route: KIND_META[r.kind].route(r.id) }));
}

export function RecentEditsPanel() {
  const navigate = useNavigate();
  const [items, setItems] = useState<RecentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const reload = useCallback(async () => {
    try {
      const list = await fetchAll();
      setItems(list);
      setError(null);
    } catch (e) {
      setError(loadFailureText("最近の編集を取得", e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // 初回 mount の reload は async IIFE で await を挟み、effect body 内同期 setState を回避する
    // (react-hooks/set-state-in-effect #1385)。broadcast / status callback として reload を
    // 渡す経路は effect body の外 (callback 内) で setState されるため警告対象外。
    let cancelled = false;
    void (async () => {
      await reload();
      if (cancelled) return;
    })();
    const unsubProject = mcpBridge.onBroadcast("projectChanged", reload);
    const unsubScreen = mcpBridge.onBroadcast("screenChanged", reload);
    const unsubTable = mcpBridge.onBroadcast("tableChanged", reload);
    const unsubAction = mcpBridge.onBroadcast("processFlowChanged", reload);
    const unsubStatus = mcpBridge.onStatusChange((s) => {
      if (s === "connected") void reload();
    });
    // 相対時間を 30 秒毎に更新 (setNow は interval callback 内で呼ばれるため effect body 外)
    const tid = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      cancelled = true;
      unsubProject();
      unsubScreen();
      unsubTable();
      unsubAction();
      unsubStatus();
      clearInterval(tid);
    };
  }, [reload]);

  useReportPanelEmpty(error || loading ? null : items.length === 0);
  if (error) {
    return <div className="panel-error"><i className="bi bi-exclamation-triangle" /> {error}</div>;
  }

  if (loading) {
    return <div className="recent-loading"><i className="bi bi-hourglass" /> 読み込み中...</div>;
  }

  if (items.length === 0) {
    return (
      <div className="recent-empty">
        <i className="bi bi-inbox" />
        <span>最近編集した設計はまだありません。画面・テーブル・処理フローを作って保存すると、ここに出ます。</span>
      </div>
    );
  }

  return (
    <ul className="recent-list" tabIndex={0} aria-label="最近の編集">{/* スクロールする一覧に、キーボードでも入れるようにする (#1611) */}
      {items.map((it) => {
        const meta = KIND_META[it.kind];
        return (
          <li
            key={`${it.kind}:${it.id}`}
            className="recent-row"
            onClick={() => navigate(it.route)}
            title={`${meta.label}: ${it.name}`}
          >
            <i className={`bi ${meta.icon} recent-icon`} style={{ color: meta.color }} />
            <div className="recent-body">
              <div className="recent-name">{it.name}</div>
              <div className="recent-meta">
                <span className="recent-kind">{meta.label}</span>
                <span className="recent-time">{formatRelative(it.mtime, now)}</span>
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
