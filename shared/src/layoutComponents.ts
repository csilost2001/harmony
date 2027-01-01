/**
 * プロジェクト独自部品 (layout components) の型と純関数。
 *
 * 独自部品 = 部品の木の断片に名前と「差し込み口 (params)」を付けて登録したもの。
 * 画面には `type: "component"` の参照部品 (componentRef + args) として置き、
 * 描画・検証・設計書出力のときに定義を展開して通常の部品の木にする。
 *
 * 仕様: docs/spec/layout-components.md
 */
import {
  canContain, layoutNodeNames, nextNodeId, validateLayout, walkLayout, LAYOUT_NODE_LABELS,
  type LayoutItemLike, type LayoutIssue, type LayoutNode, type LayoutNodeProps, type ScreenLayout,
} from "./screenLayout.js";

export type LayoutComponentParamKind = "text" | "item" | "screen";

export interface LayoutComponentParam {
  /** 差し込み口 ID (lowerCamelCase)。テンプレート内では `{{id}}` で参照する */
  id: string;
  label: string;
  kind: LayoutComponentParamKind;
  /** 既定値 (text: 文言 / screen: 画面 id / item: 画面項目 id)。args が無いとき使う */
  default?: string;
  description?: string;
}

export interface LayoutComponentDef {
  /** プロジェクト内で一意な ID (kebab-case) */
  id: string;
  label: string;
  description?: string;
  /** パレット上の分類名 */
  category?: string;
  params: LayoutComponentParam[];
  /** テンプレートの部品の木。文字列値と itemRef に `{{paramId}}` を書ける。手書きの部品では、画面デザイナでの見た目 (空でもよい) */
  nodes: LayoutNode[];
  /** 実装の置き場所 (#1659)。handwritten なら生成はこの部品を作らず、module の部品を import して置く */
  implementation?: LayoutComponentImplementation;
}

/** 独自部品の実装の置き場所 (#1659) */
export interface LayoutComponentImplementation {
  kind: "handwritten";
  /** 手書きの部品の置き場所 (生成するアプリの根からの相対の道。例: web/components/Console.tsx) */
  module: string;
  /** module の中の部品の名前 (省くと default export) */
  export?: string;
}

/** 手書きの部品か (生成しない) */
export const isHandwritten = (def: LayoutComponentDef | undefined): boolean => def?.implementation?.kind === "handwritten";

export interface LayoutComponentsFile {
  version: 1;
  components: LayoutComponentDef[];
}

/** 展開後の部品。via は展開元の参照部品 (画面上の部品 ID)。 */
export type ExpandedNode = Omit<LayoutNode, "children"> & { via?: string; children?: ExpandedNode[] };

export const MAX_COMPONENT_DEPTH = 5;

const PLACEHOLDER = /\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g;
/** 値がまだ差し込み口のまま (独自部品の定義の中) */
const PLACEHOLDER_ONLY = /^\{\{\s*[A-Za-z][A-Za-z0-9_]*\s*\}\}$/;
const STRING_PROPS: ReadonlyArray<keyof LayoutNodeProps> = ["title", "text", "label", "screenRef", "html", "src", "alt", "emptyText", "loadingText"];

export function emptyComponentsFile(): LayoutComponentsFile {
  return { version: 1, components: [] };
}

export function findComponent(defs: readonly LayoutComponentDef[], id: string | undefined): LayoutComponentDef | undefined {
  return id ? defs.find((d) => d.id === id) : undefined;
}

// ── 展開 ───────────────────────────────────────────────────────────────────

export interface ExpandIssue {
  code: "unknown-component" | "component-cycle" | "component-depth" | "missing-arg";
  nodeId: string;
  message: string;
}

function resolveArg(def: LayoutComponentDef, args: Record<string, string> | undefined, paramId: string): string | undefined {
  const given = args?.[paramId];
  if (given !== undefined && given !== "") return given;
  return def.params.find((p) => p.id === paramId)?.default;
}

function substitute(str: string, def: LayoutComponentDef, args: Record<string, string> | undefined): string {
  return str.replace(PLACEHOLDER, (_m, id: string) => resolveArg(def, args, id) ?? "");
}

/** テンプレートの部品 1 つに args を差し込み、ID に参照部品の ID を前置する */
function instantiate(n: LayoutNode, def: LayoutComponentDef, args: Record<string, string> | undefined, instanceId: string, via: string): ExpandedNode {
  const out: ExpandedNode = { ...n, id: `${instanceId}__${n.id}`, via };
  if (n.itemRef !== undefined) {
    const v = substitute(n.itemRef, def, args);
    if (v) out.itemRef = v; else delete out.itemRef;
  }
  if (n.props) {
    const props: Record<string, unknown> = { ...n.props };
    for (const key of STRING_PROPS) {
      const cur = props[key];
      if (typeof cur === "string") props[key] = substitute(cur, def, args);
    }
    // リンクの引数の値にも差し込む (#1650)。空になった値は落とす (空の値はスキーマ違反)
    if (n.props.params) {
      const params = Object.fromEntries(Object.entries(n.props.params).map(([k, v]) => [k, substitute(v, def, args)]).filter(([, v]) => v !== ""));
      if (Object.keys(params).length) props.params = params; else delete props.params;
    }
    // 空のときの次の操作の文言と行き先にも差し込む (#1859)。行き先が空になったら落とす・文言が空なら欄ごと落とす
    if (n.props.emptyAction) {
      const label = substitute(n.props.emptyAction.label ?? "", def, args);
      const screenRef = n.props.emptyAction.screenRef !== undefined ? substitute(n.props.emptyAction.screenRef, def, args) : "";
      if (label) props.emptyAction = { label, ...(screenRef ? { screenRef } : {}) }; else delete props.emptyAction;
    }
    out.props = props as LayoutNodeProps;
  }
  // 入れ子の独自部品に渡す値にも、外側の差し込み口を差し込む
  if (n.args) out.args = Object.fromEntries(Object.entries(n.args).map(([k, v]) => [k, substitute(v, def, args)]));
  if (n.children) out.children = n.children.map((c) => instantiate(c, def, args, instanceId, via));
  return out;
}

/**
 * 参照部品 1 つを展開する。入れ子の独自部品も展開する。
 * 見つからない定義・循環・深すぎる入れ子は展開せず issues に積む。
 */
export function expandComponentNode(
  node: LayoutNode,
  defs: readonly LayoutComponentDef[],
  stack: readonly string[] = [],
  issues: ExpandIssue[] = [],
  via?: string,
): { nodes: ExpandedNode[]; issues: ExpandIssue[] } {
  const owner = via ?? node.id;
  const def = findComponent(defs, node.componentRef);
  if (!def) {
    issues.push({ code: "unknown-component", nodeId: owner, message: `独自部品「${node.componentRef ?? ""}」の定義が見つかりません (部品「${owner}」)` });
    return { nodes: [], issues };
  }
  if (stack.includes(def.id)) {
    issues.push({ code: "component-cycle", nodeId: owner, message: `独自部品「${def.id}」が自分自身を含んでいます (${[...stack, def.id].join(" → ")})` });
    return { nodes: [], issues };
  }
  if (stack.length >= MAX_COMPONENT_DEPTH) {
    issues.push({ code: "component-depth", nodeId: owner, message: `独自部品の入れ子が ${MAX_COMPONENT_DEPTH} 段を超えています (部品「${owner}」)` });
    return { nodes: [], issues };
  }
  for (const p of def.params) {
    if (p.kind !== "text" && resolveArg(def, node.args, p.id) === undefined) {
      issues.push({ code: "missing-arg", nodeId: owner, message: `独自部品「${def.label}」の差し込み口「${p.label}」が未設定です (部品「${owner}」)` });
    }
  }
  const instanced = def.nodes.map((n) => instantiate(n, def, node.args, node.id, owner));
  return { nodes: expandNodes(instanced, defs, [...stack, def.id], issues, owner), issues };
}

function expandNodes(nodes: readonly ExpandedNode[], defs: readonly LayoutComponentDef[], stack: readonly string[], issues: ExpandIssue[], via?: string): ExpandedNode[] {
  const out: ExpandedNode[] = [];
  for (const n of nodes) {
    if (n.type === "component") {
      out.push(...expandComponentNode(n as LayoutNode, defs, stack, issues, via ?? n.id).nodes);
      continue;
    }
    out.push(n.children ? { ...n, children: expandNodes(n.children, defs, stack, issues, via) } : n);
  }
  return out;
}

/** 画面の部品の木を、独自部品をすべて展開した木にする (元の木は変更しない) */
export function expandLayout(nodes: readonly LayoutNode[], defs: readonly LayoutComponentDef[]): { nodes: ExpandedNode[]; issues: ExpandIssue[] } {
  const issues: ExpandIssue[] = [];
  return { nodes: expandNodes(nodes, defs, [], issues), issues };
}

/** 展開後の木が参照する画面項目 id の集合 (独自部品の中の itemRef を含む) */
export function collectExpandedItemRefs(nodes: readonly LayoutNode[], defs: readonly LayoutComponentDef[]): Set<string> {
  const refs = new Set<string>();
  walkLayout(expandLayout(nodes, defs).nodes as LayoutNode[], (n) => { if (n.itemRef) refs.add(n.itemRef); });
  // 手書きの部品は部品の木を持たないため、差し込み口 (item) に渡した項目を配置済みに数える (#1659)
  for (const v of handwrittenItemArgs(nodes, defs)) refs.add(v.itemId);
  return refs;
}

/** 画面に置いた手書きの部品の、差し込み口 (item / screen) に渡した値 (差し込み口のままの値は除く) */
export function handwrittenArgs(nodes: readonly LayoutNode[], defs: readonly LayoutComponentDef[]): Array<{ nodeId: string; param: LayoutComponentParam; value: string }> {
  const out: Array<{ nodeId: string; param: LayoutComponentParam; value: string }> = [];
  walkLayout(nodes as LayoutNode[], (n) => {
    if (n.type !== "component" || !n.componentRef) return;
    const def = defs.find((d) => d.id === n.componentRef);
    if (!def || !isHandwritten(def)) return;
    for (const param of def.params) {
      const value = n.args?.[param.id] ?? param.default;
      if (value && !PLACEHOLDER_ONLY.test(value)) out.push({ nodeId: n.id, param, value });
    }
  });
  return out;
}

function handwrittenItemArgs(nodes: readonly LayoutNode[], defs: readonly LayoutComponentDef[]): Array<{ nodeId: string; itemId: string }> {
  return handwrittenArgs(nodes, defs).filter((a) => a.param.kind === "item").map((a) => ({ nodeId: a.nodeId, itemId: a.value }));
}

/** 差し込み口の ID を変える。定義の中の `{{旧}}` も新しい ID に書き換える (args のキーは呼び出し側が扱う) */
export function renameComponentParam(def: LayoutComponentDef, oldId: string, newId: string): LayoutComponentDef {
  const re = new RegExp(`\\{\\{\\s*${oldId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\}\\}`, "g");
  const sub = (v: string) => v.replace(re, () => `{{${newId}}}`);
  const mapNode = (n: LayoutNode): LayoutNode => {
    const out: LayoutNode = { ...n };
    if (n.itemRef) out.itemRef = sub(n.itemRef);
    if (n.props) {
      const props: Record<string, unknown> = { ...n.props };
      for (const key of STRING_PROPS) if (typeof props[key] === "string") props[key] = sub(props[key] as string);
      if (n.props.params) props.params = Object.fromEntries(Object.entries(n.props.params).map(([k, v]) => [k, sub(v)]));
      out.props = props as LayoutNodeProps;
    }
    if (n.args) out.args = Object.fromEntries(Object.entries(n.args).map(([k, v]) => [k, sub(v)]));
    if (n.children) out.children = n.children.map(mapNode);
    return out;
  };
  return { ...def, params: def.params.map((q) => (q.id === oldId ? { ...q, id: newId } : q)), nodes: def.nodes.map(mapNode) };
}

/**
 * 画面項目 ID の改名を、画面の部品の木に反映する。通常の部品は itemRef、独自部品の参照は
 * 差し込み口 (kind=item) の args を書き換える。count は書き換えた箇所の数。
 */
export function renameLayoutItemRefs(
  nodes: readonly LayoutNode[],
  mapping: Readonly<Record<string, string>>,
  defs: readonly LayoutComponentDef[],
): { nodes: LayoutNode[]; count: number } {
  let count = 0;
  const walk = (n: LayoutNode): LayoutNode => {
    let out = n;
    if (n.itemRef && Object.prototype.hasOwnProperty.call(mapping, n.itemRef)) { out = { ...out, itemRef: mapping[n.itemRef] }; count++; }
    if (n.type === "component" && n.args) {
      const def = findComponent(defs, n.componentRef);
      const args = { ...n.args };
      let changed = false;
      for (const q of def?.params ?? []) {
        const v = args[q.id];
        if (q.kind === "item" && v !== undefined && Object.prototype.hasOwnProperty.call(mapping, v)) { args[q.id] = mapping[v]; count++; changed = true; }
      }
      if (changed) out = { ...out, args };
    }
    if (n.children) out = { ...out, children: n.children.map(walk) };
    return out;
  };
  return { nodes: nodes.map(walk), count };
}

// ── 登録 (画面の部品 → 独自部品) ─────────────────────────────────────────────

export interface ParamCandidate {
  kind: LayoutComponentParamKind;
  /** item: 参照している画面項目 id / text,screen: 部品 id + 属性 */
  itemRef?: string;
  nodeId?: string;
  prop?: keyof LayoutNodeProps;
  label: string;
  /** 現在の値 (既定値になる) */
  value: string;
  /** 初期状態で差し込み口にするか (画面項目は既定で true、文言は false) */
  suggested: boolean;
}

const TEXT_PROPS: ReadonlyArray<keyof LayoutNodeProps> = ["title", "text", "label"];
const PROP_LABELS: Record<string, string> = { title: "表題", text: "本文", label: "表示文言" };

/** 登録しようとする部品の木から、差し込み口にできる箇所を洗い出す */
export function suggestParams(nodes: readonly LayoutNode[], items: readonly LayoutItemLike[]): ParamCandidate[] {
  const out: ParamCandidate[] = [];
  const seenItems = new Set<string>();
  walkLayout(nodes, (n) => {
    if (n.itemRef && !seenItems.has(n.itemRef)) {
      seenItems.add(n.itemRef);
      const item = items.find((i) => i.id === n.itemRef);
      out.push({ kind: "item", itemRef: n.itemRef, label: item?.label || n.itemRef, value: n.itemRef, suggested: true });
    }
    for (const prop of TEXT_PROPS) {
      const v = n.props?.[prop];
      if (typeof v === "string" && v.trim()) {
        out.push({ kind: "text", nodeId: n.id, prop, label: `${PROP_LABELS[prop]}: ${v.length > 14 ? `${v.slice(0, 14)}…` : v}`, value: v, suggested: false });
      }
    }
    const sr = n.props?.screenRef;
    if (sr) out.push({ kind: "screen", nodeId: n.id, prop: "screenRef", label: `遷移先画面: ${sr}`, value: sr, suggested: false });
  });
  return out;
}

export interface BuildComponentInput {
  id: string;
  label: string;
  description?: string;
  category?: string;
  nodes: readonly LayoutNode[];
  /** 差し込み口にする候補とその ID / 表示名 */
  params: Array<{ candidate: ParamCandidate; paramId: string; label: string }>;
}

/** 部品の木と差し込み口の選択から、定義と、置き換え用の参照部品の args を作る */
export function buildComponentDef(input: BuildComponentInput): { def: LayoutComponentDef; args: Record<string, string> } {
  const params: LayoutComponentParam[] = [];
  const args: Record<string, string> = {};
  const itemParam = new Map<string, string>();
  const propParam = new Map<string, string>();
  for (const { candidate: c, paramId, label } of input.params) {
    params.push({ id: paramId, label, kind: c.kind, default: c.kind === "item" ? undefined : c.value });
    args[paramId] = c.value;
    if (c.kind === "item" && c.itemRef) itemParam.set(c.itemRef, paramId);
    if (c.kind !== "item" && c.nodeId && c.prop) propParam.set(`${c.nodeId}\u0000${c.prop}`, paramId);
  }
  const template = (n: LayoutNode): LayoutNode => {
    const out: LayoutNode = { ...n };
    if (n.itemRef && itemParam.has(n.itemRef)) out.itemRef = `{{${itemParam.get(n.itemRef)}}}`;
    if (n.props) {
      const props: Record<string, unknown> = { ...n.props };
      for (const key of [...TEXT_PROPS, "screenRef" as const]) {
        const pid = propParam.get(`${n.id}\u0000${key}`);
        if (pid) props[key] = `{{${pid}}}`;
      }
      out.props = props as LayoutNodeProps;
    }
    if (n.children) out.children = n.children.map(template);
    return out;
  };
  const def: LayoutComponentDef = {
    id: input.id, label: input.label, params, nodes: input.nodes.map(template),
    ...(input.description ? { description: input.description } : {}),
    ...(input.category ? { category: input.category } : {}),
  };
  return { def, args };
}

/** 画面に置く参照部品を作る (ID は画面内で重ならないように振る) */
export function createComponentNode(def: LayoutComponentDef, screenNodes: readonly LayoutNode[], args?: Record<string, string>): LayoutNode {
  const initial: Record<string, string> = {};
  for (const p of def.params) {
    const v = args?.[p.id] ?? p.default;
    if (v !== undefined) initial[p.id] = v;
  }
  return {
    id: nextNodeId(screenNodes, def.id), type: "component", componentRef: def.id,
    ...(Object.keys(initial).length ? { args: initial } : {}),
  };
}

/** 参照部品を展開した通常の部品に置き換える (定義とのつながりを切る)。ID は画面内で重ならないよう振り直す */
export function detachComponentNode(node: LayoutNode, defs: readonly LayoutComponentDef[], screenNodes: readonly LayoutNode[]): LayoutNode[] {
  const { nodes } = expandComponentNode(node, defs);
  let pool: LayoutNode[] = [...screenNodes];
  const strip = (n: ExpandedNode): LayoutNode => {
    const id = nextNodeId(pool, n.id.slice(n.id.lastIndexOf("__") + 2));
    pool = [...pool, { id, type: n.type }];
    const { via: _via, children, ...rest } = n;
    return { ...rest, id, ...(children ? { children: children.map(strip) } : {}) };
  };
  return nodes.map(strip);
}

// ── 検証 ───────────────────────────────────────────────────────────────────

export interface ComponentDefIssue {
  severity: "error" | "warning";
  code: "duplicate-component" | "bad-component-id" | "duplicate-param" | "undeclared-param" | "unused-param" | "component-cycle" | "invalid-child" | "bad-implementation";
  componentId: string;
  message: string;
}

const KEBAB = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const LOWER_CAMEL = /^[a-z][A-Za-z0-9]*$/;

/** 手書きの部品の置き場所の誤り (#1659) */
function implementationProblems(d: LayoutComponentDef): string[] {
  if (!("implementation" in d) || d.implementation === undefined) return [];
  const raw: unknown = d.implementation;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return [`独自部品「${d.id}」の実装 (implementation) の形が誤っています`];
  const impl = raw as Record<string, unknown>;
  const out: string[] = [];
  if (impl.kind !== "handwritten") out.push(`独自部品「${d.id}」の実装の種類 (kind)「${String(impl.kind)}」は使えません (handwritten だけ)`);
  const extra = Object.keys(impl).filter((k) => !["kind", "module", "export"].includes(k));
  if (extra.length) out.push(`独自部品「${d.id}」の実装に、使えない欄 (${extra.join(", ")}) があります`);
  const mod = typeof impl.module === "string" ? impl.module.trim() : "";
  if (!mod) out.push(`手書きの部品「${d.id}」に、置き場所 (module) がありません`);
  else if (/^[\\/]/.test(mod) || /^[a-z][a-z0-9+.-]*:/i.test(mod)) out.push(`手書きの部品「${d.id}」の置き場所「${mod}」は、生成するアプリの根からの相対の道にしてください (絶対の道や URL は使えません)`);
  else if (mod.split(/[\\/]/).includes("..")) out.push(`手書きの部品「${d.id}」の置き場所「${mod}」が、アプリの外 (..) を指しています`);
  if (impl.export !== undefined && (typeof impl.export !== "string" || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(impl.export))) out.push(`手書きの部品「${d.id}」の部品の名前 (export)「${String(impl.export)}」は、JavaScript の名前の形にしてください`);
  return out;
}

/** 独自部品の定義の整合を検査する (保存は妨げず警告として返す) */
export function validateComponentDefs(defs: readonly LayoutComponentDef[]): ComponentDefIssue[] {
  const issues: ComponentDefIssue[] = [];
  const seen = new Set<string>();
  for (const d of defs) {
    if (seen.has(d.id)) issues.push({ severity: "error", code: "duplicate-component", componentId: d.id, message: `独自部品 ID「${d.id}」が重複しています` });
    seen.add(d.id);
    if (!KEBAB.test(d.id)) issues.push({ severity: "error", code: "bad-component-id", componentId: d.id, message: `独自部品 ID「${d.id}」は小文字英数字とハイフン (kebab-case) にしてください` });
    const declared = new Set<string>();
    for (const p of d.params) {
      if (declared.has(p.id) || !LOWER_CAMEL.test(p.id)) issues.push({ severity: "error", code: "duplicate-param", componentId: d.id, message: `差し込み口 ID「${p.id}」が重複、または lowerCamelCase ではありません (独自部品「${d.id}」)` });
      declared.add(p.id);
    }
    const used = new Set<string>();
    const scan = (s: unknown) => { if (typeof s === "string") for (const m of s.matchAll(PLACEHOLDER)) used.add(m[1]); };
    walkLayout(d.nodes, (n, p) => {
      scan(n.itemRef);
      if (n.props) for (const k of STRING_PROPS) scan(n.props[k]);
      if (n.args) Object.values(n.args).forEach(scan);
      if (!canContain(p?.type ?? null, n.type) && p) {
        issues.push({ severity: "error", code: "invalid-child", componentId: d.id, message: `独自部品「${d.id}」の中で、${n.type} は ${p.type} の中に置けません` });
      }
    });
    for (const u of used) if (!declared.has(u)) issues.push({ severity: "error", code: "undeclared-param", componentId: d.id, message: `独自部品「${d.id}」が未定義の差し込み口「${u}」を使っています` });
    // 手書きの部品では、差し込み口は部品の引数になる (仮の木で使わなくてよい)
    if (!isHandwritten(d)) for (const p of declared) if (!used.has(p)) issues.push({ severity: "warning", code: "unused-param", componentId: d.id, message: `独自部品「${d.id}」の差し込み口「${p}」はどこにも使われていません` });
    for (const m of implementationProblems(d)) issues.push({ severity: "error", code: "bad-implementation", componentId: d.id, message: m });
    // 循環 (定義どうしの参照)
    const probe: LayoutNode = { id: "probe", type: "component", componentRef: d.id };
    for (const i of expandComponentNode(probe, defs).issues) {
      if (i.code === "component-cycle") issues.push({ severity: "error", code: "component-cycle", componentId: d.id, message: i.message });
    }
  }
  return issues;
}

/**
 * 独自部品を展開した上で画面レイアウトと画面項目の整合を検査する。
 * 独自部品の中で見つかった問題は、画面上の参照部品 (via) の問題として返す。
 */
export function validateLayoutWithComponents(
  layout: ScreenLayout | undefined,
  items: readonly LayoutItemLike[],
  defs: readonly LayoutComponentDef[],
  /** 指定すると、button / link の遷移先 (screenRef) がこの集合に無いものを警告する */
  screenIds?: ReadonlySet<string>,
): LayoutIssue[] {
  if (!layout) return [];
  const issues: LayoutIssue[] = [];
  // 参照部品そのものを置ける場所か (展開後の検査では親が分からなくなるため、展開前に見る)
  walkLayout(layout.nodes, (n, p) => {
    if (n.type === "component" && !canContain(p?.type ?? null, "component")) {
      issues.push({ severity: "error", code: "invalid-child", nodeId: n.id, message: `${LAYOUT_NODE_LABELS.component}は${p ? LAYOUT_NODE_LABELS[p.type] : "画面の最上位"}の中に置けません` });
    }
  });
  // 人向けの文の部品の呼び名 (展開前の画面の部品で引く。独自部品の中の部品は、置いた独自部品の名前。#1785)
  const outerName = layoutNodeNames(layout.nodes, items);
  const outerById = new Map<string, LayoutNode>();
  walkLayout(layout.nodes, (n) => { if (!outerById.has(n.id)) outerById.set(n.id, n); });
  const nameById = (id: string): string => { const n = outerById.get(id); return n ? outerName(n) : "部品"; };
  const { nodes, issues: expandIssues } = expandLayout(layout.nodes, defs);
  for (const i of expandIssues) {
    issues.push({ severity: i.code === "missing-arg" ? "warning" : "error", code: i.code, nodeId: i.nodeId, message: i.message });
  }
  // 人向けの文: 展開の問題の「(部品「<ID>」)」を、部品の呼び名にする (同じ問題の値の ID から引く。#1785)
  for (const x of issues) if (x.nodeId && !x.human && x.message.includes(`部品「${x.nodeId}」`)) x.human = x.message.split(`部品「${x.nodeId}」`).join(nameById(x.nodeId));
  const via = new Map<string, string>();
  walkLayout(nodes as LayoutNode[], (n) => { const v = (n as ExpandedNode).via; if (v) via.set(n.id, v); });

  // 手書きの部品は部品の木を持たない (空でよい) ため、差し込み口に渡した値 (args) を直接確かめる (#1659)
  const itemIds = new Set(items.map((it) => it.id));
  const placedByHandwritten = new Set<string>();
  for (const { nodeId, param, value } of handwrittenArgs(layout.nodes, defs)) {
    if (param.kind === "item") {
      if (itemIds.has(value)) placedByHandwritten.add(value);
      else issues.push({ severity: "error", code: "missing-item", nodeId, itemId: value, message: `画面項目「${value}」が存在しません (手書きの部品「${nodeId}」の差し込み口「${param.label || param.id}」)`, human: `手書きの部品 (${nameById(nodeId)}) の差し込み口「${param.label || param.id}」に渡した画面項目がありません (消されたか、ID が変わった項目)` });
    } else if (param.kind === "screen" && screenIds && !screenIds.has(value)) {
      issues.push({ severity: "warning", code: "missing-screen", nodeId, message: `遷移先の画面「${value}」が存在しません (手書きの部品「${nodeId}」の差し込み口「${param.label || param.id}」)`, human: `遷移先の画面「${value}」が存在しません (手書きの部品 (${nameById(nodeId)}) の差し込み口「${param.label || param.id}」)` });
    }
  }
  for (const i of validateLayout({ version: 1, nodes: nodes as LayoutNode[] }, items)) {
    if (i.code === "unplaced-item" && i.itemId && placedByHandwritten.has(i.itemId)) continue;
    // 独自部品の中の部品の問題は、置いた独自部品の問題として返す。人向けの文には、どの独自部品の中かを添える (中の部品の ID は出さない)
    issues.push(i.nodeId && via.has(i.nodeId) ? { ...i, nodeId: via.get(i.nodeId), ...(i.human ? { human: `${nameById(via.get(i.nodeId)!)}の中: ${i.human}` } : {}) } : i);
  }
  if (screenIds) {
    walkLayout(nodes as LayoutNode[], (n) => {
      // 空のときの次の操作の行き先 (#1859) も、リンク・ボタンの行き先と同じに確かめる
      const emptyRef = n.props?.emptyAction?.screenRef;
      if (emptyRef && !screenIds.has(emptyRef)) {
        const at = via.get(n.id);
        issues.push({ severity: "warning", code: "missing-screen", nodeId: at ?? n.id, message: `遷移先の画面「${emptyRef}」が存在しません (部品「${at ?? n.id}」の空のときの次の操作)`, human: `遷移先の画面「${emptyRef}」が存在しません (${at ? nameById(at) : outerById.get(n.id) ? outerName(outerById.get(n.id)!) : "部品"}の空のときの次の操作)` });
      }
      const ref = n.props?.screenRef;
      if (ref && !screenIds.has(ref)) {
        const at = via.get(n.id);
        issues.push({ severity: "warning", code: "missing-screen", nodeId: at ?? n.id, message: `遷移先の画面「${ref}」が存在しません (部品「${at ?? n.id}」)`, human: `遷移先の画面「${ref}」が存在しません (${at ? nameById(at) : outerById.get(n.id) ? outerName(outerById.get(n.id)!) : "部品"})` });
      }
    });
  }
  return issues;
}
