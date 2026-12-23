/**
 * 処理フローの「表示: ○○」(#1765)。工程の並べ方 (カード・流れ・アウトライン・図・表) と、もとは「図で見る」の窓にあった
 * 流れ図・シーケンス図・判定表・机上演習・式を試すを、見出しの 1 つの切り替えにまとめる。選んだ表示は本文 (真ん中) に出る。
 * 選んだ表示は、これまでと同じ所 (localStorage の harmony.processFlow.view) に覚える。前の版で覚えた値 (cards など) はそのまま読める。
 * 覚えるのは並べ方 (カード・流れ・アウトライン・図・表) だけ。流れ図・シーケンス図・判定表・机上演習・式を試すは、その場で使う道具なので、
 * 次に開くときの既定にしない (開いたまま閉じた人が、次に開いたとき工程の編集に迷わないように)。
 * 欄の深さ (ラフ・詳細・実装) は、右の詳細の頭の切り替え (EditLevelToggle) で、ここには入れない (並べ方は真ん中、欄の数は右)。
 */
export type FlowView =
  | "cards" | "story" | "outline" | "diagram" | "table"
  | "flowchart" | "sequence" | "decision" | "walk" | "eval";

export interface FlowViewDef {
  key: FlowView;
  label: string;
  icon: string;
  title: string;
  group: "edit" | "read" | "check";
}

export const FLOW_VIEW_KEY = "harmony.processFlow.view";

export const FLOW_VIEW_GROUPS: Record<FlowViewDef["group"], string> = {
  edit: "書く",
  read: "読む・図にする",
  check: "確かめる",
};

export const FLOW_VIEWS: readonly FlowViewDef[] = [
  { key: "cards", label: "カード", icon: "bi-card-list", title: "ステップをカードで編集", group: "edit" },
  { key: "outline", label: "アウトライン", icon: "bi-text-left", title: "1 行 1 工程のテキストで書く (試作)", group: "edit" },
  { key: "story", label: "流れ", icon: "bi-signpost-split", title: "入れ子・条件・出口・変数を、言葉で読む (AI が作った処理を確かめる)", group: "read" },
  { key: "diagram", label: "図", icon: "bi-diagram-3", title: "分岐・繰り返し・トランザクションを図で見る", group: "read" },
  { key: "table", label: "表", icon: "bi-table", title: "処理記述表 (No / 処理 / 対象 / 条件) で見る", group: "read" },
  { key: "flowchart", label: "流れ図", icon: "bi-bezier2", title: "順次・分岐・繰り返し・トランザクションを、設計書と同じ流れ図で見る (SVG・Mermaid・PlantUML で書き出せる)", group: "read" },
  { key: "sequence", label: "シーケンス図", icon: "bi-arrow-left-right", title: "呼び出し元・処理・DB・外部システムのやりとりを、Mermaid / PlantUML の文で", group: "read" },
  { key: "decision", label: "判定表", icon: "bi-grid-3x3", title: "分岐の枝 (条件・行われる処理) を表にし、抜け・同じ条件・空の枝を指摘する", group: "check" },
  { key: "walk", label: "机上演習", icon: "bi-signpost", title: "開始から順に辿り、分岐・繰り返しでは進む先を選ぶ (実行はしない)", group: "check" },
  { key: "eval", label: "式を試す", icon: "bi-calculator", title: "設計に書かれた式を、サンプルの値で評価する", group: "check" },
];

const VALID = new Set<string>(FLOW_VIEWS.map((v) => v.key));

export function isFlowView(v: unknown): v is FlowView {
  return typeof v === "string" && VALID.has(v);
}

export function flowViewDef(v: FlowView): FlowViewDef {
  return FLOW_VIEWS.find((d) => d.key === v) ?? FLOW_VIEWS[0];
}

/** 覚えている表示 (無い・読めないときはカード) */
export function readFlowView(storage: Pick<Storage, "getItem"> | null = safeStorage()): FlowView {
  try {
    const v = storage?.getItem(FLOW_VIEW_KEY);
    if (isFlowView(v) && REMEMBERED_FLOW_VIEWS.has(v)) return v;
  } catch { /* storage 不可 */ }
  return "cards";
}

/** 次に開くときの既定として覚える表示 (並べ方の 5 つ) */
export const REMEMBERED_FLOW_VIEWS: ReadonlySet<FlowView> = new Set<FlowView>(["cards", "story", "outline", "diagram", "table"]);

/** 選んだ表示を覚える。並べ方でないもの (流れ図・判定表など) は覚えず、前に覚えた並べ方を残す */
export function writeFlowView(v: FlowView, storage: Pick<Storage, "setItem"> | null = safeStorage()): void {
  if (!REMEMBERED_FLOW_VIEWS.has(v)) return;
  try { storage?.setItem(FLOW_VIEW_KEY, v); } catch { /* storage 不可 */ }
}

function safeStorage(): Storage | null {
  try { return typeof window !== "undefined" ? window.localStorage : null; } catch { return null; }
}
