/**
 * 画面の動きと結びの点検 (#1768。仕様 docs/spec/screen-unified-editor.md 2.3.3・5.1・5.3)。純粋関数で、書き込まない。
 *
 * 入力の項目の結び (どれも情報。入力 `in` の項目だけを見る。表示・入力と表示の項目には新しい知らせを出さない)
 * - (1) 列に結んだ入力の項目の表ごとに、その画面のどのイベントの処理 (呼ぶ共通処理もたどる) も、その表を追加・更新していない
 * - (2) 呼ぶアクションが、項目の値 (渡す値で受けた入力) を、結びと同じ表の別の列に書く (SQL から読み取れるときだけ。結んだ列にも書くなら知らせない)
 * - (3) ビューの列・計算式・カタログを、入力の項目に結んでいる
 *
 * ボタンの「終わったら」(部品の `props.screenRef`。ボタンの項目にイベントがあるときは「処理が成功して終わったあとに移る画面」)
 * - 呼ぶアクションの最上位 (分岐の外) に画面遷移の工程があり、行き先が違う (警告。処理フローの遷移が先で、終わったらは使われない)
 * - 同じ行き先 (情報「重なっています」)・画面遷移の工程が分岐の中だけ (情報「道によって移る画面が違います」)
 * - イベントと行き先の両方を持つボタン (情報。前の版では、この行き先の意味が決まっていなかった)
 *
 * 文の終わりの `(binding)` / `(props.screenRef)` は欄のキー。機械向けの文 (`detail`) にだけ残り、位置の `location.field` になる
 * (screenEditorTerms.ts の `issueFieldKey` → `screenItemFieldTarget` で飛び先を引く。#1785)。
 */
import { attachIssueKind } from "./issueKinds.js";
import type { DesignDocInput, DocFlow, DocIssue, DocScreen, DocScreenItem, DocTable } from "../designDocument.js";
import type { FlowStep } from "../flowStructure.js";
import { expandLayout } from "../layoutComponents.js";
import { textOrEmpty } from "../multilineText.js";
import { walkLayout, type LayoutNode } from "../screenLayout.js";
import { SCREEN_ITEM_BINDING_KIND_LABELS } from "../screenEditorTerms.js";
import { forEachStep } from "./common.js";
import { stripFieldPaths, withText } from "./issueText.js";

type DocAction = DocFlow["actions"][number];

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const arr = <T = unknown>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** 表を読むだけの DB の操作。ほかの操作 (追加・更新・MERGE・拡張の操作) は、書くとみなす (知らせを誤って出さないため) */
const NOT_WRITE_OPS = new Set(["SELECT", "DELETE", "LOCK"]);
/** 入力の項目には使わない結び */
const NOT_INPUT_BINDINGS = new Set(["viewColumn", "expression", "catalog"]);

const quote = (s: string) => `「${s}」`;
const listNames = (names: string[], max = 5) => names.slice(0, max).map(quote).join("") + (names.length > max ? ` ほか ${names.length - max} 件` : "");

/** イベントが呼ぶアクション。アクションの ID が無い処理フローは、アクションが 1 つならそれ、2 つ以上なら全部 (どれか決められないので広く見る) */
function eventActions(flow: DocFlow | undefined, actionId: string | undefined): DocAction[] {
  if (!flow) return [];
  if (actionId) return flow.actions.filter((a) => a.id === actionId);
  return flow.actions;
}

/** 文字列の中を、括弧の外の `,` で分ける (SQL の値の並び用) */
function splitTopLevel(s: string): string[] {
  const out: string[] = [];
  let depth = 0, from = 0, q: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === q) q = null; continue; }
    if (ch === "'" || ch === '"') { q = ch; continue; }
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (ch === "," && depth === 0) { out.push(s.slice(from, i).trim()); from = i + 1; }
  }
  const last = s.slice(from).trim();
  if (last) out.push(last);
  return out;
}

/** `(` の位置から、対になる `)` までの中身と、`)` の次の位置。対が無ければ null (長さに比例する 1 回の走査) */
function parenBody(s: string, open: number): { body: string; end: number } | null {
  let depth = 0, q: string | null = null;
  for (let i = open; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === q) q = null; continue; }
    if (ch === "'" || ch === '"') { q = ch; continue; }
    if (ch === "(") depth++;
    else if (ch === ")") { depth--; if (depth === 0) return { body: s.slice(open + 1, i), end: i + 1 }; }
  }
  return null;
}

const isSpace = (ch: string | undefined) => ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f" || ch === "\v";
const isIdentChar = (ch: string | undefined) => !!ch && /[\w."]/.test(ch);
const skipSpace = (s: string, i: number) => { while (i < s.length && isSpace(s[i])) i++; return i; };
/** i から続く名前 (英数字・`_`・`.`・`"`) と、その次の位置 */
const readIdent = (s: string, i: number): [string, number] => { let j = i; while (j < s.length && isIdentChar(s[j])) j++; return [s.slice(i, j), j]; };
const unquoteIdent = (s: string) => { const t = s.trim(); return (t.length >= 2 && t.startsWith('"') && t.endsWith('"') ? t.slice(1, -1) : t).toLowerCase(); };

/** SET の並びの終わり: 括弧と文字列の外にある、前が空白の WHERE / RETURNING / FROM (長さに比例する 1 回の走査) */
function setListEnd(s: string, from: number): number {
  let depth = 0, q: string | null = null;
  for (let i = from; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === q) q = null; continue; }
    if (ch === "'" || ch === '"') { q = ch; continue; }
    if (ch === "(") { depth++; continue; }
    if (ch === ")") { depth--; continue; }
    if (depth !== 0 || !isSpace(s[i - 1]) || isIdentChar(s[i - 1])) continue;
    for (const kw of ["WHERE", "RETURNING", "FROM"]) {
      if (s.length - i >= kw.length && s.slice(i, i + kw.length).toUpperCase() === kw && !isIdentChar(s[i + kw.length])) return i;
    }
  }
  return s.length;
}

/**
 * SQL の追加・更新で、列 → 値の式 の組を読む。読み取れない書き方 (追加の SELECT・列を書かない追加・WITH など) は null。
 * 例: `INSERT INTO t (a, b) VALUES (@x, COALESCE(@y, 0))` → [[a, @x], [b, COALESCE(@y, 0)]]
 * 正規表現の後戻りを使わず、SQL の長さに比例する時間で読む (長い SQL でも遅くならない)。
 */
export function sqlColumnAssignments(sqlText: string): Array<[string, string]> | null {
  const sql = sqlText.replace(/--[^\n]*/g, " ");
  let i = skipSpace(sql, 0);
  let w: string;
  [w, i] = readIdent(sql, i);
  const verb = w.toUpperCase();
  if (verb === "INSERT") {
    i = skipSpace(sql, i); [w, i] = readIdent(sql, i);
    if (w.toUpperCase() !== "INTO") return null;
    i = skipSpace(sql, i); [w, i] = readIdent(sql, i);
    if (!w) return null;
    i = skipSpace(sql, i);
    if (sql[i] !== "(") return null;
    const cols = parenBody(sql, i);
    if (!cols) return null;
    i = skipSpace(sql, cols.end); [w, i] = readIdent(sql, i);
    if (w.toUpperCase() !== "VALUES") return null;
    i = skipSpace(sql, i);
    if (sql[i] !== "(") return null;
    const vals = parenBody(sql, i);
    if (!vals) return null;
    const c = splitTopLevel(cols.body), x = splitTopLevel(vals.body);
    if (!c.length || c.length !== x.length) return null;
    return c.map((col, k) => [unquoteIdent(col), x[k]]);
  }
  if (verb === "UPDATE") {
    i = skipSpace(sql, i); [w, i] = readIdent(sql, i);
    if (!w) return null;
    // 表の別名 (`UPDATE t AS x SET` / `UPDATE t x SET`) は 2 語まで読む
    for (let n = 0; n < 3; n++) {
      i = skipSpace(sql, i); [w, i] = readIdent(sql, i);
      if (w.toUpperCase() === "SET") break;
      if (!w || n === 2) return null;
    }
    const end = setListEnd(sql, i);
    const pairs: Array<[string, string]> = [];
    for (const part of splitTopLevel(sql.slice(i, end))) {
      const [col, j] = readIdent(part, skipSpace(part, 0));
      const k = skipSpace(part, j);
      if (!col || part[k] !== "=") return null;
      const expr = part.slice(k + 1).trim();
      if (!expr) return null;
      const dot = col.lastIndexOf(".");
      pairs.push([unquoteIdent(dot >= 0 && !col.startsWith('"') ? col.slice(dot + 1) : col), expr]);
    }
    return pairs.length ? pairs : null;
  }
  return null;
}

/** 処理が `table` に追加・更新するか (呼ぶ共通処理もたどる) */
function writesTable(actions: DocAction[], tableId: string, flows: Map<string, DocFlow>, seen = new Set<string>()): boolean {
  let hit = false;
  for (const a of actions) {
    forEachStep(a.steps as FlowStep[] | undefined, (st) => {
      if (hit || !isRecord(st)) return;
      const x = st as Record<string, unknown>;
      if (x.kind === "dbAccess" && x.tableId === tableId && typeof x.operation === "string" && !NOT_WRITE_OPS.has(x.operation)) hit = true;
      else if (x.kind === "commonProcess" && typeof x.refId === "string" && !seen.has(x.refId)) {
        seen.add(x.refId);
        const f = flows.get(x.refId);
        if (f && writesTable(f.actions, tableId, flows, seen)) hit = true;
      }
    });
    if (hit) return true;
  }
  return false;
}

/** 入力の項目の値をそのまま渡す、渡す値の式か (`@this.item.<ID>` / `@screen.<この画面>.item.<ID>` / `@self`) */
function passesItem(expr: unknown, screenId: string, itemId: string, isOwner: boolean): boolean {
  if (typeof expr !== "string") return false;
  const e = expr.trim();
  return e === `@this.item.${itemId}` || e === `@screen.${screenId}.item.${itemId}` || (isOwner && (e === "@self" || e === "@self.value"));
}

function checkInputBindings(s: DocScreen, input: DesignDocInput, flows: Map<string, DocFlow>, out: DocIssue[]): void {
  const sec = `画面 ${s.name ?? s.id}`;
  const ref = { kind: "screen" as const, id: s.id };
  const items = s.items ?? [];
  const tables = new Map(input.tables.map((t) => [t.id, t]));
  const name = (it: DocScreenItem) => it.label || it.id;
  /** 人向けの文の項目の名前 (名前の無い項目は ID でなく、何番目か) */
  const humanName = (it: DocScreenItem) => it.label || `名前の無い項目 (${items.indexOf(it) + 1} 番目)`;
  // この画面のイベントと、呼ぶアクション
  const calls = items.flatMap((owner) => (owner.events ?? []).map((ev) => ({ owner, ev, flow: ev.handlerFlowId ? flows.get(ev.handlerFlowId) : undefined })))
    .map((c) => ({ ...c, actions: eventActions(c.flow, c.ev.handlerActionId) }));
  const allActions = calls.flatMap((c) => c.actions);

  const byTable = new Map<string, DocScreenItem[]>();
  for (const it of items) {
    if (it.direction !== "in" || !it.binding?.kind) continue;
    const kind = it.binding.kind;
    if (NOT_INPUT_BINDINGS.has(kind)) {
      out.push({
        severity: "info", section: sec, ref, location: { field: "binding", ids: { itemId: it.id } },
        message: kind === "viewColumn"
          ? `項目${quote(name(it))}は入力の項目ですが、ビューの列に結ばれています。ビューの列は読むだけなので、入力の保存先になりません (binding)`
          : `項目${quote(name(it))}は入力の項目ですが、${SCREEN_ITEM_BINDING_KIND_LABELS[kind] ?? kind}に結ばれています。入力の項目には使いません (値の出所と保存先が決まりません) (binding)`,
      });
      continue;
    }
    const r = it.binding.ref;
    if (kind !== "tableColumn" || !r?.tableId || !tables.has(r.tableId)) continue; // 結び先の無い表は、参照の点検 (integrity) が知らせる
    (byTable.get(r.tableId) ?? byTable.set(r.tableId, []).get(r.tableId)!).push(it);
  }

  for (const [tableId, bound] of byTable) {
    const t = tables.get(tableId)!;
    const tName = t.name ?? t.id;
    const colOf = (it: DocScreenItem) => { const id = it.binding?.ref?.columnId; return id ? (t.columns ?? []).find((c) => c.id === id || c.physicalName === id) : undefined; };
    // (1) 呼ぶ処理のどれも、この表に書かない
    if (!writesTable(allActions, tableId, flows)) {
      const one = bound.length === 1 ? colOf(bound[0]) : undefined;
      // 機械向けの文は、これまでの文 (無い列は列の ID)。人向けの文は、無い列の ID を出さない (#1785)
      const colText = (human: boolean) => (one?.name ?? one?.physicalName ?? (human ? undefined : bound[0].binding?.ref?.columnId ?? ""));
      const oneText = (human: boolean) => { const c = colText(human); return `項目${quote(human ? humanName(bound[0]) : name(bound[0]))}はテーブル${quote(tName)}の列${c === undefined ? "" : quote(c)}に結ばれていますが、この画面から呼ぶ処理は、テーブル${quote(tName)}に書いていません (binding)`; };
      const machine = bound.length === 1 ? oneText(false)
        : `項目${listNames(bound.map(name))}はテーブル${quote(tName)}の列に結ばれていますが、この画面から呼ぶ処理は、テーブル${quote(tName)}に書いていません (binding)`;
      const human = bound.length === 1 ? oneText(true)
        : `項目${listNames(bound.map(humanName))}はテーブル${quote(tName)}の列に結ばれていますが、この画面から呼ぶ処理は、テーブル${quote(tName)}に書いていません (binding)`;
      out.push(withText({ severity: "info" as const, section: sec, ref }, { message: stripFieldPaths(human), detail: machine, location: { field: "binding", ids: { itemId: bound[0].id, tableId } } }));
      continue;
    }
    // (2) 項目の値を、結びと違う列に書く (読み取れるときだけ)
    for (const it of bound) {
      const col = colOf(it);
      // 物理名の無い列 (書きかけの設計) は、SQL の列と比べられないので比べない
      if (!col?.physicalName) continue;
      const written = new Map<string, { flow: DocFlow; cols: Set<string> }>();
      for (const c of calls) {
        if (!c.flow) continue;
        const names = Object.entries(c.ev.argumentMapping ?? {}).filter(([, v]) => passesItem(v, s.id, it.id, c.owner.id === it.id)).map(([k]) => k);
        if (!names.length) continue;
        for (const a of c.actions) forEachStep(a.steps as FlowStep[] | undefined, (st) => {
          if (!isRecord(st)) return;
          const x = st as Record<string, unknown>;
          if (x.kind !== "dbAccess" || x.tableId !== tableId || typeof x.operation !== "string" || NOT_WRITE_OPS.has(x.operation)) return;
          const pairs = sqlColumnAssignments(textOrEmpty(x.sql));
          if (!pairs) return;
          for (const [colName, expr] of pairs) {
            const e = expr.trim();
            if (names.some((n) => e === `@${n}` || e === `@inputs.${n}`)) {
              const w = written.get(c.flow!.meta.id) ?? written.set(c.flow!.meta.id, { flow: c.flow!, cols: new Set() }).get(c.flow!.meta.id)!;
              w.cols.add(colName);
            }
          }
        });
      }
      for (const { flow, cols } of written.values()) {
        if (cols.has(col.physicalName.toLowerCase())) continue; // 結んだ列にも書く (ほかの列にも書くのは食い違いではない)
        const other = [...cols].map((c) => (t.columns ?? []).find((x) => (x.physicalName ?? "").toLowerCase() === c)?.name ?? c);
        out.push({
          severity: "info", section: sec, ref, location: { field: "binding", ids: { itemId: it.id, processFlowId: flow.meta.id } },
          message: `項目${quote(name(it))}の結び (${tName}.${col.name ?? col.physicalName ?? col.id ?? ""}) と、処理${quote(flow.meta.name ?? flow.meta.id)}が書く列 (${other.map((c) => `${tName}.${c}`).join("・")}) が違います (binding)`,
        });
      }
    }
  }
}

/** 工程に条件 (runIf) が付いているか */
const hasRunIf = (st: Record<string, unknown>) => st.runIf !== undefined && st.runIf !== null && st.runIf !== "";
/** 工程の中 (道・繰り返し・取引など) に、アクションを途中で終える・飛ぶ工程 (return / jump) があるか */
function mayLeave(st: Record<string, unknown>): boolean {
  let found = false;
  forEachStep([st as FlowStep], (x) => { if (isRecord(x) && (x.kind === "return" || x.kind === "jump")) found = true; });
  return found;
}

/**
 * アクションの画面遷移の工程。
 * - sure: 必ず通る画面遷移 (最上位 = 分岐の外で、条件 (runIf) が無く、その手前に途中で終わる・飛ぶかもしれない工程が無いもの)。最初の 1 つだけ
 * - maybe: 通らない道があるかもしれない画面遷移 (分岐などの中・条件つき・手前に条件つきの return / 中に return・jump を含む工程があるもの)
 * 取引の囲み (`transactionScope`) の本体 (`steps`) は分岐ではないので、条件の無い囲みの中は最上位と同じに読む (確定のあと・取り消しのとき
 * (`onCommit` / `onRollback`) は、通らない道があるかもしれない側)。手前に条件の無い最上位の return があれば、そのあとの工程は通らないので見ない。
 */
export function actionScreenTransitions(a: Pick<DocAction, "steps">): { sure: string[]; maybe: string[] } {
  const sure: string[] = [];
  const maybe: string[] = [];
  let leftEarly = false; // 手前で終わる・飛ぶかもしれない
  /** 最上位と同じに読む工程の並びをたどる。ここで必ず終わる (sure を見つけた・条件の無い return) なら true */
  const walk = (steps: unknown, depth: number): boolean => {
    for (const st of arr(steps)) {
      if (!isRecord(st)) continue;
      const cond = hasRunIf(st);
      if (st.kind === "screenTransition") {
        const t = str(st.targetScreenId);
        if (t) {
          if (cond || leftEarly) maybe.push(t);
          else { sure.push(t); return true; }
        }
        continue;
      }
      if (st.kind === "return" && !cond) return true; // ここで必ず終わる
      if (st.kind === "transactionScope" && !cond && depth < 50) {
        // 本体は最上位と同じ。確定のあと・取り消しのときの中の画面遷移は、通らない道があるかもしれない
        if (walk(st.steps, depth + 1)) return true;
        for (const k of ["onCommit", "onRollback"]) forEachStep(arr<FlowStep>(st[k]), (x) => {
          if (isRecord(x) && x.kind === "screenTransition") { const t = str(x.targetScreenId); if (t) maybe.push(t); }
          if (isRecord(x) && (x.kind === "return" || x.kind === "jump")) leftEarly = true;
        });
        continue;
      }
      // 入れ子の中の画面遷移は、通らない道があるかもしれない
      forEachStep([st as FlowStep], (x) => {
        if (x === st || !isRecord(x) || x.kind !== "screenTransition") return;
        const t = str(x.targetScreenId);
        if (t) maybe.push(t);
      });
      if (st.kind === "return" || st.kind === "jump" || mayLeave(st)) leftEarly = true;
    }
    return false;
  };
  walk(a.steps, 0);
  return { sure, maybe };
}

function checkButtonDestinations(s: DocScreen, input: DesignDocInput, flows: Map<string, DocFlow>, out: DocIssue[]): void {
  if (!s.layout || !Array.isArray(s.layout.nodes)) return;
  const sec = `画面 ${s.name ?? s.id}`;
  const ref = { kind: "screen" as const, id: s.id };
  const items = new Map((s.items ?? []).map((it) => [it.id, it]));
  const screenName = (id: string) => { const x = input.screens.find((y) => y.id === id); return x?.name ?? id; };
  const nodes = expandLayout(cleanNodes(s.layout.nodes), cleanDefs(input.layoutComponents)).nodes as LayoutNode[];
  walkLayout(nodes, (n) => {
    if (n.type !== "button" || !n.itemRef) return;
    const dest = str(n.props?.screenRef);
    const it = items.get(n.itemRef);
    const events = (it?.events ?? []).filter((e) => typeof e.handlerFlowId === "string" && e.handlerFlowId);
    if (!dest || !it || !events.length) return;
    const btn = str(n.props?.label) || str(it.label) || it.id;
    const firstFlow = flows.get(events[0].handlerFlowId!);
    const loc = { field: "props.screenRef", ids: { nodeId: n.id, itemId: it.id } };
    out.push({
      severity: "info", section: sec, ref, location: loc,
      message: `ボタン${quote(btn)}は、押したときの処理 (処理フロー${quote(firstFlow?.meta.name ?? events[0].handlerFlowId!)}) と行き先の画面${quote(screenName(dest))}の両方を持ちます。前の版では、この行き先の意味が決まっていませんでした。いまは処理が成功して終わったあとに移ると読みます (押す前に移すなら、イベントを外して「押したら移る画面」にします) (props.screenRef)`,
    });
    for (const ev of events) {
      const flow = flows.get(ev.handlerFlowId!);
      for (const a of eventActions(flow, ev.handlerActionId)) {
        const { sure: top, maybe: nested } = actionScreenTransitions(a);
        const where = `処理フロー${quote(flow!.meta.name ?? flow!.meta.id)} › アクション${quote(str(a.description) || str(a.id) || "?")}`;
        // 通らない道があるかもしれない画面遷移が、どれもボタンの行き先と同じなら、どの道でも同じ画面へ移る (重なり)
        const overlapOnly = !top.length && nested.length > 0 && nested.every((x) => x === dest);
        if (top.length || overlapOnly) {
          const target = top[0] ?? dest;
          out.push(target === dest
            ? { severity: "info", section: sec, ref, location: loc, message: `ボタン${quote(btn)}の終わったら (画面${quote(screenName(dest))}) と、${where}の画面遷移が重なっています (どちらも画面${quote(screenName(dest))}へ移ります) (props.screenRef)` }
            : { severity: "warning", section: sec, ref, location: loc, message: `ボタン${quote(btn)}の終わったら (画面${quote(screenName(dest))}) は使われません。${where}が、必ず画面${quote(screenName(target))}へ移ります (props.screenRef)` });
        } else if (nested.length) {
          out.push({ severity: "info", section: sec, ref, location: loc, message: `ボタン${quote(btn)}: ${where}の道によって、移る画面が違います (画面${[...new Set(nested)].map((x) => quote(screenName(x))).join("・")} / ボタンの終わったら 画面${quote(screenName(dest))}) (props.screenRef)` });
        }
      }
    }
  });
}

/** 部品の木から、物でない・ID か種類の無い部品を取り除く (書きかけの設計で、展開とたどりが落ちないように) */
function cleanNodes(nodes: unknown): LayoutNode[] {
  return arr(nodes).filter((n): n is Record<string, unknown> => isRecord(n) && typeof n.id === "string" && typeof n.type === "string")
    .map((n) => {
      const out = { ...n } as unknown as LayoutNode;
      if (n.props !== undefined && !isRecord(n.props)) delete out.props;
      if (n.args !== undefined && !isRecord(n.args)) delete out.args;
      if (n.children !== undefined) out.children = cleanNodes(n.children);
      return out;
    });
}

function cleanDefs(defs: unknown): NonNullable<DesignDocInput["layoutComponents"]> {
  return arr(defs).filter((d): d is Record<string, unknown> => isRecord(d) && typeof d.id === "string")
    .map((d) => ({ ...d, params: arr(d.params).filter((p) => isRecord(p) && typeof p.id === "string"), nodes: cleanNodes(d.nodes) })) as unknown as NonNullable<DesignDocInput["layoutComponents"]>;
}

/**
 * 点検に渡す前に、書きかけの設計の壊れた所 (配列の中の null・ID の無い項目・物でない欄など) を取り除いた写しを作る。
 * 設計は書きかけでも保存できるので、壊れた所があっても、点検の全体を最後まで動かす (壊れた形はスキーマの検査が別に知らせる)。
 */
function cleanInput(input: DesignDocInput): DesignDocInput {
  const screens = arr<DocScreen>(input.screens).filter((s) => isRecord(s) && typeof s.id === "string").map((s) => ({
    ...s,
    name: str(s.name),
    items: arr<DocScreenItem>(s.items).filter((it) => isRecord(it) && typeof it.id === "string").map((it) => ({
      ...it,
      label: str(it.label),
      direction: str(it.direction),
      binding: isRecord(it.binding) ? { ...it.binding, kind: str(it.binding.kind), ref: isRecord(it.binding.ref) ? { tableId: str(it.binding.ref.tableId), columnId: str(it.binding.ref.columnId) } : undefined } : undefined,
      events: arr<NonNullable<DocScreenItem["events"]>[number]>(it.events).filter(isRecord).map((ev) => ({
        ...ev, id: str(ev.id), handlerFlowId: str(ev.handlerFlowId), handlerActionId: str(ev.handlerActionId), argumentMapping: isRecord(ev.argumentMapping) ? ev.argumentMapping : {},
      })),
    })),
    layout: isRecord(s.layout) ? { ...s.layout, nodes: cleanNodes((s.layout as { nodes?: unknown }).nodes) } as DocScreen["layout"] : undefined,
  }));
  const tables = arr<DocTable>(input.tables).filter((t) => isRecord(t) && typeof t.id === "string").map((t) => ({
    ...t, name: str(t.name), columns: arr<NonNullable<DocTable["columns"]>[number]>(t.columns).filter(isRecord).map((c) => ({ ...c, id: str(c.id), name: str(c.name), physicalName: str(c.physicalName) as string })),
  }));
  const flows = arr<DocFlow>(input.flows).filter((f) => isRecord(f) && isRecord(f.meta) && typeof f.meta.id === "string").map((f) => ({
    ...f, meta: { ...f.meta, name: str(f.meta.name) }, actions: arr<DocAction>(f.actions).filter(isRecord),
  }));
  return { ...input, screens, tables, flows, layoutComponents: cleanDefs(input.layoutComponents) };
}

/** 画面の動きと結びの点検 (要確認に加える) */
function checkScreenBehaviorRaw(raw: DesignDocInput): DocIssue[] {
  const out: DocIssue[] = [];
  const input = cleanInput(raw);
  const flows = new Map(input.flows.map((f) => [f.meta.id, f]));
  for (const s of input.screens) {
    checkInputBindings(s, input, flows, out);
    checkButtonDestinations(s, input, flows, out);
  }
  return out;
}

/** 指摘に検査の種類を付けて返す (#1805。種類の決まらない指摘は、試験の中で止まる) */
export function checkScreenBehavior(raw: DesignDocInput): DocIssue[] {
  return checkScreenBehaviorRaw(raw).map((x) => attachIssueKind(x));
}
