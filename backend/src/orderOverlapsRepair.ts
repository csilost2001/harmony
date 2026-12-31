/**
 * 並びの番号 (order) の重なりだけを直す (#1848。designer__fix_order_overlaps)。
 *
 * 1 件 1 ファイルで order を持つ全部の種類 (規約の区分・設計の一覧の種類・独自部品・画面の遷移などの集まり) を見て、
 * 同じ範囲の中で order が重なっている件だけを、いまの読み方での前後を変えずに振り直す (shared の planOrderOverlapFix)。
 * 書くのは重なった件のファイルの order の値だけ。ほかのファイルは読むだけで、1 バイトも変えない。既定は予行。
 * 前の形と新しい形の両方がある (移しかけの) 種類は、書かずに理由を返す (移す命令で片付けてから)。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { COLLECTION_SPLIT_DEFS, ENTITY_LIST_DEFS, ENTITY_LIST_LABELS, holderOf, isEntityListsSplit, planOrderOverlapFix, type OrderedItem } from "@harmony/shared";
import { readCollectionStore, withCollectionLock } from "./collectionStorage.js";
import { readConventionsStore, withConventionsLock } from "./conventionsStorage.js";
import { readLayoutComponentsStore } from "./projectStorageLayoutComponents.js";
import { entityFileEntries } from "./registrySummaries.js";
import { readProjectRaw } from "./projectStorage.js";
import { resolveDataRoot, writeJSON, writeJsonText } from "./storageCore.js";

type Rec = Record<string, unknown>;
const isRecord = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);

export interface OrderOverlapFixRow {
  /** 範囲の呼び名 (例「規約の区分「regex」」) */
  scope: string;
  /** 1 件の id (規約はキー) */
  id: string;
  /** データフォルダからの相対の道 */
  file: string;
  from: number;
  to: number;
  /** 重なっていないが、前後に空きが無いので後ろへずらした件 */
  shifted?: boolean;
}

export interface OrderOverlapFixReport {
  applied: boolean;
  fixes: OrderOverlapFixRow[];
  /** 書けなかった・見なかった理由 */
  skipped: string[];
}

interface Group {
  scope: string;
  items: OrderedItem[];
  /** 書くときの鍵 (同じ種類のほかの書き込みと並ばない) */
  lock: (run: () => Promise<void>) => Promise<void>;
  /** ファイルの中身の order を直した写しを返す */
  setOrder: (doc: unknown, order: number) => unknown;
}

const setTopOrder = (doc: unknown, order: number): unknown => (isRecord(doc) ? { ...doc, order } : doc);

async function collectGroups(root: string, skipped: string[]): Promise<Group[]> {
  const groups: Group[] = [];
  const none = async (run: () => Promise<void>) => { await run(); };
  // 規約 (区分ごと)
  const conv = await readConventionsStore(root).catch(() => null);
  if (conv && conv.mode === "both") skipped.push("規約: 前の形と新しい形の両方があるので、直していません (designer__migrate_storage で片付けてから)");
  else if (conv && conv.mode === "split") {
    for (const [category, files] of Object.entries(conv.fileOf)) {
      groups.push({
        scope: `規約の区分「${category}」`,
        items: Object.entries(files).map(([key, file]) => ({ id: key, file, order: conv.orderOf[category]?.[key] })),
        lock: (run) => withConventionsLock(root, run), setOrder: setTopOrder,
      });
    }
  }
  // 画面の遷移・図の配置・運用の記録・点検の設定・拡張 (集まりごと)
  for (const def of COLLECTION_SPLIT_DEFS) {
    const store = await readCollectionStore(def, root).catch(() => null);
    if (!store || store.mode === "single") continue;
    if (store.mode === "both") { skipped.push(`${def.label}: 前の形と新しい形の両方があるので、直していません (designer__migrate_storage で片付けてから)`); continue; }
    def.parts.forEach((part, i) => {
      const m = store.parts[i];
      groups.push({
        scope: part.label === def.label || def.parts.length === 1 ? def.label : `${def.label}の${part.label}`,
        items: m.ids.map((id) => ({ id, file: m.fileOf[id], order: m.orderOf[id] })),
        lock: (run) => withCollectionLock(def, root, run), setOrder: setTopOrder,
      });
    });
  }
  // 独自部品
  const lc = await readLayoutComponentsStore(root).catch(() => null);
  if (lc && lc.mode === "both") skipped.push("独自部品: 前の形と新しい形の両方があるので、直していません (designer__migrate_layout_components で片付けてから)");
  else if (lc && lc.mode === "split") {
    groups.push({
      scope: "独自部品",
      items: Object.entries(lc.sourceOf).map(([id, file]) => ({ id, file, order: Number.isFinite(lc.orderOf[id]) ? lc.orderOf[id] : undefined })),
      lock: none, setOrder: setTopOrder,
    });
  }
  // 設計の一覧 (種類ごと。一覧を持たない形のときだけ。前の形の一覧があるときは一覧の並びで読むので、直さない)
  const raw = await readProjectRaw(root).catch(() => null);
  const dataRoot = await resolveDataRoot(root).catch(() => null);
  if (dataRoot && isEntityListsSplit(raw)) {
    const hasLegacy = isRecord(raw) && isRecord(raw.entities) && ENTITY_LIST_DEFS.some((d) => Array.isArray((raw.entities as Rec)[d.listKey]) && ((raw.entities as Rec)[d.listKey] as unknown[]).length > 0);
    if (hasLegacy) skipped.push("設計の一覧: harmony.json にも一覧があるので、直していません (designer__migrate_storage で片付けてから)");
    else {
      const files = await entityFileEntries(root, dataRoot);
      for (const def of ENTITY_LIST_DEFS) {
        const fes = files[def.listKey] ?? [];
        groups.push({
          scope: `設計の一覧 (${ENTITY_LIST_LABELS[def.listKey]})`,
          items: fes.map((f) => ({ id: f.id, file: f.file, order: f.order })),
          lock: none,
          setOrder: (doc, order) => {
            if (!isRecord(doc)) return doc;
            const copy = JSON.parse(JSON.stringify(doc)) as Rec;
            const h = holderOf(def, copy);
            if (h) h.order = order;
            return copy;
          },
        });
      }
    }
  }
  return groups;
}

/**
 * ファイルの文字のうち、`"order": <from>` の値だけを <to> に置き換えた文字 (置き換えたあとの中身が want と同じになる場所が、ちょうど 1 つのときだけ)。
 * 決まらなければ null
 */
export function replaceOrderText(text: string, from: number, to: number, want: unknown): string | null {
  const re = new RegExp(`("order"\\s*:\\s*)${String(from).replace(/[.+-]/g, "\\$&")}(?=\\s*[,}\\]\\r\\n])`, "g");
  const want1 = JSON.stringify(want);
  const hits: string[] = [];
  for (const m of text.matchAll(re)) {
    const cand = text.slice(0, m.index) + m[1] + String(to) + text.slice(m.index! + m[0].length);
    try { if (JSON.stringify(JSON.parse(cand)) === want1) hits.push(cand); } catch { /* 置き換えた結果が JSON でない */ }
  }
  return hits.length === 1 ? hits[0] : null;
}

/** 重なりを見つけて、直す order を返す (apply: true で書く) */
export async function fixOrderOverlaps(root: string, opts: { apply?: boolean } = {}): Promise<OrderOverlapFixReport> {
  const skipped: string[] = [];
  const dataRoot = await resolveDataRoot(root);
  const groups = await collectGroups(root, skipped);
  const fixes: OrderOverlapFixRow[] = [];
  const plans: Array<{ g: Group; rows: OrderOverlapFixRow[] }> = [];
  for (const g of groups) {
    const rows = planOrderOverlapFix(g.items).map((f) => ({ scope: g.scope, id: f.id, file: f.file, from: f.from, to: f.to, ...(f.shifted ? { shifted: true } : {}) }));
    if (rows.length) { plans.push({ g, rows }); fixes.push(...rows); }
  }
  if (!opts.apply) return { applied: false, fixes, skipped };
  for (const { g, rows } of plans) {
    await g.lock(async () => {
      for (const r of rows) {
        const abs = path.join(dataRoot, r.file);
        let text: string;
        let doc: unknown;
        try { text = await fs.readFile(abs, "utf-8"); doc = JSON.parse(text); } catch (e) { skipped.push(`${r.file}: 読めないので直していません (${(e as Error).message})`); continue; }
        const want = g.setOrder(doc, r.to);
        const nextText = replaceOrderText(text, r.from, r.to, want);
        try {
          // order の値の文字だけを置き換える (欄の並び・書き方は今のまま。差分は order の 1 行だけ)。置き換えの場所が 1 つに決まらないときだけ、ふつうの書き方で書く
          if (nextText !== null) await writeJsonText(abs, nextText, { expectedPrev: text });
          else await writeJSON(abs, want);
        } catch (e) { skipped.push(`${r.file}: 書けませんでした (${(e as Error).message})`); }
      }
    });
  }
  return { applied: true, fixes, skipped };
}
