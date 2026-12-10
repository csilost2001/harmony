/**
 * 状態遷移 (state-machine) の生成の材料 (#1646)。同じ設計からは同じ出力になる (AI が書き写さない)。
 *
 * - 遷移の条件の式 (`transitions[].guardExpression`) を読み、参照 (`@row.<カラム>`・`@setting.<名前>`・`@identity.<名前>`・`@inputs.<名前>`) を集め、
 *   生成のコード (TypeScript の式。`g.row.<カラム>`・`g.setting.<名前>`・`g.identity.<名前>`・`g.inputs.<名前>`) に写す
 * - 処理フローを持つ遷移の、処理フローの入力の分け方 (主キーの入力・状態に入れる入力・それ以外)
 *
 * 書ける式は、処理フローの式の言葉 (process-flow-expression-language.md) のうち、状態の表の今の行・設定・呼び出し元・遷移の入力だけで決まる部分:
 * リテラル (数・文字・true / false / null)・`@row.<カラム>`・`@setting.<名前>`・`@identity.<名前>`・`@inputs.<名前>`・`.名前` / `?.名前` (length など)・
 * 文字と配列の `includes` / `startsWith` / `endsWith` / `trim` / `toLowerCase` / `toUpperCase`・配列のリテラル・
 * `Math.min` / `max` / `floor` / `ceil` / `round` / `abs`・`!` `-`・`* / %` `+ -`・`< <= > >=`・`== !=`・`&&` `||`・`?:`・括弧。
 * 範囲の外 (アロー関数・添字・`@fn`・別の表の値や件数を数える問い合わせ) は読めない (理由を返す)。それらは言葉の guard のまま、処理フローが確かめる。
 *
 * 純粋関数で、書き込まない。書き出しは scripts/export-state-machine.mjs (npm run export:state-machine)。
 * 仕様: docs/spec/generic-definition-layer.md §4.2.1 / ai-skills/generate-code/templates/backend/typescript-nestjs/STATE_MACHINE.md
 */
import type { DesignDocInput, DocFlow, DocTable } from "./designDocument.js";
import type { FlowStep } from "./flowStructure.js";
import { stepChildLists } from "./flowWords.js";

type Node =
  | { k: "lit"; v: string | number | boolean | null }
  | { k: "ref"; ns: string; name?: string }
  | { k: "member"; obj: Node; name: string }
  | { k: "call"; obj: Node; method: string; args: Node[] }
  | { k: "math"; fn: string; args: Node[] }
  | { k: "arr"; items: Node[] }
  | { k: "un"; op: string; x: Node }
  | { k: "bin"; op: string; l: Node; r: Node }
  | { k: "cond"; c: Node; a: Node; b: Node };

type Tok = { t: "num"; v: number } | { t: "str"; v: string } | { t: "id"; v: string } | { t: "ref"; v: string } | { t: "op"; v: string } | { t: "end" };

const MAX_LENGTH = 2000;
const MAX_DEPTH = 40;
const OPS = ["===", "!==", "&&", "||", "==", "!=", "<=", ">=", "=>", "?.", "<", ">", "+", "-", "*", "/", "%", "!", "?", ":", "(", ")", "[", "]", ".", ","];
const METHODS = new Set(["includes", "startsWith", "endsWith", "trim", "toLowerCase", "toUpperCase"]);
const MATH = new Set(["min", "max", "floor", "ceil", "round", "abs"]);
/** 条件の式で読める参照の名前空間 */
const GUARD_NAMESPACES = new Set(["row", "setting", "identity", "inputs"]);
/** `@identity.<名前>` の名前 (式の言葉 §6.6)。claims はその下の名前を続ける */
const IDENTITY_NAMES = new Set(["kind", "sub", "role", "scopes", "via", "claims"]);

class GuardSyntaxError extends Error {}

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9]/.test(c)) {
      const m = /^\d[\d_]*(\.\d+)?/.exec(src.slice(i))!;
      out.push({ t: "num", v: Number(m[0].replace(/_/g, "")) }); i += m[0].length; continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1, v = "";
      while (j < src.length && src[j] !== c) {
        if (src[j] === "\\" && j + 1 < src.length) { j++; v += ({ n: "\n", t: "\t" } as Record<string, string>)[src[j]] ?? src[j]; } else v += src[j];
        j++;
      }
      if (j >= src.length) throw new GuardSyntaxError("文字列の引用符が閉じていません");
      out.push({ t: "str", v }); i = j + 1; continue;
    }
    if (c === "@") {
      const m = /^@([A-Za-z_]\w*)/.exec(src.slice(i));
      if (!m) throw new GuardSyntaxError("@ の後ろに名前がありません");
      out.push({ t: "ref", v: m[1] }); i += m[0].length; continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      const m = /^[A-Za-z_$][\w$]*/.exec(src.slice(i))!;
      out.push({ t: "id", v: m[0] }); i += m[0].length; continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new GuardSyntaxError(`この文字は書けません: ${c}`);
    if (op === "===" || op === "!==") throw new GuardSyntaxError(`「${op}」は書けません。「${op.slice(0, 2)}」と書きます (型を変えずに比べます)`);
    if (op === "=>") throw new GuardSyntaxError("アロー関数 (=>) は、条件の式では書けません");
    out.push({ t: "op", v: op }); i += op.length;
  }
  out.push({ t: "end" });
  return out;
}

class Parser {
  private p = 0;
  private depth = 0;
  constructor(private readonly toks: Tok[]) {}
  private peek(): Tok { return this.toks[this.p]; }
  private isOp(v: string): boolean { const t = this.peek(); return t.t === "op" && t.v === v; }
  private eat(v: string): boolean { if (this.isOp(v)) { this.p++; return true; } return false; }
  private expect(v: string, what: string): void { if (!this.eat(v)) throw new GuardSyntaxError(`${what}がありません`); }
  private enter(): void { if (++this.depth > MAX_DEPTH) throw new GuardSyntaxError("式が深く入れ子になりすぎています"); }

  parseAll(): Node {
    if (this.peek().t === "end") throw new GuardSyntaxError("式が空です");
    const n = this.ternary();
    if (this.peek().t !== "end") throw new GuardSyntaxError("式の途中に、読めない部分があります");
    return n;
  }
  private ternary(): Node {
    this.enter();
    const c = this.binary(0);
    let r = c;
    if (this.eat("?")) {
      const a = this.ternary();
      this.expect(":", "三項演算子の「:」");
      r = { k: "cond", c, a, b: this.ternary() };
    }
    this.depth--;
    return r;
  }
  private static readonly LEVELS = [["||"], ["&&"], ["==", "!="], ["<", "<=", ">", ">="], ["+", "-"], ["*", "/", "%"]];
  private binary(level: number): Node {
    if (level >= Parser.LEVELS.length) return this.unary();
    let l = this.binary(level + 1);
    for (;;) {
      const t = this.peek();
      if (t.t !== "op" || !Parser.LEVELS[level].includes(t.v)) return l;
      this.p++;
      l = { k: "bin", op: t.v, l, r: this.binary(level + 1) };
    }
  }
  private unary(): Node {
    if (this.eat("!")) { this.enter(); const x = this.unary(); this.depth--; return { k: "un", op: "!", x }; }
    if (this.eat("-")) { this.enter(); const x = this.unary(); this.depth--; return { k: "un", op: "-", x }; }
    return this.postfix();
  }
  private postfix(): Node {
    let n = this.primary();
    for (;;) {
      if (this.isOp(".") || this.isOp("?.")) {
        this.p++;
        const t = this.peek();
        if (t.t !== "id") throw new GuardSyntaxError("「.」の後ろに名前がありません");
        this.p++;
        if (this.eat("(")) {
          if (n.k === "ref" && n.name === undefined) throw new GuardSyntaxError(`関数の呼び出し (@${n.ns}.${t.v}(...)) は、条件の式では書けません (役の上下は ['operator', 'admin'].includes(@identity.role) のように、許す役を並べて書きます)`);
          if (!METHODS.has(t.v)) throw new GuardSyntaxError(`「${t.v}(...)」は、条件の式では書けません (書けるのは ${[...METHODS].join("・")})`);
          n = { k: "call", obj: n, method: t.v, args: this.args() };
        } else if (n.k === "ref" && n.name === undefined) n = { k: "ref", ns: n.ns, name: t.v };
        else n = { k: "member", obj: n, name: t.v };
        continue;
      }
      if (this.isOp("[")) throw new GuardSyntaxError("添字 ([...]) は、条件の式では書けません");
      if (this.isOp("(")) throw new GuardSyntaxError("関数の呼び出しは、条件の式では書けません");
      return n;
    }
  }
  private args(): Node[] {
    const out: Node[] = [];
    if (this.eat(")")) return out;
    do out.push(this.ternary()); while (this.eat(","));
    this.expect(")", "閉じ括弧「)」");
    return out;
  }
  private primary(): Node {
    const t = this.peek();
    if (t.t === "num" || t.t === "str") { this.p++; return { k: "lit", v: t.v }; }
    if (t.t === "ref") { this.p++; return { k: "ref", ns: t.v }; }
    if (t.t === "id") {
      this.p++;
      if (t.v === "true" || t.v === "false") return { k: "lit", v: t.v === "true" };
      if (t.v === "null") return { k: "lit", v: null };
      if (t.v === "Math") {
        this.expect(".", "Math の後ろの「.」");
        const f = this.peek();
        if (f.t !== "id" || !MATH.has(f.v)) throw new GuardSyntaxError(`Math で書けるのは ${[...MATH].map((m) => `Math.${m}`).join("・")} です`);
        this.p++;
        this.expect("(", `Math.${f.v} の「(」`);
        return { k: "math", fn: f.v, args: this.args() };
      }
      throw new GuardSyntaxError(`「${t.v}」は読めません (値は @row.<カラム>・@setting.<名前>・@identity.<名前>・@inputs.<名前> で参照します)`);
    }
    if (this.eat("(")) { const n = this.ternary(); this.expect(")", "閉じ括弧「)」"); return n; }
    if (this.eat("[")) {
      const items: Node[] = [];
      if (!this.eat("]")) { do items.push(this.ternary()); while (this.eat(",")); this.expect("]", "閉じ括弧「]」"); }
      return { k: "arr", items };
    }
    throw new GuardSyntaxError(t.t === "end" ? "式が途中で終わっています" : "式の途中に、読めない部分があります");
  }
}

export type GuardAnalysis =
  | {
      ok: true;
      /** `@row.<名前>` の名前 (出てきた順・重複なし) */
      rowColumns: string[];
      /** `@setting.<名前>` の名前 */
      settings: string[];
      /** `@identity.<名前>` の名前 (claims は `claims.<名前>`) */
      identity: string[];
      /** `@inputs.<名前>` の名前 */
      inputs: string[];
      /** 条件の式では読めない参照 (`@fn.x` → `@fn.x`。`@row` だけ → `@row`。一覧に無い `@identity.x`) */
      otherRefs: string[];
      /** 生成のコード (TypeScript の式)。g.row / g.setting / g.identity / g.inputs を読む。読めない参照があれば null */
      ts: string | null;
    }
  | { ok: false; error: string };

/** 遷移の条件の式を読む。読めなければ理由を返す */
export function analyzeGuardExpression(expr: string): GuardAnalysis {
  if (typeof expr !== "string" || !expr.trim()) return { ok: false, error: "式が空です" };
  if (expr.length > MAX_LENGTH) return { ok: false, error: `式が長すぎます (${MAX_LENGTH} 文字まで)` };
  let ast: Node;
  try {
    ast = new Parser(tokenize(expr)).parseAll();
  } catch (e) {
    if (e instanceof GuardSyntaxError) return { ok: false, error: e.message };
    throw e;
  }
  const rowColumns: string[] = [], settings: string[] = [], identity: string[] = [], inputs: string[] = [], otherRefs: string[] = [];
  const add = (list: string[], v: string): void => { if (!list.includes(v)) list.push(v); };
  const lists: Record<string, string[]> = { row: rowColumns, setting: settings, identity, inputs };
  const walk = (n: Node): void => {
    switch (n.k) {
      case "ref":
        if (!GUARD_NAMESPACES.has(n.ns) || !n.name) add(otherRefs, n.name ? `@${n.ns}.${n.name}` : `@${n.ns}`);
        else if (n.ns === "identity" && (!IDENTITY_NAMES.has(n.name) || n.name === "claims")) add(otherRefs, `@identity.${n.name}`);
        else add(lists[n.ns], n.name);
        return;
      case "member":
        // @identity.claims.<名前> は 1 つの参照として数える
        if (n.obj.k === "ref" && n.obj.ns === "identity" && n.obj.name === "claims") { add(identity, `claims.${n.name}`); return; }
        walk(n.obj); return;
      case "call": walk(n.obj); n.args.forEach(walk); return;
      case "math": n.args.forEach(walk); return;
      case "arr": n.items.forEach(walk); return;
      case "un": walk(n.x); return;
      case "bin": walk(n.l); walk(n.r); return;
      case "cond": walk(n.c); walk(n.a); walk(n.b); return;
      default: return;
    }
  };
  walk(ast);
  return { ok: true, rowColumns, settings, identity, inputs, otherRefs, ts: otherRefs.length ? null : emit(ast, true) };
}

const IDENT = /^[A-Za-z_$][\w$]*$/;
const prop = (name: string): string => (IDENT.test(name) ? `.${name}` : `[${JSON.stringify(name)}]`);

/** TypeScript の式に写す。== / != は === / !== (型を変えずに比べる。式の言葉 §3.3)。ただし null と比べるときは == / != (undefined も null と同じに読む)。参照の先は ?. でたどる */
function emit(n: Node, top = false): string {
  const wrap = (s: string): string => (top ? s : `(${s})`);
  switch (n.k) {
    case "lit": return typeof n.v === "string" ? JSON.stringify(n.v) : String(n.v);
    case "ref": return `g.${n.ns}${prop(n.name!)}`;
    case "member": return `${emit(n.obj)}?${IDENT.test(n.name) ? "." + n.name : "." + prop(n.name)}`;
    case "call": return `${emit(n.obj)}?.${n.method}(${n.args.map((a) => emit(a, true)).join(", ")})`;
    case "math": return `Math.${n.fn}(${n.args.map((a) => emit(a, true)).join(", ")})`;
    case "arr": return `[${n.items.map((a) => emit(a, true)).join(", ")}]`;
    // - -x を --x にしない
    case "un": return `${n.op}${n.x.k === "un" ? `(${emit(n.x, true)})` : emit(n.x)}`;
    case "bin": {
      // null と比べるときだけ == / != のまま (?. の先は undefined になるが、式の言葉では null。どちらも「値が無い」と読む)
      const withNull = (n.l.k === "lit" && n.l.v === null) || (n.r.k === "lit" && n.r.v === null);
      const op = n.op === "==" ? (withNull ? "==" : "===") : n.op === "!=" ? (withNull ? "!=" : "!==") : n.op;
      return wrap(`${emit(n.l)} ${op} ${emit(n.r)}`);
    }
    case "cond": return wrap(`${emit(n.c)} ? ${emit(n.a)} : ${emit(n.b)}`);
  }
}

// ───────────────────────── 状態遷移ごとの材料 ─────────────────────────

type Rec = Record<string, unknown>;
const isRecord = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

export interface StateGuardPlan {
  from: string;
  to: string;
  trigger: string;
  /** 条件 (言葉) */
  guard?: string;
  guardExpression: string;
  /** 生成のコード (`(g) => <ts>` の右辺)。読めなければ null */
  ts: string | null;
  /** 行から読むカラムの物理名 */
  rowColumns: string[];
  settings: string[];
  identity: string[];
  inputs: string[];
  /** 読めない理由 (式の誤り・読めない参照・表に無いカラム) */
  errors: string[];
}

export interface StateFlowInputPlan {
  processFlowId: string;
  actionId?: string;
  /** その遷移 (from → to) */
  transitions: Array<{ from: string; to: string }>;
  /** 主キーを受ける入力 (perform の id から埋める)。見つからなければ null */
  idInput: string | null;
  /** 状態のカラムに入れる入力 (`SET <状態のカラム> = @inputs.<x>`。perform の to から埋める)。無ければ null */
  toInput: string | null;
  /** 呼び手が渡す入力 (版・理由など)。Omit<Dto, idInput | toInput> の中身 */
  callerInputs: Array<{ name: string; required: boolean }>;
  notes: string[];
}

export interface StateMachinePlan {
  name: string;
  stateTable: { id: string; physicalName: string; primaryKey: string | null; stateColumn: string } | null;
  guards: StateGuardPlan[];
  flowInputs: StateFlowInputPlan[];
}

const camel = (s: string): string => s.replace(/[_-]+([a-zA-Z0-9])/g, (_, c: string) => c.toUpperCase());

function columnName(t: DocTable, key: string): string | null {
  const c = (t.columns ?? []).find((x) => x.id === key || x.physicalName === key);
  return c ? c.physicalName : null;
}

function primaryKeyOf(t: DocTable): string | null {
  const pk = (t.columns ?? []).find((c) => c.primaryKey);
  if (pk) return pk.physicalName;
  const con = (t.constraints ?? []).find((c) => c.kind === "primaryKey" && (c.columnIds ?? []).length === 1);
  return con ? columnName(t, con.columnIds![0]) : null;
}

/** 主キーの入力の候補: 主キーの名前 (id)・camelCase・<表>Id (orders → orderId) */
function idInputCandidates(t: DocTable, pk: string): string[] {
  const phys = t.physicalName ?? t.id;
  const singular = phys.replace(/ies$/, "y").replace(/s$/, "");
  return [...new Set([pk, camel(pk), camel(`${singular}_${pk}`), camel(`${t.id}_${pk}`), camel(`${phys}_${pk}`)])];
}

function forEachStep(steps: readonly FlowStep[] | undefined, visit: (s: FlowStep) => void): void {
  for (const s of steps ?? []) {
    visit(s);
    for (const g of stepChildLists(s)) forEachStep(g.steps, visit);
  }
}

/** 処理フローのアクションの UPDATE で、状態のカラムに入れる入力 (`SET ... <カラム> = @inputs.<x>`) */
function findToInput(action: DocFlow["actions"][number], table: string, column: string): string | null {
  let found: string | null = null;
  forEachStep((action as { steps?: FlowStep[] }).steps, (s) => {
    if (found) return;
    const sql = str((s as Rec).sql);
    const m = new RegExp(`\\bUPDATE\\s+${table}\\b[\\s\\S]*?\\bSET\\b([\\s\\S]*?)(?:\\bWHERE\\b|\\bFROM\\b|\\bRETURNING\\b|$)`, "i").exec(sql);
    if (!m) return;
    const v = new RegExp(`(?:^|[\\s,.])${column}\\s*=\\s*@inputs\\.([A-Za-z_]\\w*)\\b(?!\\s*[.(\\[])`, "i").exec(m[1]);
    if (v) found = v[1];
  });
  return found;
}

/** 設計の状態遷移ごとに、生成の材料を作る */
export function buildStateMachinePlans(input: DesignDocInput, names?: readonly string[]): StateMachinePlan[] {
  const tableById = new Map(input.tables.map((t) => [t.id, t] as const));
  const flowById = new Map(input.flows.map((f) => [f.meta.id, f] as const));
  const out: StateMachinePlan[] = [];
  for (const g of input.genericDefinitions ?? []) {
    if (g.kind !== "state-machine" || (names?.length && !names.includes(g.name))) continue;
    const sc = isRecord(g.stateColumn) ? g.stateColumn : undefined;
    const t = sc ? tableById.get(str(sc.tableId)) : undefined;
    const stateCol = t && sc ? columnName(t, str(sc.columnId)) : null;
    const stateTable = t && stateCol ? { id: t.id, physicalName: t.physicalName ?? t.id, primaryKey: primaryKeyOf(t), stateColumn: stateCol } : null;
    const transitions = (Array.isArray(g.transitions) ? g.transitions : []).filter(isRecord);

    const guards: StateGuardPlan[] = [];
    for (const tr of transitions) {
      const expr = str(tr.guardExpression);
      if (!expr) continue;
      const a = analyzeGuardExpression(expr);
      const base = { from: str(tr.from), to: str(tr.to), trigger: str(tr.trigger), ...(str(tr.guard) ? { guard: str(tr.guard) } : {}), guardExpression: expr };
      if (!a.ok) { guards.push({ ...base, ts: null, rowColumns: [], settings: [], identity: [], inputs: [], errors: [a.error] }); continue; }
      const errors: string[] = [];
      if (a.otherRefs.length) errors.push(`条件の式で読めるのは @row.<カラム>・@setting.<名前>・@identity.<名前> (kind・sub・role・scopes・via・claims.<名前>)・@inputs.<名前> だけです (${a.otherRefs.join("・")})。別の表の値や件数が要る条件は、言葉の guard のまま処理フローで確かめます`);
      if (a.inputs.length) {
        const pid = str(tr.processFlowId);
        if (!pid) errors.push(`@inputs を読むには、遷移を起こす処理フロー (processFlowId) が要ります (入力はその処理フローの入力です)`);
        else {
          const f = flowById.get(pid);
          const aid = str(tr.actionId);
          const action = f ? (aid ? f.actions.find((x) => x.id === aid) : f.actions.length === 1 ? f.actions[0] : undefined) : undefined;
          if (action) for (const n of a.inputs) if (!(action.inputs ?? []).some((i) => i.name === n)) errors.push(`@inputs.${n} が、処理フロー「${f!.meta.name ?? pid}」の入力にありません`);
        }
      }
      if (a.rowColumns.length && !stateTable) errors.push("@row を読むには、状態を入れるカラム (stateColumn) が要ります");
      const rowColumns: string[] = [];
      for (const c of a.rowColumns) {
        const phys = t ? columnName(t, c) : null;
        if (t && !phys) errors.push(`@row.${c} のカラムが、テーブル「${t.name ?? t.id}」にありません`);
        rowColumns.push(phys ?? c);
      }
      guards.push({ ...base, ts: errors.length ? null : a.ts, rowColumns, settings: a.settings, identity: a.identity, inputs: a.inputs, errors });
    }

    const flowInputs: StateFlowInputPlan[] = [];
    for (const tr of transitions) {
      const pid = str(tr.processFlowId);
      if (!pid) continue;
      const aid = str(tr.actionId) || undefined;
      const prev = flowInputs.find((x) => x.processFlowId === pid && x.actionId === aid);
      if (prev) { prev.transitions.push({ from: str(tr.from), to: str(tr.to) }); continue; }
      const notes: string[] = [];
      const f = flowById.get(pid);
      const action = f ? (aid ? f.actions.find((x) => x.id === aid) : f.actions.length === 1 ? f.actions[0] : undefined) : undefined;
      if (!f) notes.push(`処理フロー「${pid}」がありません`);
      else if (!action) notes.push(aid ? `アクション「${aid}」がありません` : "アクションが複数あるので、actionId で選んでください");
      const inputs = action?.inputs ?? [];
      let idInput: string | null = null, toInput: string | null = null;
      if (stateTable?.primaryKey && t) {
        const cands = idInputCandidates(t, stateTable.primaryKey);
        idInput = cands.find((c) => inputs.some((i) => i.name === c)) ?? null;
        if (action && !idInput) notes.push(`主キーを受ける入力 (${cands.join(" / ")} のどれか) がありません`);
        if (action) toInput = findToInput(action, stateTable.physicalName, stateTable.stateColumn);
        if (toInput && !inputs.some((i) => i.name === toInput)) { notes.push(`状態に入れる入力「${toInput}」が、入力の一覧にありません`); toInput = null; }
      } else if (action) notes.push("状態を入れるカラム (stateColumn) か、その表の主キーが無いので、入力を分けられません");
      flowInputs.push({
        processFlowId: pid,
        ...(aid ? { actionId: aid } : {}),
        transitions: [{ from: str(tr.from), to: str(tr.to) }],
        idInput,
        toInput,
        callerInputs: inputs.filter((i) => i.name !== idInput && i.name !== toInput).map((i) => ({ name: i.name, required: i.required === true })),
        notes,
      });
    }
    out.push({ name: g.name, stateTable, guards, flowInputs });
  }
  return out;
}
