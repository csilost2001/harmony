/**
 * 形の崩れた設計を、読む側が落ちない形にそろえる (改善提案 50 件 第 3 弾、#1611)。
 *
 * 設計は途中でも保存でき、手で書いた・AI が書いた JSON には、一覧であるはずの項目が文字や null になっているものがある。
 * 読み取りの処理 (点検・設計書・一覧・DDL・流れの文章) は、一覧を一覧として歩くので、そのままだと `x is not iterable` で落ち、
 * 1 つの崩れた設計のせいで、ほかの設計まで読めなくなる。ここで、一覧でないものは空の一覧に、一覧の中の項目でないものは捨てて、読める形にする。
 *
 * - **原本は変えない**: 写し (structuredClone) を直して返す。保存には使わない (崩れた部分を黙って消さない)
 * - **崩れは別の経路で知らせる**: スキーマ違反の検査 (backend の collectSchemaIssues) は、原本のファイルを読んで「要確認」に出す
 * - 直すのは、読む側が一覧として歩く項目だけ。値の中身 (名前・式・型) は見ない
 */
type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);
const recs = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter(isRec) : []);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
/** あるときだけ、項目の一覧にそろえる (無い項目は足さない) */
const fixList = (o: Rec, key: string): Rec[] | undefined => { if (key in o && o[key] !== undefined) { const v = recs(o[key]); o[key] = v; return v; } return undefined; };
const fixStrings = (o: Rec, key: string): void => { if (key in o && o[key] !== undefined) o[key] = strs(o[key]); };
const clone = <T,>(v: T): T => structuredClone(v);

/** 入れ子の工程を持つ項目 (docs/spec/process-flow-step-kinds.md。flowWords.ts の stepChildLists と同じ場所) */
const STEP_LIST_KEYS = ["steps", "subSteps", "onCommit", "onRollback", "onApproved", "onRejected", "onTimeout"];

function fixSteps(list: Rec[], depth = 0): void {
  if (depth > 200) return; // 循環・異常に深い入れ子で止まらないように
  for (const s of list) {
    for (const k of STEP_LIST_KEYS) { const child = fixList(s, k); if (child) fixSteps(child, depth + 1); }
    const branches = fixList(s, "branches");
    for (const b of branches ?? []) { const child = fixList(b, "steps"); if (child) fixSteps(child, depth + 1); }
    if ("elseBranch" in s && s.elseBranch !== undefined) {
      if (isRec(s.elseBranch)) { const child = fixList(s.elseBranch, "steps"); if (child) fixSteps(child, depth + 1); } else delete s.elseBranch;
    }
    if ("inlineBranch" in s && s.inlineBranch !== undefined) {
      if (isRec(s.inlineBranch)) for (const k of ["ok", "ng"]) { const child = fixList(s.inlineBranch, k); if (child) fixSteps(child, depth + 1); } else delete s.inlineBranch;
    }
    if ("outcomes" in s && s.outcomes !== undefined) {
      if (isRec(s.outcomes)) {
        for (const [name, o] of Object.entries(s.outcomes)) {
          if (!isRec(o)) { delete s.outcomes[name]; continue; }
          const child = fixList(o, "sideEffects"); if (child) fixSteps(child, depth + 1);
        }
      } else delete s.outcomes;
    }
    fixList(s, "rules");
    if ("outputBinding" in s && s.outputBinding !== undefined && !isRec(s.outputBinding) && typeof s.outputBinding !== "string") delete s.outputBinding;
    if ("argumentMapping" in s && s.argumentMapping !== undefined && !isRec(s.argumentMapping)) delete s.argumentMapping;
  }
}

/** 処理フロー: actions・工程 (入れ子も)・入力 / 出力 / 応答・分岐の道 */
export function sanitizeProcessFlow<T>(flow: T): T {
  if (!isRec(flow)) return flow;
  const f = clone(flow) as Rec;
  if (!isRec(f.meta)) f.meta = {};
  if ("context" in f && f.context !== undefined && !isRec(f.context)) delete f.context;
  const actions = recs(f.actions);
  f.actions = actions;
  for (const a of actions) {
    const steps = recs(a.steps);
    a.steps = steps;
    fixSteps(steps);
    for (const k of ["inputs", "outputs", "responses"]) fixList(a, k);
    fixStrings(a, "requiredPermissions");
    if ("httpRoute" in a && a.httpRoute !== undefined && !isRec(a.httpRoute)) delete a.httpRoute;
  }
  return f as T;
}

/** テーブル: カラム・索引 (その列)・制約 (その列の id)・既定値・トリガー */
export function sanitizeTable<T>(table: T): T {
  if (!isRec(table)) return table;
  const t = clone(table) as Rec;
  t.columns = recs(t.columns);
  for (const idx of fixList(t, "indexes") ?? []) idx.columns = recs(idx.columns);
  // 種類 (kind) のない制約は、何の制約か決められないので読まない。名前 (id / physicalName) のない制約には、DDL で使う仮の名前を付ける
  if (Array.isArray(t.constraints)) t.constraints = recs(t.constraints).filter((c) => typeof c.kind === "string");
  (t.constraints as Rec[] | undefined)?.forEach((c, i) => { if (typeof c.id !== "string" && typeof c.physicalName !== "string") c.id = `constraint_${i + 1}`; });
  for (const idx of (Array.isArray(t.indexes) ? t.indexes as Rec[] : [])) if (typeof idx.id !== "string" && typeof idx.physicalName !== "string") idx.id = "index";
  for (const c of fixList(t, "constraints") ?? []) { fixStrings(c, "columnIds"); fixStrings(c, "referencedColumnIds"); if (c.kind !== "check" && !Array.isArray(c.columnIds)) c.columnIds = []; if (c.kind === "foreignKey" && !Array.isArray(c.referencedColumnIds)) c.referencedColumnIds = []; }
  fixList(t, "defaults");
  for (const trg of fixList(t, "triggers") ?? []) { fixStrings(trg, "events"); if (typeof trg.body !== "string") trg.body = ""; if (!Array.isArray(trg.events)) trg.events = []; }
  return t as T;
}

/** 画面: 画面項目 (そのイベント・選択肢・一覧の列)・必要な権限 */
export function sanitizeScreen<T>(screen: T): T {
  if (!isRec(screen)) return screen;
  const s = clone(screen) as Rec;
  for (const it of fixList(s, "items") ?? []) {
    fixList(it, "events"); fixList(it, "options");
    if ("binding" in it && it.binding !== undefined && !isRec(it.binding)) delete it.binding;
    else if (isRec(it.binding) && "ref" in it.binding && it.binding.ref !== undefined && !isRec(it.binding.ref)) delete it.binding.ref;
    if ("presentation" in it && it.presentation !== undefined) { if (isRec(it.presentation)) fixList(it.presentation, "columns"); else delete it.presentation; }
  }
  fixStrings(s, "permissions");
  if ("layout" in s && s.layout !== undefined && !isRec(s.layout)) delete s.layout;
  return s as T;
}

/** 帳票: 出力条件・部 (その項目) */
export function sanitizeReport<T>(report: T): T {
  if (!isRec(report)) return report;
  const r = clone(report) as Rec;
  fixList(r, "params");
  r.sections = recs(r.sections);
  for (const sec of r.sections as Rec[]) sec.fields = recs(sec.fields);
  for (const k of ["output", "trigger"]) if (k in r && r[k] !== undefined && !isRec(r[k])) delete r[k];
  return r as T;
}

/** 業務フロー: レーン・工程 (その次の工程) */
export function sanitizeBusinessFlow<T>(flow: T): T {
  if (!isRec(flow)) return flow;
  const f = clone(flow) as Rec;
  f.lanes = recs(f.lanes).filter((l) => typeof l.id === "string");
  f.steps = recs(f.steps).filter((s) => typeof s.id === "string");
  for (const s of f.steps as Rec[]) fixList(s, "next");
  return f as T;
}
