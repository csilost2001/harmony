/**
 * 画面の設計 (デザイン | 表で見る を 1 つにまとめた画面。#1768) の、文書の読み書きと、同じ画面の中の項目の ID の付け替え。
 * ブラウザなしの純粋な関数だけを置く (書き込まない)。
 *
 * - `screenEditorDocumentFromScreen(screen)`: 画面の原本 (`screens/<ID>.json`) から、編集する文書 (items・layout・読み直しの間隔・流し) を作る。
 *   今の 2 つの画面 (画面デザイナ・項目定義) が読む形 (frontend の `loadScreenItems`) と同じ
 * - `applyScreenEditorSave(current, doc, now)`: 保存で、原本に文書を重ねた中身を作る。今の保存 (frontend の `saveScreenItems` と
 *   backend の `writeScreenItems`) と同じ重ね方: items は文書のもの・layout は文書にあるときだけ・読み直しの間隔と流しは null で消す /
 *   欄が無ければ原本のまま。**ほかの欄 (今の画面が扱わない欄) は原本のまま残る**
 * - この 2 つを組むと、開いて何も変えずに保存した中身は、更新日時のほかは原本と同じ (仕様 6.2 の U-1。条件 4)
 * - `renameItemInScreen(...)`: 項目の ID を変えたときに、同じ画面の中の参照を 1 つの編集で付け替える (仕様 2.6・4.5)
 *
 * 1 つの編集 (仕様 6.1 の PR 2) は、画面の読み込みと保存をこの関数に寄せる。今の 2 つの画面と backend は、まだこれを使わない
 * (この弾では画面とサーバのコードを変えないため)。重ね方を変えるときは、frontend の `screenItemsStore.ts`・backend の
 * `projectStorage.ts` の `writeScreenItems` と、ここを一緒に変え、`screenEditorDocument.test.ts` で確かめる。
 * 仕様: docs/spec/screen-unified-editor.md 2.6・4.3・4.5
 */
import { renameLayoutItemRefs, type LayoutComponentDef } from "./layoutComponents.js";
import { renameEventItemRefs, renameNavItemRefs } from "./screenNav.js";
import { renameStreamTargets } from "./screenStream.js";
import { walkLayout, type LayoutNode } from "./screenLayout.js";
import { anchorPathItem, anchorPathLayoutNode } from "./markers.js";

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** 編集する文書 (frontend の ScreenItemsDocument と同じ形) */
export interface ScreenEditorDocument {
  screenId: string;
  updatedAt: string;
  items: unknown[];
  layout?: unknown;
  /** null は「消す」の印。欄が無ければ原本の値を残す */
  refreshIntervalSeconds?: number | null;
  /** null は「消す」の印。欄が無ければ原本の値を残す */
  stream?: unknown;
}

/** 画面の原本から、編集する文書を作る (原本は変えない。items の配列は写す) */
export function screenEditorDocumentFromScreen(screen: Record<string, unknown>): ScreenEditorDocument {
  return {
    screenId: String(screen.id ?? ""),
    updatedAt: String(screen.updatedAt ?? ""),
    items: Array.isArray(screen.items) ? [...screen.items] : [],
    ...(screen.layout ? { layout: screen.layout } : {}),
    ...(screen.refreshIntervalSeconds !== undefined ? { refreshIntervalSeconds: screen.refreshIntervalSeconds as number | null } : {}),
    ...(screen.stream !== undefined ? { stream: screen.stream } : {}),
  };
}

/**
 * 保存の中身: 原本 `current` に文書 `doc` を重ねる (原本は変えない)。`now` は保存の時刻 (更新日時)。
 * 文書の items が配列でなければ空にする (今の backend と同じ)。
 */
export function applyScreenEditorSave(current: Record<string, unknown>, doc: Partial<ScreenEditorDocument>, now: string): Record<string, unknown> {
  const layout = doc.layout;
  const next: Record<string, unknown> = {
    ...current,
    items: Array.isArray(doc.items) ? doc.items : [],
    ...(layout && typeof layout === "object" ? { layout } : {}),
    updatedAt: now,
  };
  if ("refreshIntervalSeconds" in doc) {
    const v = doc.refreshIntervalSeconds;
    if (v === null || v === undefined) delete next.refreshIntervalSeconds;
    else if (typeof v === "number" && Number.isInteger(v) && v >= 1) next.refreshIntervalSeconds = v;
  }
  if ("stream" in doc) {
    const v = doc.stream;
    if (v === null || v === undefined) delete next.stream;
    else if (isRecord(v)) next.stream = v;
  }
  return next;
}

// ── 同じ画面の中の項目の ID の付け替え (仕様 2.6・4.5) ─────────────────

export interface RenameItemInScreenResult<T> {
  screen: T;
  /** 付け替えた参照の数 (項目そのものの ID は数えない。部品の ID・マーカーの位置は数える) */
  refs: number;
  /** 部品の ID も一緒に変えたとき、その部品の ID (変えたあとの ID) */
  renamedNodeId?: string;
}

/**
 * 画面項目 `oldId` を `newId` にした画面を新しく返す (渡した画面は変えない)。同じ 1 つの編集で、同じ画面の中の参照を付け替える:
 * - 部品の `itemRef`・独自部品の差し込み口 (画面項目) の値 (`renameLayoutItemRefs`)
 * - 画面の流しの置き換え先など (`renameStreamTargets`)・リンクの引数と一覧の行のリンクの `@item.<旧>` (`renameNavItemRefs`)
 * - 同じ画面のイベントの渡す値・効果の `@this.item.<旧>` / `@screen.<この画面>.item.<旧>` と効果の対象 (`renameEventItemRefs`)
 * - **部品の ID が古い項目の ID と同じ部品** (多くても 1 つ。その部品が今もこの項目を表すときだけ) の部品の ID。新しい ID の部品が
 *   すでにあれば変えない。番号を付けた 2 つ目からの部品 (`saveButton2` など) は変えない (screen-layout.md 2.2 の作り方を保つ)
 * - マーカーの位置 (`authoring.markers[].anchor.fieldPath` の `$.items[<旧>]`、変えた部品の `$.layout.nodes[<旧>]`)
 *
 * ほかの設計 (処理フロー) からの参照は変えない (サーバの改名 `renameScreenItem` が書き換える。参照があるときは保存してから変える。仕様 4.5)。
 * 今の項目定義の `renameItemInDocument` (#1775) は、部品の ID とマーカーの位置を変えない。1 つの編集 (PR 2) は、こちらを使う。
 */
export function renameItemInScreen<T extends { items?: unknown; layout?: unknown; stream?: unknown; authoring?: unknown }>(
  screen: T,
  oldId: string,
  newId: string,
  defs: readonly LayoutComponentDef[],
  screenIds: readonly string[] = [],
): RenameItemInScreenResult<T> {
  if (!oldId || !newId || oldId === newId) return { screen, refs: 0 };
  let refs = 0;
  let next: T = {
    ...screen,
    ...(Array.isArray(screen.items) ? { items: (screen.items as unknown[]).map((it) => (isRecord(it) && it.id === oldId ? { ...it, id: newId } : it)) } : {}),
  };
  let renamedNodeId: string | undefined;
  if (isRecord(next.layout) && Array.isArray(next.layout.nodes)) {
    const layout = next.layout as { nodes: LayoutNode[] };
    const r = renameLayoutItemRefs(layout.nodes, { [oldId]: newId }, defs);
    let nodes = r.nodes;
    refs += r.count;
    // 部品の ID を一緒に変えるのは、ID が古い項目の ID と同じで、今もこの項目を表す部品だけ。新しい ID がすでに使われていれば変えない
    const ids = new Set<string>();
    let owner: LayoutNode | undefined;
    walkLayout(nodes, (n) => { ids.add(n.id); if (n.id === oldId && n.itemRef === newId) owner = n; });
    if (owner && !ids.has(newId)) {
      const walk = (ns: LayoutNode[]): LayoutNode[] => ns.map((n) => {
        const out = n.id === oldId ? { ...n, id: newId } : n;
        return out.children ? { ...out, children: walk(out.children) } : out;
      });
      nodes = walk(nodes);
      renamedNodeId = newId;
      refs++;
    }
    if (nodes !== layout.nodes) next = { ...next, layout: { ...layout, nodes } };
  }
  if (isRecord(next.stream)) {
    const st = renameStreamTargets(next.stream, { [oldId]: newId });
    if (st.count > 0) { next = { ...next, stream: st.stream }; refs += st.count; }
  }
  const nav = renameNavItemRefs(next, oldId, newId);
  if (nav.count > 0) { next = nav.screen; refs += nav.count; }
  const ev = renameEventItemRefs(next, screenIds, oldId, newId);
  if (ev.count > 0) { next = ev.screen; refs += ev.count; }
  const mk = renameMarkerAnchors(next.authoring, { [anchorPathItem(oldId)]: anchorPathItem(newId), ...(renamedNodeId ? { [anchorPathLayoutNode(oldId)]: anchorPathLayoutNode(newId) } : {}) });
  if (mk.count > 0) { next = { ...next, authoring: mk.authoring }; refs += mk.count; }
  return { screen: next, refs, ...(renamedNodeId ? { renamedNodeId } : {}) };
}

/** マーカーの位置 (`anchor.fieldPath`) の頭を付け替える (`$.items[a]` → `$.items[b]`、`$.items[a].label` も)。他は変えない */
function renameMarkerAnchors(authoring: unknown, mapping: Readonly<Record<string, string>>): { authoring: unknown; count: number } {
  if (!isRecord(authoring) || !Array.isArray(authoring.markers)) return { authoring, count: 0 };
  let count = 0;
  const markers = authoring.markers.map((m) => {
    if (!isRecord(m) || !isRecord(m.anchor) || typeof m.anchor.fieldPath !== "string") return m;
    const fp = m.anchor.fieldPath;
    for (const [from, to] of Object.entries(mapping)) {
      if (fp === from || fp.startsWith(`${from}.`) || fp.startsWith(`${from}[`)) {
        count++;
        return { ...m, anchor: { ...m.anchor, fieldPath: to + fp.slice(from.length) } };
      }
    }
    return m;
  });
  return count ? { authoring: { ...authoring, markers }, count } : { authoring, count };
}
