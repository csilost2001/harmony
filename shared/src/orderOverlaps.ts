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

/** 重なりの直し 1 件 (from → to)。shifted は、重なっていないが、空きが無いので後ろへずらした件 */
export interface OrderFix { id: string; file: string; from: number; to: number; shifted?: boolean }

/** lo < x < hi の整数 (hi が Infinity なら上は限らない) を、m 個、なるべく等しい間で選ぶ (足りなければ null) */
function spread(lo: number, hi: number, m: number): number[] | null {
  if (m === 0) return [];
  const a = Math.floor(lo) + 1;
  // 後ろに件が無いときは、10 おきに (間に差し込む空きを残す)
  if (hi === Number.POSITIVE_INFINITY) return Array.from({ length: m }, (_, k) => Math.floor(lo / 10) * 10 + 10 * (k + 1));
  const b = Math.ceil(hi) - 1;
  const c = b - a + 1;
  if (c < m) return null;
  return Array.from({ length: m }, (_, k) => a + Math.floor(((k + 1) * (c + 1)) / (m + 1)) - 1);
}

/**
 * 重なりだけを直す order を決める。重なりが無ければ空。読むときの並びは変えない。
 * - 重なった組ごとに、前後の order の間の空き (前の件より大きく、後ろの件より小さい整数) に、重なった件だけを振る。
 *   後ろの空きを先に使い、足りなければ前の空きも使う (組の中で、先に読む件ほど前)。組の 1 件はいまの order のまま
 * - 前後に空きが足りないときだけ、後ろの件を、空くまで 1 ずつ後ろへずらす (shifted: true。書くファイルが増える)
 * - order の無い件 (file-order の警告) は、この直しの対象にしない (並びは「最後」のまま)。整数でない order も、同じ決まりで直す
 */
export function planOrderOverlapFix(items: readonly OrderedItem[]): OrderFix[] {
  if (!findOrderOverlaps(items).length) return [];
  const seq = readingOrder(items.filter((x) => x.order !== undefined && Number.isFinite(x.order)));
  const next = seq.map((x) => x.order!);
  // はじめから重なっていた件 (ずらしただけの件と分けて返す)
  const count = new Map<number, number>();
  for (const x of seq) count.set(x.order!, (count.get(x.order!) ?? 0) + 1);
  const overlapped = new Set(seq.flatMap((x, k) => ((count.get(x.order!) ?? 0) > 1 ? [k] : [])));
  let i = 0;
  while (i < seq.length) {
    let j = i;
    while (j + 1 < seq.length && seq[j + 1].order === seq[i].order) j++;
    if (j > i) {
      const v = seq[i].order!;
      const lo = i > 0 ? next[i - 1] : Number.NEGATIVE_INFINITY;
      const hi = j + 1 < seq.length ? seq[j + 1].order! : Number.POSITIVE_INFINITY;
      const m = j - i; // 振り直す件の数
      const belowFree = lo === Number.NEGATIVE_INFINITY ? m : Math.max(0, Math.ceil(v) - Math.floor(lo) - 1);
      const aboveFree = hi === Number.POSITIVE_INFINITY ? m : Math.max(0, Math.ceil(hi) - Math.floor(v) - 1);
      const after = Math.min(m, aboveFree);
      const before = m - after;
      if (before <= belowFree) {
        // 組の before 番目を残し、その前を (lo, v)、その後ろを (v, hi) に振る
        const below = lo === Number.NEGATIVE_INFINITY ? Array.from({ length: before }, (_, k) => Math.ceil(v) - 10 * (before - k)) : spread(lo, v, before)!;
        const above = spread(v, hi, after)!;
        for (let k = 0; k < before; k++) next[i + k] = below[k];
        next[i + before] = v;
        for (let k = 0; k < after; k++) next[i + before + 1 + k] = above[k];
      } else {
        // 空きが足りない: 組の先頭を残し、そのあとを 1 ずつ後ろへ。重なっていない後ろの件も、前の件より大きくなるまでずらす
        let k = i + 1;
        for (; k < seq.length; k++) {
          if (k > j && seq[k].order! > next[k - 1]) break;
          next[k] = Math.floor(next[k - 1]) + 1;
        }
        j = k - 1;
      }
    }
    i = j + 1;
  }
  return seq.flatMap((x, k) => (next[k] !== x.order ? [{ id: x.id, file: x.file, from: x.order!, to: next[k], ...(overlapped.has(k) ? {} : { shifted: true }) }] : []));
}

/** 重なりの警告の文 (範囲の呼び名と、重なった件) */
export function orderOverlapMessage(scope: string, o: OrderOverlap): string {
  return `${scope}で、並び (order の数 ${o.order}) が ${o.ids.map((i) => `「${i}」`).join("と")}で重なっています (枝を合わせたときなどに起きます)。読むときは id の文字コードの順に並べます。重なりだけを直すには、designer__fix_order_overlaps を流してください (既定は予行。apply: true で書きます。ふつうは重なった件のファイルだけを書きます)`;
}
