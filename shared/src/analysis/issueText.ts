/**
 * 要確認の指摘の文を、人向けの文と機械向けの文・位置に分けて作る (#1785)。
 *
 * - 人向けの文 (`DocIssue.message`): 画面・設計書・端末の 1 行目。列・項目・工程は表示名で書き、内部の ID (`col-06`・`step-03`・`act-001`)
 *   と欄の道 (`binding.ref.columnId`) は出さない。名前の無いものは「名前の無い項目 (3 番目)」のように、何番目かで書く
 * - 機械向けの文 (`DocIssue.detail`): これまでの文そのまま (ID と欄の道を含む)。AI (MCP) と端末の 2 行目に出し、
 *   抑制の印 (`issueKey`)・直し方の案内 (`issueHint`) はこちらから引く。人向けの文を直しても、抑制と案内は外れない
 * - 位置 (`DocIssue.location`): 欄の道 (`field`)・設計の中の位置 (`path`。JSON Pointer)・出てくる ID (`ids`)。
 *   要確認の「直す」の飛び先 (screenEditorTerms.ts の `screenItemFieldTarget`) はこの欄の道で引く
 *
 * 2 つの文は、1 つの雛形 (`issueText` のタグつきテンプレート) の同じ値から作る。値の部品 (`IssuePart`) が、
 * 機械向けの書き方と人向けの書き方を両方持つ。別々に書かないので、2 つの文が別の事を言うことはない。
 *
 * 雛形を使っていない点検の指摘は、最後に `finalizeIssue` が、機械向けの文 = いまの文、人向けの文 = 欄の道の括弧を外した文にそろえる。
 * 仕様: docs/spec/design-check.md「指摘の文と位置」
 */
import type { DocIssue } from "../designDocument.js";
import type { FlowStep } from "../flowStructure.js";
import { stepText, truncate } from "../flowStructure.js";
import { stepChildLists } from "../flowWords.js";

/** 指摘の位置 (機械向け)。AI (MCP)・`npm run check:design -- --json`・画面の「直す」の飛び先が読む */
export interface IssueLocation {
  /** 設計の中の位置 (JSON Pointer。例 `/actions/0/steps/2/tableId`)。分かるときだけ */
  path?: string;
  /** 直す欄の道 (原本の欄の名前。例 `binding.ref.columnId`・`targetScreenId`) */
  field?: string;
  /** 文に出てくる ID (種類 → ID。例 `{ itemId: "phone", columnId: "col-06" }`)。同じ種類が 2 つあれば、2 つ目からは `columnId2` のように番号を付ける */
  ids?: Record<string, string>;
}

/** 文の部品。機械向けの書き方と人向けの書き方を、同じ値から持つ */
export class IssuePart {
  constructor(readonly machine: string, readonly human: string, readonly loc: IssueLocation = {}) {}
}

export interface IssueTextResult { message: string; detail: string; location: IssueLocation }

function mergeLoc(into: IssueLocation, add: IssueLocation): void {
  if (add.path !== undefined && into.path === undefined) into.path = add.path;
  if (add.field !== undefined && into.field === undefined) into.field = add.field;
  for (const [k, v] of Object.entries(add.ids ?? {})) {
    const ids = (into.ids ??= {});
    if (ids[k] === undefined || ids[k] === v) { ids[k] = v; continue; }
    let n = 2;
    while (ids[`${k}${n}`] !== undefined && ids[`${k}${n}`] !== v) n++;
    ids[`${k}${n}`] = v;
  }
}

/** 人向けの文の、部品を外したあとの空白・句読点の乱れを直す */
export function tidyHuman(s: string): string {
  return s.replace(/[ 　]{2,}/g, " ").replace(/ ([、。」）)])/g, "$1").replace(/\( ?\)/g, "").replace(/^[ :]+|\s+$/g, "").replace(/: :/g, ":");
}

/**
 * 指摘の文の雛形。`${…}` に `IssuePart` を入れると、機械向けの文と人向けの文で書き分ける (ほかの値は、両方に同じに入る)。
 * 例: issueText`${item(it, 2)}の結びつき先の${missingRef("column", r.columnId, "カラム", "列")}が、テーブル「${t.name}」にありません${field("binding.ref.columnId")}`
 */
export function issueText(strings: TemplateStringsArray, ...vals: unknown[]): IssueTextResult {
  let machine = strings[0], human = strings[0];
  const location: IssueLocation = {};
  vals.forEach((v, i) => {
    if (v instanceof IssuePart) { machine += v.machine; human += v.human; mergeLoc(location, v.loc); }
    else if (Array.isArray(v) && v.every((x) => x instanceof IssuePart)) {
      for (const p of v as IssuePart[]) { machine += p.machine; human += p.human; mergeLoc(location, p.loc); }
    } else { const s = String(v); machine += s; human += s; }
    machine += strings[i + 1]; human += strings[i + 1];
  });
  return { message: tidyHuman(human), detail: machine, location };
}

/** 文に雛形の結果を足して、指摘にする */
export function withText<T extends Omit<DocIssue, "message" | "detail" | "location">>(base: T, t: IssueTextResult, loc?: IssueLocation): T & IssueTextResult {
  const location: IssueLocation = { ...t.location };
  if (loc) mergeLoc(location, loc);
  return { ...base, message: t.message, detail: t.detail, location };
}

// ── 部品 ────────────────────────────────────────────────────────────

/** 文の終わりの欄の道 ` (binding.ref.columnId)`。機械向けの文にだけ出し、位置の `field` にする */
export const field = (path: string): IssuePart => new IssuePart(` (${path})`, "", { field: path });
/** 欄の道を、括弧なしで、機械向けの文にだけ出す (例 `(binding.ref.columnId)` の中身でなく、文の途中の道) */
export const fieldInline = (machine: string, human: string, path: string): IssuePart => new IssuePart(machine, human, { field: path });
/** 設計データの英語の名前を、機械向けの文にだけ添える (` (fireAndForget) `。前後の空白も機械向けだけ)。位置にはしない */
export const en = (name: string): IssuePart => new IssuePart(` (${name}) `, "");
/** 機械向けの文だけに出す文字 */
export const machineOnly = (s: string): IssuePart => new IssuePart(s, "");
/** 書き分け (機械向け・人向けを直接書く) */
export const both = (machine: string, human: string, loc?: IssueLocation): IssuePart => new IssuePart(machine, human, loc);
/** 設計の中の位置 (JSON Pointer) を、機械向けの文の頭に `/…: ` で出す。人向けは `human` (場所の言葉) */
export const pointer = (ptr: string, human: string): IssuePart => new IssuePart(`${ptr}: `, human ? `${human}: ` : "", { path: ptr });

const nth = (index: number | undefined): string => (index === undefined || index < 0 ? "" : ` (${index + 1} 番目)`);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** 画面項目「…」(機械: ID、人: 表示名。無ければ「名前の無い項目 (n 番目)」) */
export function itemPart(it: { id?: unknown; label?: unknown; name?: unknown }, index?: number, quoteOpen = "「", quoteClose = "」"): IssuePart {
  // 機械向けの文は前の版のまま (前の版は `項目「${it.id}」` で、ID の無い項目は「undefined」と書いていた)
  const id = String(it.id);
  const label = str(it.label) || str(it.name);
  return new IssuePart(`項目${quoteOpen}${id}${quoteClose}`, label ? `項目${quoteOpen}${label}${quoteClose}` : `名前の無い項目${nth(index)}`, { ids: { itemId: id } });
}

/** 画面の部品「…」(機械: 部品の ID、人: 部品の表示名か種類) */
export function nodePart(n: { id?: unknown; label?: unknown; type?: unknown }, typeLabel: string | undefined, index?: number): IssuePart {
  const id = String(n.id);
  const label = str(n.label);
  return new IssuePart(`部品「${id}」`, label ? `部品「${label}」` : `${typeLabel ? `${typeLabel}の部品` : "名前の無い部品"}${nth(index)}`, { ids: { nodeId: id } });
}

/** テーブルの列 (機械: 列の物理名か ID、人: 表示名・物理名) */
export function columnPart(c: { id?: unknown; name?: unknown; physicalName?: unknown }, index?: number, machine?: string): IssuePart {
  const id = String(c.id ?? "?");
  const human = str(c.name) || str(c.physicalName);
  return new IssuePart(machine ?? `カラム「${str(c.physicalName) || id}」`, human ? `列「${human}」` : `名前の無い列${nth(index)}`, { ids: { columnId: id } });
}

/** 指している先が無いもの。機械向けは `noun「id」`、人向けは `humanNoun` だけ (内部の ID は人に見せない。どれかは文の残りで分かる) */
export function missingRef(kind: string, id: unknown, noun: string, humanNoun = noun): IssuePart {
  const v = String(id ?? "");
  return new IssuePart(`${noun}「${v}」`, humanNoun, { ids: { [`${kind}Id`]: v } });
}

/**
 * 指している先が無い画面・テーブル・処理フロー。これらの ID は、作るときに利用者が付け、一覧に出る名前なので、人向けの文にも ID で書く
 * (名前は、無いものには無い)。位置の ids にも入れる
 */
export function missingEntity(kind: "screen" | "table" | "processFlow", id: unknown, noun: string): IssuePart {
  const v = String(id ?? "");
  return new IssuePart(`${noun}「${v}」`, `${noun}「${v}」`, { ids: { [`${kind}Id`]: v } });
}

// ── 処理フローのアクションと工程 ────────────────────────────────────

type ActionLike = { id?: unknown; name?: unknown; steps?: unknown } | { id?: string; name?: string; steps?: readonly unknown[] };

/** 工程の番号 (処理フローの画面・設計書の処理記述表と同じ: 1・2-1・3-A-1) */
export function stepNumbers(steps: readonly FlowStep[] | undefined): Map<object, string> {
  const out = new Map<object, string>();
  const walk = (list: readonly FlowStep[] | undefined, prefix: string): void => {
    (list ?? []).forEach((s, i) => {
      if (!s || typeof s !== "object") return;
      const no = prefix ? `${prefix}-${i + 1}` : String(i + 1);
      out.set(s, no);
      const els = (s as Record<string, unknown>).elseBranch as { code?: string } | undefined;
      const codes: Record<string, string> = { onCommit: "C", onRollback: "R", onApproved: "承認", onRejected: "却下", onTimeout: "期限", "inline:ok": "OK", "inline:ng": "NG", else: els?.code ?? "ELSE" };
      for (const g of stepChildLists(s)) {
        const code = g.role === "steps" || g.role === "subSteps" ? "" : g.role.startsWith("branch:") ? g.role.slice(7) : g.role.startsWith("outcome:") ? g.role.slice(8) : codes[g.role] ?? g.role;
        walk(g.steps, code ? `${no}-${code}` : no);
      }
    });
  };
  walk(steps, "");
  return out;
}

/** 処理フローの中の位置の言葉を作る道具 (アクションの数・工程の番号を 1 度だけ数える) */
export class FlowPlace {
  private readonly numbers = new Map<object, Map<object, string>>();
  constructor(private readonly actions: readonly ActionLike[]) {}

  private actionHuman(a: ActionLike): string {
    const name = str(a.name);
    if (this.actions.length <= 1 && !name) return "";
    if (name) return `処理「${name}」`;
    const i = this.actions.indexOf(a);
    return `名前の無い処理${nth(i)}`;
  }

  /** `アクション a1` (人: 処理「名前」。アクションが 1 つで名前が無ければ空) */
  action(a: ActionLike): IssuePart {
    const id = String(a.id ?? "?");
    return new IssuePart(`アクション ${id}`, this.actionHuman(a) || "この処理", { ids: { actionId: id } });
  }

  /** 工程の番号 (無ければ undefined) */
  stepNo(a: ActionLike, s: object): string | undefined {
    let m = this.numbers.get(a);
    if (!m) { m = stepNumbers(Array.isArray(a.steps) ? (a.steps as FlowStep[]) : undefined); this.numbers.set(a, m); }
    return m.get(s);
  }

  /** `アクション a1 の工程 step-03` (人: 処理「名前」の工程 3「説明」) */
  step(a: ActionLike, s: Record<string, unknown>): IssuePart {
    const aid = String(a.id ?? "?"), sid = String(s.id ?? "?");
    const no = this.stepNo(a, s);
    const text = truncate(stepText(s as FlowStep), 24);
    const head = this.actionHuman(a);
    return new IssuePart(`アクション ${aid} の工程 ${sid}`, `${head ? `${head}の` : ""}工程${no ? ` ${no}` : ""}「${text}」`, { ids: { actionId: aid, stepId: sid } });
  }
}

// ── 設計の中の位置 (JSON Pointer) の言葉 ─────────────────────────────

const STEP_LIST_KEYS = new Set(["steps", "subSteps", "onCommit", "onRollback", "onApproved", "onRejected", "onTimeout", "ok", "ng", "sideEffects"]);

/**
 * 設計の中の位置 (`/actions/0/steps/2/tableId`) を、人の言葉 (`処理「注文確定」の工程 3「在庫を減らす」`) にする。
 * 処理・工程・画面項目・列だけを言葉にし、言葉にできないときは空 (場所は節の名前と文の残りで分かる)。`base` は ptr の頭の、root の外の部分
 */
export function describePointer(root: unknown, ptr: string, base = ""): string {
  const rest = base && ptr.startsWith(base) ? ptr.slice(base.length) : ptr;
  const segs = rest.split("/").slice(1).map((x) => x.replace(/~1/g, "/").replace(/~0/g, "~"));
  let node: unknown = root;
  let parentKey = "";
  let actions: unknown[] | undefined, action: Record<string, unknown> | undefined, step: Record<string, unknown> | undefined;
  let item: { v: Record<string, unknown>; i: number } | undefined, column: { v: Record<string, unknown>; i: number } | undefined;
  for (const seg of segs) {
    if (!node || typeof node !== "object") break;
    const next: unknown = Array.isArray(node) ? node[Number(seg)] : (node as Record<string, unknown>)[seg];
    if (Array.isArray(node) && next && typeof next === "object" && !Array.isArray(next)) {
      const rec = next as Record<string, unknown>;
      if (parentKey === "actions") { actions = node; action = rec; step = undefined; }
      else if (action && STEP_LIST_KEYS.has(parentKey) && typeof rec.kind === "string") step = rec;
      else if (parentKey === "items") item = { v: rec, i: Number(seg) };
      else if (parentKey === "columns") column = { v: rec, i: Number(seg) };
    }
    if (!Array.isArray(node)) parentKey = seg;
    node = next;
  }
  if (action && step && actions) return new FlowPlace(actions as ActionLike[]).step(action, step).human;
  if (action && actions) { const h = new FlowPlace(actions as ActionLike[]).action(action).human; return h === "この処理" ? "" : h; }
  if (item) return itemPart(item.v, item.i).human;
  if (column) return columnPart(column.v, column.i).human;
  return "";
}

// ── 画面の部品・項目の ID を、表示名に書き分ける ─────────────────────

type ScreenItemLike = { id?: unknown; label?: unknown };
type NodeLike = { id?: unknown; type?: unknown; itemRef?: unknown; props?: unknown; children?: unknown };

/** 画面の項目と部品の、人向けの呼び名 (ID → 名前)。部品は、ラベル → 結んだ項目の名前 → 種類 (n 番目) の順 */
export function screenNames(screen: { items?: readonly ScreenItemLike[]; layout?: { nodes?: unknown } | undefined }, typeLabels: Record<string, string> = {}): { item: Map<string, string>; node: Map<string, string> } {
  const item = new Map<string, string>();
  (screen.items ?? []).forEach((it, i) => { if (typeof it?.id === "string") item.set(it.id, str(it.label) || `名前の無い項目${nth(i)}`); });
  const node = new Map<string, string>();
  const count = new Map<string, number>();
  const walk = (nodes: unknown): void => {
    for (const n of (Array.isArray(nodes) ? nodes : []) as NodeLike[]) {
      if (!n || typeof n !== "object") continue;
      const type = typeof n.type === "string" ? n.type : "";
      const k = (count.get(type) ?? 0) + 1;
      count.set(type, k);
      const props = n.props && typeof n.props === "object" ? (n.props as Record<string, unknown>) : {};
      const label = str(props.label) || str(props.title) || (typeof n.itemRef === "string" ? item.get(n.itemRef) ?? "" : "");
      if (typeof n.id === "string" && !node.has(n.id)) node.set(n.id, label || `${typeLabels[type] ?? "部品"} (${k} 番目)`);
      walk(n.children);
    }
  };
  walk(screen.layout?.nodes);
  return { item, node };
}

/**
 * 別の部品 (画面の流し・行き先・部品の配置の点検) が作った問題の文を、雛形の部品にする。機械向けは文そのまま。
 * 人向けは、その画面の項目・部品の ID の `「ID」` を `「名前」` にし (同じ値から作る。ID は問題が欄に持つものと、画面の項目・部品の ID だけ)、欄の道の括弧を外す
 */
export function screenProblemPart(message: string, names: { item: Map<string, string>; node: Map<string, string> }, ids: Record<string, string | undefined> = {}, typeLabels: Record<string, string> = {}, humanText?: string): IssuePart {
  // 問題の側が人向けの文を持つとき (処理の名前で書いたものなど) は、それを使う。どちらも同じ問題の値から作る
  let human = humanText ?? message;
  // 項目・部品を指す言葉のあとの「ID」だけを置き換える (同じ文字の別のもの、例えば問い合わせの名前は置き換えない)
  const nouns = ["画面項目", "項目", "一覧", "入力", "部品", "ボタン", ...Object.values(typeLabels)].sort((a, b) => b.length - a.length).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const swap = (id: string, name: string): void => {
    if (!id || !name || id === name) return;
    const re = new RegExp(`(${nouns.join("|")})(?: ID)?「${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}」`, "g");
    human = human.replace(re, (_m, noun: string) => (name.startsWith("名前の無い項目") && noun === "項目" ? name : `${noun}「${name}」`));
  };
  for (const [id, name] of names.item) swap(id, name);
  for (const [id, name] of names.node) if (!names.item.has(id)) swap(id, name);
  const loc: IssueLocation = {};
  for (const [k, v] of Object.entries(ids)) if (typeof v === "string" && v) (loc.ids ??= {})[k] = v;
  const f = trailingField(message);
  if (f) loc.field = f;
  return new IssuePart(message, stripFieldPaths(human), loc);
}

// ── 雛形を使っていない指摘のそろえ ─────────────────────────────────

/** 括弧の中が設計データの欄の道だけのもの: ` (tableId)`・` (binding.ref.columnId)`・`(events[0].argumentMapping)`・` (kanban.stateMachine)` */
const FIELD_PAREN_BODY = String.raw`\((?:[a-z][A-Za-z0-9]*(?:\[\d+\])*)(?:\.(?:[a-z][A-Za-z0-9]*(?:\[\d+\])*))*\)`;
/** 欄の道の形 (文の中の `binding.ref.columnId`・`meta.screenId`)。人向けの文に残っていないかを見る試験が使う */
export const FIELD_PATH_RE = /(?<![@\w.$/-])[a-z][A-Za-z0-9]*(?:\[\d+\])?(?:\.[a-z][A-Za-z0-9]*(?:\[\d+\])?)+(?![\w(])/;
/** 括弧の中の欄の名前 (`(tableId)`) */
export const FIELD_PAREN_RE = /\((?:[a-z][A-Za-z0-9]*(?:\[\d+\])*)(?:\.(?:[a-z][A-Za-z0-9]*(?:\[\d+\])*))*\)/;
/** JSON Pointer の形 (`/actions/0/steps/2`) */
export const POINTER_RE = /(?:^|[\s「(])\/[A-Za-z]+\/\d+(?:\/[\w-]+)*/;

/** 機械向けの文から、欄の道の括弧を外す (雛形を使っていない点検の指摘の、人向けの文) */
export function stripFieldPaths(machine: string): string {
  // 括弧の前後の空白も外す (`引数 (params) に` → `引数に`)。両側が英数字のときだけ空白を 1 つ残す
  const out = machine.replace(new RegExp(String.raw`[ \u3000]?${FIELD_PAREN_BODY}[ \u3000]?`, "g"), (m: string, offset: number, all: string) => {
    const before = all[offset - 1] ?? "", after = all[offset + m.length] ?? "";
    return /[A-Za-z0-9]/.test(before) && /[A-Za-z0-9@]/.test(after) ? " " : "";
  });
  return tidyHuman(out);
}

/** 文の終わりの欄の道 (`… (binding.ref.columnId)`)。雛形を使っていない指摘の、位置の `field` */
function trailingField(machine: string): string | undefined {
  const m = /\(([a-z][A-Za-z0-9]*(?:(?:\.[a-z][A-Za-z0-9]*)|\[\d+\])*)\)\s*$/.exec(machine);
  return m ? m[1] : undefined;
}
/** 文の頭の JSON Pointer (`/actions/0/steps/2/tableId: …`) */
function leadingPointer(machine: string): string | undefined {
  const m = /^(\/[^\s:]*): /.exec(machine);
  return m ? m[1] : undefined;
}

/**
 * 指摘を、人向けの文・機械向けの文・位置の 3 つを持つ形にそろえる (どの点検の指摘も同じ形にする)。
 * 雛形 (`issueText`) で作った指摘はそのまま。そうでない指摘は、機械向けの文 = いまの文、人向けの文 = 欄の道の括弧を外した文、
 * 位置 = 文の頭の JSON Pointer と終わりの欄の道 (どちらも機械向けの文から。人向けの文には頼らない)
 */
export function finalizeIssue<T extends DocIssue>(issue: T): T & { detail: string; location: IssueLocation } {
  // 当たる設計 (ref) の ID も位置に入れる。設計の名前だけで書く指摘 (CRUD など) も、同じ名前の設計があっても 1 つに決まる
  const withRef = (loc: IssueLocation): IssueLocation => {
    if (!issue.ref) return loc;
    const k = `${issue.ref.kind}Id`;
    if (Object.values(loc.ids ?? {}).includes(issue.ref.id) && loc.ids?.[k] === issue.ref.id) return loc;
    if (loc.ids?.[k] === undefined) return { ...loc, ids: { ...(loc.ids ?? {}), [k]: issue.ref.id } };
    return loc;
  };
  if (issue.detail !== undefined) {
    issue.location = withRef(issue.location ?? {});
    return issue as T & { detail: string; location: IssueLocation };
  }
  const machine = issue.message;
  const location: IssueLocation = { ...(issue.location ?? {}) };
  const ptr = leadingPointer(machine);
  if (ptr && location.path === undefined) location.path = ptr;
  const f = trailingField(machine);
  if (f && location.field === undefined) location.field = f;
  issue.detail = machine;
  issue.message = stripFieldPaths(machine) || machine;
  issue.location = withRef(location);
  return issue as T & { detail: string; location: IssueLocation };
}

/** 機械向けの文 (抑制の印・直し方の案内を引く文)。雛形の前の指摘は、文そのもの */
export const machineText = (issue: { message: string; detail?: string }): string => issue.detail ?? issue.message;
