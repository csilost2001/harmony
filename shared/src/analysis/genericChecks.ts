/**
 * 汎用定義のうち、状態遷移 (state-machine)・初期データ (seed-data)・非機能要件 (requirement)・ジョブ (job-definition)・DB の関数 (db-function、#1687)・見た目の決めごと (design-tokens、#1859) の点検 (#1499)。
 * 設計どうしの参照 (テーブル・処理フローの有無) は integrity.ts の x-ref-kind の検査が見る。ここは、定義の中の整合と、他の設計との突き合わせ。
 * 純粋関数で、書き込まない。仕様: docs/spec/generic-definition-layer.md §4.2.1 / docs/spec/design-check.md
 */
import { attachIssueKind } from "./issueKinds.js";
import type { DesignDocInput, DocIssue, DocTable } from "../designDocument.js";
import { buildStateMachinePlans } from "../stateMachineGen.js";
import { dbFunctionParams, isTriggerReturns } from "../dbFunction.js";
import { textOrEmpty } from "../multilineText.js";
import { designTokensProblems, pickDesignTokens } from "../designTokens.js";
import { calledOutsideTrigger, collectDbFunctionCalls, dbFunctionDefinitions, matchDbFunctions, type DbFunctionCaller } from "./dbFunctionCalls.js";

type Rec = Record<string, unknown>;
const isRecord = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);
const recs = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter(isRecord) : []);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

const KIND_LABEL: Record<string, string> = { "state-machine": "状態遷移", "seed-data": "初期データ", requirement: "非機能要件", "job-definition": "ジョブ", "db-function": "DB の関数", "design-tokens": "見た目の決めごと" };
const NUMERIC = /^(TINYINT|SMALLINT|MEDIUMINT|INT|INTEGER|BIGINT|DECIMAL|NUMERIC|FLOAT|DOUBLE|REAL|NUMBER)\b/i;
const ISO_DURATION = /^P(?!$)(\d+Y)?(\d+M)?(\d+W)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+(\.\d+)?S)?)?$/;
const CRON_MACROS = new Set(["@yearly", "@annually", "@monthly", "@weekly", "@daily", "@midnight", "@hourly"]);
const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const WEEKDAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

/** cron の 1 つの欄 (`*` `?` 数 `a-b` `*\/n` `a-b/n` と、コンマの並び。月・曜日は英名も)。範囲を外れた数は不可。Quartz の `L` `W` `#` は、形だけ許す */
function cronFieldOk(field: string, min: number, max: number, names?: string[]): boolean {
  return field.split(",").every((item) => {
    const [range, step, ...extra] = item.split("/");
    if (extra.length || item === "") return false;
    if (step !== undefined && !/^\d+$/.test(step)) return false;
    if (range === "*" || range === "?") return true;
    const num = (x: string): number | null => {
      if (/^\d+$/.test(x)) { const n = Number(x); return n >= min && n <= max ? n : null; }
      const i = names ? names.indexOf(x.toUpperCase()) : -1;
      return i >= 0 ? i + (min === 0 && names === WEEKDAYS ? 0 : min) : null;
    };
    if (/[LW#]/.test(range) && /^[0-9LW#\-]+$/i.test(range)) return true;
    const parts = range.split("-");
    if (parts.length > 2) return false;
    const nums = parts.map(num);
    return nums.every((n) => n !== null) && (nums.length < 2 || (nums[0] as number) <= (nums[1] as number));
  });
}
function cronOk(expr: string): boolean {
  if (CRON_MACROS.has(expr.toLowerCase())) return true;
  const f = expr.split(/\s+/).filter(Boolean);
  return f.length === 5 && cronFieldOk(f[0], 0, 59) && cronFieldOk(f[1], 0, 23) && cronFieldOk(f[2], 1, 31) && cronFieldOk(f[3], 1, 12, MONTHS) && cronFieldOk(f[4], 0, 7, WEEKDAYS);
}

/** 汎用定義の指摘の位置 (定義の種類と名前。要確認の「直す」で定義を開く。#1767) */
const defLoc = (kind: string, name: string): NonNullable<DocIssue["location"]> => ({ ids: { definitionKind: kind, definitionName: name } });

function checkGenericDefinitionsRaw(input: DesignDocInput): DocIssue[] {
  const out: DocIssue[] = [];
  const tableById = new Map(input.tables.map((t) => [t.id, t] as const));
  const flowById = new Map(input.flows.map((f) => [f.meta.id, f] as const));
  const defs = (input.genericDefinitions ?? []).filter((g) => KIND_LABEL[g.kind]);

  for (const g of defs) {
    const sec = `${KIND_LABEL[g.kind]} ${g.name}`;
    // human: 人向けの文 (内部の ID を出さない。無ければ message から作る)。message は機械向けの文 (抑制の印) で前の版のまま (#1785)
    // 位置に定義の種類と名前 (要確認の「直す」で定義を開く。#1767)
    const location = defLoc(g.kind, g.name);
    const warn = (message: string, human?: string): void => { out.push({ severity: "warning", section: sec, ...(human ? { message: human, detail: message } : { message }), location }); };
    const info = (message: string): void => { out.push({ severity: "info", section: sec, message, location }); };
    if (g.kind === "state-machine") checkStateMachine(g, warn, info, tableById, flowById, input, (message) => { out.push({ severity: "error", section: sec, message, location }); });
    else if (g.kind === "seed-data") checkSeedData(g, warn, tableById);
    else if (g.kind === "requirement") checkRequirement(g, warn, info, flowById);
    else if (g.kind === "db-function") checkDbFunction(g, warn, (message) => { out.push({ severity: "error", section: sec, message, location }); });
    else if (g.kind === "design-tokens") {
      // 見た目の決めごと (#1859): プロジェクトに 1 つ。複数あれば、名前の順の最初 (使うもの) の指摘に、ほかの名前を出す
      const { def: used, others } = pickDesignTokens(defs);
      for (const x of designTokensProblems(g, used === g ? others.map((o) => o.name) : [])) {
        if (x.severity === "warning") warn(x.message); else if (x.severity === "info") info(x.message); else out.push({ severity: "error", section: sec, message: x.message, location });
      }
      if (used && used !== g) warn(`見た目の決めごとは「${used.name}」を使い、この決めごとは使いません (プロジェクトに 1 つにしてください)`);
    }
    else checkJob(g, warn, info);
  }
  checkDbFunctionCalls(input, out);

  // 同時に動かさない組 (#1645): 組の名前は、2 つ以上のジョブで同じにして初めて効く
  const byGroup = new Map<string, string[]>();
  // ジョブ以外の種類 (メッセージ・ドメイン型など、上の 4 種類のほかも含む) に付けたものも見る
  for (const g of input.genericDefinitions ?? []) {
    const grp = typeof g.exclusionGroup === "string" ? g.exclusionGroup : "";
    if (!grp) continue;
    if (g.kind !== "job-definition") { out.push({ severity: "info", section: `${KIND_LABEL[g.kind] ?? g.kind} ${g.name}`, message: `同時に動かさない組 (exclusionGroup「${grp}」) は、ジョブでだけ使います`, location: defLoc(g.kind, g.name) }); continue; }
    byGroup.set(grp, [...(byGroup.get(grp) ?? []), g.name]);
  }
  for (const [grp, names] of byGroup) {
    if (names.length === 1) out.push({ severity: "info", section: `ジョブ ${names[0]}`, location: defLoc("job-definition", names[0]), message: `同時に動かさない組「${grp}」のジョブが、ほかにありません (組は 2 つ以上のジョブに同じ名前を付けて使います。名前の書き間違いかもしれません)` });
  }

  // 同じテーブルへの初期データが複数あると、どちらが正か分からない
  const byTable = new Map<string, string[]>();
  for (const g of defs) if (g.kind === "seed-data" && typeof g.tableId === "string") byTable.set(g.tableId, [...(byTable.get(g.tableId) ?? []), g.name]);
  for (const [tableId, names] of byTable) {
    if (names.length > 1) out.push({ severity: "warning", section: `初期データ ${names[0]}`, location: defLoc("seed-data", names[0]), message: `テーブル「${tableId}」への初期データが ${names.length} つあります (${names.join("・")})。1 つにまとめてください` });
  }
  return out;
}

type Warn = (message: string, human?: string) => void;
type G = DesignDocInput["genericDefinitions"] extends Array<infer T> | undefined ? T : never;

function columnMatches(t: DocTable, key: string): boolean {
  return (t.columns ?? []).some((c) => c.id === key || c.physicalName === key);
}

function checkStateMachine(g: G, warn: Warn, info: Warn, tableById: Map<string, DocTable>, flowById: Map<string, DesignDocInput["flows"][number]>, input: DesignDocInput, error: Warn): void {
  const states = recs(g.states);
  const transitions = recs(g.transitions);
  const names = states.map((s) => str(s.name));
  const seen = new Set<string>();
  for (const n of names) { if (n && seen.has(n)) warn(`状態「${n}」が重複しています`); seen.add(n); }
  const initial = states.filter((s) => s.initial === true).map((s) => str(s.name));
  if (states.length && initial.length === 0) warn("最初の状態 (initial) がありません");
  if (initial.length > 1) warn(`最初の状態 (initial) が ${initial.length} つあります (${initial.join("・")})。1 つにしてください`);
  const known = new Set(names);
  for (const t of transitions) {
    const from = str(t.from), to = str(t.to);
    if (from && !known.has(from)) warn(`遷移「${str(t.trigger)}」の元の状態「${from}」が、状態の一覧にありません`);
    if (to && !known.has(to)) warn(`遷移「${str(t.trigger)}」の先の状態「${to}」が、状態の一覧にありません`);
    const pid = str(t.processFlowId);
    const aid = str(t.actionId);
    if (aid && !pid) warn(`遷移「${str(t.trigger)}」にアクション「${aid}」がありますが、処理フロー (processFlowId) がありません`, `遷移「${str(t.trigger)}」に呼ぶ処理がありますが、処理フローがありません`);
    if (pid && aid) {
      const f = flowById.get(pid);
      if (f && !(f.actions ?? []).some((a) => a.id === aid)) warn(`遷移「${str(t.trigger)}」のアクション「${aid}」が、処理フロー「${f.meta.name ?? pid}」にありません`, `遷移「${str(t.trigger)}」の呼ぶ処理が、処理フロー「${f.meta.name ?? pid}」にありません (消されたか、ID が変わった処理)`);
    }
  }
  // 条件の式 (#1646): 読めるか・表のカラムと処理フローの入力にあるか。言葉だけの条件で、確かめる所が無いもの
  const [plan] = buildStateMachinePlans({ ...input, genericDefinitions: [g] });
  // 読めない式は生成できないので error (#1677)。元と先の重なりは下の warning で知らせる
  for (const gp of plan?.guards ?? []) for (const e of gp.errors) if (!e.startsWith("同じ元と先")) error(`遷移「${gp.trigger}」(${gp.from} → ${gp.to}) の条件の式: ${e}`);
  // 外への副作用のあとでしか条件の式を確かめられない処理フロー (#1677 の M1)
  for (const fi of plan?.flowInputs ?? []) for (const n of fi.notes) if (n.startsWith("外への副作用")) warn(`処理フロー「${flowById.get(fi.processFlowId)?.meta.name ?? fi.processFlowId}」: ${n}`);
  // 遷移に結ばれていない処理フローが状態を変える: 先の判定も @inputs も対象外 (#1677 v2)。条件の式があるときだけ知らせる
  if (plan?.guards.length) for (const u of plan.unlinkedFlows) info(`処理フロー「${u.name}」は状態のカラムを変えますが、どの遷移の processFlowId にもありません。条件の式は状態を変えるときに判定されますが、外への副作用の前の先の判定と @inputs は対象外です。遷移を起こす処理フローなら、遷移に結んでください`);
  // 同じ元と先の遷移が複数あると、生成のコード (find(from, to)) がどれか 1 つしか引けない (#1677)
  const byPair = new Map<string, string[]>();
  for (const t of transitions) { const k = `${str(t.from)}\u0000${str(t.to)}`; byPair.set(k, [...(byPair.get(k) ?? []), str(t.trigger)]); }
  for (const [k, triggers] of byPair) if (triggers.length > 1) { const [from, to] = k.split("\u0000"); warn(`状態「${from}」から「${to}」への遷移が ${triggers.length} つあります (契機: ${triggers.join("・")})。生成のコードは元と先で遷移を引くので、1 つにまとめてください`); }
  for (const t of transitions) {
    if (str(t.guard) && !str(t.guardExpression) && !str(t.processFlowId)) info(`遷移「${str(t.trigger)}」(${str(t.from)} → ${str(t.to)}) の条件「${str(t.guard)}」を確かめる所がありません (処理フローが無く、式 (guardExpression) もありません)。行の値・設定・呼び出し元・入力で決まる条件なら式で書くと、生成のコードが判定します`);
  }
  // 同じ状態から同じ契機で、条件なしの遷移が複数あると、どれになるか決まらない
  const dup = new Map<string, number>();
  for (const t of transitions) if (!str(t.guard) && !str(t.guardExpression)) { const k = `${str(t.from)}\u0000${str(t.trigger)}`; dup.set(k, (dup.get(k) ?? 0) + 1); }
  for (const [k, n] of dup) if (n > 1) { const [from, trigger] = k.split("\u0000"); warn(`状態「${from}」から契機「${trigger}」で、条件なしの遷移が ${n} つあります (どれになるか決まりません)`); }
  // 終わりの状態からの遷移・行き止まり・到達できない状態
  const out = new Map<string, string[]>();
  for (const t of transitions) out.set(str(t.from), [...(out.get(str(t.from)) ?? []), str(t.to)]);
  // 自分への遷移だけの状態は、先へ進めない (行き止まりと同じ)
  const leaves = (n: string): boolean => !(out.get(n) ?? []).some((to) => to !== n);
  for (const s of states) {
    const n = str(s.name);
    if (s.final === true && (out.get(n) ?? []).length) warn(`終わりの状態「${n}」から、遷移が出ています`);
    if (s.final !== true && n && leaves(n) && transitions.length) warn(`状態「${n}」は、行き先の遷移がなく、終わりの状態でもありません (行き止まり)`);
  }
  // 作るときに使える状態 (#1644): 最初の状態のほかに、行を作るときに入れてよい状態。たどり着けるかの起点にもなる
  const creatable = states.filter((s) => s.creatable === true && s.initial !== true).map((s) => str(s.name)).filter(Boolean);
  for (const s of states) if (s.creatable === true && s.initial === true) info(`状態「${str(s.name)}」は最初の状態なので、「作るときに使える」の印は要りません (最初の状態はいつも作れます)`);
  if (initial.length === 1) {
    const roots = [initial[0], ...creatable];
    const reach = new Set<string>(roots);
    const queue = [...roots];
    while (queue.length) for (const to of out.get(queue.shift()!) ?? []) if (!reach.has(to)) { reach.add(to); queue.push(to); }
    for (const n of names) if (n && !reach.has(n)) warn(`状態「${n}」は、最初の状態${creatable.length ? "・作るときに使える状態" : ""}からたどり着けません`);
  }
  const sc = isRecord(g.stateColumn) ? g.stateColumn : undefined;
  if (sc) {
    const t = tableById.get(str(sc.tableId));
    if (t && str(sc.columnId) && !columnMatches(t, str(sc.columnId))) warn(`状態を入れるカラム「${str(sc.columnId)}」が、テーブル「${t.name ?? t.id}」にありません`, `状態を入れる列が、テーブル「${t.name ?? t.id}」にありません (消されたか、ID が変わった列)`);
  }
}

function checkSeedData(g: G, warn: Warn, tableById: Map<string, DocTable>): void {
  const t = tableById.get(str(g.tableId));
  const rows = recs(g.rows);
  if (!t || !rows.length) return; // テーブルがない指摘は、参照の検査 (tableId) が出す
  const cols = t.columns ?? [];
  const keyOf = (c: (typeof cols)[number]) => (c.id ?? c.physicalName);
  const unknown = new Set<string>();
  for (const r of rows) for (const k of Object.keys(r)) if (!columnMatches(t, k)) unknown.add(k);
  for (const k of unknown) warn(`カラム「${k}」が、テーブル「${t.name ?? t.id}」にありません (初期データの行のキー)`);
  const valueOf = (r: Rec, c: (typeof cols)[number]): unknown => (c.id !== undefined && c.id in r ? r[c.id] : c.physicalName in r ? r[c.physicalName] : undefined);
  for (const c of cols) {
    const label = c.name ?? c.physicalName;
    const required = (c.notNull === true || c.primaryKey === true) && c.autoIncrement !== true && c.defaultValue === undefined;
    let missingAt = -1, nullAt = -1, typeAt = -1, lenAt = -1;
    rows.forEach((r, i) => {
      const v = valueOf(r, c);
      if (v === undefined) { if (required && missingAt < 0) missingAt = i; return; }
      if (v === null) { if ((c.notNull === true || c.primaryKey === true) && nullAt < 0) nullAt = i; return; }
      const numeric = !!c.dataType && NUMERIC.test(c.dataType);
      // 数のカラムに、真偽 (TINYINT(1) など) を入れるのは、よくある書き方なので咎めない
      if (numeric && !(typeof v === "number" || typeof v === "boolean" || (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim()))) && typeAt < 0) typeAt = i;
      // 長さは文字のカラムだけ (DECIMAL の length は桁数)
      if (!numeric && typeof v === "string" && typeof c.length === "number" && c.length > 0 && v.length > c.length && lenAt < 0) lenAt = i;
    });
    if (missingAt >= 0) warn(`${missingAt + 1} 行目に、必須のカラム「${label}」の値がありません`);
    if (nullAt >= 0) warn(`${nullAt + 1} 行目の、必須のカラム「${label}」が null です`);
    if (typeAt >= 0) warn(`${typeAt + 1} 行目の、カラム「${label}」(${c.dataType}) の値が数ではありません`);
    if (lenAt >= 0) warn(`${lenAt + 1} 行目の、カラム「${label}」の値が、長さ ${c.length} を超えています`);
  }
  // 主キーの重複 (主キーの制約があればその列、なければ primaryKey のカラム)
  const pkIds = (t.constraints ?? []).find((c) => c.kind === "primaryKey")?.columnIds;
  const pkCols = pkIds?.length ? cols.filter((c) => c.id !== undefined && pkIds.includes(c.id)) : cols.filter((c) => c.primaryKey === true);
  if (pkCols.length) {
    const seen = new Map<string, number>();
    rows.forEach((r, i) => {
      const key = JSON.stringify(pkCols.map((c) => valueOf(r, c) ?? null));
      if (pkCols.every((c) => valueOf(r, c) === undefined)) return;
      if (seen.has(key)) warn(`${i + 1} 行目は、${seen.get(key)! + 1} 行目と主キー (${pkCols.map(keyOf).join("・")}) が重複しています`);
      else seen.set(key, i);
    });
  }
}

function checkRequirement(g: G, warn: Warn, info: Warn, flowById: Map<string, DesignDocInput["flows"][number]>): void {
  const m = isRecord(g.measure) ? g.measure : undefined;
  if (m && !str(m.metric).trim()) warn("測るもの (measure.metric) が空です");
  const f = flowById.get(str(g.processFlowId));
  if (f) {
    const declared = f.meta.sla !== undefined || (f.actions ?? []).some((a) => a.sla !== undefined);
    if (!declared) info(`対象の処理フロー「${f.meta.name ?? f.meta.id}」に、SLA の宣言がありません (要件を、処理フローの SLA に写すことを検討してください)`);
  }
}

function checkJob(g: G, warn: Warn, info: Warn): void {
  const s = isRecord(g.schedule) ? g.schedule : undefined;
  if (s) {
    const kind = str(s.kind), ex = str(s.expression).trim();
    if (kind === "cron") {
      if (!cronOk(ex)) warn(`cron の式「${ex}」が、5 つの欄 (分 時 日 月 曜日。範囲は 0-59 / 0-23 / 1-31 / 1-12 / 0-7) になっていません`);
    } else if (kind === "interval") {
      if (!ISO_DURATION.test(ex)) warn(`間隔「${ex}」が、ISO 8601 の期間 (例: PT15M) になっていません`);
    } else if (kind === "event" && !ex) warn("出来事を契機にするジョブに、出来事の名前 (expression) がありません");
    else if ((kind === "startup" || kind === "stream") && ex) info(`${kind === "startup" ? "起動のとき" : "流れを受ける"}のジョブでは、式 (expression「${ex}」) は使いません`);
    if ((kind === "startup" || kind === "stream") && str(s.timezone)) info(`${kind === "startup" ? "起動のとき" : "流れを受ける"}のジョブでは、タイムゾーン (timezone「${str(s.timezone)}」) は使いません`);
    if (kind === "stream" && isRecord(g.retry)) info("流れを受けるジョブでは、再実行の方針 (retry) は使いません (切れたときのつなぎ直しは、生成するコードが受け持ちます)");
    if (kind === "stream") checkStream(s, warn);
    else if (s.systemRef !== undefined || s.path !== undefined || s.events !== undefined) info("つなぐ先 (systemRef・path)・出来事ごとの処理フロー (events) は、流れを受けるジョブ (stream) でだけ使います");
  }
  const r = isRecord(g.retry) ? g.retry : undefined;
  if (r && typeof r.maxAttempts === "number" && r.maxAttempts > 1 && (r.backoff === "fixed" || r.backoff === "exponential") && r.intervalSeconds === undefined) info("再実行の間隔の取り方を決めていますが、最初の間隔 (intervalSeconds) がありません");
}

/**
 * 流れを受けるジョブ (#1632): つなぐ先と、出来事ごとの処理フロー。
 * systemRef が外部システムの目録にあるかは見ない (点検の入力に、プロジェクト共通の目録が無いため。画面の選択肢で「目録に無い」と出す)。
 * 空の名前 ("")・処理フローの無い項目は、スキーマの違反 (minLength / required) として出るので、ここでは空白だけの名前と重なりを見る
 */
function checkStream(s: Record<string, unknown>, warn: Warn): void {
  if (!str(s.systemRef).trim()) warn("流れを受けるジョブに、つなぐ先の外部システム (systemRef) がありません");
  if (!str(s.path).trim()) warn("流れを受けるジョブに、流れの道 (path。例: /v1/events/stream) がありません");
  const events = Array.isArray(s.events) ? s.events.filter(isRecord) : [];
  const seen = new Set<string>();
  for (const e of events) {
    const raw = str(e.event), name = raw.trim();
    if (!name) { if (raw) warn("出来事ごとの処理フロー (events) に、出来事の名前 (event) が空白だけのものがあります"); continue; }
    if (seen.has(name)) warn(`出来事「${name}」が、出来事ごとの処理フロー (events) に 2 度あります (どちらで動くか決まりません)`);
    seen.add(name);
    // 処理フローの有無は、スキーマの参照の宣言 (x-ref-kind) で integrity.ts が見る。空はスキーマの違反
  }
}

/** DB の関数 (#1687): 定義の中の整合。名前・型・印・言語の形はスキーマが見る。引数の名前の重複と、本体が空 */
function checkDbFunction(g: G, warn: Warn, error: Warn): void {
  if (!textOrEmpty(g.body).trim()) warn("本体 (body) が空です");
  const seen = new Set<string>();
  for (const p of dbFunctionParams(g)) {
    const n = p.name.toLowerCase();
    if (n && seen.has(n)) error(`引数の名前「${p.name}」が重複しています (PostgreSQL で作れません)`);
    seen.add(n);
  }
}

/**
 * DB の関数 (#1687): 同じ名前の関数が 2 つ (error。PostgreSQL は引数の違う同名の関数を許すが、いまは許さない) と、
 * SQL の中の呼び出しの引数の数 (処理フローの dbAccess の SQL・関数の本体 (自分自身の再帰も)・テーブルのトリガー / CHECK / 既定値・ビュー定義)。定義に無い名前は、組み込みの関数と区別できないので知らせない。
 */
function checkDbFunctionCalls(input: DesignDocInput, out: DocIssue[]): void {
  const defs = dbFunctionDefinitions(input);
  if (!defs.length) return;
  const byName = new Map<string, string[]>();
  for (const g of defs) { const k = g.name.toLowerCase(); byName.set(k, [...(byName.get(k) ?? []), g.name]); }
  const dup = new Set<string>();
  for (const [k, names] of byName) {
    if (names.length < 2) continue;
    dup.add(k);
    out.push({ severity: "error", section: `DB の関数 ${names[0]}`, location: defLoc("db-function", names[0]), message: `同じ名前の DB の関数が ${names.length} つあります (${names.join("・")})。PostgreSQL は引数の違う同名の関数 (オーバーロード) を許しますが、いまは許していません。名前を分けてください` });
  }
  const seen = new Set<string>();
  // location: 要確認の「直す」の飛び先 (工程の SQL・ビュー定義・DB の関数の定義。#1767)
  const place = (caller: DbFunctionCaller): { where: string; section: string; ref?: DocIssue["ref"]; location?: DocIssue["location"] } => caller.kind === "flow"
    ? { where: `工程「${caller.stepId}」の SQL `, section: `処理フロー ${caller.flowName}`, ref: { kind: "processFlow", id: caller.flowId }, location: { field: "sql", ids: { stepId: caller.stepId } } }
    : caller.kind === "table" ? { where: `${caller.place}の SQL `, section: `テーブル ${caller.tableName}`, ref: { kind: "table", id: caller.tableId } }
    : caller.kind === "viewDefinition" ? { where: "ビュー定義の SQL ", section: `ビュー定義 ${caller.name}`, location: { ids: { viewDefinitionId: caller.id } } }
    : { where: "本体の SQL ", section: `DB の関数 ${caller.name}`, location: defLoc("db-function", caller.name) };
  const push = (caller: DbFunctionCaller, message: string): void => {
    const { section, ref, location } = place(caller);
    const key = `${section}|${message}`;
    if (seen.has(key)) return; // 同じ工程が同じ呼び出しを複数回書いていても、1 件
    seen.add(key);
    out.push({ severity: "error", section, message, ...(ref ? { ref } : {}), ...(location ? { location } : {}) });
  };
  for (const { caller, call } of collectDbFunctionCalls(input)) {
    const hits = matchDbFunctions(defs, call);
    if (hits.length !== 1 || dup.has(hits[0].name.toLowerCase())) continue; // 定義に無い (組み込みの関数など)・名前が重なる (別の指摘が出ている)
    const def = hits[0];
    const { where } = place(caller);
    // トリガーの関数 (返りが trigger): トリガーの EXECUTE FUNCTION 名前(引数) の引数は TG_ARGV の文字列なので、宣言した引数と照らさない。トリガーの外から呼んでいたら error
    if (isTriggerReturns(def.returns)) {
      if (calledOutsideTrigger(caller)) push(caller, `${where}が、トリガーの関数「${def.name}」を呼んでいます (トリガーの関数は、テーブルのトリガーからだけ使えます。SQL からは呼べません)`);
      continue;
    }
    const params = dbFunctionParams(def);
    if (call.argCount === params.length) continue;
    push(caller, `${where}が、DB の関数「${def.name}」を引数 ${call.argCount} つで呼んでいますが、定義は引数 ${params.length} つです (${def.name}(${params.map((p) => p.name).join(", ")}))`);
  }
}

/** 指摘に検査の種類を付けて返す (#1805。種類の決まらない指摘は、試験の中で止まる) */
export function checkGenericDefinitions(input: DesignDocInput): DocIssue[] {
  return checkGenericDefinitionsRaw(input).map((x) => attachIssueKind(x));
}
