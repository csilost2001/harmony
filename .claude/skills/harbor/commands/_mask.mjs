// 秘密らしい文字の伏せ字。当たった所だけを [伏せた] にする (行ごとには伏せない・docs/design.md 5.5)。
// 規則は server/src/common/secret-check.ts と server/src/common/fn/mask.ts・fn/mask-wrap.ts の写し (CLI は server を読み込めない)。
// server の規則を直したら、ここも直す (cli/test/mask.test.mjs が、server と結果がそろうことを確かめる)
import { maskWrappedLines } from "./_mask-wrap.mjs";
import { maskNamed } from "./_mask-named.mjs";

const MASK = "[伏せた]";
// 型を当てる間の [伏せた] の代わり。全角で始めて、ASCII の値の型が途中で切らないようにする (切ると「伏せた]」が残る。HB-823)
const DONE = "〈伏〉";
// 短い値と harbor の鍵を先に伏せるあいだの仮の印 (全角のかっこで始まるので、ASCII の値の型は食べない)
const HELD = "〈伏せ済み〉";

// 値が変数・穴・参照・伏せ字・コードのときは通す
const NOT_A_PLACEHOLDER = "(?![$<{@\\[*]|[A-Za-z_][A-Za-z0-9_.]*\\(|process\\.env\\.)";
// 値が数だけ (token: 1234567) はトークンの数の話なので通す
const NOT_A_NUMBER = "(?![\"']?\\d+(?:[,._]\\d+)*(?:$|[\\s\"'`)\\]}、。]|[.,;](?:$|\\s)))";

const PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/,
  /\b(?:sk-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{35})/,
  /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bat[ad]_[A-Za-z0-9_-]{16,}/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{5,}/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/i,
  /:\/\/[^/\s:@]*:[^/\s@$<{]+@/,
  new RegExp(`(?:password|passwd|secret|api[_-]?key|access[_-]?key)["']?\\s*[=:＝：]\\s*["']?${NOT_A_PLACEHOLDER}[!-~]{8,}`, "i"),
  new RegExp(`tokens?["']?\\s*[=:＝：]\\s*["']?${NOT_A_PLACEHOLDER}${NOT_A_NUMBER}[!-~]{8,}`, "i"),
  new RegExp(`--(?:password|secret|api-key)[=＝ \\u3000]+["']?${NOT_A_PLACEHOLDER}(?=[^\\s"']*[0-9])[^\\s"']{8,}`, "i"),
  new RegExp(`--tokens?[=＝ \\u3000]+["']?${NOT_A_PLACEHOLDER}${NOT_A_NUMBER}(?=[^\\s"']*[0-9])[^\\s"']{8,}`, "i"),
];

// git の commit の番号・sha256 は通す
const GIT_OR_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const longRandom = (line) =>
  (line.match(/[A-Za-z0-9]{40,}/g) ?? []).some((s) => !GIT_OR_SHA.test(s)) ||
  (line.match(/[A-Za-z0-9_-]{40,}/g) ?? []).some((s) => /[a-z]/.test(s) && /[A-Z]/.test(s) && /[0-9]/.test(s));
const looksSecret = (line) => PATTERNS.some((re) => re.test(line)) || longRandom(line);

// harbor・tsunagi の鍵の形 (短いものも)。前が英数字のもの (data_dir など) は数えない
const APP_KEY = /(?<![A-Za-z0-9])(?:ata|atd|hrk|hck)_[A-Za-z0-9_-]{6,}/gi;
// 「名前 = 値」の値だけ。引用符で囲んだ値は閉じまで
const VALUE = `(?![$<{@\\[*=>]|["'][$<{@\\[*]|["']?-----|[A-Za-z_][A-Za-z0-9_.]*\\(|process\\.env\\.)`;
// 先に当てた鍵の仮の印 (HELD) は途中で切らずに読む。印は全角のかっこで始め、ASCII の値の型が印の一部だけを食べないようにする (切ると、server の返りに鍵の末尾が残る。HB-823)
const BODY = `(?:"[^"]*"|'[^']*'|(?:(?:Bearer|Basic)\\s+)?["']?(?:〈伏せ済み〉|[!#-&(-_a-~])+)`;
const NAMED = [
  `((?:password|passwd|secret|api[_-]?key|access[_-]?key|(?<![a-z])key)["']?\\s*=\\s*)${VALUE}(${BODY})`,
  `((?:password|passwd|secret|api[_-]?key|access[_-]?key)["']?\\s*:\\s*)${VALUE}(?=["']?[!-~]{3})(${BODY})`,
  `(tokens?["']?\\s*(?:=|:(?=\\s*["']?[!-~]{3}))\\s*)${VALUE}(?!["']?\\d+(?:[,._]\\d+)*(?:$|[\\s"'\`)\\]}、。]|[.,;](?:$|\\s)))(${BODY})`,
  `(--(?:password|token|secret|api-key)\\s+)${VALUE}(?=["']?[^\\s"']*\\d)(${BODY})`,
].map((source) => new RegExp(source, "gi"));

const hold = (_, name, value) => {
  // 空の引用符は値でない (印を足すと、server の返りの文字の対応がずれる)
  if (value === '""' || value === "''") return `${name}${value}`;
  const q = /^["']/.test(value) && value.length > 1 && value.endsWith(value[0]) ? value[0] : "";
  return `${name}${q}${HELD}${q}`;
};

// 形の分かる並びと長い乱数らしい並びを置き換える。置き換えたあとに、まだ当たる行が残れば、その行を伏せる (取りこぼさない)
function maskSecrets(text) {
  // 秘密鍵は BEGIN の行から END の行 (無ければ文の終わり) までを伏せる
  let inKey = false;
  return text.split(/(\r\n|\r|\n)/).map((part, i) => {
    if (i % 2 === 1) return part;
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(part)) inKey = !/-----END [A-Z ]*PRIVATE KEY-----/.test(part);
    else if (inKey) {
      if (/-----END [A-Z ]*PRIVATE KEY-----/.test(part)) inKey = false;
      return MASK;
    }
    // 全角の区切り・Authorization・Cookie・pass などの値 (HB-823)
    let line = maskNamed(part).split(MASK).join(DONE);
    for (const re of PATTERNS) line = line.replace(new RegExp(re.source, `${re.flags}g`), DONE);
    if (!PATTERNS.some((re) => re.test(line))) line = line.replace(/[A-Za-z0-9_-]{40,}/g, (s) => (longRandom(s) ? DONE : s));
    return looksSecret(line.split(DONE).join(" ")) ? MASK : line.replace(/(?:〈伏〉)+/g, MASK);
  }).join("");
}

// 端末の制御の並び (色の切れ目で秘密が分かれても当たるように、見分ける前に落とす)
const ESCAPES = /\x1b[\]P^_X][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b\[[0-?]*[ -\/]*[@-~]|\x1b[ -\/]*[0-~]|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;

// 伏せる所が無ければ、渡した文をそのまま返す (--scope・--command は、変わったかで秘密を見分ける)
export function mask(s) {
  const text = String(s ?? "");
  const plain = text.replace(ESCAPES, "");
  const lines = plain.split("\n");
  const masked = maskText(plain).split("\n");
  // 幅いっぱいで折り返された行は、次の行とつないでも判定する (HB-762)
  maskWrappedLines(lines, maskText, MASK).forEach((w, i) => {
    if (masked[i] === lines[i] && w !== lines[i]) masked[i] = maskText(w);
  });
  const out = masked.join("\n");
  return out === plain ? text : out;
}

// 当たった所だけを [伏せた] にする。行の数は変えない
function maskText(text) {
  const held = text.split("\n").map((l) => NAMED.reduce((t, re) => t.replace(re, hold), l.replace(APP_KEY, HELD))).join("\n");
  // 仮の印と、となり合う [伏せた] は 1 つにまとめる (server と同じ)
  return maskSecrets(held).replace(/(?:\[伏せた\]|〈伏せ済み〉)+/g, (run) => (run.includes(HELD) ? MASK : run));
}

// 当たった行の規則の名前 (値は返さない・カード HB-1031)。PATTERNS と同じ並び。名前は server/src/agent/branch-push-reasons.ts の RULES にも書く
const RULE_NAMES = ["秘密鍵", "GitHub のトークン", "API の鍵", "Slack のトークン", "AWS の鍵", "tsunagi の鍵", "JWT", "Bearer のトークン", "URL の中のパスワード",
  "パスワード・トークンの値", "パスワード・トークンの値", "パスワード・トークンの値", "パスワード・トークンの値"];
export function ruleOf(line) {
  const at = PATTERNS.findIndex((re) => re.test(line));
  if (at >= 0) return RULE_NAMES[at];
  if (line.search(APP_KEY) >= 0) return "harbor の鍵";
  if (longRandom(line)) return "長い乱数らしい並び";
  if (NAMED.some((re) => line.search(re) >= 0) || maskNamed(line) !== line) return "鍵らしい名前の値";
  return "行をまたぐ値";
}
