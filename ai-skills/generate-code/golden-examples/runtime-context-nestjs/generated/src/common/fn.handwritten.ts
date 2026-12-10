// 手で書く: 関数の目録 (@fn.*) のうち、Harmony の標準に無い関数 (#1648)。
// npm run export:runtime-context は、このファイルが無いときだけ雛形を書く (あれば触らない)。
// 目録に関数を足したら、ここにも足す (生成した fn.ts の読み込みが、無い関数を型検査で知らせる)。

/** roleAtLeast(identity: object, min: string): boolean: 役が min 以上か (業務の役の順。手書き) */
export function roleAtLeast(identity: unknown, min: string): boolean {
  void identity;
  void min;
  throw new Error('TODO(手書き): @fn.roleAtLeast');
}
