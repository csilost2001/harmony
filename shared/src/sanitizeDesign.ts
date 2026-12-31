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
    // 失敗時の副作用: errorHandling.outcomes.<結果>.sideEffects (スキーマの ErrorHandling。読む側 = flowWords.ts の stepChildLists も、ここを歩く)
    if ("errorHandling" in s && s.errorHandling !== undefined) {
      const eh = s.errorHandling;
      if (!isRec(eh)) delete s.errorHandling;
      else if ("outcomes" in eh && eh.outcomes !== undefined) {
        if (isRec(eh.outcomes)) {
          for (const [name, o] of Object.entries(eh.outcomes)) {
            if (!isRec(o)) { delete eh.outcomes[name]; continue; }
            const child = fixList(o, "sideEffects"); if (child) fixSteps(child, depth + 1);
          }
        } else delete eh.outcomes;
      }
    }
    // 検証の規則 (rules) は、検証の工程だけが持つ。拡張の工程が別の形の rules を持っていても、触らない
    if (s.kind === "validation") fixList(s, "rules");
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
  for (const c of fixList(t, "constraints") ?? []) { fixStrings(c, "columnIds"); fixStrings(c, "referencedColumnIds"); if (c.kind === "exclusion") { c.elements = (Array.isArray(c.elements) ? c.elements : []).filter((e: unknown) => !!e && typeof e === "object" && !Array.isArray(e)).map((e: Rec) => ({ ...e, ...(e.columnId !== undefined && typeof e.columnId !== "string" ? { columnId: String(e.columnId) } : {}), ...(e.expression !== undefined && typeof e.expression !== "string" ? { expression: String(e.expression) } : {}), ...(e.operator !== undefined && typeof e.operator !== "string" ? { operator: String(e.operator) } : {}) })); if (c.where !== undefined && typeof c.where !== "string") delete c.where; if (c.method !== undefined && typeof c.method !== "string") delete c.method; } else if (c.kind !== "check" && !Array.isArray(c.columnIds)) c.columnIds = []; if (c.kind === "foreignKey" && !Array.isArray(c.referencedColumnIds)) c.referencedColumnIds = []; }
  fixList(t, "defaults");
  for (const trg of fixList(t, "triggers") ?? []) { fixStrings(trg, "events"); if (typeof trg.body !== "string") trg.body = ""; if (!Array.isArray(trg.events)) trg.events = []; }
  return t as T;
}

function fixNodes(list: Rec[], depth = 0): void {
  if (depth > 200) return;
  for (const n of list) {
    if ("children" in n && n.children !== undefined) { const c = fixList(n, "children"); if (c) fixNodes(c, depth + 1); }
    if ("props" in n && n.props !== undefined && !isRec(n.props)) delete n.props;
    if ("args" in n && n.args !== undefined && !isRec(n.args)) delete n.args;
  }
}

/** 画面: 画面項目 (そのイベント・選択肢・一覧の列)・必要な権限・部品の木 */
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
  // 部品の木: 部品でないもの (null など) を捨てる。子の一覧が一覧でなければ消す (展開・たどりが落ちないように。#1768)
  if (isRec(s.layout)) { const nodes = fixList(s.layout, "nodes") ?? (s.layout.nodes = []); fixNodes(nodes as Rec[]); }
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

/**
 * そろえる前 (原本) と、そろえた後の違いの場所 (最大 max 件。`sections[0].fields` の形)。空なら、崩れは無い。
 * そろえた写しだけを検査に渡すと、崩れが黙って消える。原本のスキーマの検査が無い種類 (帳票・業務フロー) では、これを「要確認」に出す
 */
export function shapeProblems(raw: unknown, fixed: unknown, max = 5): string[] {
  const out: string[] = [];
  const kind = (v: unknown): string => (v === null ? "null" : Array.isArray(v) ? "一覧" : typeof v === "object" ? "項目" : typeof v === "string" ? "文字" : typeof v === "number" ? "数" : typeof v);
  const walk = (a: unknown, b: unknown, at: string): void => {
    if (out.length >= max) return;
    if (Array.isArray(a) && Array.isArray(b)) {
      // 項目でないものは捨てられている: 残った項目を、順に突き合わせる
      const kept = a.filter(isRec);
      if (kept.length !== a.length) out.push(`${at}: 項目でないものが ${a.length - kept.length} 個入っている`);
      kept.forEach((x, i) => walk(x, b[i], `${at}[${a.indexOf(x)}]`));
      return;
    }
    if (isRec(a) && isRec(b)) {
      for (const k of Object.keys(a)) {
        if (out.length >= max) return;
        const p = at ? `${at}.${k}` : k;
        if (!(k in b)) { out.push(`${p}: ${kind(a[k])} は、この項目に書けない形`); continue; }
        walk(a[k], b[k], p);
      }
      return;
    }
    if (Array.isArray(b) && !Array.isArray(a)) { out.push(`${at}: 一覧であるはずが、${kind(a)}`); return; }
    if (isRec(b) && !isRec(a)) { out.push(`${at}: 項目であるはずが、${kind(a)}`); return; }
  };
  walk(raw, fixed, "");
  return out;
}
