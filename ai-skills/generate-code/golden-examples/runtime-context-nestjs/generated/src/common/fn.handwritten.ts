// 手で書く: 関数の目録 (@fn.*) のうち、Harmony の標準に無い関数 (#1648)。
// npm run export:runtime-context は、このファイルが無いときだけ雛形を書く (あれば触らない)。
// 目録に関数を足したら、ここにも足す (生成した fn.ts の読み込みが、無い関数を型検査で知らせる)。
// 返りの型を変えない (同期の関数を async にしない。非同期にするときは、目録の返りの型を Promise<…> に直して作り直す)。

// 非同期の関数: Service は await を付けて呼ぶ (付けないと Promise のまま、条件では常に真になる)
/** hashPassword(text: string): Promise<string>: パスワードのハッシュ (非同期。手書き) */
export function hashPassword(text: string): Promise<string> {
  void text;
  throw new Error('TODO(手書き): @fn.hashPassword');
}

/** roleAtLeast(identity: object, min: string): boolean: 役が min 以上か (業務の役の順。手書き) */
export function roleAtLeast(identity: Record<string, any>, min: string): boolean {
  void identity;
  void min;
  throw new Error('TODO(手書き): @fn.roleAtLeast');
}
