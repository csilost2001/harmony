/**
 * 「基本だけ」のメニューで隠す区分に、設計が 1 件でもあるか (#1766)。あれば、その項目をメニューに出す。
 * メニューを開いたときに、種類ごとに 1 回ずつ尋ねる (設計を 1 件ずつは尋ねない)。答えはワークスペースごとに覚え、次に開いたときに読み直す。
 */
import { mcpBridge } from "../mcp/mcpBridge";
import { loadRawProject } from "./flowStore";
import { listBusinessFlows } from "./businessFlowStore";
import { listReports } from "./reportStore";

/** 区分の項目 (menuItems の id) → 件数 */
export type MenuDesignCounts = Record<string, number>;

/** 件数から、設計がある項目の id の集まり */
export function itemsWithDesigns(counts: MenuDesignCounts): Set<string> {
  return new Set(Object.entries(counts).filter(([, n]) => n > 0).map(([id]) => id));
}

const cache = new Map<string, MenuDesignCounts>();

export function cachedMenuDesignCounts(wsId: string | undefined): MenuDesignCounts {
  return (wsId && cache.get(wsId)) || {};
}

/** 隠す区分の件数を読む。読めなかった種類は 0 にせず、前に読んだ値のまま (見落としを増やさない) */
export async function loadMenuDesignCounts(wsId: string | undefined): Promise<MenuDesignCounts> {
  const prev = cachedMenuDesignCounts(wsId);
  const safe = async (id: string, f: () => Promise<number>): Promise<[string, number]> => {
    try { return [id, await f()]; } catch { return [id, prev[id] ?? 0]; }
  };
  const entries = await Promise.all([
    safe("section-screen-parts", async () => {
      const raw = await loadRawProject();
      const layouts = raw.entities?.pageLayouts?.length ?? 0;
      const gadgets = (raw.entities?.screens ?? []).filter((s) => (s as { purpose?: string }).purpose === "gadget").length;
      return layouts + gadgets;
    }),
    safe("business-flow-list", async () => (await listBusinessFlows()).length),
    safe("report-list", async () => (await listReports()).length),
    safe("markers", async () => {
      const r = (await mcpBridge.request("listAllMarkers", { unresolvedOnly: true })) as { items?: unknown[] } | null;
      return r?.items?.length ?? 0;
    }),
  ]);
  const counts = Object.fromEntries(entries);
  if (wsId) cache.set(wsId, counts);
  return counts;
}
