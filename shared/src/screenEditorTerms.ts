/**
 * 画面の設計 (デザイン | 表で見る を 1 つにまとめた画面) の言葉と飛び先の表 (#1768)。
 *
 * 1 か所に置き、画面 (右の詳細・表で見る・要確認の「直す」)・点検の文・AI の案内が同じものを使う。
 * 後の弾 (言葉の対応表 #1766・要確認の飛び先の対応表 #1767) も、ここを引く。表をほかへ写さない。
 *
 * 使い方:
 * - イベントの種類の名前: `screenEventKindLabel("change")` → "値が変わったとき"。名前を付けていない種類
 *   (`click-create` など) は undefined。画面に出すときは `describeScreenEvent(ev)` (名前が無ければ原本の値をそのまま出し、
 *   `named: false` で「名前を付けていない種類」の札を付ける。消さず・隠さない)
 * - 「イベントを足す」の候補: `screenEventKindsToAdd({ nodeType, direction, hasOptions, existing })`
 * - 終わったあとにすること (効果) の名前: `screenEventEffectLabel("setMessage")` → "メッセージを出す"
 * - 欄の名前 (デザインと表で同じ): `SCREEN_ITEM_FIELD_LABELS.maxLength` → "最大桁"
 * - 要確認の「直す」の飛び先: `screenItemFieldTarget("binding.ref.columnId")` → { tab: "data", field: "binding", … }
 * - URL の `#item=<項目 ID>/<欄のキー>`: `parseScreenEditorHash` / `formatScreenEditorHash`
 *
 * 原本の値 (`events[].id`・`effects[].kind`・欄の名前) は変えない。画面に出す名前だけを決める。
 * 仕様: docs/spec/screen-unified-editor.md 2.3.2 (イベントの種類)・2.3.4 (効果)・2.5 (欄の名前)・2.7.1 (URL)・2.7.3 (飛び先)
 */
import type { LayoutNodeType } from "./screenLayout.js";

// ── イベントの種類 (2.3.2) ─────────────────────────────────────────────

/** イベントを足すときの候補を出す部品の種類 */
export type ScreenEventHost = "button" | "form" | "input" | "item" | "table" | "choice";

export interface ScreenEventKindDef {
  /** 原本の値 (`events[].id`) */
  id: string;
  /** 画面の名前 */
  label: string;
  /** 「イベントを足す」の候補に出す部品 (input = 入力の項目、item = 項目 (入出力を問わない)、choice = 選択肢のある項目) */
  hosts: readonly ScreenEventHost[];
}

/** 名前を付けた種類 (並びは「イベントを足す」の候補の順)。リンクには足せない (仕様 2.3.3) */
export const SCREEN_EVENT_KINDS: readonly ScreenEventKindDef[] = [
  { id: "click", label: "押したとき", hosts: ["button", "item"] },
  { id: "submit", label: "送信したとき", hosts: ["button", "form"] },
  { id: "change", label: "値が変わったとき", hosts: ["input"] },
  { id: "input", label: "打っているとき", hosts: ["input"] },
  { id: "blur", label: "離れたとき", hosts: ["input"] },
  { id: "focus", label: "入ったとき", hosts: ["input"] },
  { id: "dblclick", label: "ダブルクリックしたとき", hosts: ["item", "table"] },
  { id: "select", label: "選んだとき", hosts: ["table", "choice"] },
  { id: "confirm", label: "確定したとき", hosts: ["button"] },
];

const EVENT_KIND_BY_ID = new Map(SCREEN_EVENT_KINDS.map((k) => [k.id, k]));

/** 名前を付けていない種類に添える札 */
export const UNNAMED_EVENT_KIND_BADGE = "名前を付けていない種類";

/** イベントの種類の画面の名前。名前を付けていない種類は undefined (そのときは原本の値をそのまま出す) */
export function screenEventKindLabel(id: string | undefined): string | undefined {
  return id ? EVENT_KIND_BY_ID.get(id)?.label : undefined;
}

export interface ScreenEventDescription {
  /** 原本の値 (`events[].id`)。空なら "" */
  kind: string;
  /** 種類の名前 (名前を付けていない種類は、原本の値そのもの) */
  kindName: string;
  /** 名前を付けた種類か (false なら「名前を付けていない種類」の札を付ける) */
  named: boolean;
  /** 一覧の行に出す見出し。表示名 (`label`) があれば先に出す: 「新規作成 (click-create)」「検索 (送信したとき)」 */
  title: string;
}

/** イベント 1 つの見せ方 (2.3.1・2.3.2)。種類が何であっても消さず・隠さない */
export function describeScreenEvent(ev: { id?: string; label?: string }): ScreenEventDescription {
  const kind = typeof ev.id === "string" ? ev.id : "";
  const named = screenEventKindLabel(kind);
  const kindName = named ?? (kind || "(種類なし)");
  const label = typeof ev.label === "string" ? ev.label.trim() : "";
  return { kind, kindName, named: named !== undefined, title: label && label !== kindName ? `${label} (${kindName})` : kindName };
}

export interface ScreenEventKindsToAddContext {
  /** 部品の種類 (画面に置いていない項目は undefined。そのときは項目として候補を出す) */
  nodeType?: LayoutNodeType;
  /** 項目の入出力 */
  direction?: "in" | "out" | "both";
  /** 選択肢を持つ項目か */
  hasOptions?: boolean;
  /** この項目がすでに持つイベントの種類 (同じ種類は足せない。#619 と同じ決まり) */
  existing?: readonly string[];
}

/**
 * 「イベントを足す」で選べる名前を付けた種類 (2.3.1)。リンク・見出しなど項目を持たない部品には足せない (空を返す)。
 * 「ほかの名前…」(名前を付けていない種類を打つ) は、画面の側で末尾に添える。
 */
export function screenEventKindsToAdd(ctx: ScreenEventKindsToAddContext): ScreenEventKindDef[] {
  const hosts = new Set<ScreenEventHost>();
  const t = ctx.nodeType;
  if (t === "button") hosts.add("button");
  else if (t === "table") hosts.add("table");
  else if (t === "form") hosts.add("form");
  else if (t === undefined || t === "field") {
    hosts.add("item");
    if (ctx.direction !== "out") hosts.add("input");
    if (ctx.hasOptions) hosts.add("choice");
  } else return [];
  const existing = new Set(ctx.existing ?? []);
  return SCREEN_EVENT_KINDS.filter((k) => !existing.has(k.id) && k.hosts.some((h) => hosts.has(h)));
}

// ── 終わったあとにすること (効果。2.3.4) ──────────────────────────────

export const SCREEN_EVENT_EFFECT_LABELS: Readonly<Record<string, string>> = {
  setMessage: "メッセージを出す",
  showDialog: "ダイアログを出す",
  refreshList: "一覧を読み直す",
  setEnabled: "使える / 使えないを切り替える",
  setVisible: "表示 / 非表示を切り替える",
  setReadonly: "読み取り専用にする",
  clear: "値を消す",
  setOptions: "選択肢を入れ替える",
  applyAjaxResult: "応答を受け取る",
};

/** 効果の画面の名前。知らない種類は undefined (原本の値をそのまま出す) */
export function screenEventEffectLabel(kind: string | undefined): string | undefined {
  return kind && Object.prototype.hasOwnProperty.call(SCREEN_EVENT_EFFECT_LABELS, kind) ? SCREEN_EVENT_EFFECT_LABELS[kind] : undefined;
}

// ── 右の詳細のタブと欄の名前 (2.2・2.5) ───────────────────────────────

export type ScreenEditorTab = "look" | "data" | "behavior" | "check";

export const SCREEN_EDITOR_TABS: ReadonlyArray<{ id: ScreenEditorTab; label: string }> = [
  { id: "look", label: "見た目" },
  { id: "data", label: "データ" },
  { id: "behavior", label: "動き" },
  { id: "check", label: "チェック" },
];

/**
 * 欄の名前 (デザイン・表で見る・一括変更の窓・属性の貼り付けの窓で同じ)。キーは右の詳細の欄の印 (`ScreenItemFieldTarget.field`)。
 * 英語の名前 (原本の欄の名前) は見出しに出さず、「?」の説明に出す。
 */
export const SCREEN_ITEM_FIELD_LABELS: Readonly<Record<string, string>> = {
  label: "項目名",
  buttonText: "表示文言",
  placeholder: "入力例",
  helperText: "補足説明",
  description: "説明 (設計書用)",
  note: "設計メモ",
  nodeId: "部品 ID",
  itemId: "項目 ID",
  look: "見た目の欄",
  itemRef: "画面項目",
  type: "型",
  direction: "入出力",
  binding: "値の出所と保存先",
  required: "必須",
  minLength: "最小桁",
  maxLength: "最大桁",
  min: "最小値",
  max: "最大値",
  step: "刻み",
  pattern: "入力書式",
  options: "選択肢",
  displayFormat: "表示書式",
  readonly: "読み取り専用",
  disabled: "使えない",
  visibleWhen: "表示する条件",
  enabledWhen: "使える条件",
  nonVisual: "画面に表示しない",
  errorMessages: "入力の誤りのときの文",
  columns: "一覧の列",
  otherFields: "その他の欄",
  events: "イベント",
  eventKind: "イベントの種類",
  eventLabel: "表示名",
  handlerFlowId: "呼ぶ処理フロー",
  handlerActionId: "アクション",
  argumentMapping: "渡す値",
  effects: "終わったあとにすること",
  selection: "行を選べる",
  rowLink: "行のリンク",
  screenRef: "押したら移る画面 / 終わったら",
};

/** 入出力の値の名前 */
export const SCREEN_ITEM_DIRECTION_LABELS: Readonly<Record<string, string>> = { in: "入力", out: "表示", both: "入力と表示" };

/** 基本の型の名前 */
export const SCREEN_ITEM_TYPE_LABELS: Readonly<Record<string, string>> = {
  string: "文字", integer: "整数", number: "数値", date: "日付", datetime: "日時", boolean: "真偽", json: "JSON",
};

/** 入力の誤りのときの文の 5 つ (`errorMessages` のキー → 名前) */
export const SCREEN_ITEM_ERROR_MESSAGE_LABELS: Readonly<Record<string, string>> = {
  required: "必須", minLength: "短すぎる", maxLength: "長すぎる", pattern: "形式の誤り", range: "範囲の外",
};

/** 値の出所と保存先の種類 (`binding.kind` → 名前。仕様 5.1) */
export const SCREEN_ITEM_BINDING_KIND_LABELS: Readonly<Record<string, string>> = {
  tableColumn: "テーブルの列",
  viewColumn: "ビューの列",
  flowVariable: "処理フローの変数",
  queryParam: "一覧の絞り込み (URL の問い合わせ)",
  routeParam: "画面の経路の値",
  session: "セッションの値",
  fragmentParam: "URL の # の値",
  form: "入力フォームの値",
  dto: "送受信の型",
  json: "JSON の値",
  expression: "計算式",
  catalog: "カタログ",
};

// ── 欄のキーから飛び先を引く (2.7.3) ──────────────────────────────────

export interface ScreenItemFieldTarget {
  /** 開くタブ */
  tab: ScreenEditorTab;
  /** 移る欄の印 (SCREEN_ITEM_FIELD_LABELS のキー)。欄の分からない指摘は undefined (項目を選んで「チェック」を開くだけ) */
  field?: string;
  /** 欄の名前 */
  fieldLabel?: string;
  /** 欄が項目のものか、部品のものか */
  owner: "item" | "node";
  /** イベントの欄なら、どのイベントか (添字か種類の値) */
  event?: { index?: number; kind?: string };
  /** イベントの中の欄 (handlerFlowId など) */
  eventField?: string;
  /** 入力の誤りのときの文のキー (errorMessages.<キー>) */
  errorMessage?: string;
  /** 今の画面では直せない欄 (読むだけで出す)。指摘の横に「直す道が無い」ことを出す */
  readOnly?: boolean;
}

/** 見た目のタブの、項目の欄 */
const LOOK_ITEM_FIELDS = new Set(["label", "placeholder", "helperText", "description"]);
/** データのタブの、項目の欄 (キーと欄の印が同じもの) */
const DATA_ITEM_FIELDS = new Set(["type", "direction", "required", "minLength", "maxLength", "min", "max", "step", "pattern", "options", "displayFormat", "readonly", "disabled", "visibleWhen", "enabledWhen", "nonVisual"]);
/** 部品の欄のうち、動きのタブに置くもの */
const BEHAVIOR_NODE_PROPS = new Set(["screenRef", "params"]);
/** 今の画面では直せない項目の欄 (仕様 7 章 U)。データの「その他の欄」に読むだけで出す */
const READ_ONLY_ITEM_FIELDS = new Set(["refKey", "minLengthRef", "maxLengthRef", "minRef", "maxRef", "defaultValue", "formula"]);

/** `a.b[2].c` / `a["b"].c` を、欄の名前の並びにする (添字は数にする) */
function splitFieldKey(key: string): Array<string | number> {
  const out: Array<string | number> = [];
  for (const m of key.trim().matchAll(/\[(\d+)\]|\[["']([^"']*)["']\]|([^.[\]]+)/g)) {
    if (m[1] !== undefined) out.push(Number(m[1]));
    else if (m[2] !== undefined) out.push(m[2]);
    else if (m[3] !== undefined) out.push(m[3]);
  }
  return out;
}

const target = (tab: ScreenEditorTab, field: string | undefined, owner: "item" | "node", extra: Partial<ScreenItemFieldTarget> = {}): ScreenItemFieldTarget => ({
  tab, ...(field ? { field, fieldLabel: SCREEN_ITEM_FIELD_LABELS[field] ?? field } : {}), owner, ...extra,
});

/**
 * 欄のキー (原本の欄の道) から、右の詳細のどのタブのどの欄へ飛ぶかを引く (仕様 2.7.3。指摘の種類ごとに書かず、指摘が持つ欄の道で引く)。
 *
 * キーの例: `maxLength`・`binding.ref.columnId`・`errorMessages.required`・`events.change.handlerFlowId`・`events[0].argumentMapping.storeCode`・
 * `presentation.columns[1].label`・`props.screenRef`・`props.hideOn`・`itemRef`。頭の `items[3].` と、部品の欄の頭の `node.` は外して読む。
 * 欄の分からないキーは「チェック」(その項目を選ぶまで)。
 */
export function screenItemFieldTarget(fieldKey: string | undefined): ScreenItemFieldTarget {
  let parts = splitFieldKey(fieldKey ?? "");
  if (parts[0] === "items" && typeof parts[1] === "number") parts = parts.slice(2);
  const nodePrefixed = parts[0] === "node";
  if (nodePrefixed) parts = parts.slice(1);
  const [head, second, third] = parts;
  if (typeof head !== "string") return target("check", undefined, "item");

  // 部品の欄
  if (head === "props") {
    if (typeof second === "string" && BEHAVIOR_NODE_PROPS.has(second)) return target("behavior", "screenRef", "node");
    if (second === "label" || second === "text") return target("look", "buttonText", "node");
    // ほかの部品の欄 (hideOn・title・variant など) は、見た目の同名の欄
    return target("look", "look", "node");
  }
  if (head === "itemRef") return target("data", "itemRef", "node");
  if (head === "note") return target("look", "note", "node");
  if (nodePrefixed && head === "id") return target("look", "nodeId", "node");
  // 項目の ID (同じ ID が 2 つ・命名規約など)。右の詳細の頭の ID の欄 (2.6)。タブは見た目のまま
  if (head === "id") return target("look", "itemId", "item");

  // 項目の欄
  if (LOOK_ITEM_FIELDS.has(head)) return target("look", head, "item");
  if (DATA_ITEM_FIELDS.has(head)) return target("data", head, "item");
  if (head === "binding") {
    // 結びの書式の手がかり・出所のメモは、値の出所と保存先の下に読むだけで出す (仕様 7 章 U-08)
    if (second === "formatHint" || second === "sourceNote") return target("data", "binding", "item", { readOnly: true });
    return target("data", "binding", "item");
  }
  if (head === "errorMessages") {
    const key = typeof second === "string" ? second : undefined;
    // 5 つ以外のキーは、入力の誤りのときの文の下に読むだけ (U-09)
    return target("data", "errorMessages", "item", { ...(key ? { errorMessage: key } : {}), ...(key && !SCREEN_ITEM_ERROR_MESSAGE_LABELS[key] ? { readOnly: true } : {}) });
  }
  if (head === "presentation") {
    if (second === "selection") return target("behavior", "selection", "item");
    if (second === "rowLink") return target("behavior", "rowLink", "item");
    // 列・ビュー定義の参照・一覧の形は、データの一覧の列 (一覧の形とビュー定義の参照は読むだけ。U-05・U-06)
    return target("data", "columns", "item", second === "kind" || second === "viewDefinitionId" ? { readOnly: true } : {});
  }
  if (head === "events") {
    const ev = typeof second === "number" ? { index: second } : typeof second === "string" ? { kind: second } : undefined;
    const evField = typeof third === "string" ? third : undefined;
    const field = evField === "handlerFlowId" || evField === "handlerActionId" || evField === "argumentMapping" || evField === "effects" ? evField
      : evField === "id" ? "eventKind" : evField === "label" ? "eventLabel" : "events";
    return target("behavior", field, "item", { ...(ev ? { event: ev } : {}), ...(evField ? { eventField: evField } : {}) });
  }
  if (READ_ONLY_ITEM_FIELDS.has(head)) return target("data", "otherFields", "item", { readOnly: true });
  return target("check", undefined, "item");
}

/**
 * 指摘の直す欄の道。指摘の位置の欄 (`location.field`) があればそれ。無ければ、機械向けの文 (`detail`。無ければ `message`) の
 * 終わりの「(欄の道)」(`… がありません (binding.ref.columnId)`) を取り出す。人向けの文には欄の道が無いので、人向けの文は読まない (#1785)。
 * 欄の道らしくない括弧 (日本語の補足など) は undefined。
 */
export function issueFieldKey(issue: string | { message: string; detail?: string; location?: { field?: string } }): string | undefined {
  if (typeof issue !== "string" && issue.location?.field) return issue.location.field;
  const text = typeof issue === "string" ? issue : issue.detail ?? issue.message;
  const m = /\(([A-Za-z_$][\w$]*(?:(?:\.[A-Za-z_$][\w$-]*)|\[\d+\])*)\)\s*$/.exec(text);
  return m ? m[1] : undefined;
}

// ── URL の # (2.7.1) ───────────────────────────────────────────────

export type ScreenEditorHash =
  | { kind: "item"; itemId: string; fieldKey?: string }
  | { kind: "node"; nodeId: string };

/** `#item=<項目 ID>`・`#item=<項目 ID>/<欄のキー>`・`#node=<部品 ID>` を読む。ほかの形は null */
export function parseScreenEditorHash(hash: string | undefined): ScreenEditorHash | null {
  const h = (hash ?? "").replace(/^#/, "");
  const dec = (s: string): string | null => { try { return decodeURIComponent(s); } catch { return null; } };
  let m = /^item=([^/]+)(?:\/(.+))?$/.exec(h);
  if (m) {
    const itemId = dec(m[1]);
    const fieldKey = m[2] !== undefined ? dec(m[2]) : undefined;
    if (!itemId || fieldKey === null) return null;
    return { kind: "item", itemId, ...(fieldKey ? { fieldKey } : {}) };
  }
  m = /^node=(.+)$/.exec(h);
  if (m) { const nodeId = dec(m[1]); return nodeId ? { kind: "node", nodeId } : null; }
  return null;
}

/** parseScreenEditorHash の逆 (頭に `#` を付ける)。欄のキーの `.` `[` `]` はそのまま残す */
export function formatScreenEditorHash(h: ScreenEditorHash): string {
  const enc = (s: string) => encodeURIComponent(s).replace(/%5B/gi, "[").replace(/%5D/gi, "]");
  if (h.kind === "node") return `#node=${encodeURIComponent(h.nodeId)}`;
  return `#item=${encodeURIComponent(h.itemId)}${h.fieldKey ? `/${enc(h.fieldKey)}` : ""}`;
}
