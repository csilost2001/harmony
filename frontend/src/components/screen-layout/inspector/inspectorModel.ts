/**
 * 右の詳細 (見た目 / データ / 動き / チェック) の決まり (#1768 仕様 docs/spec/screen-unified-editor.md 2.2・2.3・2.7.3)。
 * 画面を描かない純粋な関数だけを置く (試験はブラウザなし)。
 *
 * - どのタブを押せるか (押せないときの理由)
 * - 指摘 (画面の点検・設計の点検) が、どのタブのどの欄を直すものか
 * - 項目の欄を出すかどうか (一覧・表示の項目で出さない欄。原本に値があれば出す)
 */
import {
  LAYOUT_NODE_LABELS, SCREEN_EDITOR_TABS, issueFieldKey, screenItemFieldTarget,
  type DocIssue, type LayoutIssue, type LayoutNode, type ScreenEditorTab,
} from "@harmony/shared";
import type { ScreenItem } from "../../../types/v3/screen-item";

export type DetailTab = ScreenEditorTab;

export interface DetailTabState {
  id: DetailTab;
  label: string;
  /** 押せないときの理由 (title に出す) */
  disabledReason?: string;
}

/** 画面項目を持てる部品 (右の詳細の「データ」の「画面項目」で割り当てる) */
export const ITEM_HOST_TYPES: ReadonlySet<string> = new Set(["field", "table", "button"]);

const nodeLabel = (n: LayoutNode) => LAYOUT_NODE_LABELS[n.type] ?? n.type;

/**
 * 部品ごとの 4 つのタブ。どのタブにも出すものが無い種類では押せなくし、理由を返す (仕様 2.2)。
 * 入力の項目の「動き」は押せる (決まったこと 3)。項目の無い部品は「見た目」「動き」(リンク・ボタン)「チェック」だけ
 */
export function detailTabs(node: LayoutNode, item: ScreenItem | undefined, opts: { hideItemEditor?: boolean } = {}): DetailTabState[] {
  const label = nodeLabel(node);
  const dataReason = (): string | undefined => {
    if (ITEM_HOST_TYPES.has(node.type)) return undefined;
    if (node.type === "component") return "独自部品の値は「見た目」の差し込み値で決めます";
    return `${label}には値がありません`;
  };
  const behaviorReason = (): string | undefined => {
    if (node.type === "button" || node.type === "link") return undefined;
    if (node.type === "field" || node.type === "table") {
      if (opts.hideItemEditor) return "独自部品の定義では、項目の動きは使う画面で決めます";
      return item ? undefined : "「データ」で画面項目を割り当てると、動き (イベント) を持てます";
    }
    return `${label}には動きがありません`;
  };
  return SCREEN_EDITOR_TABS.map((t) => {
    const disabledReason = t.id === "data" ? dataReason() : t.id === "behavior" ? behaviorReason() : undefined;
    return { id: t.id, label: t.label, ...(disabledReason ? { disabledReason } : {}) };
  });
}

/** 押せるタブにそろえる (選んでいたタブが、別の部品では押せないとき) */
export function usableTab(tabs: readonly DetailTabState[], want: DetailTab): DetailTab {
  return tabs.find((t) => t.id === want && !t.disabledReason) ? want : "look";
}

export interface DetailTarget {
  tab: DetailTab;
  /** 欄のキー (原本の欄の道。`locateDetailField` が引く) */
  field?: string;
  /** イベントの欄なら、どのイベントか (添字) */
  eventIndex?: number;
}

/** 欄の道 (`props.screenRef`・`events[0].handlerFlowId` など) → タブと欄 */
export function fieldKeyTarget(fieldKey: string | undefined): DetailTarget | null {
  if (!fieldKey) return null;
  const t = screenItemFieldTarget(fieldKey);
  if (!t.field) return null;
  return { tab: t.tab, field: fieldKey, ...(t.event?.index !== undefined ? { eventIndex: t.event.index } : {}) };
}

/** 画面の点検の種類 → 直す欄 (機械向けの文に欄の道が無いとき) */
const LAYOUT_CODE_TARGET: Readonly<Record<string, DetailTarget>> = {
  "missing-item": { tab: "data", field: "itemRef" },
  "item-required": { tab: "data", field: "itemRef" },
  "missing-screen": { tab: "behavior", field: "props.screenRef" },
  "duplicate-id": { tab: "look", field: "node.id" },
  "missing-arg": { tab: "look", field: "props.look" },
  "unknown-component": { tab: "look", field: "props.look" },
  "html-node": { tab: "look", field: "props.look" },
};

/** 一覧の行のリンク・選択・リンクの引数・幅ごとの出し分けの指摘の種類 (screenNav.ts の code) → 直す欄 */
const NAV_CODE_TARGET: Readonly<Record<string, DetailTarget>> = {
  "link-param-missing": { tab: "behavior", field: "props.params" },
  "nav-bad-value": { tab: "behavior", field: "props.params" },
  "nav-unknown-screen": { tab: "behavior", field: "props.screenRef" },
  "params-without-screen": { tab: "behavior", field: "props.screenRef" },
  "hidden-everywhere": { tab: "look", field: "props.hideOn" },
  "hidden-required-input": { tab: "look", field: "props.hideOn" },
  "row-link-bad-column": { tab: "behavior", field: "presentation.rowLink" },
  "row-not-list": { tab: "behavior", field: "presentation.rowLink" },
  "self-row": { tab: "behavior", field: "presentation.rowLink" },
  "selected-row-not-selectable": { tab: "behavior", field: "presentation.selection" },
  "filter-unknown-input": { tab: "data", field: "binding" },
  "load-input-missing": { tab: "data", field: "binding" },
};

/** 画面の点検の指摘 (部品の点検・一覧の行のリンクなどの点検) が直す欄。分からなければ「チェック」 */
export function layoutIssueTarget(issue: Pick<LayoutIssue, "code" | "message"> & { navCode?: string; rowLink?: boolean }): DetailTarget {
  const byText = fieldKeyTarget(issueFieldKey(issue.message));
  if (byText) return byText;
  // 一覧の行のリンクの引数は、部品の引数でなく行のリンクの欄
  if (issue.navCode && (issue.navCode === "link-param-missing" || issue.navCode === "nav-bad-value" || issue.navCode === "nav-unknown-screen") && issue.rowLink) return { tab: "behavior", field: "presentation.rowLink" };
  return (issue.navCode ? NAV_CODE_TARGET[issue.navCode] : undefined) ?? LAYOUT_CODE_TARGET[issue.code] ?? { tab: "check" };
}

/** 設計の点検の指摘 (designer__check_design と同じ) が直す欄。位置の欄の道 → 機械向けの文の終わりの (欄の道) の順 */
export function designIssueTarget(issue: Pick<DocIssue, "location" | "detail" | "message">): DetailTarget {
  const fromPointer = (() => {
    const m = /^\/items\/\d+\/(.+)$/.exec(issue.location?.path ?? "");
    if (!m) return undefined;
    return m[1].split("/").map((x, k) => (/^\d+$/.test(x) ? `[${x}]` : `${k ? "." : ""}${x}`)).join("");
  })();
  return fieldKeyTarget(fromPointer ?? issueFieldKey(issue as DocIssue)) ?? { tab: "check" };
}

/** 原本に値が入っているか (出さない規則より値を優先して出す。仕様 2.2 の【仮の決め】) */
export const hasValue = (v: unknown): boolean => v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && v.length === 0);

/**
 * 項目の欄を出すか。一覧の項目では、型・入出力・入力の決まりを出さず、一覧の列を出す。表示の項目では、必須・桁・入力例・選択肢を出さない
 * (今のデザイナと同じ規則)。ただし、原本にその欄の値が入っているときは出す (値があるのに見えない欄を作らない)
 */
export function showItemField(field: keyof ScreenItem | "inputRules", item: ScreenItem, isTable: boolean): boolean {
  const value = field === "inputRules" ? undefined : item[field as keyof ScreenItem];
  if (hasValue(value)) return true;
  const tableHidden = new Set(["type", "direction", "required", "readonly", "minLength", "maxLength", "min", "max", "step", "pattern", "placeholder", "options", "inputRules"]);
  if (isTable && tableHidden.has(field as string)) return false;
  const outHidden = new Set(["required", "minLength", "maxLength", "min", "max", "step", "pattern", "placeholder", "options", "inputRules"]);
  if (!isTable && item.direction === "out" && outHidden.has(field as string)) return false;
  return true;
}

/**
 * 今の画面では直せない欄 (原本の中だけにある。仕様 7 章 U)。データの「その他の欄」に読むだけで出す (値がある欄だけ)。
 * 返すのは [欄の名前, 原本の欄の名前, 値の文字]
 */
export function readOnlyItemFields(item: ScreenItem): Array<[string, string, string]> {
  const out: Array<[string, string, string]> = [];
  const rec = item as unknown as Record<string, unknown>;
  const show = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));
  const names: Array<[string, string]> = [
    ["論理の同一性のキー", "refKey"], ["最小桁の規約", "minLengthRef"], ["最大桁の規約", "maxLengthRef"], ["最小値の規約", "minRef"], ["最大値の規約", "maxRef"],
    ["既定値", "defaultValue"], ["派生の計算式", "formula"],
  ];
  for (const [label, key] of names) if (hasValue(rec[key])) out.push([label, key, show(rec[key])]);
  const b = item.binding as unknown as Record<string, unknown> | undefined;
  if (b && hasValue(b.formatHint)) out.push(["結びの書式の手がかり", "binding.formatHint", show(b.formatHint)]);
  if (b && hasValue(b.sourceNote)) out.push(["結びの出所のメモ", "binding.sourceNote", show(b.sourceNote)]);
  const pr = item.presentation as unknown as Record<string, unknown> | undefined;
  if (pr && hasValue(pr.kind) && pr.kind !== "table") out.push(["一覧の形", "presentation.kind", show(pr.kind)]);
  if (pr && hasValue(pr.viewDefinitionId)) out.push(["ビュー定義の参照", "presentation.viewDefinitionId", show(pr.viewDefinitionId)]);
  return out;
}

// ── チェック (この部品・項目の指摘) ─────────────────────────────────────

export interface CheckEntry {
  key: string;
  severity: "error" | "warning" | "info";
  /** 人向けの文 */
  text: string;
  /** 直す欄 (「直す」で開くタブと欄) */
  target: DetailTarget;
  /** どの点検か (画面の点検・設計の点検・規約の参照・列との食い違い) */
  source: "layout" | "design" | "conv" | "column";
  /** その場で直す変更 (列との食い違いの「列に合わせる」) */
  fix?: { label: string; patch: Partial<ScreenItem> };
}

export interface CheckInput {
  node: LayoutNode;
  item?: ScreenItem;
  /** 画面の点検 (部品・一覧の行のリンクなど。今の中身から) */
  layoutIssues: ReadonlyArray<LayoutIssue & { navCode?: string; human?: string }>;
  /** 設計の点検 (designer__check_design と同じ。この画面の分) */
  designIssues: readonly DocIssue[];
  /** `@conv` の参照の誤り (項目の添字の道 `items[3].pattern`) */
  convIssues: ReadonlyArray<{ path: string; message: string; value?: string }>;
  /** この項目の添字 (規約の参照の誤りの道を引く) */
  itemIndex: number;
  /** 列との食い違い (この項目の分) */
  mismatches: ReadonlyArray<{ message: string; fix?: Partial<ScreenItem> }>;
}

const SEV_ORDER = { error: 0, warning: 1, info: 2 } as const;

/** 部品の画面の点検の指摘か (部品の ID か、この部品の項目の ID が当たる) */
const forNode = (i: { nodeId?: string; itemId?: string }, node: LayoutNode, item?: ScreenItem) => i.nodeId === node.id || (!i.nodeId && !!item && i.itemId === item.id);

/**
 * この部品・項目に付く指摘を集める (仕様 2.2 の「チェック」)。設計の点検には画面の点検 (部品の配置・一覧の行のリンク) も入っているので、
 * 今の中身から出した画面の点検と同じ指摘 (同じ機械向けの文か、部品の ID の当たる指摘) は、設計の点検の側から外す (2 つ出さない)
 */
export function collectCheckEntries(x: CheckInput): CheckEntry[] {
  const out: CheckEntry[] = [];
  const liveTexts = new Set(x.layoutIssues.map((i) => i.message));
  x.layoutIssues.forEach((i, k) => {
    if (!forNode(i, x.node, x.item)) return;
    out.push({ key: `layout-${k}`, severity: i.severity, text: i.human ?? i.message, target: layoutIssueTarget(i), source: "layout" });
  });
  x.designIssues.forEach((i, k) => {
    const ids = i.location?.ids ?? {};
    if (!(ids.nodeId === x.node.id || (!!x.item && !ids.nodeId && ids.itemId === x.item.id))) return;
    // 画面の点検と同じ指摘 (機械向けの文が同じ) は、今の中身から出した方だけを出す
    if (liveTexts.has(i.detail ?? "") || liveTexts.has(i.message)) return;
    out.push({ key: `design-${k}`, severity: i.severity, text: i.message, target: designIssueTarget(i), source: "design" });
  });
  if (x.item) {
    const head = `items[${x.itemIndex}]`;
    x.convIssues.forEach((i, k) => {
      if (i.path !== head && !i.path.startsWith(`${head}.`)) return;
      out.push({ key: `conv-${k}`, severity: "warning", text: `規約の参照の誤り: ${i.value ? `${i.value} — ` : ""}${i.message}`, target: fieldKeyTarget(i.path.slice(head.length + 1)) ?? { tab: "check" }, source: "conv" });
    });
    x.mismatches.forEach((m, k) => {
      const field = m.fix ? Object.keys(m.fix)[0] : "binding";
      out.push({ key: `column-${k}`, severity: "warning", text: `列との食い違い: ${m.message}`, target: fieldKeyTarget(field) ?? { tab: "data", field: "binding" }, source: "column", ...(m.fix ? { fix: { label: "列に合わせる", patch: m.fix } } : {}) });
    });
  }
  return out.sort((a, b) => SEV_ORDER[a.severity] - SEV_ORDER[b.severity]);
}
