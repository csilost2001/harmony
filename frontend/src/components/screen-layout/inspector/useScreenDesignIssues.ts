/**
 * 右の詳細の「チェック」が出す、設計の点検 (designer__check_design・設計の分析の要確認と同じ点検) のうち、この画面の分 (#1768 仕様 2.2)。
 *
 * - 設計の入力は backend から 1 回でまとめて読む (設計ごとに尋ねない)。保存・AI の書き込みの知らせで読み直す
 * - この画面は、編集中の中身 (項目・配置・流し) に差し替えて点検する (保存していない変更の指摘も、すぐ出る)。打つたびに走らせず、止まってから点検する
 * - 読めないときは空 (画面の点検は、右の詳細が今の中身から出すので、何も出なくなることはない)
 */
import { useEffect, useState } from "react";
import { buildDesignDocument, type DesignDocInput, type DocIssue } from "@harmony/shared";
import { mcpBridge } from "../../../mcp/mcpBridge";
import { loadDesignInput } from "../../document/loadDesignInput";

const RELOAD_EVENTS = ["projectChanged", "screenChanged", "processFlowChanged", "tableChanged", "layoutComponentsChanged", "designCheckChanged"] as const;
/** 打つのが止まってから点検するまで (全体の点検は重いので、打つたびには走らせない) */
const SETTLE_MS = 700;

export function useScreenDesignIssues(screenId: string, current: { items?: unknown; layout?: unknown; stream?: unknown } | null | undefined, enabled: boolean): { issues: DocIssue[]; loading: boolean } {
  const [input, setInput] = useState<DesignDocInput | null>(null);
  const [issues, setIssues] = useState<DocIssue[]>([]);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    loadDesignInput().then(({ input: x }) => { if (alive) setInput(x); }).catch(() => { if (alive) { setInput(null); setLoading(false); } });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const later = () => { clearTimeout(timer); timer = setTimeout(() => setTick((n) => n + 1), 400); };
    const unsubs = RELOAD_EVENTS.map((ev) => mcpBridge.onBroadcast(ev, later));
    return () => { alive = false; clearTimeout(timer); unsubs.forEach((u) => u()); };
  }, [enabled, tick]);

  useEffect(() => {
    if (!enabled || !input) return;
    const timer = setTimeout(() => {
      try {
        const cur = current;
        const screens = input.screens.map((s) => (s.id === screenId && cur ? { ...s, items: cur.items, layout: cur.layout ?? undefined, stream: cur.stream ?? undefined } as typeof s : s));
        const doc = buildDesignDocument({ ...input, screens });
        setIssues(doc.issues.filter((i) => i.ref?.kind === "screen" && i.ref.id === screenId));
      } catch (e) {
        console.warn("[useScreenDesignIssues] 設計の点検に失敗 (画面の点検だけを出します)", e);
        setIssues([]);
      } finally {
        setLoading(false);
      }
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [enabled, input, screenId, current]);

  return { issues, loading };
}
