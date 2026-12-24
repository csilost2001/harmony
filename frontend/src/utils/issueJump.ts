/**
 * 要確認の「直す」の飛び先の、画面の側の仕組み (#1767)。
 *
 * - 飛び先の決め方 (どの画面・何を選ぶ・どの欄) は shared の `issueJump` (指摘の位置から引く)。ここは、開いた画面で
 *   (1) 編集画面に頼んで、項目・列・工程などを選んでもらい (`registerJumpSelector`)、(2) 欄を探して印を付ける (`locateJumpField`・`markJumpField`)
 * - 各編集画面は `useJumpSelect` を 1 か所呼ぶだけ (選ぶ・開く状態を変える)。欄の探し方はここに集める
 * - 選ぶ・開く・印を付けるだけで、編集は始めず、設計を変えない
 *
 * 仕様: docs/spec/design-check.md「要確認の飛び先」
 */
import { screenItemFieldTarget, TABLE_COLUMN_FIELDS, type IssueJump } from "@harmony/shared";

import type { DeepLink, DeepLinkKind } from "./deepLink";

// ── 「直す」の飛び先 → リンク ─────────────────────────────────────

/**
 * 「直す」の飛び先を、画面の中のリンクにする。欄まで届かない飛び先 (入力の項目の結びの欄など) は、欄を付けない
 * (付けると、欄の無い続きの行を開いてしまう。選ぶまでにして、理由を知らせる)。選ぶものが無ければ null (画面を開くだけ)
 */
export function jumpLink(j: Pick<IssueJump, "select" | "reach">): DeepLink | null {
  if (!j.select) return null;
  const { kind, id, field, within } = j.select;
  return { kind, id, ...(field && j.reach === "field" ? { field } : {}), ...(within ? { within } : {}) };
}

// ── 待っている飛び先 ─────────────────────────────────────────────

export interface PendingJump {
  link: DeepLink;
  /** 欄まで届かないときに知らせる文 (「直す」から開いたときだけ) */
  note?: string;
  /** 選び終えた編集画面 */
  done: Set<JumpSelector>;
  /** 欄を待った回数 (要素が出たあと) */
  fieldWaits: number;
}

let pending: PendingJump | null = null;

/** 次に探す飛び先を置く (URL の末尾・「直す」・最後に編集した場所から) */
export function setPendingJump(link: DeepLink, note?: string): void {
  pending = { link, ...(note ? { note } : {}), done: new Set(), fieldWaits: 0 };
  clearJumpMarks();
}
export const getPendingJump = (): PendingJump | null => pending;
export function clearPendingJump(): void { pending = null; }

// ── 編集画面に選んでもらう ─────────────────────────────────────────

export interface JumpSelector {
  kinds: readonly DeepLinkKind[];
  /** その編集画面の道 (ワークスペースの中。例 `/table/edit/customers`)。今の URL がこの道で終わるときだけ選ぶ */
  path: string;
  /** 選ぶ・開く。まだ選べない (読み込み中・中身に無い) ときは false */
  select: (link: DeepLink) => boolean | void;
}

const selectors = new Set<JumpSelector>();

export function registerJumpSelector(s: JumpSelector): () => void {
  selectors.add(s);
  return () => { selectors.delete(s); };
}

const decode = (s: string): string => { try { return decodeURIComponent(s); } catch { return s; } };

/** 今の URL で、その種類を選ぶ編集画面 */
export function matchingSelectors(kind: DeepLinkKind, pathname: string): JumpSelector[] {
  const here = decode(pathname);
  return [...selectors].filter((s) => s.kinds.includes(kind) && here.endsWith(decode(s.path)));
}

/**
 * 待っている飛び先を、開いている編集画面に選んでもらう。全部の編集画面が選び終えたら true (要素を探してよい)。
 * 選ぶ編集画面が無い画面 (項目を選ぶ仕組みの無い画面) も true (要素へ移るだけ)。
 */
export function runJumpSelectors(p: PendingJump, pathname: string): boolean {
  const list = matchingSelectors(p.link.kind, pathname);
  let all = true;
  for (const s of list) {
    if (p.done.has(s)) continue;
    if (s.select(p.link) === false) all = false;
    else p.done.add(s);
  }
  return all;
}

// ── 欄を探す ─────────────────────────────────────────────────────

const text = (el: Element | null | undefined): string => (el?.textContent ?? "").replace(/\s+/g, " ").trim();

/** 表の行 (tr) の、見出しが候補に当たる列のセル */
function cellByHeader(row: Element, candidates: readonly string[]): HTMLElement | null {
  if (!(row instanceof HTMLTableRowElement)) return null;
  const head = row.closest("table")?.querySelector("thead tr");
  if (!head) return null;
  const ths = Array.from(head.children);
  const idx = ths.findIndex((th) => candidates.some((c) => text(th).startsWith(c) || (th as HTMLElement).title === c));
  return idx >= 0 ? (row.cells[idx] ?? null) : null;
}

/** 見出しの文字が、名前か原本の欄の名前 (`<KeyName>`) に当たる label */
function labelIn(scope: Element | null | undefined, labelSel: string, names: readonly string[]): HTMLElement | null {
  if (!scope) return null;
  for (const l of Array.from(scope.querySelectorAll(labelSel))) {
    const keyName = text(l.querySelector("kbd, code, .key-name, [data-key-name]"));
    const own = text(l).replace(keyName, "").trim();
    if (names.some((n) => own === n || keyName === n || text(l) === n)) return (l.closest("label") as HTMLElement | null) ?? (l as HTMLElement);
  }
  return null;
}

/** 表で見るの行の欄 (見出しの名前。仕様 2.5 の名前と、前の名前) */
const ITEMS_MAIN_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  itemId: ["ID"], label: ["項目名", "ラベル"], type: ["型"], direction: ["入出力", "方向"], required: ["必須"],
  minLength: ["最小桁", "最小長"], maxLength: ["最大桁", "最大長"], pattern: ["入力書式", "入力の形式"], description: ["説明 (設計書用)", "説明"],
};

/** 表で見るの行の欄。行に無い欄 (詳細・入力の誤りの文・イベントなど) は、右の詳細の欄 (行を選ぶと開く。仕様 2.4) */
function locateScreenItemField(root: ParentNode, row: Element, field: string): HTMLElement | null {
  const t = screenItemFieldTarget(field);
  if (!t.field) return null;
  const main = ITEMS_MAIN_COLUMNS[t.field];
  // 行の欄がたたんである (右の詳細が開いている間の「説明」) ときは、右の詳細の同じ欄
  if (main) return cellByHeader(row, main) ?? locateDetailField(root, field);
  return locateDetailField(root, field);
}

/** テーブルの列の表で編集の見出し (短い名前) */
const COLUMN_GRID_HEADERS: Readonly<Record<string, readonly string[]>> = {
  notNull: ["NOT NULL", "NN"], primaryKey: ["PRIMARY KEY", "PK"], unique: ["UNIQUE", "UK"], autoIncrement: ["AUTO INCREMENT", "AI"], defaultValue: ["デフォルト値", "デフォルト"],
};

function locateColumnField(root: ParentNode, row: Element, field: string): HTMLElement | null {
  const label = TABLE_COLUMN_FIELDS[field];
  if (!label) return null;
  const detail = root.querySelector('[data-testid="column-detail"]');
  if (detail) {
    for (const l of Array.from(detail.querySelectorAll("label.tbl-field, label.column-flag-label"))) {
      const head = l.querySelector(":scope > span");
      if (text(head ?? l).startsWith(label)) return l as HTMLElement;
    }
  }
  return cellByHeader(row, COLUMN_GRID_HEADERS[field] ?? [label]);
}

/** 業務フローの右の設定の欄 */
const BUSINESS_STEP_FIELDS: Readonly<Record<string, string>> = {
  name: '[data-testid="bf-step-name"]', kind: '[data-testid="bf-step-kind"]', lane: '[data-testid="bf-step-lane"]',
  screenRef: '[data-testid="bf-step-screen"]', processFlowRef: '[data-testid="bf-step-flow"]', next: ".bfe-next", id: "h4",
};

function locateBusinessField(root: ParentNode, inspector: string, field: string): HTMLElement | null {
  const panel = root.querySelector(`[data-testid="${inspector}"]`);
  if (!panel) return null;
  if (field === "roleRef") return labelIn(panel, "label.bfe-field > span", ["役割 (規約)"]);
  const sel = BUSINESS_STEP_FIELDS[field];
  const el = sel ? panel.querySelector<HTMLElement>(sel) : null;
  return (el?.closest("label") as HTMLElement | null) ?? el;
}

/** 処理フローの工程の欄 (工程のカードの `data-field-path`)。無ければ、欄の道の頭で探す */
function locateStepField(el: Element, field: string): HTMLElement | null {
  const esc = (v: string) => (typeof CSS !== "undefined" && CSS.escape ? CSS.escape(v) : v.replace(/["\\]/g, "\\$&"));
  const head = field.split(/[.[]/)[0];
  // その工程のカードの欄だけ (入れ子の工程 (分岐・繰り返しの中) のカードの欄には付けない)
  const own = (sel: string): HTMLElement | null => Array.from(el.querySelectorAll<HTMLElement>(sel)).find((f) => f.closest('.step-card-wrapper, [data-deeplink^="step:"]') === el) ?? null;
  return own(`[data-field-path="${esc(field)}"]`) ?? (head !== field ? own(`[data-field-path="${esc(head)}"]`) : null);
}

const cssEsc = (v: string) => (typeof CSS !== "undefined" && CSS.escape ? CSS.escape(v) : v.replace(/["\\]/g, "\\$&"));

/**
 * 画面の設計の右の詳細 (見た目 / データ / 動き / チェック) の欄 (`data-detail-field`)。開くタブは、画面の設計が選ぶときに開いている。
 * イベントの欄は、そのイベントの行 (`data-event-index`・`data-event-kind`) の中を探す (#1768 仕様 2.7.3)
 */
export function locateDetailField(root: ParentNode, field: string): HTMLElement | null {
  const panel = root.querySelector('[data-testid="layout-inspector"]');
  if (!panel) return null;
  const t = screenItemFieldTarget(field);
  if (!t.field) return null;
  let scope: ParentNode = panel;
  if (t.event) {
    const rows = Array.from(panel.querySelectorAll<HTMLElement>("[data-event-index]"));
    const row = t.event.index !== undefined ? rows.find((r) => r.dataset.eventIndex === String(t.event!.index)) : rows.find((r) => r.dataset.eventKind === t.event!.kind);
    if (row) scope = row;
  }
  const exact = t.field === "errorMessages" && t.errorMessage ? scope.querySelector<HTMLElement>(`[data-detail-field="${cssEsc(`errorMessages.${t.errorMessage}`)}"]`) : null;
  return exact ?? scope.querySelector<HTMLElement>(`[data-detail-field="${cssEsc(t.field)}"]`) ?? (scope !== panel ? (scope as HTMLElement) : null);
}

/**
 * 飛び先の欄を探す (選んだ要素 `el` の中・続きの行・右の詳細)。欄が無い・出ていないときは null (要素を選ぶまで)。
 */
export function locateJumpField(root: ParentNode, el: Element, link: DeepLink): HTMLElement | null {
  const field = link.field;
  if (!field) return null;
  switch (link.kind) {
    case "item": return el.closest("tr") ? locateScreenItemField(root, el.closest("tr")!, field) : locateDetailField(root, field);
    case "node": return locateDetailField(root, field);
    case "column": return locateColumnField(root, el, field);
    case "constraint": return el.querySelector<HTMLElement>(".constraint-row-summary");
    case "step":
      if (el.closest('[data-testid="business-flow-editor"]')) return locateBusinessField(root, "bf-step-inspector", field);
      return locateStepField(el, field);
    case "lane": return locateBusinessField(root, "bf-lane-inspector", field);
    default: return null;
  }
}

/**
 * 欄が出ていないとき、選んだ要素を開いて欄を出す (表示だけ。1 回だけ呼ぶ)。開いたら true。
 * 処理フローの工程のカードは、閉じていれば開く (見出しを押すのと同じ。表示の種類 (カード・流れなど) は切り替えない)。
 * 見出しを押すと工程の選択が外れるので、呼んだ側は、編集画面にもう一度選んでもらう
 */
export function revealJumpField(el: Element, link: DeepLink): boolean {
  if (link.kind !== "step" || el.closest('[data-testid="business-flow-editor"]')) return false;
  // その工程のカードの見出しだけ (入れ子の工程の閉じたカードは開かない)
  const header = el.querySelector<HTMLElement>(':scope > .step-card > .step-card-header[data-expanded="false"]');
  if (!header) return false;
  header.click();
  return true;
}

// ── 印 ───────────────────────────────────────────────────────────

const MARK = "issue-jump-mark";

export function clearJumpMarks(root: ParentNode = typeof document !== "undefined" ? document : (null as never)): void {
  if (!root) return;
  for (const el of Array.from(root.querySelectorAll(`.${MARK}`))) { el.classList.remove(MARK); el.removeAttribute("data-issue-jump"); }
}

let outsideListener: ((e: PointerEvent) => void) | null = null;

/**
 * 欄に印を付けて、見える所へ動かし、欄そのものにフォーカスを置く (中の入力欄には入れない。入ると開く選択もあるため)。
 * 印は、ほかの所を押すか、次の飛び先で外れる。
 */
export function markJumpField(el: HTMLElement): void {
  clearJumpMarks();
  // 「詳しい設定」などの畳みの中の欄なら、畳みを開いて見える形にする (表示の設定は書き換えない。#1766)
  for (let d = el.closest("details:not([open])"); d; d = d.parentElement?.closest("details:not([open])") ?? null) (d as HTMLDetailsElement).open = true;
  el.classList.add(MARK);
  el.setAttribute("data-issue-jump", "");
  if (!el.hasAttribute("tabindex")) el.tabIndex = -1;
  el.focus({ preventScroll: true });
  el.scrollIntoView?.({ block: "center", behavior: "smooth" });
  if (typeof document === "undefined") return;
  if (outsideListener) document.removeEventListener("pointerdown", outsideListener, true);
  outsideListener = (e: PointerEvent) => {
    const t = e.target as Node | null;
    if (t && el.contains(t)) return;
    clearJumpMarks();
    if (outsideListener) document.removeEventListener("pointerdown", outsideListener, true);
    outsideListener = null;
  };
  document.addEventListener("pointerdown", outsideListener, true);
}

// ── 編集画面ごとの選び方 (各画面からは 1 行で呼ぶ) ───────────────────────

/** 表で見る: その項目の行 (番号) と、右の詳細で開く欄のキー。無い項目は null (まだ選べない) */
export function selectScreenItemForJump(link: DeepLink, items: ReadonlyArray<{ id?: string }> | undefined): { index: number; field?: string } | null {
  const index = items?.findIndex((it) => it.id === link.id) ?? -1;
  if (index < 0) return null;
  return { index, ...(link.field ? { field: link.field } : {}) };
}

/** 工程 (入れ子の中も) を持つか */
function hasStep(steps: unknown, id: string): boolean {
  if (!steps || typeof steps !== "object") return false;
  if (Array.isArray(steps)) return steps.some((s) => hasStep(s, id));
  const o = steps as Record<string, unknown>;
  if (o.id === id && typeof o.kind === "string") return true;
  return Object.values(o).some((v) => v && typeof v === "object" && hasStep(v, id));
}

/** 処理フローの画面: アクションを切り替え、工程を選ぶ (今の表示のまま。表示は切り替えない) */
export function selectFlowStepForJump(
  link: DeepLink, group: { actions: ReadonlyArray<{ id: string; steps?: unknown }> } | null | undefined,
  set: { action: (id: string) => void; steps: (s: Set<string>) => void },
): boolean {
  if (!group) return false;
  if (link.kind === "action") {
    if (!group.actions.some((a) => a.id === link.id)) return false;
    set.action(link.id);
    return true;
  }
  const own = link.within ? group.actions.find((a) => a.id === link.within && hasStep(a.steps, link.id)) : undefined;
  const act = own ?? group.actions.find((a) => hasStep(a.steps, link.id));
  if (!act) return false;
  set.action(act.id);
  set.steps(new Set([link.id]));
  return true;
}

/** 帳票: 見本の項目 (入っている部を添えたときは、その部の中) か部を選ぶ */
export function selectReportPartForJump(
  link: DeepLink, report: { sections: ReadonlyArray<{ id: string; fields: ReadonlyArray<{ id: string }> }> } | null | undefined,
  select: (s: { sectionId: string; fieldId?: string }) => void,
): boolean {
  const sec = report?.sections.find((s) => (link.kind === "section" ? s.id === link.id : s.fields.some((f) => f.id === link.id) && (!link.within || s.id === link.within)));
  if (!sec) return false;
  select(link.kind === "section" ? { sectionId: sec.id } : { sectionId: sec.id, fieldId: link.id });
  return true;
}

