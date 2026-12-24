// この CLI の版。どのファイルからも読めるように、これだけを分ける

// この CLI の版 (カード 383)。server の新しい口を CLI が使うようにしたら 1 つ上げ、
// 伏せ字の規則 (_mask*.mjs) を直したときも上げる (ほかのプロジェクトの写しに届けるため)。急がなければ、次の版上げにまとめてよい。
// 上げたら server/src/common/version-header.ts の LATEST_CLI_VERSION (いちばん新しい版) を同じ値にし、CLI_CHANGES に 1 行足す (試験 cli/test/version-skew.test.mjs・server/test/cli-copy.unit.mjs が確かめる)。
// MIN_CLI_VERSION (要る版) は別に決める (カード HB-964):
// - 命令を足しただけなら、要る版は上げない (写しの入れ直しのカードも知らせも出ない。次に要る版が上がったときに、まとめて届く)
// - 古いままだと動かないもの・守りの直し (伏せ字・鍵) は、要る版も上げる
export const CLI_VERSION = 51;
