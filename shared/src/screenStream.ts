/**
 * 流し (SSE) の形と点検 (#1635 の 2 段目)。
 *
 * - 処理フローのアクションの応答 `responses[].stream`: 上流の流しを中継し、行ごとに手書きの関数を当てる
 * - 画面の `stream`: 流しにつなぎ、出来事ごとに値を置き換える・読み直す。切れたら間隔の読み直しに戻る
 *
 * 仕様: docs/spec/screen-layout.md §6.2
 */

/** 手書きの関数の置き場所 (#1659 の手書きの部品と同じ書き方) */
export interface HandwrittenFunctionRef {
  module: string;
  export?: string;
}

/** 処理フローのアクションの応答の流し */
export interface ResponseStream {
  relay: { systemRef: string; path: string };
  lineFilter?: HandwrittenFunctionRef;
  events?: string[];
  heartbeatSeconds?: number;
  maxDurationSeconds?: number;
}

export interface ScreenStreamSet {
  target: string;
  from: string;
}

export interface ScreenStreamOn {
  event: string;
  set?: ScreenStreamSet[];
  reload?: boolean;
}

/** 画面がつなぐ流しと、出来事ごとの描き直し */
export interface ScreenStream {
  processFlowId: string;
  actionId: string;
  on: ScreenStreamOn[];
  fallback?: { useRefreshInterval?: boolean; retryAfterSeconds?: number };
}

const NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const posInt = (v: unknown): boolean => typeof v === "number" && Number.isInteger(v) && v >= 1;

/** 手書きのファイルの置き場所の誤り (空・絶対の道・URL・アプリの外)。無ければ null */
export function modulePathProblem(module: unknown): string | null {
  const mod = typeof module === "string" ? module.trim() : "";
  if (!mod) return "置き場所 (module) がありません";
  if (/^[\\/]/.test(mod) || /^[a-z][a-z0-9+.-]*:/i.test(mod)) return `置き場所「${mod}」は、生成するアプリの根からの相対の道にしてください (絶対の道や URL は使えません)`;
  if (mod.split(/[\\/]/).includes("..")) return `置き場所「${mod}」が、アプリの外 (..) を指しています`;
  return null;
}

/** 応答の流しの誤り (文言の配列)。contentType は応答の欄なので、呼び出し側が渡す */
export function responseStreamProblems(stream: unknown, contentType?: string): string[] {
  if (!isRecord(stream)) return ["流しの形 (stream) が誤っています"];
  const out: string[] = [];
  const relay = stream.relay;
  if (!isRecord(relay)) out.push("流しに、中継する上流 (relay) がありません");
  else {
    if (typeof relay.systemRef !== "string" || !relay.systemRef.trim()) out.push("中継する上流の外部システム (relay.systemRef) がありません");
    if (typeof relay.path !== "string" || !relay.path.trim()) out.push("中継する上流の流しの道 (relay.path) がありません");
  }
  if (stream.lineFilter !== undefined) {
    if (!isRecord(stream.lineFilter)) out.push("行ごとの関数 (lineFilter) の形が誤っています");
    else {
      const p = modulePathProblem(stream.lineFilter.module);
      if (p) out.push(`行ごとの関数の${p}`);
      const ex = stream.lineFilter.export;
      if (ex !== undefined && (typeof ex !== "string" || !NAME.test(ex))) out.push(`行ごとの関数の名前 (export)「${String(ex)}」は、JavaScript の名前の形にしてください`);
    }
  }
  for (const k of ["heartbeatSeconds", "maxDurationSeconds"] as const) {
    if (stream[k] !== undefined && !posInt(stream[k])) out.push(`${k === "heartbeatSeconds" ? "ping の間隔" : "つながりの時間の上限"} (${k}) は 1 以上の整数 (秒) にしてください`);
  }
  if (contentType !== undefined && contentType.trim() && !/^text\/event-stream\b/i.test(contentType.trim())) out.push(`流しの応答の contentType「${contentType}」は text/event-stream にしてください`);
  return out;
}

/** 点検に渡す処理フローの最小の形 */
export interface StreamFlowLike {
  meta: { id: string };
  actions?: Array<{ id?: string; responses?: Array<{ stream?: unknown }> }>;
}

/** 応答の流しで流す出来事の名前 (アクションの流しの応答から。events を書いていなければ null = 照合しない) */
function streamEventsOf(action: { responses?: Array<{ stream?: unknown }> }): Set<string> | null {
  const names = new Set<string>();
  let listed = false;
  for (const r of action.responses ?? []) {
    if (isRecord(r.stream) && Array.isArray(r.stream.events)) { listed = true; for (const e of r.stream.events) if (typeof e === "string") names.add(e); }
  }
  return listed ? names : null;
}

/**
 * 画面の流しの誤り。severity つきで返す。
 * @param targets 置き換える先として使える ID (画面項目の ID と部品の ID)
 */
export function screenStreamProblems(stream: unknown, flows: readonly StreamFlowLike[], targets: ReadonlySet<string>, hasRefreshInterval: boolean): Array<{ severity: "error" | "warning" | "info"; message: string }> {
  const out: Array<{ severity: "error" | "warning" | "info"; message: string }> = [];
  if (!isRecord(stream)) return [{ severity: "error", message: "画面の流し (stream) の形が誤っています" }];
  const flowId = typeof stream.processFlowId === "string" ? stream.processFlowId : "";
  const actionId = typeof stream.actionId === "string" ? stream.actionId : "";
  const flow = flows.find((f) => f.meta.id === flowId);
  let events: Set<string> | null = null;
  if (!flowId) out.push({ severity: "error", message: "画面の流しに、つなぐ処理フロー (processFlowId) がありません" });
  else if (!flow) out.push({ severity: "warning", message: `画面の流しがつなぐ処理フロー「${flowId}」がありません` });
  else {
    const action = (flow.actions ?? []).find((a) => a.id === actionId);
    if (!actionId) out.push({ severity: "error", message: "画面の流しに、つなぐアクション (actionId) がありません" });
    else if (!action) out.push({ severity: "warning", message: `処理フロー「${flowId}」に、アクション「${actionId}」がありません (画面の流し)` });
    else if (!(action.responses ?? []).some((r) => isRecord(r.stream))) out.push({ severity: "warning", message: `処理フロー「${flowId}」のアクション「${actionId}」に、流し (stream) の応答がありません (画面の流し)` });
    else events = streamEventsOf(action);
  }
  const on = Array.isArray(stream.on) ? stream.on : [];
  if (on.length === 0) out.push({ severity: "error", message: "画面の流しに、出来事ごとの描き直し (on) がありません" });
  const seenEvents = new Set<string>();
  for (const o of on) {
    if (!isRecord(o) || typeof o.event !== "string" || !o.event.trim()) { out.push({ severity: "error", message: "画面の流しの描き直しに、出来事の名前 (event) がありません" }); continue; }
    const ev = o.event;
    if (seenEvents.has(ev)) out.push({ severity: "warning", message: `画面の流しで、出来事「${ev}」の描き直しが重なっています` });
    seenEvents.add(ev);
    if (events && !events.has(ev)) out.push({ severity: "warning", message: `出来事「${ev}」は、つなぐアクションの流しが流す出来事 (events) にありません` });
    const sets = Array.isArray(o.set) ? o.set : [];
    if (sets.length === 0 && o.reload !== true) out.push({ severity: "info", message: `出来事「${ev}」で、置き換える値 (set) も読み直し (reload) もありません` });
    for (const st of sets) {
      if (!isRecord(st)) continue;
      const target = typeof st.target === "string" ? st.target : "";
      if (!target) out.push({ severity: "error", message: `出来事「${ev}」の置き換える先 (target) がありません` });
      else if (!targets.has(target)) out.push({ severity: "warning", message: `出来事「${ev}」の置き換える先「${target}」が、画面項目にも部品にもありません` });
      if (typeof st.from !== "string" || !st.from.startsWith("$")) out.push({ severity: "error", message: `出来事「${ev}」の置き換えの元 (from) は $ で始まる道にしてください (例: $.payload.text)` });
    }
  }
  const fb = stream.fallback;
  if (isRecord(fb)) {
    if (fb.retryAfterSeconds !== undefined && !posInt(fb.retryAfterSeconds)) out.push({ severity: "error", message: "つなぎ直すまでの時間 (fallback.retryAfterSeconds) は 1 以上の整数 (秒) にしてください" });
  }
  const useRefresh = !isRecord(fb) || fb.useRefreshInterval !== false;
  if (useRefresh && !hasRefreshInterval) out.push({ severity: "info", message: "流しにつながっていない間の読み直しの間隔 (refreshIntervalSeconds) がありません。つながるまで値が新しくなりません" });
  return out;
}
