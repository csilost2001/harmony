// この CLI の版。どのファイルからも読めるように、これだけを分ける

// この CLI の版 (カード 383)。server の新しい口を CLI が使うようにしたら 1 つ上げ、
// 伏せ字の規則 (_mask*.mjs) を直したときも上げる (ほかのプロジェクトの写しに届けるため)。急がなければ、次の版上げにまとめてよい。
// server/src/common/version-header.ts の MIN_CLI_VERSION も同じ値にする (試験 cli/test/version-skew.test.mjs が確かめる)
export const CLI_VERSION = 31;
