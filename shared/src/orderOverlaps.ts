/**
 * orderOverlaps.ts — 1 件 1 ファイルの形の「並びの番号 (order)」の重なりを見つけ、重なりだけを直す決まり (#1848)。
 *
 * 別々の枝で、同じ範囲 (規約の同じ区分・設計の一覧の同じ種類・独自部品・画面の遷移などの同じ集まり) に 1 件ずつ足すと、
 * どちらも同じ order を取ることがある (間に入れるときの値は前後の order の間に決め、末尾に足すときは最大の次の値にするため)。
 * 枝を合わせると、同じ order の件ができる。読むとき (同じ order は id の文字コードの順) は困らないので、気づきにくい。
 *
 * - 見つける: findOrderOverlaps。点検 (設計の要確認・画面の点検) が、重なっている件 (どのキーとどのキーか) を警告で知らせる
 * - 直す: planOrderOverlapFix。いまの読み方での前後を変えずに、重なった件の order だけを、前後の order の間に振り直す
 *   (同じ order の組の中で、読むときに先に来る 1 件はそのまま)。間に整数の空きが無いときは、その範囲を 0 から 10 おきに振り直す
 * - ふつうの保存は、重なりを直さない (assignLayoutComponentOrders が同じ order を残す)。直すのは designer__fix_order_overlaps だけ
 *
 * 読むだけ・決めるだけの純関数。ファイルの読み書きは backend (orderOverlapsRepair.ts)。仕様: docs/spec/design-file-format.md
 */
import { assignLayoutComponentOrders } from "./layoutComponentStorage.js";

const compareCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** 範囲の中の 1 件 (order が無い・数でないものは undefined) */
export interface OrderedItem { id: string; order: number | undefined; file: string }

/** 重なり 1 組 (ids は読むときの順 = id の文字コードの順) */
export interface OrderOverlap { order: number; ids: string[]; files: string[] }

/** 読むときの並び (order の小さい順。同じ order は id の文字コードの順。order の無いものは最後) */
export function readingOrder<T extends OrderedItem>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    if (a.order === undefined && b.order !== undefined) return 1;
    if (b.order === undefined && a.order !== undefined) return -1;
    if (a.order !== undefined && b.order !== undefined && a.order !== b.order) return a.order - b.order;
    return compareCodeUnits(a.id, b.id);
  });
}

/** 範囲の中で、同じ order を持つ件の組 (order の小さい順) */
export function findOrderOverlaps(items: readonly OrderedItem[]): OrderOverlap[] {
  const by = new Map<number, OrderedItem[]>();
  for (const it of items) {
    if (it.order === undefined || !Number.isFinite(it.order)) continue;
    const list = by.get(it.order) ?? [];
    list.push(it);
    by.set(it.order, list);
  }
  return [...by.entries()].filter(([, l]) => l.length > 1).sort((a, b) => a[0] - b[0])
    .map(([order, l]) => { const s = readingOrder(l); return { order, ids: s.map((x) => x.id), files: s.map((x) => x.file) }; });
}

/** 重なりの直し 1 件 (from → to) */
export interface OrderFix { id: string; file: string; from: number; to: number }

/**
 * 重なりだけを直す order を決める。重なりが無ければ空。読むときの並びは変えない。
 * order の無い件 (file-order の警告) は、この直しの対象にしない (並びは「最後」のまま)
 */
export function planOrderOverlapFix(items: readonly OrderedItem[]): OrderFix[] {
  if (!findOrderOverlaps(items).length) return [];
  const seq = readingOrder(items.filter((x) => x.order !== undefined && Number.isFinite(x.order) && Number.isInteger(x.order)));
  const current = Object.fromEntries(seq.map((x) => [x.id, x.order]));
  const next = assignLayoutComponentOrders(seq.map((x) => x.id), current, { strict: true });
  return seq.filter((x) => next[x.id] !== x.order).map((x) => ({ id: x.id, file: x.file, from: x.order!, to: next[x.id] }));
}

/** 重なりの警告の文 (範囲の呼び名と、重なった件) */
export function orderOverlapMessage(scope: string, o: OrderOverlap): string {
  return `${scope}で、並び (order の数 ${o.order}) が ${o.ids.map((i) => `「${i}」`).join("と")}で重なっています (枝を合わせたときなどに起きます)。読むときは id の文字コードの順に並べます。重なりだけを直すには、designer__fix_order_overlaps を流してください (既定は予行。apply: true で書きます。ほかのファイルは変えません)`;
}
