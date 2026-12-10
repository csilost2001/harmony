/**
 * 流し (SSE) の形と点検 (#1635 の 2 段目)。
 *
 * - 処理フローのアクションの応答 `responses[].stream`: 上流の流しを中継し、行ごとに手書きの関数を当てる
 * - 画面の `stream`: 流しにつなぎ、出来事ごとに値を置き換える・読み直す。切れたら間隔の読み直しに戻る
 *
 * 仕様: docs/spec/screen-layout.md §6.2
 */

import { responseRedactionProblems, type ResponseRedaction } from "./responseRedaction.js";

/** 手書きの関数の置き場所 (#1659 の手書きの部品と同じ書き方) */
export interface HandwrittenFunctionRef {
  module: string;
  export?: string;
}

/** 処理フローのアクションの応答の流し */
/** 定期的に表を読み、見る列の組が変わったら出来事を出す源 (#1673) */
export interface ResponseStreamPollSource {
  event: string;
  tableId: string;
  where?: string;
  watchColumns: string[];
  intervalSeconds: number;
  payload?: Record<string, string>;
  closeOnChange?: { column: string; reason: string };
}

export interface ResponseStream {
  /** redaction: 行ごとの関数より先に当てる伏せ字 (#1653) */
  relay: { systemRef: string; path: string; query?: Record<string, string>; redaction?: ResponseRedaction };
  sources?: ResponseStreamPollSource[];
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
  /** つなぐ道の問い合わせ (#1673)。値は定数・@route.<名前>・@item.<画面項目> */
  query?: Record<string, string>;
  /** つながっているか (真偽) を渡す先 (#1673) */
  liveTarget?: string;
  fallback?: { useRefreshInterval?: boolean; retryAfterSeconds?: number };
}

const NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const QUERY_NAME = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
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

/** 道の中の `:名前` */
export function routeParams(path: unknown): string[] {
  return typeof path === "string" ? [...path.matchAll(/:([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1]) : [];
}

/**
 * 応答の流しの誤り (文言の配列)。contentType は応答の欄なので、呼び出し側が渡す。
 * actionPath (アクションの経路) を渡すと、上流の道の `:名前` が経路にあるかも見る
 */
export function responseStreamProblems(stream: unknown, contentType?: string, actionPath?: string): string[] {
  if (!isRecord(stream)) return ["流しの形 (stream) が誤っています"];
  const out: string[] = [];
  const relay = stream.relay;
  if (!isRecord(relay)) out.push("流しに、中継する上流 (relay) がありません");
  else {
    if (typeof relay.systemRef !== "string" || !relay.systemRef.trim()) out.push("中継する上流の外部システム (relay.systemRef) がありません");
    if (typeof relay.path !== "string" || !relay.path.trim()) out.push("中継する上流の流しの道 (relay.path) がありません");
    else if (actionPath !== undefined) {
      const have = new Set(routeParams(actionPath));
      for (const p of routeParams(relay.path)) if (!have.has(p)) out.push(`上流の流しの道の「:${p}」が、アクションの経路 (${actionPath}) にありません`);
    }
  }
  if (isRecord(relay) && relay.query !== undefined) {
    if (!isRecord(relay.query)) out.push("上流の問い合わせ (relay.query) の形が誤っています (名前 → 式)");
    else for (const [k, v] of Object.entries(relay.query)) {
      if (!QUERY_NAME.test(k)) out.push(`上流の問い合わせの名前「${k}」は、英数字と _ . - にしてください`);
      if (typeof v !== "string" || !v.trim()) out.push(`上流の問い合わせ「${k}」の値 (式) がありません`);
      // 値は式なので、引用符の無い文字 (tail など) は変数の名前と読まれる。文字の定数なら 'tail' と書く
      else if (/^[A-Za-z_][A-Za-z0-9_-]*$/.test(v.trim()) && !["true", "false", "null"].includes(v.trim())) out.push(`上流の問い合わせ「${k}」の値「${v}」は式として読まれます。文字の定数なら '${v.trim()}' と引用符で囲んでください`);
    }
  }
  // 上流の行の伏せ字 (#1653)
  if (isRecord(relay) && relay.redaction !== undefined) for (const m of responseRedactionProblems(relay.redaction)) out.push(`上流の行の${m.startsWith("応答の伏せ字") ? m.replace("応答の伏せ字 (responseRedaction)", "伏せ字 (relay.redaction)").replace(/^応答の伏せ字/, "伏せ字") : `伏せ字: ${m}`}`);
  if (stream.sources !== undefined) {
    if (!Array.isArray(stream.sources)) out.push("定期的に読む源 (sources) の形が誤っています");
    else {
      const listed = Array.isArray(stream.events) ? new Set(stream.events.filter((e): e is string => typeof e === "string")) : null;
      stream.sources.forEach((src, i) => {
        const at = `定期的に読む源 ${i + 1}`;
        if (!isRecord(src)) { out.push(`${at} の形が誤っています`); return; }
        const ev = typeof src.event === "string" ? src.event.trim() : "";
        if (!ev) out.push(`${at} に、出す出来事の名前 (event) がありません`);
        else if (listed && !listed.has(ev)) out.push(`${at} の出来事「${ev}」が、流す出来事 (events) にありません`);
        if (typeof src.tableId !== "string" || !src.tableId.trim()) out.push(`${at} に、読む表 (tableId) がありません`);
        if (!Array.isArray(src.watchColumns) || src.watchColumns.length === 0) out.push(`${at} に、変わったかを見る列 (watchColumns) がありません`);
        if (!posInt(src.intervalSeconds)) out.push(`${at} の読む間隔 (intervalSeconds) は 1 以上の整数 (秒) にしてください`);
        if (src.closeOnChange !== undefined && !(isRecord(src.closeOnChange) && typeof src.closeOnChange.column === "string" && src.closeOnChange.column && typeof src.closeOnChange.reason === "string" && src.closeOnChange.reason)) out.push(`${at} の閉じる条件 (closeOnChange) には、列 (column) と理由 (reason) が要ります`);
      });
    }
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
  actions?: Array<{ id?: string; httpRoute?: { path?: string }; inputs?: Array<{ name?: string }>; responses?: Array<{ stream?: unknown }> }>;
}

export interface ScreenStreamCheckOptions {
  /** 画面に読み直しの間隔 (refreshIntervalSeconds) があるか */
  hasRefreshInterval: boolean;
  /** 画面の経路 (アクションの経路の `:名前` を埋められるかを見る) */
  screenPath?: string;
  /** 画面項目の ID (問い合わせの @item.<ID> を照らす。省くと置き換え先の集合で照らす) */
  itemIds?: ReadonlySet<string>;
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
 * @param targets 置き換える先として使える ID (画面項目の ID と部品の ID)。部品の差し込み口は「部品の ID.差し込み口の ID」で書けて、部品の ID で照らす
 */
export function screenStreamProblems(stream: unknown, flows: readonly StreamFlowLike[], targets: ReadonlySet<string>, opts: ScreenStreamCheckOptions): Array<{ severity: "error" | "warning" | "info"; message: string }> {
  const { hasRefreshInterval, screenPath, itemIds } = opts;
  let actionInputs: Set<string> | null = null;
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
    else {
      events = streamEventsOf(action);
      // 入力の無いアクションは、空の入力として照らす (画面が送っても受け取らない)
      actionInputs = new Set((Array.isArray(action.inputs) ? action.inputs : []).map((x) => (x && typeof x.name === "string" ? x.name : "")).filter(Boolean));
      const path = action.httpRoute?.path;
      if (typeof path !== "string" || !path.trim()) out.push({ severity: "warning", message: `処理フロー「${flowId}」のアクション「${actionId}」に経路 (httpRoute) がありません。画面がつなぐ道を決められません (画面の流し)` });
      else if (screenPath !== undefined) {
        const have = new Set(routeParams(screenPath));
        for (const p of routeParams(path)) if (!have.has(p)) out.push({ severity: "warning", message: `つなぐ道 (${path}) の「:${p}」が、画面の経路 (${screenPath || "なし"}) にありません。生成で値を埋められません` });
      }
    }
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
      else if (!targets.has(target) && !targets.has(target.split(".")[0])) out.push({ severity: "warning", message: `出来事「${ev}」の置き換える先「${target}」が、画面項目にも部品にもありません` });
      if (typeof st.from !== "string" || !st.from.startsWith("$")) out.push({ severity: "error", message: `出来事「${ev}」の置き換えの元 (from) は $ で始まる道にしてください (例: $.status)` });
    }
  }
  // つなぐ道の問い合わせ (#1673): 定数・@route.<画面の経路の :名前>・@item.<画面項目>
  if (stream.query !== undefined) {
    if (!isRecord(stream.query)) out.push({ severity: "error", message: "画面の流しの問い合わせ (query) の形が誤っています (名前 → 値)" });
    else {
      const routeNames = screenPath !== undefined ? new Set(routeParams(screenPath)) : null;
      for (const [k, v] of Object.entries(stream.query)) {
        if (!QUERY_NAME.test(k)) out.push({ severity: "error", message: `画面の流しの問い合わせの名前「${k}」は、英数字と _ . - にしてください` });
        else if (actionInputs && !actionInputs.has(k)) out.push({ severity: "warning", message: `画面の流しの問い合わせ「${k}」を、つなぐアクションの入力 (inputs) が受け取りません` });
        if (typeof v !== "string" || !v.trim()) { out.push({ severity: "error", message: `画面の流しの問い合わせ「${k}」の値がありません` }); continue; }
        if (!v.startsWith("@")) continue;
        const route = /^@route\.([A-Za-z_][A-Za-z0-9_]*)$/.exec(v);
        const item = /^@item\.([A-Za-z_][A-Za-z0-9_]*)$/.exec(v);
        if (route) { if (routeNames && !routeNames.has(route[1])) out.push({ severity: "warning", message: `画面の流しの問い合わせ「${k}」の ${v} が、画面の経路 (${screenPath || "なし"}) にありません` }); }
        else if (item) { if (!(itemIds ?? targets).has(item[1])) out.push({ severity: "warning", message: `画面の流しの問い合わせ「${k}」の ${v} の画面項目がありません` }); }
        else out.push({ severity: "error", message: `画面の流しの問い合わせ「${k}」の値「${v}」は使えません (定数・@route.<名前>・@item.<画面項目> のどれか)` });
      }
    }
  }
  if (stream.liveTarget !== undefined) {
    const lt = typeof stream.liveTarget === "string" ? stream.liveTarget : "";
    if (!lt) out.push({ severity: "error", message: "つながりの様子を渡す先 (liveTarget) が空です" });
    else if (!targets.has(lt) && !targets.has(lt.split(".")[0])) out.push({ severity: "warning", message: `つながりの様子を渡す先「${lt}」が、画面項目にも部品にもありません` });
  }
  const fb = stream.fallback;
  if (isRecord(fb)) {
    if (fb.retryAfterSeconds !== undefined && !posInt(fb.retryAfterSeconds)) out.push({ severity: "error", message: "つなぎ直すまでの時間 (fallback.retryAfterSeconds) は 1 以上の整数 (秒) にしてください" });
  }
  const useRefresh = !isRecord(fb) || fb.useRefreshInterval !== false;
  if (useRefresh && !hasRefreshInterval) out.push({ severity: "info", message: "流しにつながっていない間の読み直しの間隔 (refreshIntervalSeconds) がありません。つながるまで値が新しくなりません" });
  return out;
}

/**
 * 画面項目・部品の ID の改名に、流しの置き換え先 (`target`) を追従させる。
 * 「部品の ID.差し込み口の ID」の形は、部品の ID の部分だけ置き換える。形が崩れた流しは、そのまま返す
 */
export function renameStreamTargets<T>(stream: T, map: Readonly<Record<string, string>>): { stream: T; count: number } {
  if (!isRecord(stream) || !Array.isArray(stream.on)) return { stream, count: 0 };
  let count = 0;
  const on = stream.on.map((o) => {
    if (!isRecord(o) || !Array.isArray(o.set)) return o;
    return { ...o, set: o.set.map((st) => {
      if (!isRecord(st) || typeof st.target !== "string") return st;
      const [base, ...rest] = st.target.split(".");
      const next = map[st.target] ?? (map[base] !== undefined ? [map[base], ...rest].join(".") : undefined);
      if (next === undefined || next === st.target) return st;
      count++;
      return { ...st, target: next };
    }) };
  });
  const renameOne = (t: string): string | undefined => {
    const [base, ...rest] = t.split(".");
    return map[t] ?? (map[base] !== undefined ? [map[base], ...rest].join(".") : undefined);
  };
  let extra: Record<string, unknown> = {};
  if (typeof stream.liveTarget === "string") {
    const next = renameOne(stream.liveTarget);
    if (next !== undefined && next !== stream.liveTarget) { extra = { ...extra, liveTarget: next }; count++; }
  }
  if (isRecord(stream.query)) {
    let changed = false;
    const query = Object.fromEntries(Object.entries(stream.query).map(([k, v]) => {
      const m = typeof v === "string" ? /^@item\.(.+)$/.exec(v) : null;
      if (m && map[m[1]] !== undefined && map[m[1]] !== m[1]) { changed = true; count++; return [k, `@item.${map[m[1]]}`]; }
      return [k, v];
    }));
    if (changed) extra = { ...extra, query };
  }
  return { stream: (count ? { ...stream, on, ...extra } : stream) as T, count };
}

/**
 * 原本の流しを、編集できる形にそろえる (AI や手書きで形が崩れていても落ちないように)。
 * 物でなければ undefined。on・set が配列でなければ空、文字でない欄は空文字にする
 */
export function normalizeScreenStream(v: unknown): ScreenStream | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const r = v as Record<string, unknown>;
  const str = (x: unknown) => (typeof x === "string" ? x : "");
  const on: ScreenStreamOn[] = (Array.isArray(r.on) ? r.on : []).filter((o): o is Record<string, unknown> => typeof o === "object" && o !== null && !Array.isArray(o)).map((o) => {
    const set = Array.isArray(o.set) ? o.set.filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null).map((x) => ({ target: str(x.target), from: str(x.from) })) : undefined;
    return { event: str(o.event), ...(set && set.length ? { set } : {}), ...(o.reload === true ? { reload: true } : {}) };
  });
  const fb = typeof r.fallback === "object" && r.fallback !== null && !Array.isArray(r.fallback) ? (r.fallback as ScreenStream["fallback"]) : undefined;
  const query = typeof r.query === "object" && r.query !== null && !Array.isArray(r.query) ? Object.fromEntries(Object.entries(r.query as Record<string, unknown>).map(([k, v]) => [k, str(v)])) : undefined;
  return { processFlowId: str(r.processFlowId), actionId: str(r.actionId), on, ...(query ? { query } : {}), ...(typeof r.liveTarget === "string" ? { liveTarget: r.liveTarget } : {}), ...(fb ? { fallback: fb } : {}) };
}
