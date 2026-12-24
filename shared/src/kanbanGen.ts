/**
 * カンバン (ビュー定義 kind = kanban の `kanban`) の生成の材料と点検 (#1636)。同じ設計からは同じ出力になる (AI が書き写さない)。
 *
 * - 列 (lanes): 状態をまとめた見出し。無ければ状態 1 つにつき 1 列
 * - 動き (moves): 人が起こせる遷移 (state-machine の transitions[].manual = true) のうち、元と先が別の列にあるもの。
 *   (元の状態, 落とす列) ごとに 1 つ。列の状態の順で、行ける最初の状態を先にする
 * - 呼び先 (call): 遷移に processFlowId があればその処理フローのアクション、無ければ kanban.moveAction。
 *   入力は 鍵 (keyColumn)・先の状態 (状態のカラムへの `SET = @inputs.<x>`、無ければ `to`)・版 (versionColumn) だけを渡す
 *
 * - カードのリンク (cardLink。#1684): カード全体を行き先の画面へのリンクにする。画面の path の `:名前` を、params か同じ名前の列で埋める。
 *   材料には、解いた道 (`:名前` / `:名前?` の形にそろえたもの) と、引数 → 列の対応を出す
 * - 読むだけのカード (readOnlyWhen。#1684): 列の値が真 (JavaScript の truthy)、values があればそのどれかと等しいカード
 * - 携帯の幅の並べ方 (narrowLayout。#1684・#1691): stack (既定) / scroll / tabs
 *
 * 純粋関数で、書き込まない。書き出しは scripts/export-kanban.mjs (npm run export:kanban)。
 * 仕様: docs/spec/view-definition.md「カンバン」/ ai-skills/generate-code/templates/frontend/react-tailwind-next/KANBAN.md
 */
import { attachIssueKind } from "./analysis/issueKinds.js";
import type { DesignDocInput, DocFlow, DocIssue } from "./designDocument.js";
import { primaryKeyInputCandidates, stateTableOf, stateValueOfAction } from "./stateMachineGen.js";
import { screenPathParamSpecs } from "./screenNav.js";
import { VIEW_DEFINITION_KIND_LABELS } from "./uiTerms.js";

type Rec = Record<string, unknown>;
const isRecord = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);
const recs = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter(isRecord) : []);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

export interface KanbanCallPlan {
  processFlowId: string;
  actionId: string;
  method: string;
  /** httpRoute.path (`:名前` はその入力の値で埋める) */
  path: string;
  /** 行の鍵 (keyColumn の値) を入れる入力 */
  keyInput: string;
  /** 同じ鍵の値を渡す、ほかの必須の鍵の入力 (keyColumn・主キーの候補で、keyInput でないもの。例: パスが :cardId で、入力 id も必須) */
  keyAliases: string[];
  /** 先の状態を入れる入力。呼び先が状態をリテラルで決めるなら null (渡さない) */
  toInput: string | null;
  /** 版 (versionColumn の値) を入れる入力。無ければ null */
  versionInput: string | null;
}

export interface KanbanMovePlan {
  from: string;
  to: string;
  /** 落とす列の id */
  lane: string;
  trigger: string;
  /** 呼び先。決まらなければ null (problems に理由。生成の設定には入れない) */
  call: KanbanCallPlan | null;
}

/** カードのリンクの材料。path は `:名前` / `:名前?` の形 (Next.js の `[名前]` もそろえる)。args は 道の引数 + 問い合わせの引数 → 列 */
export interface KanbanCardLinkPlan {
  screenId: string;
  path: string;
  args: Array<{ name: string; column: string }>;
}

export interface KanbanReadOnlyPlan {
  column: string;
  /** あれば、列の値がこのどれかと等しいとき。無ければ、列の値が真のとき */
  values?: Array<string | number | boolean>;
}

/** message は機械向けの文 (ID を含む)。human は人向けの文 (列を表示名で書く。無ければ message と同じ。#1785) */
export interface KanbanProblem { severity: "error" | "warning" | "info"; message: string; human?: string }

export interface KanbanPlan {
  viewDefinitionId: string;
  name: string;
  stateMachine: string;
  /** 状態の値を持つ列 (columns[].name) */
  groupBy: string;
  keyColumn: string | null;
  versionColumn: string | null;
  /** カードに出す列 (groupBy・鍵・版を除いた columns の順) */
  cardColumns: Array<{ name: string; label: string }>;
  lanes: Array<{ id: string; label: string; states: Array<{ name: string; label: string }> }>;
  /** どの列にも無い状態 (そのカードは出さない) */
  unplacedStates: string[];
  moves: KanbanMovePlan[];
  /** カードのリンク。無ければ (または誤りがあれば) null */
  cardLink: KanbanCardLinkPlan | null;
  /** 読むだけのカードの条件。無ければ (または誤りがあれば) null */
  readOnlyWhen: KanbanReadOnlyPlan | null;
  /** 携帯の幅での列の並べ方 (既定 stack) */
  narrowLayout: KanbanNarrowLayout;
  problems: KanbanProblem[];
}

/** 携帯の幅 (md 未満) での列の並べ方 (#1684・#1691)。stack = 縦に積む / scroll = 横に並べて送る / tabs = 列の名前のタブで 1 列ずつ */
export const KANBAN_NARROW_LAYOUTS = ["stack", "scroll", "tabs"] as const;
export type KanbanNarrowLayout = (typeof KANBAN_NARROW_LAYOUTS)[number];

type View = NonNullable<DesignDocInput["viewDefinitions"]>[number];
type Action = DocFlow["actions"][number];

function findAction(f: DocFlow | undefined, aid: string): Action | undefined {
  if (!f) return undefined;
  return aid ? f.actions.find((a) => a.id === aid) : f.actions.length === 1 ? f.actions[0] : undefined;
}

/** ビュー定義 1 つの材料。kind = kanban で kanban の設定があるときだけ */
export function buildKanbanPlan(input: DesignDocInput, view: View): KanbanPlan | null {
  if (view.kind !== "kanban" || !isRecord(view.kanban)) return null;
  const k = view.kanban;
  const problems: KanbanProblem[] = [];
  const err = (message: string, human?: string) => problems.push({ severity: "error", message, ...(human ? { human } : {}) });
  const warn = (message: string, human?: string) => problems.push({ severity: "warning", message, ...(human ? { human } : {}) });
  const info = (message: string) => problems.push({ severity: "info", message });
  const columns = recs(view.columns);
  const colNames = new Set(columns.map((c) => str(c.name)));
  const groupBy = str(view.groupBy);
  const smName = str(k.stateMachine);
  const keyColumn = str(k.keyColumn) || null;
  const versionColumn = str(k.versionColumn) || null;

  if (!groupBy) err("カンバンには、状態の値を持つ列 (groupBy) が要ります");
  else if (!colNames.has(groupBy)) err(`groupBy の列「${groupBy}」が、列 (columns) にありません`);
  if (keyColumn && !colNames.has(keyColumn)) err(`鍵の列「${keyColumn}」(keyColumn) が、列 (columns) にありません`);
  if (versionColumn && !colNames.has(versionColumn)) err(`版の列「${versionColumn}」(versionColumn) が、列 (columns) にありません`);

  const cardLink = resolveCardLink(input, k, colNames, err, warn, info);
  const readOnlyWhen = resolveReadOnlyWhen(k, colNames, groupBy, err, warn);
  const nl = k.narrowLayout;
  const isLayout = (v: unknown): v is KanbanNarrowLayout => (KANBAN_NARROW_LAYOUTS as readonly unknown[]).includes(v);
  if (nl !== undefined && !isLayout(nl)) err(`narrowLayout「${String(nl)}」は使えません (${KANBAN_NARROW_LAYOUTS.join("・")} のどれか)`);
  const narrowLayout: KanbanNarrowLayout = isLayout(nl) ? nl : "stack";

  const sm = (input.genericDefinitions ?? []).find((g) => g.kind === "state-machine" && g.name === smName);
  const plan: KanbanPlan = {
    viewDefinitionId: view.id, name: str(view.name) || view.id, stateMachine: smName, groupBy, keyColumn, versionColumn,
    cardColumns: columns.filter((c) => ![groupBy, keyColumn, versionColumn].includes(str(c.name))).map((c) => ({ name: str(c.name), label: str(c.displayName) || str(c.name) })),
    lanes: [], unplacedStates: [], moves: [], cardLink, readOnlyWhen, narrowLayout, problems,
  };
  if (!sm) { err(`状態遷移「${smName}」(kanban.stateMachine) がありません`); return dedupe(plan); }

  const states = recs(sm.states).map((s) => ({ name: str(s.name), label: str(s.label) || str(s.name) })).filter((s) => s.name);
  const stateByName = new Map(states.map((s) => [s.name, s] as const));
  // groupBy の列が、状態遷移の状態のカラムと同じか
  const st = stateTableOf(input, sm);
  const gcol = columns.find((c) => str(c.name) === groupBy);
  const ref = gcol && isRecord(gcol.tableColumnRef) ? gcol.tableColumnRef : undefined;
  if (st && ref) {
    const refCol = (st.table.columns ?? []).find((c) => c.id === str(ref.columnId) || c.physicalName === str(ref.columnId));
    if (str(ref.tableId) !== st.table.id || refCol?.physicalName !== st.stateColumn) warn(`groupBy の列「${groupBy}」が、状態遷移「${smName}」の状態のカラム (${st.table.id}.${st.stateColumn}) を指していません`, `状態で分ける列「${groupBy}」が、状態遷移「${smName}」の状態の列 (テーブル「${st.table.name ?? st.table.id}」の「${st.stateColumn}」) を指していません`);
  }

  // 列
  const lanesIn = recs(k.lanes);
  if (lanesIn.length) {
    const ids = new Set<string>();
    const placed = new Map<string, string>();
    // 人向けの列の呼び名 (見出しが無ければ何番目か。列の ID は出さない)
    const laneHuman = (l: Record<string, unknown>) => (str(l.label) ? `列「${str(l.label)}」` : `名前の無い列 (${lanesIn.indexOf(l) + 1} 番目)`);
    for (const l of lanesIn) {
      const id = str(l.id);
      if (ids.has(id)) err(`列の id「${id}」が重なっています`, `同じ ID の列が 2 つ以上あります (${lanesIn.filter((x) => str(x.id) === id).map(laneHuman).join("・")})`);
      ids.add(id);
      const ls: Array<{ name: string; label: string }> = [];
      for (const n of Array.isArray(l.states) ? l.states.map(str) : []) {
        const s = stateByName.get(n);
        if (!s) { err(`列「${str(l.label) || id}」の状態「${n}」が、状態遷移「${smName}」にありません`, `${laneHuman(l)}の状態「${n}」が、状態遷移「${smName}」にありません`); continue; }
        if (placed.has(n)) { err(`状態「${n}」が 2 つの列 (${placed.get(n)}・${str(l.label) || id}) にあります。1 つの状態は 1 つの列にだけ置きます`); continue; }
        placed.set(n, str(l.label) || id);
        ls.push(s);
      }
      if (!(Array.isArray(l.states) && l.states.length)) err(`列「${str(l.label) || id}」に状態がありません (1 つ以上の状態を選びます)`, `${laneHuman(l)}に状態がありません (1 つ以上の状態を選びます)`);
      plan.lanes.push({ id, label: str(l.label) || id, states: ls });
    }
    plan.unplacedStates = states.filter((s) => !placed.has(s.name)).map((s) => s.name);
    if (plan.unplacedStates.length) info(`どの列にも無い状態 (${plan.unplacedStates.join("・")}) のカードは、カンバンに出しません`);
  } else plan.lanes = states.map((s) => ({ id: s.name, label: s.label, states: [s] }));

  const laneOf = new Map<string, { id: string; index: number }>();
  for (const l of plan.lanes) l.states.forEach((s, index) => laneOf.set(s.name, { id: l.id, index }));

  // 動き: 人が起こせる遷移
  const transitions = recs(sm.transitions);
  const manual = transitions.filter((t) => t.manual === true);
  if (!manual.length) { warn(`状態遷移「${smName}」に、人が起こせる遷移 (manual: true) がありません。カードを引いて動かせません`); return dedupe(plan); }
  const flowById = new Map(input.flows.map((f) => [f.meta.id, f] as const));
  const move = isRecord(k.moveAction) ? k.moveAction : undefined;
  // 列をまたぐ人の遷移ごとに呼び先を決める。カンバンから渡せない必須の入力がある遷移は、入力の画面から起こすもので、動きから外す (info)
  type Cand = { t: Rec; from: string; to: string; lane: string; index: number; call: KanbanCallPlan | null };
  const cands: Cand[] = [];
  for (const t of manual) {
    const from = str(t.from), to = str(t.to);
    const lf = laneOf.get(from), lt = laneOf.get(to);
    if (!lf || !lt) { if (stateByName.has(from) && stateByName.has(to)) info(`遷移「${str(t.trigger)}」(${from} → ${to}) は、元か先の状態がどの列にも無いので、カンバンでは動かせません`); continue; }
    if (lf.id === lt.id) continue; // 同じ列の中の動きは、引いて表せない
    const label = `遷移「${str(t.trigger)}」(${from} → ${to})`;
    const pid = str(t.processFlowId) || str(move?.processFlowId);
    const aid = str(t.processFlowId) ? str(t.actionId) : str(move?.actionId);
    let call: KanbanCallPlan | null = null;
    if (!pid) err(`${label} に処理フロー (processFlowId) が無く、moveAction もありません。カードを落としたときに呼ぶ所がありません`);
    else {
      const r = resolveCall(flowById.get(pid), pid, aid, label, to, !str(t.processFlowId), { keyColumn, versionColumn, st }, err, warn);
      if (r && "needsInput" in r) { info(`${label} は、呼び先の必須の入力「${r.needsInput.join("・")}」をカンバンからは渡せない (渡せるのは 鍵・先の状態・版 だけ) ので、カンバンでは動かせません。入力の画面から起こします`); continue; }
      call = r;
    }
    cands.push({ t, from, to, lane: lt.id, index: lt.index, call });
  }
  // (元の状態, 落とす列) ごとに、列の状態の順で最初のもの。2 つ目からは使わない (info)
  const chosen = new Map<string, Cand>();
  for (const c of cands) {
    const key = `${c.from}\u0000${c.lane}`;
    const prev = chosen.get(key);
    if (!prev || c.index < prev.index) chosen.set(key, c);
  }
  for (const c of cands) {
    const win = chosen.get(`${c.from}\u0000${c.lane}`)!;
    if (win !== c) { info(`遷移「${str(c.t.trigger)}」(${c.from} → ${c.to}) は、同じ列へ先に ${win.from} → ${win.to} があるので、カンバンでは使いません (列の状態の順で前のものを使います)`); continue; }
    plan.moves.push({ from: c.from, to: c.to, lane: c.lane, trigger: str(c.t.trigger), call: c.call });
  }
  if (move && !manual.some((t) => !str(t.processFlowId))) info("moveAction は、処理フローを持たない人の遷移が無いので使いません");
  return dedupe(plan);
}

/** 画面の道を `:名前` / `:名前?` の形にそろえる (Next.js の `[名前]` `[...名前]` は `:名前`、`[[...名前]]` は `:名前?`) */
function normalizePath(path: string): string {
  return path.replace(/\[\[\.\.\.([A-Za-z_][A-Za-z0-9_]*)\]\]/g, ":$1?").replace(/\[(?:\.\.\.)?([A-Za-z_][A-Za-z0-9_]*)\]/g, ":$1");
}

/** カードのリンク (#1684)。誤りがあれば error を出して null (設定には入れない) */
function resolveCardLink(input: DesignDocInput, k: Rec, colNames: ReadonlySet<string>, err: (m: string) => void, warn: (m: string) => void, info: (m: string) => void): KanbanCardLinkPlan | null {
  if (k.cardLink === undefined) return null;
  const link = isRecord(k.cardLink) ? k.cardLink : {};
  const screenId = str(link.screenId);
  if (!screenId) { err("カードのリンクに、行き先の画面 (cardLink.screenId) がありません"); return null; }
  const screen = input.screens.find((s) => s.id === screenId);
  if (!screen) { err(`カードのリンク先の画面「${screenId}」(kanban.cardLink.screenId) がありません`); return null; }
  const label = screen.name || screen.id;
  const path = str(screen.path);
  if (!path) { err(`カードのリンク先の画面「${label}」に path がありません (画面の path が、行き先の URL になります)`); return null; }
  if (screen.purpose === "gadget") warn(`カードのリンク先の画面「${label}」はガジェットです (ガジェットはページの一部の部品で、行き先の URL にはなりません。ページの画面を選びます)`);
  const params = isRecord(link.params) ? link.params : {};
  let bad = false;
  const fail = (m: string) => { bad = true; err(m); };
  for (const [name, col] of Object.entries(params)) if (!colNames.has(str(col))) fail(`カードのリンクの引数「${name}」の列「${str(col)}」が、列 (columns) にありません`);
  const specs = screenPathParamSpecs(path);
  const args: Array<{ name: string; column: string }> = [];
  for (const sp of specs) {
    const explicit = Object.hasOwn(params, sp.name);
    const col = explicit ? str(params[sp.name]) : colNames.has(sp.name) ? sp.name : "";
    if (col && colNames.has(col)) args.push({ name: sp.name, column: col });
    else if (!explicit && !sp.optional) fail(`カードのリンク先の画面「${label}」の道 ${path} の :${sp.name} を埋められません (params に列を指定するか、同じ名前の列を columns に置きます)`);
  }
  for (const [name, col] of Object.entries(params)) {
    if (specs.some((sp) => sp.name === name) || !colNames.has(str(col))) continue;
    args.push({ name, column: str(col) });
    info(`カードのリンクの引数「${name}」は画面の道に無いので、問い合わせの文字列 (?${name}=値) にします`);
  }
  return bad ? null : { screenId, path: normalizePath(path), args };
}

/** 読むだけのカードの条件 (#1684)。誤りがあれば error を出して null */
function resolveReadOnlyWhen(k: Rec, colNames: ReadonlySet<string>, groupBy: string, err: (m: string) => void, warn: (m: string) => void): KanbanReadOnlyPlan | null {
  if (k.readOnlyWhen === undefined) return null;
  const r = isRecord(k.readOnlyWhen) ? k.readOnlyWhen : {};
  const column = str(r.column);
  if (!column) { err("読むだけの条件に、見る列 (readOnlyWhen.column) がありません"); return null; }
  if (!colNames.has(column)) { err(`読むだけの条件の列「${column}」(readOnlyWhen.column) が、列 (columns) にありません`); return null; }
  if (r.values === undefined) {
    if (column === groupBy) warn(`読むだけの条件の列「${column}」は groupBy (状態の列) で、values がありません。状態の値は空でない文字なので、すべてのカードが読むだけになります (values で、読むだけにする状態を指定します)`);
    return { column };
  }
  const given = Array.isArray(r.values) ? r.values : [];
  const values = given.filter((v): v is string | number | boolean => ["string", "number", "boolean"].includes(typeof v));
  if (values.length !== given.length) { err("読むだけの条件の値 (readOnlyWhen.values) に、文字・数・真偽でない値があります (物・null は使えません)"); return null; }
  if (!values.length) { err("読むだけの条件の値 (readOnlyWhen.values) が空です (値を並べるか、省いて「値が真のとき」にします)"); return null; }
  return { column, values };
}

/** 同じ誤り (同じ呼び先の誤りが動きの数だけ出るもの) は 1 件にまとめる */
function dedupe(plan: KanbanPlan): KanbanPlan {
  const seen = new Set<string>();
  plan.problems.splice(0, plan.problems.length, ...plan.problems.filter((p) => { const k = `${p.severity}\u0000${p.message}`; if (seen.has(k)) return false; seen.add(k); return true; }));
  return plan;
}

function resolveCall(
  f: DocFlow | undefined, pid: string, aid: string, label: string, to: string, viaMove: boolean,
  ctx: { keyColumn: string | null; versionColumn: string | null; st: ReturnType<typeof stateTableOf> },
  err: (m: string) => void, warn: (m: string) => void,
): KanbanCallPlan | { needsInput: string[] } | null {
  const where = viaMove ? `moveAction の処理フロー「${f?.meta.name ?? pid}」` : `${label} の処理フロー「${f?.meta.name ?? pid}」`;
  if (!f) { err(`${viaMove ? "moveAction" : label} の処理フロー「${pid}」がありません`); return null; }
  const action = findAction(f, aid);
  if (!action) { err(aid ? `${where} に、アクション「${aid}」がありません` : `${where} にアクションが複数あるので、actionId で選んでください`); return null; }
  const route = action.httpRoute;
  if (!route?.path || !route.method) { err(`${where} のアクションに httpRoute (method・path) が無いので、画面から呼べません`); return null; }
  const inputs = action.inputs ?? [];
  const has = (n: string) => inputs.some((i) => i.name === n);
  if (!ctx.keyColumn) { err("カードの行を指す鍵の列 (kanban.keyColumn) がありません。動かす呼び出しに行の鍵を渡せません"); return null; }
  const pkCands = ctx.st?.primaryKey ? primaryKeyInputCandidates(ctx.st.table, ctx.st.primaryKey) : [];
  // 鍵の候補のうち、パスに出る名前を先に (パスを埋められないと呼べない)。ほかの必須の候補にも同じ値を渡す
  const keyCands = [...new Set([ctx.keyColumn, ...pkCands])];
  const inPath = new Set([...route.path.matchAll(/:([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1]));
  const keyInput = keyCands.find((n) => inPath.has(n) && has(n)) ?? keyCands.find(has);
  if (!keyInput) { err(`${where} に、行の鍵を受ける入力 (${[...new Set([ctx.keyColumn, ...pkCands])].join(" / ")} のどれか) がありません`); return null; }
  // 先の状態: 状態のカラムへの SET が入力なら、その入力。リテラルなら、遷移の先と同じか
  let toInput: string | null = null;
  const v = ctx.st ? stateValueOfAction(action, ctx.st.physicalName, ctx.st.stateColumn) : null;
  if (v?.input && has(v.input)) toInput = v.input;
  else if (v?.literal !== undefined) {
    if (v.literal !== to) { err(`${where} は状態を '${v.literal}' にしますが、${label} の先は ${to} です`); return null; }
  } else if (has("to")) toInput = "to";
  else { err(`${where} に、先の状態を受ける入力 (状態のカラムへの SET = @inputs.<名前>、または to) がありません`); return null; }
  let versionInput: string | null = null;
  if (ctx.versionColumn) {
    if (has(ctx.versionColumn)) versionInput = ctx.versionColumn;
    else warn(`${where} に、版を受ける入力「${ctx.versionColumn}」がありません (版の食い違い (409) を確かめられません)`);
  }
  const keyAliases = keyCands.filter((n) => n !== keyInput && n !== toInput && n !== versionInput && inputs.some((i) => i.name === n && i.required === true));
  const given = new Set([keyInput, ...keyAliases, toInput, versionInput].filter(Boolean) as string[]);
  const missing = inputs.filter((i) => i.required === true && !given.has(i.name)).map((i) => i.name);
  if (missing.length) return { needsInput: missing };
  // パスの :名前 は、渡す入力で埋める。渡さない名前があると空のまま呼んでしまう
  const unfilled = [...route.path.matchAll(/:([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1]).filter((n) => !given.has(n));
  if (unfilled.length) { err(`${where} の httpRoute.path の ${unfilled.map((n) => `:${n}`).join("・")} を、カンバンからは埋められません (埋められるのは 鍵・先の状態・版 の入力だけ)`); return null; }
  return { processFlowId: pid, actionId: str(action.id), method: route.method.toUpperCase(), path: route.path, keyInput, keyAliases, toInput, versionInput };
}

/** 設計のカンバン (kind = kanban で kanban の設定があるビュー定義) ごとに、生成の材料を作る */
export function buildKanbanPlans(input: DesignDocInput, ids?: readonly string[]): KanbanPlan[] {
  const out: KanbanPlan[] = [];
  for (const v of input.viewDefinitions ?? []) {
    if (ids?.length && !ids.includes(v.id)) continue;
    const p = buildKanbanPlan(input, v);
    if (p) out.push(p);
  }
  return out;
}

/** 点検 (check_design)。節は「ビュー定義 <id>」 */
function checkKanbansRaw(input: DesignDocInput): DocIssue[] {
  const out: DocIssue[] = [];
  for (const v of input.viewDefinitions ?? []) {
    const section = `ビュー定義 ${v.id}`;
    if (isRecord(v.kanban) && v.kind !== "kanban") {
      // 人向けの文は表示の種類を画面の名前で (機械向けの文は前の版のまま。#1785)
      const kind = str(v.kind);
      out.push({ severity: "warning", section, message: `カンバンの設定は、表示の種類が「カンバン」のときだけ使います (いまは${kind ? `「${VIEW_DEFINITION_KIND_LABELS[kind] ?? kind}」` : "未設定"})`, detail: `kanban の設定は、kind = kanban のときだけ使います (いまは ${kind || "未設定"})`, location: { field: "kind", ids: { viewDefinitionId: v.id } } });
      continue;
    }
    const p = buildKanbanPlan(input, v);
    // 人向けの文は列を表示名で書く。機械向けの文 (抑制の印) は前の版のまま (#1785)
    // 位置にビュー定義の ID (要確認の「直す」で開く。#1767)
    if (p) for (const x of p.problems) out.push({ severity: x.severity, section, message: `カンバン: ${x.human ?? x.message}`, ...(x.human ? { detail: `カンバン: ${x.message}` } : {}), location: { ids: { viewDefinitionId: v.id } } });
  }
  return out;
}

const camel = (s: string): string => s.replace(/[^A-Za-z0-9]+([A-Za-z0-9])/g, (_, c: string) => c.toUpperCase()).replace(/^[^A-Za-z_]+/, "");

/**
 * 生成の設定 (`<viewDefinitionId>.kanban.ts`)。部品 (雛形の kanban-model.ts) の KanbanConfig の形。
 * 呼び先の決まらない動き (call: null) は入れない (点検の error が知らせる)
 */
export function generateKanbanConfig(plan: KanbanPlan): string {
  const config = {
    id: plan.viewDefinitionId,
    title: plan.name,
    groupBy: plan.groupBy,
    keyColumn: plan.keyColumn ?? "",
    versionColumn: plan.versionColumn,
    narrowLayout: plan.narrowLayout,
    ...(plan.cardLink ? { cardLink: plan.cardLink } : {}),
    ...(plan.readOnlyWhen ? { readOnlyWhen: plan.readOnlyWhen } : {}),
    cardColumns: plan.cardColumns,
    stateLabels: Object.fromEntries(plan.lanes.flatMap((l) => l.states.map((s) => [s.name, s.label]))),
    lanes: plan.lanes.map((l) => ({ id: l.id, label: l.label, states: l.states.map((s) => s.name) })),
    moves: plan.moves.filter((m) => m.call).map((m) => ({
      from: m.from, to: m.to, lane: m.lane,
      call: { method: m.call!.method, path: m.call!.path, keyInput: m.call!.keyInput, ...(m.call!.keyAliases.length ? { keyAliases: m.call!.keyAliases } : {}), toInput: m.call!.toInput, versionInput: m.call!.versionInput },
    })),
  };
  const name = `${camel(plan.viewDefinitionId) || "kanban"}Config`;
  return [
    `// 生成: Harmony のビュー定義「${plan.name}」(${plan.viewDefinitionId}) と状態遷移 ${plan.stateMachine} から (npm run export:kanban)。手で直さない`,
    `// 列と、人が引いて動かせる遷移 (manual) と、その呼び先。部品は ./Kanban.tsx`,
    "import type { KanbanConfig } from './kanban-model';",
    "",
    `export const ${name}: KanbanConfig = ${JSON.stringify(config, null, 2)};`,
    "",
  ].join("\n");
}

/** 指摘に検査の種類を付けて返す (#1805。種類の決まらない指摘は、試験の中で止まる) */
export function checkKanbans(input: DesignDocInput): DocIssue[] {
  return checkKanbansRaw(input).map((x) => attachIssueKind(x));
}
