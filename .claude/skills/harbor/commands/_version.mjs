// この CLI の版。どのファイルからも読めるように、これだけを分ける

// この CLI の版 (カード 383)。写しの中身が変わるファイル (一覧は cli/copied.mjs。依存の版を決める package.json も) を変えたカードは、そのカードの中で必ず 1 つ上げる
// (番号が同じだと、ほかのプロジェクトの写しに届かない)。次の版上げにまとめない。上げ忘れは速い点検 (tools/check/cli-version.mjs) が落とす (HB-1142)。
// 上げたら server/src/common/version-header.ts の LATEST_CLI_VERSION (いちばん新しい版) を同じ値にし、CLI_CHANGES に 1 行足す (試験 cli/test/version-skew.test.mjs・server/test/cli-copy.unit.mjs が確かめる)。
// MIN_CLI_VERSION (要る版) は別に決める (カード HB-964):
// - 命令を足しただけなら、要る版は上げない (写しの入れ直しのカードも知らせも出ない。次に要る版が上がったときに、まとめて届く)
// - 古いままだと動かないもの・守りの直し (伏せ字・鍵) は、要る版も上げる
export const CLI_VERSION = 56;
