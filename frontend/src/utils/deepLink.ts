/**
 * 工程・項目・カラム・部品へ直接飛べる URL (UI 改善提案 第 5 弾 #95)。画面に依存しない純関数。
 * 形: `…/process-flow/edit/order-create#step=s3`。種類: step (工程)・item (画面項目)・column (カラム)・node (画面デザインの部品)・marker (マーカー)・
 * action (処理フローのアクション)・constraint (テーブルの制約)・lane (業務フローのレーン)・section (帳票の部)。
 * 開くと、その要素へスクロールして強調する。要素には `data-deeplink="step:s3"` のように印を付ける。
 *
 * 要確認の「直す」(#1767) は、直す欄と、入っている所を足す: `#step=s3/tableId&in=act1`・`#item=phone/maxLength`。
 * 欄 (`/` の後) は原本の欄の道で、その欄に印を付ける。入っている所 (`&in=`) は、処理フローのアクション・帳票の部。
 * 画面項目の形 (`#item=<項目 ID>/<欄のキー>`) は、画面の設計の URL (screen-unified-editor.md 2.7.1) と同じ。
 */
export type DeepLinkKind = "step" | "item" | "column" | "node" | "marker" | "action" | "constraint" | "lane" | "section";
export interface DeepLink {
  kind: DeepLinkKind;
  id: string;
  /** 印を付ける欄 (原本の欄の道) */
  field?: string;
  /** 入っている所 (処理フローのアクション・帳票の部) */
  within?: string;
}

const KINDS: readonly string[] = ["step", "item", "column", "node", "marker", "action", "constraint", "lane", "section"];

export const DEEP_LINK_LABELS: Record<DeepLinkKind, string> = {
  step: "工程", item: "項目", column: "カラム", node: "部品", marker: "マーカー", action: "アクション", constraint: "制約", lane: "レーン", section: "部",
};

/** `#step=s3` → { kind: "step", id: "s3" }。`#step=s3/tableId&in=act1` → 欄と入っている所つき。形が違えば null */
export function parseDeepLink(hash: string): DeepLink | null {
  const m = /^#?([a-z]+)=([^&]+)(?:&in=([^&]+))?$/.exec(hash);
  if (!m || !KINDS.includes(m[1])) return null;
  try {
    // ID と欄は、符号化した `/` (%2F) を含められる。区切りは符号化していない `/` の最初の 1 つ
    const slash = m[2].indexOf("/");
    const id = decodeURIComponent(slash < 0 ? m[2] : m[2].slice(0, slash));
    const field = slash < 0 ? "" : decodeURIComponent(m[2].slice(slash + 1));
    const within = m[3] !== undefined ? decodeURIComponent(m[3]) : "";
    if (!id || id.length > 200 || field.length > 200 || within.length > 200) return null;
    return { kind: m[1] as DeepLinkKind, id, ...(field ? { field } : {}), ...(within ? { within } : {}) };
  } catch { return null; }
}

/** リンクの末尾 (`#step=s3`・`#step=s3/tableId&in=act1`)。欄の道の `.` `[` `]` はそのまま残す */
export function deepLinkHash(link: DeepLink): string {
  const encField = (s: string) => encodeURIComponent(s).replace(/%5B/gi, "[").replace(/%5D/gi, "]");
  return `#${link.kind}=${encodeURIComponent(link.id)}${link.field ? `/${encField(link.field)}` : ""}${link.within ? `&in=${encodeURIComponent(link.within)}` : ""}`;
}

/** 要素の印の値 (`step:s3`) */
export const deepLinkKey = (link: DeepLink): string => `${link.kind}:${link.id}`;

/** 印の値 → リンク */
export function linkFromKey(key: string): DeepLink | null {
  const i = key.indexOf(":");
  if (i < 0) return null;
  const kind = key.slice(0, i);
  const id = key.slice(i + 1);
  return KINDS.includes(kind) && id ? { kind: kind as DeepLinkKind, id } : null;
}

/** 開いているページの、その要素へのリンク (URL 全体) */
export function buildDeepLinkUrl(location: { origin: string; pathname: string; search?: string }, link: DeepLink): string {
  return `${location.origin}${location.pathname}${location.search ?? ""}${deepLinkHash(link)}`;
}

/** 隠れているタブ (常に置いておく画面デザインのタブは display: none) の中か */
function inHiddenTab(el: Element): boolean {
  for (let p: Element | null = el; p; p = p.parentElement) if ((p as HTMLElement).style?.display === "none") return true;
  return false;
}

/** リンクの要素を探す (印 → 既存の印: カラムの行・部品の ID・業務フローの工程とレーン・帳票の項目と部)。隠れているタブの中のものは後にする */
export function findDeepLinkElement(root: ParentNode, link: DeepLink): HTMLElement | null {
  const esc = (v: string) => (typeof CSS !== "undefined" && CSS.escape ? CSS.escape(v) : v.replace(/["\\]/g, "\\$&"));
  const sel = [`[data-deeplink="${esc(deepLinkKey(link))}"]`];
  if (link.kind === "column") sel.push(`[data-column-id="${esc(link.id)}"]`, `tr[data-row-id="${esc(link.id)}"]`, `.columns-data-list [data-row-id="${esc(link.id)}"]`);
  if (link.kind === "node") sel.push(`[data-node-id="${esc(link.id)}"]`);
  if (link.kind === "step") sel.push(`[data-step="${esc(link.id)}"]`);
  if (link.kind === "lane") sel.push(`[data-lane="${esc(link.id)}"]`);
  if (link.kind === "item" && link.within) sel.push(`[data-section="${esc(link.within)}"] [data-field="${esc(link.id)}"]`);
  if (link.kind === "section") sel.push(`[data-section="${esc(link.id)}"]`);
  const all = Array.from(root.querySelectorAll<HTMLElement>(sel.join(",")));
  return all.find((el) => !inHiddenTab(el)) ?? all[0] ?? null;
}
