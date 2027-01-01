/**
 * 作ったコードの中の、直書きの色を数える (#1859)。見た目の決めごと (汎用定義 design-tokens) の変数で受けていない色を探す。
 * 数えるもの:
 *   - Tailwind の色の段の class (bg-blue-600・text-slate-500・hover:bg-red-50・bg-white・text-black・bg-[#123456] など)
 *   - 16 進の色 (#fff・#1f2633)・rgb() / rgba() / hsl() / hsla() に数を直に書いたもの
 *   - CSS の色の欄に色の名前 (color: white など)
 * 数えないもの: 注記 (// と /* *\/ と <!-- -->)・変数 (var(--color-…))・変数の予備の値 (var(--kanban-line, #e5e7eb) の #e5e7eb。
 *   値は変数で受けていて、変数を決めごとにつなげば予備は使われない)・currentColor / transparent / inherit・4 桁の数字だけの #1234 (課題の番号)。
 *   3 桁・6 桁の数字だけの #123 / #000000 は、色としてよく使うので数える (課題の番号と見分けられないため)
 */
const PALETTE = "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";
const UTIL = "bg|text|border(?:-[trblxyse])?|ring(?:-offset)?|divide|outline|fill|stroke|from|via|to|placeholder|caret|accent|decoration|shadow";
const TAILWIND = new RegExp(`(?<![\\w-])(?:[a-z0-9-]+:)*(?:${UTIL})-(?:(?:${PALETTE})-\\d{2,3}(?:\\/\\d{1,3})?|white|black|\\[(?:#|rgb|hsl)[^\\]]*\\])(?![\\w-])`, "g");
// 4 桁の数字だけ (#1859 のような課題の番号) は色として数えない。#rgba の 4 桁は、英字を含むときだけ
const HEX = /(?<![\w&])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3}|(?=[0-9]*[a-fA-F])[0-9a-fA-F]{4})(?![\w-])/g;
const FUNC = /\b(?:rgba?|hsla?)\(\s*[\d.]/g;
const NAMED = /\b(?:color|background(?:-color)?|border(?:-[a-z]+)?-color|fill|stroke|outline-color)\s*:\s*['"]?(?:white|black|red|blue|green|gray|grey|yellow|orange|purple|pink|navy|silver)\b/gi;

/** 注記を、同じ長さの空白にする (行の番号がずれないように) */
function stripComments(text) {
  const blank = (m) => m.replace(/[^\n]/g, " ");
  return text
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, (m, pre) => pre + blank(m.slice(pre.length)));
}

/** 変数の予備の値 (var(--名前, 予備) の予備) を、同じ長さの空白にする。予備の中の rgb(…) のような 1 段の括弧まで */
function stripVarFallbacks(text) {
  return text.replace(/(var\(\s*--[\w-]+\s*,)((?:[^()]|\([^()]*\))*)(\))/g, (m, head, fb, tail) => head + fb.replace(/[^\n]/g, " ") + tail);
}

/** 1 つのファイルの文から、直書きの色を探す。返りは { line, text, kind } の並び */
export function findHardcodedColors(text) {
  const src = stripVarFallbacks(stripComments(text));
  const lines = src.split("\n");
  const out = [];
  lines.forEach((ln, i) => {
    for (const [kind, re] of [["tailwind", TAILWIND], ["hex", HEX], ["function", FUNC], ["named", NAMED]]) {
      re.lastIndex = 0;
      for (const m of ln.matchAll(re)) out.push({ line: i + 1, text: m[0], kind });
    }
  });
  return out;
}

export const HARDCODED_COLOR_EXTENSIONS = [".tsx", ".ts", ".jsx", ".js", ".mjs", ".css", ".scss", ".html", ".vue"];
/** 書き出した変数のファイル (見た目の決めごとから作ったもの) は数えない */
export const TOKEN_FILE_NAMES = ["design-tokens.css", "design-tokens.theme.ts"];
