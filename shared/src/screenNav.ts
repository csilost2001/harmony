/**
 * 一覧と画面のつながりの形と点検 (#1650)。
 *
 * - 一覧の絞り込みの入力: 画面項目の `binding.kind = "queryParam"` (path = 一覧を読むアクションの入力の名前)
 * - 行の選択: 一覧の画面項目の `presentation.selection = "single"`。ボタンのイベントは `@this.item.<一覧>.selectedRow.<道>` でこの行の値を渡す
 * - 行のリンク: 一覧の画面項目の `presentation.rowLink` (行き先の画面・引数・リンクにする列)
 * - リンクの引数: リンク / ボタンの部品の `props.params` (行き先の道の `:名前` / `[名前]` に入れる値。道に無い名前は問い合わせの文字列)
 * - 幅ごとの出し分け: 部品の `props.hideOn` (narrow / medium / wide)
 *
 * 値の書き方は画面の流しの問い合わせ (screen-layout.md §6.3 (d)) とそろえる:
 * 定数・`@route.<この画面の経路の名前>`・`@item.<画面項目>`。行のリンクだけ `@row.<行の中の道>` も使える。
 *
 * 仕様: docs/spec/screen-layout.md §6.4
 */
import { walkLayout, type LayoutNode } from "./screenLayout.js";
import { SCREEN_ITEM_BINDING_KIND_LABELS } from "./screenEditorTerms.js";

export type WidthClass = "narrow" | "medium" | "wide";
export const WIDTH_CLASSES: readonly WidthClass[] = ["narrow", "medium", "wide"];
export const WIDTH_CLASS_LABELS: Record<WidthClass, string> = {
  narrow: "狭い (スマホ。768px 未満)",
  medium: "中 (タブレット。768〜1023px)",
  wide: "広い (1024px 以上)",
};

/** 一覧の行のリンク */
export interface RowLink {
  /** 行き先の画面 */
  screenRef: string;
  /** 行き先の道の `:名前` / `[名前]` に入れる値 (道に無い名前は問い合わせの文字列) */
  params?: Record<string, string>;
  /** リンクにする列 (presentation.columns[].id)。省くと行全体 (と最初の列) */
  column?: string;
}

export type ScreenSelection = "none" | "single";

export interface NavProblem {
  severity: "warning" | "info";
  code: "link-param-missing" | "nav-bad-value" | "nav-unknown-screen" | "params-without-screen" | "hidden-everywhere" | "hidden-required-input"
    | "row-link-bad-column" | "row-not-list" | "self-row" | "selected-row-not-selectable" | "filter-unknown-input" | "load-input-missing";
  /** 機械向けの文 (ID と欄の道を含む。抑制の印・直し方の案内はこの文から) */
  message: string;
  /** 人向けの文 (処理・項目を名前で書き、内部の ID と欄の道を出さない。無ければ点検の側が message から作る。#1785) */
  human?: string;
  nodeId?: string;
  itemId?: string;
  /** 当たる処理フロー・アクションの ID (位置の ids に入れる) */
  flowId?: string;
  actionId?: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const PARAM_NAME = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const LIST_KINDS = new Set(["table", "list"]);

/**
 * 道の引数の書き方: `:名前` / `:名前?` (省ける) / Next.js の `[名前]` / `[...名前]` / `[[...名前]]` (省ける)。
 * 1: `:名前`、2: `:名前` の後ろの `?`、3: `[[...名前]]` の名前、4: `[名前]` / `[...名前]` の名前
 */
const PATH_PARAM = /:([A-Za-z_][A-Za-z0-9_]*)(\?)?|\[\[\.\.\.([A-Za-z_][A-Za-z0-9_]*)\]\]|\[(?:\.\.\.)?([A-Za-z_][A-Za-z0-9_]*)\]/g;

/** 画面の道の引数 (名前と、省けるか)。同じ名前は 1 つにまとめる */
export function screenPathParamSpecs(path: unknown): Array<{ name: string; optional: boolean }> {
  if (typeof path !== "string") return [];
  const out: Array<{ name: string; optional: boolean }> = [];
  for (const m of path.matchAll(PATH_PARAM)) {
    const name = (m[1] ?? m[3] ?? m[4]) as string;
    const optional = m[1] !== undefined ? m[2] === "?" : m[3] !== undefined;
    if (!out.some((x) => x.name === name)) out.push({ name, optional });
  }
  return out;
}

/** 画面の道の引数の名前。Harmony の `:名前` (`:名前?`) と、Next.js の書き方 `[名前]` / `[...名前]` / `[[...名前]]` の両方を読む */
export function screenPathParams(path: unknown): string[] {
  return screenPathParamSpecs(path).map((x) => x.name);
}

/** 道の引数のうち、省けないものの名前 */
export function requiredPathParams(path: unknown): string[] {
  return screenPathParamSpecs(path).filter((x) => !x.optional).map((x) => x.name);
}

/**
 * 行き先を替えたときの引数: 行き先が無くなれば引数も消す。前の行き先の道の引数で、新しい行き先の道に無い名前は落とす
 * (残すと、新しい行き先では黙って問い合わせ (?名前=値) になるため)。問い合わせとして足した名前は残す
 */
export function paramsForNewTarget(params: Readonly<Record<string, string>> | undefined, oldPath: string | undefined, newPath: string | undefined, hasTarget: boolean): Record<string, string> | undefined {
  if (!hasTarget || !params) return undefined;
  const oldNames = screenPathParams(oldPath);
  const newNames = screenPathParams(newPath);
  const out = Object.fromEntries(Object.entries(params).filter(([k]) => newNames.includes(k) || !oldNames.includes(k)));
  return Object.keys(out).length ? out : undefined;
}

/** 値の参照の読み方。`@` で始まらないものは定数 */
export function navValueRef(v: string): { kind: "route" | "item" | "row" | "const" | "unknown"; name: string } {
  if (!v.startsWith("@")) return { kind: "const", name: v };
  const m = /^@(route|item|row)\.([A-Za-z_][A-Za-z0-9_.]*)$/.exec(v);
  if (m) return { kind: m[1] as "route" | "item" | "row", name: m[2] };
  return { kind: "unknown", name: v };
}

/**
 * 行き先の道へ値を入れた href を作る (生成の見本・試験用)。道の引数は `encodeURIComponent` で埋め、
 * 道に無い名前は問い合わせの文字列にする。値が null / undefined の問い合わせは付けない
 */
export function buildScreenHref(targetPath: string, values: Readonly<Record<string, unknown>>): string {
  const used = new Set<string>();
  // 値は文字・数・真偽だけ (§6.3 の値の渡し方と同じ)。物は例外にする (黙って JSON の文字列を埋めない)。配列は下の決まり
  const str = (v: unknown, name: string): string => {
    if (typeof v === "string") return v;
    if (typeof v === "number" || typeof v === "boolean") return String(v);
    throw new Error(`引数「${name}」に物 (オブジェクト) は渡せません (文字・数・真偽だけ)`);
  };
  // 省ける引数で値が無いときは、前の / ごと消す。省けない引数で値が無いときは、元の書き方のまま残す (点検が知らせる)
  let path = targetPath.replace(/(\/?)(?::([A-Za-z_][A-Za-z0-9_]*)(\?)?|\[\[\.\.\.([A-Za-z_][A-Za-z0-9_]*)\]\]|\[(?:\.\.\.)?([A-Za-z_][A-Za-z0-9_]*)\])/g,
    (all, slash: string, a: string | undefined, q: string | undefined, b: string | undefined, c: string | undefined) => {
      const n = (a ?? b ?? c) as string;
      const optional = a !== undefined ? q === "?" : b !== undefined;
      used.add(n);
      const v = values[n];
      if (v === undefined || v === null) return optional ? "" : all;
      // [...名前] / [[...名前]] (残りの道すべて) に配列を渡したら、1 つずつ道の区切りにする
      const catchAll = b !== undefined || (c !== undefined && all.includes("..."));
      if (Array.isArray(v)) {
        if (!catchAll) throw new Error(`道の引数「${n}」に配列は渡せません (配列は [...${n}] の道だけ)`);
        if (!v.length) return optional ? "" : all;
        return `${slash}${v.map((x) => encodeURIComponent(str(x, n))).join("/")}`;
      }
      return `${slash}${encodeURIComponent(str(v, n))}`;
    });
  if (!path) path = "/";
  const q = Object.entries(values).filter(([k, v]) => !used.has(k) && v !== undefined && v !== null);
  // 問い合わせの配列は、同じ名前を繰り返す (?tag=a&tag=b)
  if (q.length) path += `?${q.flatMap(([k, v]) => (Array.isArray(v) ? v : [v]).map((x) => `${encodeURIComponent(k)}=${encodeURIComponent(str(x, k))}`)).join("&")}`;
  return path;
}

export interface NavScreenLike {
  id: string;
  /** 画面の uuid。`@screen.<uuid>` と書いた参照も自分の画面として読む */
  uuid?: string;
  name?: string;
  path?: string;
  items?: ReadonlyArray<{
    id: string;
    label?: unknown;
    binding?: { kind?: string; path?: string; processFlowId?: string };
    presentation?: { kind?: string; columns?: ReadonlyArray<{ id: string }>; selection?: unknown; rowLink?: unknown };
    events?: ReadonlyArray<{ handlerFlowId?: string; handlerActionId?: string; argumentMapping?: Record<string, unknown> }>;
    nonVisual?: boolean;
    direction?: string;
    required?: boolean;
  }>;
  layout?: { nodes: LayoutNode[] };
}

/** 一覧の行のリンク・選択・部品のリンクの引数・幅ごとの出し分けの点検 (処理フローを要らないもの) */
export function screenNavProblems(screen: NavScreenLike, screens: ReadonlyArray<{ id: string; name?: string; path?: string }>): NavProblem[] {
  const out: NavProblem[] = [];
  const byId = new Map(screens.map((s) => [s.id, s] as const));
  const routeNames = screenPathParams(screen.path);
  // この画面の経路の、省けない引数だけが、行き先の道へ暗に値を渡せる (省ける引数は値が無いことがある)
  const ownRequired = requiredPathParams(screen.path);
  const items = screen.items ?? [];
  const itemIds = new Set(items.map((i) => i.id));
  const selectableList = (id: string): boolean => items.some((i) => i.id === id && LIST_KINDS.has(i.presentation?.kind ?? "") && i.presentation?.selection === "single");

  /** 引数 (名前 → 値) の点検。where は文言の頭 (「部品「x」のリンク」など) */
  const checkParams = (params: unknown, targetId: string | undefined, where: string, allowRow: boolean, at: { nodeId?: string; itemId?: string }): void => {
    const p = isRecord(params) ? params : {};
    for (const [k, raw] of Object.entries(p)) {
      if (!PARAM_NAME.test(k)) { out.push({ severity: "warning", code: "nav-bad-value", ...at, message: `${where}の引数の名前「${k}」は使えません (英字・数字・_ . -)` }); continue; }
      const v = typeof raw === "string" ? raw : "";
      if (!v.trim()) { out.push({ severity: "warning", code: "nav-bad-value", ...at, message: `${where}の引数「${k}」の値が空です` }); continue; }
      const r = navValueRef(v);
      if (r.kind === "route" && !routeNames.includes(r.name)) out.push({ severity: "warning", code: "nav-bad-value", ...at, message: `${where}の引数「${k}」の ${v} が、この画面の経路 (${screen.path ?? "なし"}) にありません` });
      else if (r.kind === "item" && !itemIds.has(r.name.split(".")[0])) out.push({ severity: "warning", code: "nav-bad-value", ...at, message: `${where}の引数「${k}」の画面項目「${r.name}」がありません` });
      else if (r.kind === "item" && r.name.split(".")[1] === "selectedRow" && !selectableList(r.name.split(".")[0])) {
        // 一覧で選んだ行 (@item.<一覧>.selectedRow.<道>) は、行を選べる一覧だけ (イベントの selectedRow と同じ点検)
        out.push({ severity: "warning", code: "selected-row-not-selectable", ...at, message: `${where}の引数「${k}」が、一覧「${r.name.split(".")[0]}」で選んだ行 (${v}) を使いますが、その項目は行を選べる一覧ではありません (presentation.selection = single にしてください)` });
      }
      else if (r.kind === "row" && !allowRow) out.push({ severity: "warning", code: "nav-bad-value", ...at, message: `${where}の引数「${k}」の ${v} は、一覧の行のリンクでだけ使えます` });
      else if (r.kind === "unknown") {
        const hint = /^@inputs\.([A-Za-z_]\w*)$/.exec(v);
        out.push({ severity: "warning", code: "nav-bad-value", ...at, message: hint
          ? `${where}の引数「${k}」の ${v} は画面では使えません。画面の経路の値は @route.${hint[1]} と書きます (@inputs は処理フローの式)`
          : `${where}の引数「${k}」の値 ${v} は読めません (定数・@route.<経路の名前>・@item.<画面項目>${allowRow ? "・@row.<行の中の道>" : ""})` });
      }
    }
    if (!targetId) return;
    const target = byId.get(targetId);
    if (!target) { out.push({ severity: "warning", code: "nav-unknown-screen", ...at, message: `${where}の行き先の画面「${targetId}」がありません` }); return; }
    for (const n of requiredPathParams(target.path)) {
      if (Object.hasOwn(p, n) || ownRequired.includes(n)) continue;
      out.push({ severity: "warning", code: "link-param-missing", ...at,
        message: `${where}の行き先「${target.name ?? target.id}」(${target.path}) の「${n}」に渡す値がありません。引数 (params) に書くか、この画面の経路に同じ名前を持たせてください` });
    }
  };

  if (screen.layout) {
    walkLayout(screen.layout.nodes, (n) => {
      const props = (n.props ?? {}) as Record<string, unknown>;
      const where = `部品「${n.id}」`;
      const ref = typeof props.screenRef === "string" ? props.screenRef : "";
      if (props.params !== undefined && !ref) {
        out.push({ severity: "warning", code: "params-without-screen", nodeId: n.id, message: `${where}に引数 (params) がありますが、行き先の画面 (screenRef) がありません` });
      } else if (ref) {
        // 行き先の有無は部品の点検 (missing-screen) が見る。差し込み口 ({{…}}) は独自部品の展開のあとの値なので、道の引数はここでは見ない
        const known = !ref.startsWith("{{") && byId.has(ref);
        checkParams(props.params, known ? ref : undefined, where, false, { nodeId: n.id });
      }
    });
    // 幅ごとの出し分け: 親の hideOn は子にも効く (親子を合わせてどの幅でも隠れる部品・必須の入力を隠す部品)
    const requiredItems = new Set(items.filter((i) => i.required === true).map((i) => i.id));
    const hideOf = (n: LayoutNode): Set<WidthClass> => new Set((Array.isArray(n.props?.hideOn) ? n.props.hideOn : []).filter((x): x is WidthClass => WIDTH_CLASSES.includes(x as WidthClass)));
    const requiredUnder = (n: LayoutNode): string[] => {
      const found: string[] = [];
      walkLayout([n], (c) => { if (c.itemRef && requiredItems.has(c.itemRef) && !found.includes(c.itemRef)) found.push(c.itemRef); });
      return found;
    };
    const visit = (nodes: readonly LayoutNode[], inherited: ReadonlySet<WidthClass>, parentId?: string) => {
      for (const n of nodes) {
        const own = hideOf(n);
        const eff = new Set([...inherited, ...own]);
        const where = `部品「${n.id}」`;
        if (inherited.size < WIDTH_CLASSES.length) {
          if (own.size === WIDTH_CLASSES.length) {
            out.push({ severity: "warning", code: "hidden-everywhere", nodeId: n.id, message: `${where}は、どの幅でも隠れます (hideOn にすべての幅)。画面に出さないなら部品を消すか、画面項目を「画面に表示しない」にしてください` });
          } else if (eff.size === WIDTH_CLASSES.length) {
            out.push({ severity: "warning", code: "hidden-everywhere", nodeId: n.id, message: `${where}は、親の部品「${parentId ?? ""}」の hideOn と合わせると、どの幅でも隠れます` });
          } else if ([...own].some((w) => !inherited.has(w))) {
            // 祖先が既に隠している幅は、祖先で知らせているので重ねない。新しく隠す幅だけを知らせる
            const fresh = [...own].filter((w) => !inherited.has(w));
            const req = requiredUnder(n);
            if (req.length) out.push({ severity: "warning", code: "hidden-required-input", nodeId: n.id,
              message: `${where}は ${fresh.map((w) => WIDTH_CLASS_LABELS[w]).join("・")} の幅で隠れますが、必須の入力 (${req.join("・")}) を含みます。その幅では入力も送信もできません` });
          }
        }
        if (n.children) visit(n.children, eff, n.id);
      }
    };
    visit(screen.layout.nodes, new Set());
  }

  // 一覧の行の選択・行のリンク
  for (const it of items) {
    const pr = it.presentation;
    if (!pr) continue;
    const isList = LIST_KINDS.has(pr.kind ?? "");
    const where = `一覧「${it.id}」`;
    if (pr.selection === "single" && !isList) {
      out.push({ severity: "warning", code: "row-not-list", itemId: it.id, message: `項目「${it.id}」は一覧 (表示形態 table / list) ではないので、行を選べません (presentation.selection)` });
    }
    if (pr.rowLink !== undefined) {
      if (!isList) { out.push({ severity: "warning", code: "row-not-list", itemId: it.id, message: `項目「${it.id}」は一覧 (表示形態 table / list) ではないので、行のリンクを持てません (presentation.rowLink)` }); continue; }
      const rl = isRecord(pr.rowLink) ? pr.rowLink : {};
      const target = typeof rl.screenRef === "string" ? rl.screenRef : "";
      checkParams(rl.params, target || undefined, `${where}の行のリンク`, true, { itemId: it.id });
      if (!target) out.push({ severity: "warning", code: "nav-unknown-screen", itemId: it.id, message: `${where}の行のリンクに、行き先の画面 (screenRef) がありません` });
      if (typeof rl.column === "string" && pr.columns?.length && !pr.columns.some((c) => c.id === rl.column)) {
        out.push({ severity: "warning", code: "row-link-bad-column", itemId: it.id, message: `${where}の行のリンクにする列「${rl.column}」が、一覧の列 (presentation.columns) にありません` });
      }
    }
  }
  // 一覧で選んだ行の参照: `@screen.<画面>.item.<一覧>.selectedRow.<道>` / `@this.item.<一覧>.selectedRow.<道>`。
  // 一覧を名指すので、行を選べる一覧が複数あっても決まる。`@self` はその項目自身 (designer-time alias) なので、行には使わない
  const itemById = new Map(items.map((i) => [i.id, i]));
  for (const it of items) {
    for (const e of it.events ?? []) {
      for (const v of Object.values(e.argumentMapping ?? {})) {
        if (typeof v !== "string") continue;
        if (/@self\.row(?![A-Za-z0-9_])/.test(v)) {
          out.push({ severity: "warning", code: "self-row", itemId: it.id, message: `項目「${it.id}」のイベントの ${v} は使えません (@self はこの項目自身)。一覧で選んだ行は @this.item.<一覧>.selectedRow.id のように一覧を名指して書きます` });
        }
        for (const m of v.matchAll(/@(?:screen\.([A-Za-z0-9_-]+)|this)\.item\.([A-Za-z_][A-Za-z0-9_]*)\.selectedRow(?![A-Za-z0-9_])/g)) {
          const [ref, scr, listId] = m;
          if (scr !== undefined && scr !== screen.id && scr !== screen.uuid) {
            out.push({ severity: "warning", code: "selected-row-not-selectable", itemId: it.id, message: `項目「${it.id}」のイベントの ${ref} は、ほかの画面「${scr}」の一覧を指しています (選んだ行は同じ画面の一覧のものだけ)` });
            continue;
          }
          const list = itemById.get(listId);
          if (selectableList(listId)) continue;
          out.push({ severity: "warning", code: "selected-row-not-selectable", itemId: it.id, message: !list
            ? `項目「${it.id}」のイベントの ${ref} の一覧「${listId}」が、この画面にありません`
            : `項目「${it.id}」のイベントが、一覧「${listId}」で選んだ行 (${ref}) を使いますが、その一覧は行を選べません (presentation.selection = single にしてください)` });
        }
      }
    }
  }
  return out;
}

export interface NavFlowLike {
  meta: { id: string; name?: string; screenId?: string };
  actions?: ReadonlyArray<{ id?: string; name?: string; trigger?: unknown; inputs?: ReadonlyArray<{ name: string; label?: string; required?: boolean; defaultValue?: unknown }> }>;
}

/**
 * 画面を開いたときに読むアクション: 画面項目が結びつく処理フロー (binding.kind = flowVariable) の、trigger が load のアクション。
 * load のアクションが無い処理フローは数えない (送信の結果を出す項目などで、開いたときには呼ばない)
 */
export function screenLoadActions(screen: NavScreenLike, flows: readonly NavFlowLike[]): Array<{ flow: NavFlowLike; action: NonNullable<NavFlowLike["actions"]>[number] }> {
  const ids = new Set<string>();
  for (const it of screen.items ?? []) {
    if (it.binding?.kind !== "flowVariable") continue;
    if (it.binding.processFlowId) { ids.add(it.binding.processFlowId); continue; }
    // processFlowId を省いた結びつきは、この画面の処理フロー (meta.screenId) のもの
    for (const f of flows) if (f.meta.screenId === screen.id) ids.add(f.meta.id);
  }
  const out: Array<{ flow: NavFlowLike; action: NonNullable<NavFlowLike["actions"]>[number] }> = [];
  for (const id of ids) {
    const f = flows.find((x) => x.meta.id === id);
    const acts = f?.actions ?? [];
    if (!f || !acts.length) continue;
    for (const a of acts.filter((x) => x.trigger === "load")) out.push({ flow: f, action: a });
  }
  return out;
}

/** 一覧の絞り込みの入力 (queryParam の画面項目) と、画面を開いたときに読むアクションの入力の突き合わせ */
export function screenFilterProblems(screen: NavScreenLike, flows: readonly NavFlowLike[]): NavProblem[] {
  const out: NavProblem[] = [];
  const loads = screenLoadActions(screen, flows);
  if (!loads.length) return out;
  const routeNames = screenPathParams(screen.path);
  const filters = (screen.items ?? []).filter((i) => i.binding?.kind === "queryParam");
  const filterName = (i: (typeof filters)[number]): string => i.binding?.path || i.id;
  const inputNames = new Set(loads.flatMap((l) => (l.action.inputs ?? []).map((x) => x.name)));
  // 人向けの文の、処理と項目の呼び名 (内部の ID を出さない。#1785)
  const loadName = (l: (typeof loads)[number]): string => {
    const acts = l.flow.actions ?? [];
    const flowName = `処理フロー「${l.flow.meta.name || l.flow.meta.id}」`;
    if (l.action.name) return `${flowName}の処理「${l.action.name}」`;
    return acts.length > 1 ? `${flowName}の名前の無い処理 (${acts.indexOf(l.action) + 1} 番目)` : flowName;
  };
  const itemName = (i: (typeof filters)[number]): string => {
    const label = typeof i.label === "string" ? i.label.trim() : "";
    return label ? `「${label}」` : ` (名前の無い項目 ${(screen.items ?? []).indexOf(i) + 1} 番目)`;
  };
  const kindName = (k: string): string => `結びの種類「${SCREEN_ITEM_BINDING_KIND_LABELS[k] ?? k}」`;
  for (const f of filters) {
    const n = filterName(f);
    if (!inputNames.has(n)) out.push({ severity: "warning", code: "filter-unknown-input", itemId: f.id, flowId: loads[0].flow.meta.id, actionId: loads[0].action.id,
      message: `絞り込みの入力「${f.id}」(問い合わせの名前「${n}」) を受け取る入力が、画面を開いたときに読むアクション (${loads.map((l) => `${l.flow.meta.id}/${l.action.id ?? "?"}`).join("・")}) にありません`,
      human: `絞り込みの入力${itemName(f)} (問い合わせの名前「${n}」) を受け取る入力が、画面を開いたときに読む処理 (${loads.map(loadName).join("・")}) にありません` });
  }
  // 経路の名前・絞り込みの名前・経路に結んだ画面項目 (binding.kind = routeParam) の ID
  // 経路・セッションに結んだ画面項目 (routeParam / session) も、ID が同じ名前の入力に渡せる
  const routeItems = (screen.items ?? []).filter((i) => i.binding?.kind === "routeParam" || i.binding?.kind === "session").map((i) => i.id);
  const supplied = new Set([...routeNames, ...filters.map(filterName), ...routeItems]);
  for (const l of loads) {
    // そのアクションを呼ぶイベント (変更で読み直すなど) の argumentMapping のキーも渡せる
    const byEvent = new Set((screen.items ?? []).flatMap((i) => (i.events ?? [])
      .filter((e) => e.handlerFlowId === l.flow.meta.id && (!e.handlerActionId || e.handlerActionId === l.action.id))
      .flatMap((e) => Object.keys(e.argumentMapping ?? {}))));
    for (const inp of l.action.inputs ?? []) {
      // 既定値のある入力は、渡さなくても読める
      if (!inp.required || inp.defaultValue !== undefined || supplied.has(inp.name) || byEvent.has(inp.name)) continue;
      out.push({ severity: "warning", code: "load-input-missing", flowId: l.flow.meta.id, actionId: l.action.id,
        message: `画面を開いたときに読むアクション ${l.flow.meta.id}/${l.action.id ?? "?"} の必須の入力「${inp.name}」を、この画面が渡せません (画面の経路の :${inp.name}・問い合わせの名前「${inp.name}」の絞り込みの入力 (binding.kind = queryParam)・経路に結んだ画面項目「${inp.name}」(binding.kind = routeParam) のどれかを置いてください)`,
        human: `画面を開いたときに読む${loadName(l)}の必須の入力「${inp.label || inp.name}」を、この画面が渡せません (画面の経路の :${inp.name}・問い合わせの名前「${inp.name}」の絞り込みの入力 (${kindName("queryParam")})・経路に結んだ画面項目「${inp.name}」(${kindName("routeParam")}) のどれかを置いてください)` });
    }
  }
  return out;
}

/** 画面項目の改名に、リンクの引数・行のリンクの `@item.<旧>` を追従させる (画面の原本を新しく返す) */
export function renameNavItemRefs<T extends { items?: unknown; layout?: unknown }>(screen: T, oldId: string, newId: string): { screen: T; count: number } {
  let count = 0;
  const re = new RegExp(`^@item\\.${oldId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=$|\\.)`);
  const fix = (params: unknown): unknown => {
    if (!isRecord(params)) return params;
    let changed = false;
    const next = Object.fromEntries(Object.entries(params).map(([k, v]) => {
      if (typeof v === "string" && re.test(v)) { changed = true; count++; return [k, v.replace(re, `@item.${newId}`)]; }
      return [k, v];
    }));
    return changed ? next : params;
  };
  const walk = (nodes: unknown): unknown => Array.isArray(nodes) ? nodes.map((n) => {
    if (!isRecord(n)) return n;
    let m: Record<string, unknown> = n;
    if (isRecord(n.props) && n.props.params !== undefined) {
      const p = fix(n.props.params);
      if (p !== n.props.params) m = { ...m, props: { ...n.props, params: p } };
    }
    if (Array.isArray(n.children)) { const c = walk(n.children); if (c !== n.children) m = { ...m, children: c }; }
    return m;
  }) : nodes;
  let next: T = screen;
  if (isRecord(screen.layout) && Array.isArray(screen.layout.nodes)) {
    const before = count;
    const nodes = walk(screen.layout.nodes);
    if (count > before) next = { ...next, layout: { ...screen.layout, nodes } };
  }
  if (Array.isArray(screen.items)) {
    const before = count;
    const items = screen.items.map((it: unknown) => {
      if (!isRecord(it) || !isRecord(it.presentation) || !isRecord(it.presentation.rowLink)) return it;
      const p = fix(it.presentation.rowLink.params);
      return p === it.presentation.rowLink.params ? it : { ...it, presentation: { ...it.presentation, rowLink: { ...it.presentation.rowLink, params: p } } };
    });
    if (count > before) next = { ...next, items };
  }
  return { screen: next, count };
}

/** 画面項目を名指す効果 (target が画面項目の ID のもの) */
const ITEM_TARGET_EFFECTS = new Set(["clear", "setReadonly", "setEnabled", "setVisible", "setOptions"]);

/**
 * 画面項目の改名に、同じ画面のイベントの参照を追従させる (#1775)。画面の原本を新しく返す。
 * - 渡す値 (argumentMapping) と効果の値の式の `@this.item.<旧>` / `@screen.<この画面>.item.<旧>` (後ろは終わりか `.` など)
 * - 効果 (clear / setReadonly / setEnabled / setVisible / setOptions) の target (画面項目の ID)
 * ほかの画面を名指す `@screen.<別の画面>.item.<旧>` は変えない
 */
export function renameEventItemRefs<T extends { items?: unknown }>(screen: T, screenIds: readonly string[], oldId: string, newId: string): { screen: T; count: number } {
  let count = 0;
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const owners = ["this", ...screenIds.filter((x) => !!x).map((x) => `screen\\.${esc(x)}`)].join("|");
  const re = new RegExp(`(@(?:${owners})\\.item\\.)${esc(oldId)}(?![A-Za-z0-9_$])`, "g");
  const fixExpr = (v: unknown): unknown => {
    if (typeof v !== "string") return v;
    let n = 0;
    const out = v.replace(re, (_m, head: string) => { n++; return `${head}${newId}`; });
    count += n;
    return n ? out : v;
  };
  if (!Array.isArray(screen.items)) return { screen, count: 0 };
  const items = screen.items.map((it: unknown) => {
    if (!isRecord(it) || !Array.isArray(it.events)) return it;
    let changed = false;
    const events = it.events.map((e: unknown) => {
      if (!isRecord(e)) return e;
      let m: Record<string, unknown> = e;
      if (isRecord(e.argumentMapping)) {
        const am = e.argumentMapping;
        const next = Object.fromEntries(Object.entries(am).map(([k, v]) => [k, fixExpr(v)]));
        if (Object.keys(next).some((k) => next[k] !== am[k])) m = { ...m, argumentMapping: next };
      }
      if (Array.isArray(e.effects)) {
        let eff = false;
        const effects = e.effects.map((x: unknown) => {
          if (!isRecord(x)) return x;
          let y: Record<string, unknown> = x;
          if (typeof x.kind === "string" && ITEM_TARGET_EFFECTS.has(x.kind) && x.target === oldId) { y = { ...y, target: newId }; count++; }
          const v = fixExpr(x.value);
          if (v !== x.value) y = { ...y, value: v };
          if (y !== x) eff = true;
          return y;
        });
        if (eff) m = { ...m, effects };
      }
      if (m !== e) changed = true;
      return m;
    });
    return changed ? { ...it, events } : it;
  });
  return { screen: (count ? { ...screen, items } : screen) as T, count };
}
