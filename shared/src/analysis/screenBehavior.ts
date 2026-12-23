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
 * 文の終わりの `(binding)` / `(props.screenRef)` は欄のキー (screenEditorTerms.ts の `issueFieldKey` → `screenItemFieldTarget` で飛び先を引く)。
 */
import type { DesignDocInput, DocFlow, DocIssue, DocScreen, DocScreenItem } from "../designDocument.js";
import type { FlowStep } from "../flowStructure.js";
import { expandLayout } from "../layoutComponents.js";
import { textOrEmpty } from "../multilineText.js";
import { walkLayout, type LayoutNode } from "../screenLayout.js";
import { SCREEN_ITEM_BINDING_KIND_LABELS } from "../screenEditorTerms.js";
import { forEachStep } from "./common.js";

type DocAction = DocFlow["actions"][number];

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
  let depth = 0, cur = "", q: string | null = null;
  for (const ch of s) {
    if (q) { cur += ch; if (ch === q) q = null; continue; }
    if (ch === "'" || ch === '"') { q = ch; cur += ch; continue; }
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    if (ch === "," && depth === 0) { out.push(cur.trim()); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** `(` の位置から、対になる `)` までの中身。対が無ければ null */
function parenBody(s: string, open: number): string | null {
  let depth = 0, q: string | null = null;
  for (let i = open; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === q) q = null; continue; }
    if (ch === "'" || ch === '"') { q = ch; continue; }
    if (ch === "(") depth++;
    else if (ch === ")") { depth--; if (depth === 0) return s.slice(open + 1, i); }
  }
  return null;
}

const unquoteIdent = (s: string) => s.trim().replace(/^"(.*)"$/, "$1").toLowerCase();

/**
 * SQL の追加・更新で、列 → 値の式 の組を読む。読み取れない書き方 (追加の SELECT・列を書かない追加・WITH など) は null。
 * 例: `INSERT INTO t (a, b) VALUES (@x, COALESCE(@y, 0))` → [[a, @x], [b, COALESCE(@y, 0)]]
 */
export function sqlColumnAssignments(sqlText: string): Array<[string, string]> | null {
  const sql = sqlText.replace(/--[^\n]*/g, " ").trim();
  const ins = /^INSERT\s+INTO\s+[\w."]+\s*\(/i.exec(sql);
  if (ins) {
    const cols = parenBody(sql, ins[0].length - 1);
    if (cols === null) return null;
    const rest = sql.slice(ins[0].length + cols.length);
    const v = /^\)\s*VALUES\s*\(/i.exec(rest);
    if (!v) return null;
    const vals = parenBody(rest, v[0].length - 1);
    if (vals === null) return null;
    const c = splitTopLevel(cols), x = splitTopLevel(vals);
    if (!c.length || c.length !== x.length) return null;
    return c.map((col, i) => [unquoteIdent(col), x[i]]);
  }
  const up = /^UPDATE\s+[\w."]+(?:\s+(?:AS\s+)?\w+)?\s+SET\s+([\s\S]*?)(?:\s+(?:WHERE|RETURNING|FROM)\s[\s\S]*)?$/i.exec(sql);
  if (up) {
    const pairs: Array<[string, string]> = [];
    for (const part of splitTopLevel(up[1])) {
      const m = /^([\w."]+)\s*=\s*([\s\S]+)$/.exec(part);
      if (!m) return null;
      pairs.push([unquoteIdent(m[1].replace(/^\w+\./, "")), m[2].trim()]);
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
      if (hit) return;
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
        severity: "info", section: sec, ref,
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
    const colOf = (it: DocScreenItem) => (t.columns ?? []).find((c) => c.id === it.binding?.ref?.columnId || c.physicalName === it.binding?.ref?.columnId);
    // (1) 呼ぶ処理のどれも、この表に書かない
    if (!writesTable(allActions, tableId, flows)) {
      const one = bound.length === 1 ? colOf(bound[0]) : undefined;
      out.push({
        severity: "info", section: sec, ref,
        message: bound.length === 1
          ? `項目${quote(name(bound[0]))}はテーブル${quote(tName)}の列${quote(one?.name ?? one?.physicalName ?? bound[0].binding?.ref?.columnId ?? "")}に結ばれていますが、この画面から呼ぶ処理は、テーブル${quote(tName)}に書いていません (binding)`
          : `項目${listNames(bound.map(name))}はテーブル${quote(tName)}の列に結ばれていますが、この画面から呼ぶ処理は、テーブル${quote(tName)}に書いていません (binding)`,
      });
      continue;
    }
    // (2) 項目の値を、結びと違う列に書く (読み取れるときだけ)
    for (const it of bound) {
      const col = colOf(it);
      if (!col) continue;
      const written = new Map<string, { flow: DocFlow; cols: Set<string> }>();
      for (const c of calls) {
        if (!c.flow) continue;
        const names = Object.entries(c.ev.argumentMapping ?? {}).filter(([, v]) => passesItem(v, s.id, it.id, c.owner.id === it.id)).map(([k]) => k);
        if (!names.length) continue;
        for (const a of c.actions) forEachStep(a.steps as FlowStep[] | undefined, (st) => {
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
        const other = [...cols].map((c) => (t.columns ?? []).find((x) => x.physicalName.toLowerCase() === c)?.name ?? c);
        out.push({
          severity: "info", section: sec, ref,
          message: `項目${quote(name(it))}の結び (${tName}.${col.name ?? col.physicalName}) と、処理${quote(flow.meta.name ?? flow.meta.id)}が書く列 (${other.map((c) => `${tName}.${c}`).join("・")}) が違います (binding)`,
        });
      }
    }
  }
}

/** アクションの画面遷移の工程: 最上位 (分岐の外) のものと、入れ子の中だけのもの */
function transitionsOf(a: DocAction): { top: string[]; nested: string[] } {
  const top: string[] = [];
  const nested: string[] = [];
  const steps = (a.steps ?? []) as FlowStep[];
  const topSet = new Set<unknown>(steps);
  forEachStep(steps, (st) => {
    const x = st as Record<string, unknown>;
    if (x.kind !== "screenTransition" || typeof x.targetScreenId !== "string" || !x.targetScreenId) return;
    (topSet.has(st) ? top : nested).push(x.targetScreenId);
  });
  return { top, nested };
}

function checkButtonDestinations(s: DocScreen, input: DesignDocInput, flows: Map<string, DocFlow>, out: DocIssue[]): void {
  if (!s.layout || !Array.isArray(s.layout.nodes)) return;
  const sec = `画面 ${s.name ?? s.id}`;
  const ref = { kind: "screen" as const, id: s.id };
  const items = new Map((s.items ?? []).map((it) => [it.id, it]));
  const screenName = (id: string) => { const x = input.screens.find((y) => y.id === id); return x?.name ?? id; };
  const nodes = expandLayout(s.layout.nodes, input.layoutComponents ?? []).nodes as LayoutNode[];
  walkLayout(nodes, (n) => {
    if (n.type !== "button" || !n.itemRef) return;
    const dest = n.props?.screenRef;
    const it = items.get(n.itemRef);
    const events = (it?.events ?? []).filter((e) => e.handlerFlowId);
    if (!dest || !it || !events.length) return;
    const btn = n.props?.label || it.label || it.id;
    const firstFlow = flows.get(events[0].handlerFlowId!);
    out.push({
      severity: "info", section: sec, ref,
      message: `ボタン${quote(btn)}は、押したときの処理 (処理フロー${quote(firstFlow?.meta.name ?? events[0].handlerFlowId!)}) と行き先の画面${quote(screenName(dest))}の両方を持ちます。前の版では、この行き先の意味が決まっていませんでした。いまは処理が成功して終わったあとに移ると読みます (押す前に移すなら、イベントを外して「押したら移る画面」にします) (props.screenRef)`,
    });
    for (const ev of events) {
      const flow = flows.get(ev.handlerFlowId!);
      for (const a of eventActions(flow, ev.handlerActionId)) {
        const { top, nested } = transitionsOf(a);
        const where = `処理フロー${quote(flow!.meta.name ?? flow!.meta.id)} › アクション${quote(a.description || a.id || "?")}`;
        if (top.length) {
          const target = top[0];
          out.push(target === dest
            ? { severity: "info", section: sec, ref, message: `ボタン${quote(btn)}の終わったら (画面${quote(screenName(dest))}) と、${where}の画面遷移が重なっています (どちらも画面${quote(screenName(dest))}へ移ります) (props.screenRef)` }
            : { severity: "warning", section: sec, ref, message: `ボタン${quote(btn)}の終わったら (画面${quote(screenName(dest))}) は使われません。${where}が、必ず画面${quote(screenName(target))}へ移ります (props.screenRef)` });
        } else if (nested.length) {
          out.push({ severity: "info", section: sec, ref, message: `ボタン${quote(btn)}: ${where}の道によって、移る画面が違います (画面${[...new Set(nested)].map((x) => quote(screenName(x))).join("・")} / ボタンの終わったら 画面${quote(screenName(dest))}) (props.screenRef)` });
        }
      }
    }
  });
}

/** 画面の動きと結びの点検 (要確認に加える) */
export function checkScreenBehavior(input: DesignDocInput): DocIssue[] {
  const out: DocIssue[] = [];
  const flows = new Map(input.flows.map((f) => [f.meta.id, f]));
  for (const s of input.screens) {
    checkInputBindings(s, input, flows, out);
    checkButtonDestinations(s, input, flows, out);
  }
  return out;
}
