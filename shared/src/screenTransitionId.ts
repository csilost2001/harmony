/**
 * 新しい画面の遷移の id (#1827)。
 *
 * 遷移元と遷移先の画面の id から作る: `<遷移元>--<遷移先>`。同じ組の 2 つ目からは後ろに番号 (`--2`、`--3` …)。
 * 以前は空いている いちばん小さい番号 (`tr-01` …) だったので、2 つの枝で遷移を足すと同じ id になり、取り込んだあとに同じ id が 2 つ残った。
 * 画面の id は小文字の英数字を `-` 1 つでつないだ形 (EntityId) で `--` を含まず、英字で始まるので、`--` と番号の組み合わせは画面の id と重ならない。
 * 形は今までと同じ文字列 (LocalId)。今ある遷移の id は変えない (足すときだけ使う)。
 * 画面の id が LocalId の形にならないもの (手で書いた古いデータ) のときだけ、今までの番号 (`tr-NN`) にする。
 */
export function newScreenTransitionId(sourceScreenId: string, targetScreenId: string, usedIds: Iterable<string>): string {
  const used = new Set(usedIds);
  const base = `${sourceScreenId}--${targetScreenId}`;
  if (!LOCAL_ID.test(base)) {
    let k = 1;
    while (used.has(`tr-${String(k).padStart(2, "0")}`)) k++;
    return `tr-${String(k).padStart(2, "0")}`;
  }
  if (!used.has(base)) return base;
  let n = 2;
  while (used.has(`${base}--${n}`)) n++;
  return `${base}--${n}`;
}

/** schemas/v3/common.v3.schema.json の LocalId */
const LOCAL_ID = /^[A-Za-z0-9](?:[A-Za-z0-9_-]*[A-Za-z0-9])?$/;
