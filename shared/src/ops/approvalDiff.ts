/**
 * 承認の控え (前に承認した版) と、いまの版の差を、人が読む「変わった所」の一覧にする (#1856)。
 * 画面の設計は部品・画面項目ごと、テーブルはカラムごとに 1 か所にまとめ、番号を付ける。番号は、図の囲み・下の説明・承認の一覧で同じ。
 * 図で囲む部品 (targets) も返す (画面: 部品の id。画面項目の変更は、その項目を置いた部品。テーブル: カラムの id)。
 * 画面に依存しない純関数 (画面と MCP の両方が使う)。
 */
import { LAYOUT_NODE_LABELS, type LayoutNodeType } from "../screenLayout.js";
import { isRecord, type OpsEntityKind } from "./common.js";
import { jsonDiff, type JsonChange } from "./generation.js";
import { withoutAuthoringMarkers } from "./approvals.js";

export interface ApprovalChangeLine { label: string; before?: string; after?: string }
export type ApprovalChangeArea = "node" | "item" | "column" | "index" | "element" | "design";
export interface ApprovalChange {
  /** 1 から始まる番号 (図・説明・承認の一覧で同じ) */
  no: number;
  area: ApprovalChangeArea;
  /** 変わった要素の id (設計全体の欄なら null) */
  id: string | null;
  type: "added" | "removed" | "changed";
  /** 例: 「ボタン「在庫照会」の言葉を変えた」 */
  title: string;
  lines: ApprovalChangeLine[];
  /** 図で囲む要素 (画面: 部品の id、テーブル: カラムの id)。図に無いものは空 */
  targets: string[];
  /** 元の差の場所 (JSON の道) */
  paths: string[];
}

/** 印に入れない欄 (canonicalForHash と同じ)。差にも出さない */
const VOLATILE_TOP = new Set(["maturity", "updatedAt", "order"]);

const FIELD_LABELS: Record<string, string> = {
  label: "言葉", text: "文", name: "名前", description: "説明", variant: "強さ", level: "見出しの大きさ", maxLength: "最大の文字数", minLength: "最小の文字数",
  required: "必須", placeholder: "入力例", helperText: "補足の文", type: "種類", direction: "入出力", options: "選択肢", pattern: "書式", errorMessages: "誤りの文",
  readonly: "読み取り専用", events: "押したときの処理", binding: "値の出どころ", presentation: "見せ方", displayFormat: "表示の形", columns: "段の数", span: "幅", width: "幅",
  itemRef: "結んだ項目", children: "中の部品", href: "行き先", target: "行き先", physicalName: "物理名", dataType: "型", length: "桁", scale: "小数の桁",
  notNull: "空を許さない", primaryKey: "主キー", unique: "重複しない", defaultValue: "既定の値", comment: "注記", autoIncrement: "自動の番号", no: "番号",
  min: "最小の値", max: "最大の値", path: "URL", auth: "ログイン", kind: "画面の型", permissions: "権限", props: "設定", hidden: "隠す", visibleWhen: "出す条件",
};
const fieldLabel = (field: string): string => {
  if (!field) return "";
  if (field.endsWith("(並び)")) return "並び";
  const segs = field.split(".").filter(Boolean);
  // props.label → 言葉 / errorMessages.required → 誤りの文 (required)
  const main = segs[0] === "props" && segs[1] ? segs[1] : segs[0];
  const head = FIELD_LABELS[main.replace(/\[\d+\]$/, "")] ?? main;
  const rest = segs.slice(segs[0] === "props" && segs[1] ? 2 : 1).join(".");
  return rest ? `${head} (${rest})` : head;
};

type Rec = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const clip = (s: string, n = 24): string => { const t = s.replace(/\s+/g, " "); return t.length > n ? `${t.slice(0, n)}…` : t; };

/** 部品の木を、上から順に並べる (id → 部品・順番) */
function indexNodes(doc: unknown): Map<string, { node: Rec; order: number }> {
  const out = new Map<string, { node: Rec; order: number }>();
  const layout = isRecord(doc) && isRecord(doc.layout) ? doc.layout : null;
  let n = 0;
  const walk = (arr: unknown) => {
    if (!Array.isArray(arr)) return;
    for (const x of arr) {
      if (!isRecord(x)) continue;
      if (typeof x.id === "string" && !out.has(x.id)) out.set(x.id, { node: x, order: n++ });
      walk(x.children);
    }
  };
  walk(layout?.nodes);
  return out;
}
const byId = (arr: unknown, id: string): Rec | undefined => (Array.isArray(arr) ? arr.find((x) => isRecord(x) && x.id === id) as Rec | undefined : undefined);

/** 最上位 (と meta) の、印に入れない欄を外す */
function stripVolatile(v: unknown): unknown {
  const base = withoutAuthoringMarkers(v);
  if (!isRecord(base)) return base;
  const out: Rec = {};
  for (const [k, x] of Object.entries(base)) {
    if (VOLATILE_TOP.has(k)) continue;
    if (k === "meta" && isRecord(x)) { const m: Rec = {}; for (const [mk, mv] of Object.entries(x)) if (!VOLATILE_TOP.has(mk)) m[mk] = mv; out[k] = m; continue; }
    out[k] = x;
  }
  return out;
}

/** id を持つ要素の配列で、共通の要素の並びが変わった所 (jsonDiff は id で突き合わせるので、並びの変化を出さない) */
function orderChanges(a: unknown, b: unknown, p: string, out: JsonChange[]): void {
  if (Array.isArray(a) && Array.isArray(b)) {
    const ids = (arr: unknown[]) => arr.map((x) => (isRecord(x) && typeof x.id === "string" ? x.id : null));
    const ia = ids(a), ib = ids(b);
    if (ia.every((x) => x !== null) && ib.every((x) => x !== null)) {
      const common = new Set(ia.filter((x) => ib.includes(x)));
      const sa = ia.filter((x) => common.has(x)), sb = ib.filter((x) => common.has(x));
      if (sa.join("\u0000") !== sb.join("\u0000")) out.push({ path: `${p}(並び)`, type: "changed", before: sa.join(" → "), after: sb.join(" → ") });
      for (const x of a) if (isRecord(x) && typeof x.id === "string") { const y = byId(b, x.id); if (y) orderChanges(x, y, `${p}#${x.id}`, out); }
    }
    return;
  }
  if (isRecord(a) && isRecord(b)) for (const k of Object.keys(a)) if (k in b) orderChanges(a[k], b[k], p ? `${p}.${k}` : k, out);
}

/** 道を、要素 (最後の #id まで) と、その中の欄に分ける */
function splitPath(path: string): { element: string; container: string; id: string | null; field: string } {
  const re = /#([^.#[(]+)/g;
  let last: RegExpExecArray | null = null;
  for (let m = re.exec(path); m; m = re.exec(path)) last = m;
  if (!last) {
    const top = path.split(/[.[(]/)[0];
    return { element: top, container: "", id: null, field: path };
  }
  const end = last.index + last[0].length;
  return { element: path.slice(0, end), container: path.slice(0, last.index), id: last[1], field: path.slice(end).replace(/^\./, "") };
}

const areaOf = (kind: OpsEntityKind, container: string): ApprovalChangeArea => {
  if (kind === "screen" && /(^|\.)layout\.nodes$|\.children$/.test(container)) return "node";
  if (container === "items") return "item";
  if (container === "columns") return "column";
  if (container === "indexes") return "index";
  return "element";
};
const AREA_LABEL: Record<ApprovalChangeArea, string> = { node: "部品", item: "項目", column: "カラム", index: "索引", element: "要素", design: "設計" };

/**
 * 前の版 (承認の控え) と、いまの版の「変わった所」。マーカー・更新の時刻・成熟度・一覧の並びの番号は、差に入れない (承認の印と同じ)。
 * 画面は、図の上から順 (部品の並び) に番号を付ける
 */
export function summarizeApprovalChanges(kind: OpsEntityKind, before: unknown, after: unknown): { changes: ApprovalChange[]; truncated: boolean } {
  const b = stripVolatile(before), a = stripVolatile(after);
  const d = jsonDiff(b, a);
  const order: JsonChange[] = [];
  orderChanges(b, a, "", order);
  const raw = [...d.changes, ...order];
  const nodesA = indexNodes(a), nodesB = indexNodes(b);
  const itemsA = isRecord(a) ? a.items : undefined, itemsB = isRecord(b) ? b.items : undefined;
  const colsA = isRecord(a) ? a.columns : undefined, colsB = isRecord(b) ? b.columns : undefined;

  const groups = new Map<string, { area: ApprovalChangeArea; id: string | null; raws: Array<{ c: JsonChange; field: string }> }>();
  for (const c of raw) {
    const s = splitPath(c.path);
    const area = s.id === null ? "design" : areaOf(kind, s.container);
    const key = s.id === null ? `design:${s.element}` : `${area}:${s.id}`;
    const g = groups.get(key) ?? { area, id: s.id, raws: [] };
    g.raws.push({ c, field: s.field });
    groups.set(key, g);
  }

  const itemLabel = (id: string) => str(byId(itemsA, id)?.label) ?? str(byId(itemsB, id)?.label) ?? id;
  const nodeInfo = (id: string): { name: string; type: string } => {
    const n = nodesA.get(id)?.node ?? nodesB.get(id)?.node;
    if (!n) return { name: id, type: "部品" };
    const props = isRecord(n.props) ? n.props : {};
    const ref = str(n.itemRef);
    const type = LAYOUT_NODE_LABELS[n.type as LayoutNodeType] ?? "部品";
    return { name: clip(str(props.label) ?? str(props.text) ?? str(props.title) ?? (ref ? itemLabel(ref) : undefined) ?? id), type };
  };
  const boundNodes = (itemId: string): string[] => [...nodesA.entries(), ...nodesB.entries()].filter(([, v]) => v.node.itemRef === itemId).map(([k]) => k).filter((k, i, arr) => arr.indexOf(k) === i);

  const out: Array<Omit<ApprovalChange, "no"> & { sort: number }> = [];
  for (const g of groups.values()) {
    const whole = g.raws.find((r) => r.field === "" && (r.c.type === "added" || r.c.type === "removed"));
    const type: ApprovalChange["type"] = whole ? whole.c.type as "added" | "removed" : "changed";
    let subject: string;
    let targets: string[] = [];
    let sort = Number.MAX_SAFE_INTEGER;
    if (g.area === "node" && g.id) {
      const info = nodeInfo(g.id);
      subject = `${info.type}「${info.name}」`;
      targets = [g.id];
      sort = nodesA.get(g.id)?.order ?? nodesB.get(g.id)?.order ?? sort;
    } else if (g.area === "item" && g.id) {
      subject = `項目「${itemLabel(g.id)}」`;
      targets = boundNodes(g.id);
      sort = Math.min(...targets.map((t) => nodesA.get(t)?.order ?? nodesB.get(t)?.order ?? Number.MAX_SAFE_INTEGER), sort);
    } else if (g.area === "column" && g.id) {
      const col = byId(colsA, g.id) ?? byId(colsB, g.id);
      subject = `カラム「${str(col?.name) ?? str(col?.physicalName) ?? g.id}」`;
      targets = [g.id];
      const idx = Array.isArray(colsA) ? colsA.findIndex((x) => isRecord(x) && x.id === g.id) : -1;
      sort = idx >= 0 ? idx : Array.isArray(colsB) ? colsB.findIndex((x) => isRecord(x) && x.id === g.id) + 1000 : sort;
    } else if (g.id) {
      subject = `${AREA_LABEL[g.area]}「${g.id}」`;
    } else {
      subject = "";
    }
    const fields = [...new Set(g.raws.filter((r) => r.field).map((r) => fieldLabel(r.field)))];
    let title: string;
    if (type === "added") title = `${subject || "欄"}を足した`;
    else if (type === "removed") title = `${subject || "欄"}を消した`;
    else if (!subject) {
      const onlyRemoved = g.raws.every((r) => r.c.type === "removed");
      const onlyAdded = g.raws.every((r) => r.c.type === "added");
      title = `${fields.join("・") || "設計"}を${onlyRemoved ? "消した" : onlyAdded ? "足した" : "変えた"}`;
    } else {
      const onlyRemoved = g.raws.every((r) => r.c.type === "removed");
      const onlyAdded = g.raws.every((r) => r.c.type === "added");
      title = `${subject}の${fields.join("・") || "中身"}を${onlyRemoved ? "消した" : onlyAdded ? "足した" : "変えた"}`;
    }
    // 要素ごと足した・消したときは、JSON でなく、その要素の言葉 (見出し・文・名前) を出す
    const wholeText = (): string | undefined => {
      if (!g.id) return undefined;
      if (g.area === "node") { const n = nodesA.get(g.id)?.node ?? nodesB.get(g.id)?.node; const pr = n && isRecord(n.props) ? n.props : {}; return str(pr.label) ?? str(pr.text) ?? str(pr.title); }
      if (g.area === "item") return itemLabel(g.id);
      if (g.area === "column") { const col = byId(colsA, g.id) ?? byId(colsB, g.id); return [str(col?.name), str(col?.physicalName), str(col?.dataType)].filter(Boolean).join(" ・ ") || undefined; }
      return undefined;
    };
    // 並びの変化は、id でなく、人が読む名前で
    const orderText = (s: string | undefined) => s?.split(" → ").map((x) => (g.area === "node" || nodesA.has(x) || nodesB.has(x) ? nodeInfo(x).name : g.area === "column" ? str(byId(colsA, x)?.name) ?? x : x)).join(" → ");
    const lines: ApprovalChangeLine[] = g.raws.map(({ c, field }) => {
      if (!field && (c.type === "added" || c.type === "removed")) {
        const t = wholeText();
        return { label: c.type === "added" ? "足した" : "消した", ...(c.type === "removed" ? { before: t ?? c.before } : { after: t ?? c.after }) };
      }
      const isOrder = field.endsWith("(並び)");
      return {
        label: field ? fieldLabel(field) : "変えた",
        ...(c.before !== undefined ? { before: isOrder ? orderText(c.before) : c.before } : {}),
        ...(c.after !== undefined ? { after: isOrder ? orderText(c.after) : c.after } : {}),
      };
    });
    out.push({ area: g.area, id: g.id, type, title, lines, targets, paths: g.raws.map((r) => r.c.path), sort });
  }
  out.sort((x, y) => x.sort - y.sort);
  return { changes: out.map(({ sort: _s, ...rest }, i) => { void _s; return { no: i + 1, ...rest }; }), truncated: d.truncated };
}
