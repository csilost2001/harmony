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
import { textOrEmpty } from "./multilineText.js";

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
/** sql は行の配列でも書けるので、sql だけ textOrEmpty で読む (#1686) */
const sqlOf = (s: unknown): string => textOrEmpty((s as Rec).sql);

/** 式が読む列の値の種類 (生成のコードが、行の値をそろえてから式に渡す。#1677 の M3) */
export type GuardColumnKind = "integer" | "number" | "boolean" | "datetime" | "string";

export interface GuardColumnSpec {
  /** 物理名 (式の @row.<名前> と、g.row の鍵) */
  column: string;
  /** Prisma のフィールド名 (PRISMA_SCHEMA.md の既定 = 物理名のまま) */
  prismaField: string;
  /** TypeORM の Entity のプロパティ名 (ENTITY.md = 物理名の camelCase) */
  typeormProperty: string;
  /** integer / number は number にそろえる (bigint・pg の文字列・Decimal を直す。範囲外は 500) */
  kind: GuardColumnKind;
}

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
  /** 行から読むカラムの、ORM での名前と値の種類 (rowColumns と同じ順) */
  rowColumnSpecs: GuardColumnSpec[];
  /**
   * 条件つき更新の WHERE に、読んだ値で入れる列 (#1677 v2 の 3)。この遷移の式が読む列から、日時の列を除いたもの
   * (日時は精度の差 (JS はミリ秒・pg は 6 桁) で読んだ値と一致しないことがある。日時の競合は行の鍵 FOR UPDATE で守る)
   */
  whereColumns: GuardColumnSpec[];
  settings: string[];
  identity: string[];
  inputs: string[];
  /** 読めない理由 (式の誤り・読めない参照・表に無いカラム・列の id で書いた @row・元と先の重なり) */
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
  /**
   * 条件の式を、最初の副作用の前に先に確かめる所 (#1677 の M1)。この処理フローの遷移のどれかに式があり、確かめられるときだけ。
   * Service は beforeStepId の工程の直前で `store.assertCanTransition(<idInput>, <to>, tx, { identity, inputs })` を呼ぶ。
   * to は toLiteral (UPDATE のリテラル) か、toInput (入力の値)
   */
  precheck: { beforeStepId: string; toLiteral?: string; toInput?: string } | null;
  notes: string[];
}

export interface StateMachinePlanOptions {
  /** Prisma のフィールド名: physical (既定。PRISMA_SCHEMA.md の既定 = 物理名) / camel (camelCase と @map にしたプロジェクト) */
  prismaNaming?: "physical" | "camel";
}

export interface StateMachinePlan {
  name: string;
  stateTable: { id: string; physicalName: string; primaryKey: string | null; stateColumn: string } | null;
  guards: StateGuardPlan[];
  flowInputs: StateFlowInputPlan[];
  /** 状態のカラムを変えるのに、どの遷移の processFlowId にも無い処理フロー (先の判定・入力の対象外。#1677 v2) */
  unlinkedFlows: Array<{ processFlowId: string; name: string }>;
}

const camel = (s: string): string => s.replace(/[_-]+([a-zA-Z0-9])/g, (_, c: string) => c.toUpperCase());

function columnName(t: DocTable, key: string): string | null {
  const c = (t.columns ?? []).find((x) => x.id === key || x.physicalName === key);
  return c ? c.physicalName : null;
}

function columnKind(dataType: string | undefined, length?: unknown): GuardColumnKind {
  const d = (dataType ?? "").toUpperCase().replace(/\s+/g, "");
  // MySQL の真偽: TINYINT(1) (数で来る)・BIT (Buffer で来る)。guardBoolean でそろえる (#1677 v2)
  if (/^TINYINT\(1\)/.test(d) || (d === "TINYINT" && Number(length) === 1)) return "boolean";
  if (/^(TINYINT|SMALLINT|MEDIUMINT|INT|INTEGER|BIGINT|SERIAL|BIGSERIAL)\b/.test(d)) return "integer";
  if (/^(DECIMAL|NUMERIC|NUMBER|FLOAT|DOUBLE|REAL|MONEY)\b/.test(d)) return "number";
  if (/^(BOOLEAN|BOOL|BIT)\b/.test(d)) return "boolean";
  if (/^(DATE|TIME|TIMESTAMP|DATETIME)/.test(d)) return "datetime";
  return "string";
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

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

type ToValue = { input?: string; literal?: string; other?: true };

/** UPDATE の SET の中で、カラム column に入れる値 (`= @inputs.<x>` か `= '<リテラル>'`。式 (CASE など) なら other)。table の UPDATE でなければ null */
function setValueOf(sql: string, table: string, column: string): ToValue | null {
  const m = new RegExp(`\\bUPDATE\\s+${escapeRe(table)}\\b[\\s\\S]*?\\bSET\\b([\\s\\S]*?)(?:\\bWHERE\\b|\\bFROM\\b|\\bRETURNING\\b|$)`, "i").exec(sql);
  if (!m) return null;
  const head = new RegExp(`(?:^|[\\s,.])${escapeRe(column)}\\s*=\\s*`, "i").exec(m[1]);
  if (!head) return null;
  const rest = m[1].slice(head.index + head[0].length);
  const inp = /^@inputs\.([A-Za-z_]\w*)\b(?!\s*[.([])/.exec(rest);
  const lit = /^'([^']*)'\s*(?:,|$)/.exec(rest.trimEnd());
  return inp ? { input: inp[1] } : lit ? { literal: lit[1] } : { other: true };
}

/**
 * 処理フローのアクションで、状態のカラムに入れる値。UPDATE が複数で値が違えば kind: many (枝ごとに別の状態へ変える。#1677 v2 の 1)。
 * 最初に見つけた値だけで先の判定をすると、別の枝の正しい遷移 (却下など) が、別の遷移の式で止まる
 */
function findToValue(action: DocFlow["actions"][number], table: string, column: string): (ToValue & { many?: string[] }) | null {
  const found: ToValue[] = [];
  forEachMainStep((action as { steps?: FlowStep[] }).steps, (s) => { const v = setValueOf(sqlOf(s), table, column); if (v) found.push(v); });
  if (!found.length) return null;
  const key = (v: ToValue) => v.input !== undefined ? `@inputs.${v.input}` : v.literal !== undefined ? v.literal : "(式)";
  const distinct = [...new Set(found.map(key))];
  return distinct.length > 1 ? { other: true, many: distinct } : found[0];
}

/**
 * 状態の更新までに、条件の式の読む列 (cols) を書く工程 (#1677 v2 の 2)。先の判定は書く前の値で判定してしまう。
 * 状態を変える UPDATE 自身の SET が式の列も書く場合も含む (same: true。差し戻し 3 の (1))。失敗の後片付けは数えない (本筋だけをたどる)
 */
function writesBeforeStateUpdate(action: DocFlow["actions"][number], table: string, stateCol: string, cols: readonly string[]): { step: string; cols: string[]; same: boolean } | null {
  let done = false, hit: { step: string; cols: string[]; same: boolean } | null = null;
  forEachMainStep((action as { steps?: FlowStep[] }).steps, (s) => {
    if (done || hit) return;
    const sql = sqlOf(s);
    const w = cols.filter((c) => setValueOf(sql, table, c));
    const isState = !!setValueOf(sql, table, stateCol);
    if (w.length) hit = { step: str((s as Rec).id), cols: w, same: isState };
    if (isState) done = true;
  });
  return hit;
}

/**
 * 失敗の後に走る子の工程か (catch の枝・外の呼び出しの失敗 / 時間切れの枝と sideEffects・onRollback)。
 * 先の判定は本筋の行き先のためのもので、失敗の後片付け (SET status = 'failed' など) は行き先に数えない (差し戻し 3 の (b))
 */
function isFailureChild(step: FlowStep, role: string): boolean {
  if (role === "onRollback" || role === "outcome:failure" || role === "outcome:timeout") return true;
  if (!role.startsWith("branch:")) return false;
  const code = role.slice("branch:".length);
  const b = ((step as Rec).branches as Rec[] | undefined)?.find((x) => isRecord(x) && (str(x.code) || str(x.id) || "?") === code);
  const c = b && isRecord(b.condition) ? b.condition : undefined;
  return !!c && (c.kind === "tryCatch" || (c.kind === "externalOutcome" && (c.outcome === "failure" || c.outcome === "timeout")));
}

/** 本筋の工程だけをたどる (失敗の後に走る子は入らない) */
function forEachMainStep(steps: readonly FlowStep[] | undefined, visit: (s: FlowStep) => void): void {
  for (const s of steps ?? []) {
    visit(s);
    for (const g of stepChildLists(s)) if (!isFailureChild(s, g.role)) forEachMainStep(g.steps, visit);
  }
}

/** 副作用の工程 (外の相手・出来事・ほかの処理・AI・DB の書き込み)。条件の式は、これより前に確かめる */
// audit / auditLog も数える (断られた指示が、監査に「指示した」と残らないように。#1677 v2 の 4)
const SIDE_EFFECT_KINDS = new Set(["externalSystem", "eventPublish", "commonProcess", "workflow", "aiAgent", "aiCall", "cdc", "audit", "auditLog"]);
function isSideEffect(s: FlowStep): boolean {
  const r = s as Rec;
  if (SIDE_EFFECT_KINDS.has(str(r.kind))) return true;
  if (r.kind !== "dbAccess") return false;
  const op = str(r.operation).toUpperCase() || (/^\s*(\w+)/.exec(textOrEmpty(r.sql))?.[1] ?? "").toUpperCase();
  return op !== "" && op !== "SELECT" && op !== "LOCK"; // LOCK は行の鍵で、外へ残らない
}

/** 最初の副作用を含む、アクションの一番上の工程の id (無ければ null) と、その副作用の工程の id */
function firstSideEffect(action: DocFlow["actions"][number]): { top: string; step: string } | null {
  for (const top of (action as { steps?: FlowStep[] }).steps ?? []) {
    let hit: string | null = null;
    forEachStep([top], (s) => { if (!hit && isSideEffect(s)) hit = str((s as Rec).id); });
    if (hit) return { top: str((top as Rec).id), step: hit };
  }
  return null;
}

/** 状態のカラムを変える UPDATE の工程が、最初の副作用か (先の判定が要らない) */
function isStateUpdate(s: FlowStep, table: string, column: string): boolean {
  const sql = sqlOf(s);
  return new RegExp(`\\bUPDATE\\s+${escapeRe(table)}\\b[\\s\\S]*?\\bSET\\b[\\s\\S]*?(?:^|[\\s,.])${escapeRe(column)}\\s*=`, "i").test(sql);
}

const findAction = (f: DocFlow | undefined, aid: string): DocFlow["actions"][number] | undefined =>
  f ? (aid ? f.actions.find((x) => x.id === aid) : f.actions.length === 1 ? f.actions[0] : undefined) : undefined;

/** 設計の状態遷移ごとに、生成の材料を作る */
export function buildStateMachinePlans(input: DesignDocInput, names?: readonly string[], options: StateMachinePlanOptions = {}): StateMachinePlan[] {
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
    const pairCount = new Map<string, number>();
    for (const tr of transitions) { const k = `${str(tr.from)}>${str(tr.to)}`; pairCount.set(k, (pairCount.get(k) ?? 0) + 1); }

    const guards: StateGuardPlan[] = [];
    for (const tr of transitions) {
      const expr = str(tr.guardExpression);
      if (!expr) continue;
      const a = analyzeGuardExpression(expr);
      const base = { from: str(tr.from), to: str(tr.to), trigger: str(tr.trigger), ...(str(tr.guard) ? { guard: str(tr.guard) } : {}), guardExpression: expr };
      const errors: string[] = [];
      const pairs = pairCount.get(`${base.from}>${base.to}`) ?? 0;
      if (pairs > 1) errors.push(`同じ元と先 (${base.from} → ${base.to}) の遷移が ${pairs} つあります。生成のコードは元と先で条件の式を引くので、1 つにまとめてください`);
      if (!a.ok) { guards.push({ ...base, ts: null, rowColumns: [], rowColumnSpecs: [], whereColumns: [], settings: [], identity: [], inputs: [], errors: [a.error, ...errors] }); continue; }
      if (a.otherRefs.length) errors.push(`条件の式で読めるのは @row.<カラム>・@setting.<名前>・@identity.<名前> (kind・sub・role・scopes・via・claims.<名前>)・@inputs.<名前> だけです (${a.otherRefs.join("・")})。別の表の値や件数が要る条件は、言葉の guard のまま処理フローで確かめます`);
      if (a.inputs.length) {
        const pid = str(tr.processFlowId);
        if (!pid) errors.push(`@inputs を読むには、遷移を起こす処理フロー (processFlowId) が要ります (入力はその処理フローの入力です)`);
        else {
          const f = flowById.get(pid);
          const action = findAction(f, str(tr.actionId));
          if (action) for (const n of a.inputs) if (!(action.inputs ?? []).some((i) => i.name === n)) errors.push(`@inputs.${n} が、処理フロー「${f!.meta.name ?? pid}」の入力にありません`);
        }
      }
      if (a.rowColumns.length && !stateTable) errors.push("@row を読むには、状態を入れるカラム (stateColumn) が要ります");
      const rowColumns: string[] = [];
      const rowColumnSpecs: GuardColumnSpec[] = [];
      for (const c of a.rowColumns) {
        if (!t) { rowColumns.push(c); continue; }
        const byPhys = (t.columns ?? []).find((x) => x.physicalName === c);
        const byId = byPhys ? undefined : (t.columns ?? []).find((x) => x.id === c);
        // @row は物理名で書く。列の id で書くと、読む列 (物理名) と生成のコード (g.row.<id>) が食い違う (#1677 の M2)
        if (byId) errors.push(`@row.${c} は列の id です。@row には物理名を書きます (@row.${byId.physicalName})`);
        else if (!byPhys) errors.push(`@row.${c} のカラムが、テーブル「${t.name ?? t.id}」にありません`);
        else {
          rowColumns.push(c);
          rowColumnSpecs.push({ column: c, prismaField: options.prismaNaming === "camel" ? camel(c) : c, typeormProperty: camel(c), kind: columnKind(byPhys.dataType, (byPhys as Rec).length) });
        }
      }
      const whereColumns = rowColumnSpecs.filter((c) => c.kind !== "datetime"); // 鍵は ORM で選ぶ (prismaField / typeormProperty。差し戻し 3 の (2))
      guards.push({ ...base, ts: errors.length ? null : a.ts, rowColumns, rowColumnSpecs, whereColumns, settings: a.settings, identity: a.identity, inputs: a.inputs, errors });
    }

    const flowInputs: StateFlowInputPlan[] = [];
    const material = new Map<StateFlowInputPlan, { action?: DocFlow["actions"][number]; toValue: ReturnType<typeof findToValue> }>();
    for (const tr of transitions) {
      const pid = str(tr.processFlowId);
      if (!pid) continue;
      const aid = str(tr.actionId) || undefined;
      const prev = flowInputs.find((x) => x.processFlowId === pid && x.actionId === aid);
      if (prev) { prev.transitions.push({ from: str(tr.from), to: str(tr.to) }); continue; }
      const notes: string[] = [];
      const f = flowById.get(pid);
      const action = findAction(f, aid ?? "");
      if (!f) notes.push(`処理フロー「${pid}」がありません`);
      else if (!action) notes.push(aid ? `アクション「${aid}」がありません` : "アクションが複数あるので、actionId で選んでください");
      const inputs = action?.inputs ?? [];
      let idInput: string | null = null, toInput: string | null = null;
      let toValue: ReturnType<typeof findToValue> = null;
      if (stateTable?.primaryKey && t) {
        const cands = idInputCandidates(t, stateTable.primaryKey);
        idInput = cands.find((c) => inputs.some((i) => i.name === c)) ?? null;
        if (action && !idInput) notes.push(`主キーを受ける入力 (${cands.join(" / ")} のどれか) がありません`);
        if (action) toValue = findToValue(action, stateTable.physicalName, stateTable.stateColumn);
        toInput = toValue?.input ?? null;
        if (toInput && !inputs.some((i) => i.name === toInput)) { notes.push(`状態に入れる入力「${toInput}」が、入力の一覧にありません`); toInput = null; }
      } else if (action) notes.push("状態を入れるカラム (stateColumn) か、その表の主キーが無いので、入力を分けられません");
      const plan: StateFlowInputPlan = {
        processFlowId: pid,
        ...(aid ? { actionId: aid } : {}),
        transitions: [{ from: str(tr.from), to: str(tr.to) }],
        idInput,
        toInput,
        callerInputs: inputs.filter((i) => i.name !== idInput && i.name !== toInput).map((i) => ({ name: i.name, required: i.required === true })),
        precheck: null,
        notes,
      };
      flowInputs.push(plan);
      material.set(plan, { action, toValue });
    }
    // 先の判定 (#1677 の M1): この処理フローの遷移に条件の式があり、状態の更新より前に副作用があるとき
    for (const fi of flowInputs) {
      const { action, toValue } = material.get(fi)!;
      const guarded = fi.transitions.some((x) => guards.some((gp) => gp.from === x.from && gp.to === x.to));
      if (!guarded || !action || !stateTable) continue;
      const first = firstSideEffect(action);
      if (!first) continue;
      let firstIsStateUpdate = false;
      forEachStep((action as { steps?: FlowStep[] }).steps, (s) => { if (str((s as Rec).id) === first.step) firstIsStateUpdate = isStateUpdate(s, stateTable.physicalName, stateTable.stateColumn); });
      if (firstIsStateUpdate) continue; // 最初の副作用が状態の更新なら、store の判定で足りる
      const to = toValue?.literal !== undefined ? { toLiteral: toValue.literal } : fi.toInput ? { toInput: fi.toInput } : null;
      const cols = [...new Set(guards.filter((gp) => fi.transitions.some((x) => gp.from === x.from && gp.to === x.to)).flatMap((gp) => gp.rowColumns))];
      const early = writesBeforeStateUpdate(action, stateTable.physicalName, stateTable.stateColumn, cols);
      const why = !fi.idInput ? "主キーを受ける入力がありません"
        : toValue?.many ? `状態を変える UPDATE が複数あり、値が違います (${toValue.many.join("・")})。枝ごとの先の判定はしません (枝の条件が副作用の前に決まるとは限らないため)`
        : early?.same ? `状態を変える工程 (${early.step}) が、同じ SET で条件の式の読む列 (${early.cols.join("・")}) も書きます。先に判定すると、書く前の値で判定してしまいます`
        : early ? `状態の更新より前の工程 (${early.step}) が、条件の式の読む列 (${early.cols.join("・")}) を書きます。先に判定すると、書く前の値で判定してしまいます`
        : !to ? "状態に入れる値がリテラルでも入力でもありません (CASE など。STATE_MACHINE.md の「状態に入れる値が CASE のとき」)" : null;
      if (!why) fi.precheck = { beforeStepId: first.top, ...to! };
      else fi.notes.push(`外への副作用 (${first.step}) の前に、条件の式を先に確かめられません (${why})。副作用のあとの store の判定で偽になると、トランザクションは戻りますが、外への副作用は戻りません`);
    }
    // 遷移に結ばれていない処理フローが状態のカラムを変える (先の判定・入力の対象外。#1677 v2)
    const linked = new Set(transitions.map((tr) => str(tr.processFlowId)).filter(Boolean));
    const unlinkedFlows: StateMachinePlan["unlinkedFlows"] = [];
    if (stateTable) for (const f of input.flows) {
      if (linked.has(f.meta.id)) continue;
      let hit = false;
      for (const ac of f.actions) forEachStep((ac as { steps?: FlowStep[] }).steps, (s) => { if (!hit && setValueOf(sqlOf(s), stateTable.physicalName, stateTable.stateColumn)) hit = true; });
      if (hit) unlinkedFlows.push({ processFlowId: f.meta.id, name: f.meta.name ?? f.meta.id });
    }
    out.push({ name: g.name, stateTable, guards, flowInputs, unlinkedFlows });
  }
  return out;
}

/**
 * カンバンの生成 (kanbanGen.ts。#1636) が、呼び先の入力を分けるのに使う。主キーの入力の候補と、アクションが状態のカラムに入れる値
 * (`@inputs.<x>` なら input、リテラルなら literal、式なら other。枝ごとに違えば many)
 */
export function stateTableOf(input: DesignDocInput, machine: Record<string, unknown>): { table: DocTable; physicalName: string; primaryKey: string | null; stateColumn: string } | null {
  const sc = isRecord(machine.stateColumn) ? machine.stateColumn : undefined;
  const t = sc ? input.tables.find((x) => x.id === str(sc.tableId)) : undefined;
  const col = t && sc ? columnName(t, str(sc.columnId)) : null;
  return t && col ? { table: t, physicalName: t.physicalName ?? t.id, primaryKey: primaryKeyOf(t), stateColumn: col } : null;
}
export function primaryKeyInputCandidates(t: DocTable, pk: string): string[] { return idInputCandidates(t, pk); }
export function stateValueOfAction(action: DocFlow["actions"][number], table: string, column: string): { input?: string; literal?: string; other?: true; many?: string[] } | null {
  return findToValue(action, table, column);
}
