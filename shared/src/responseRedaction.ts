/**
 * 外部システムの応答の後処理: 秘密らしい行を伏せる・文字を置き換える宣言 (#1653)。
 *
 * 処理フローの `externalSystem` 工程の `responseRedaction` と、応答の流しの `relay.redaction` に書く。
 * 応答の中の文字列を行 (\n) ごとに見て、決まった型の組 (preset) か自分の型 (patterns) に合う行を伏せる。
 * scope が line (既定) なら、preset に合う行は丸ごと伏せる (値を残さない)。scope: "match" なら、自分の型の合った所と、preset の値 (名前は残す)・鍵の形の並びだけを置き換える (語だけを置き換えて値を残さない)。
 * preset のとき、JSON の欄の名前の最後の語が秘密を表す (password・access_token・apiKey・Cookie など) なら、その値 (文字・数。入れ子の中も) を伏せる。文字の値の中の PEM の秘密鍵は BEGIN から END までまとめて伏せる。
 *
 * ここの applyResponseRedaction が意味の正本。生成するアプリは同じ動きを写す (ai-skills/generate-code の Step 3-F)。
 * 仕様: docs/spec/process-flow-external-system.md「応答の伏せ字」
 */

export type ResponseRedactionPreset = "secretLike" | "secretAssign";

export interface ResponseRedaction {
  /**
   * 決まった型の組。secretLike = 秘密らしい語・鍵の形 (SECRET_LIKE_PATTERNS。語があれば行を丸ごと伏せる) /
   * secretAssign = 行ごとのまま、値の代入がある行と鍵の形の行だけを伏せる (isSecretAssignLine・SECRET_ASSIGN_SHAPE_PATTERNS。説明の文・条件文・使用量の行は残す)
   */
  preset?: ResponseRedactionPreset;
  /** 正規表現 (JavaScript の書き方。フラグは書かない) */
  patterns?: string[];
  /** 大文字と小文字を区別しない (省くと true) */
  ignoreCase?: boolean;
  /** 伏せ方。line = 合った行を丸ごと伏せる (既定) / match = 合った所だけを置き換える (preset では値と鍵の形の並びだけ) */
  scope?: "line" | "match";
  /** 置き換える文字 (省くと「[伏せた]」) */
  replacement?: string;
  /** 見る欄 (応答の本体からの道。a.b の形)。省くと応答の中の文字列をすべて見る */
  fields?: string[];
  /**
   * 端末の画面の文字として扱う: 色の指定 (SGR) だけを残してほかの制御の並び (リンクの URL・題など) を落とし、
   * 色の指定を除いた文字で見分け (色の切れ目で語が分かれても当たる)、伏せた行にも色の指定を残す (次の行へ続く色を変えない)
   */
  terminal?: boolean;
}

export const DEFAULT_REDACTION_REPLACEMENT = "[伏せた]";

/**
 * preset "secretLike" の型。方針 (PR #1676 の再レビュー・harbor の決め): harbor の伏せ字 (harbor/main の server/src/common/fn.ts の
 * maskSecretLines と secret-check.ts の findSecrets) が伏せる行は、1 行も伏せ漏らさない (harbor ⊆ preset。harbor 固有の語 ata_・atd_ は patterns に書く)。
 * そのため、harbor の型をそのまま含み (1・3〜6)、その上に足す (2 と 4 の一部)。誤検知を減らすのは、この条件を守れる範囲だけ。
 * shared/src/responseRedaction.test.ts が、harbor の規則の写しと照らして守る。
 * 1. harbor の語: token・secret・password・key= (大文字と小文字を区別しない。語の中の一部にも合う: monkey= Tokenizer max_tokens も伏せる)
 * 2. 足した語: passwd passphrase credential api key access key private key client secret・bearer の後の空白・pass: pass=・
 *    authorization: authorization= Authorization Basic/Bearer・Cookie: Set-Cookie: (大文字と小文字を区別しない)
 * 3. PEM の秘密鍵 / 4. よく知られた鍵の頭 (gh*_ github_pat_ sk- (12 文字以上) pk- rk- sk_live_ rk_test_ AIza xox*- xapp- npm_ AKIA ASIA JWT Basic の値)
 * 5. URL の中のパスワード / 6. harbor の値の書き方 (password: <8 文字以上> など) は 1・2 が含む
 * 2'. (HM-336) pass・authorization・Cookie・Set-Cookie のあとの区切りは : = と全角の ： ＝。名前を引用符で囲んでもよい ("Cookie": "…"・"pass"：…)。
 *    日本語の名前・「…」の中の値は、型ではなく extraSecretSpans (どちらの preset も) が伏せる
 * 7. 長い乱数らしい並び: 切れ目の無い英数字 40 文字以上 (小文字の 16 進 40 桁・64 桁 = git の commit の番号・sha256 は除く) /
 *    _ - を含む 40 文字以上で、大文字・小文字・数字がそろうもの (UUID・長い名前は通す)
 */
export const SECRET_LIKE_PATTERNS: ReadonlyArray<{ source: string; ignoreCase: boolean }> = [
  { source: "token|secret|password|key=", ignoreCase: true },
  { source: "passwd|passphrase|credential|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|bearer\\s|(?<![A-Za-z])pass[\"'`]?\\s*[:=：＝]|authorization[\"'`]?\\s*[:=：＝]|authorization\\s+(?:basic|bearer)\\b|(?<![A-Za-z-])(?:set-)?cookie[\"'`]?\\s*[:：=＝]", ignoreCase: true },
  { source: "-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----", ignoreCase: false },
  { source: "\\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})|\\bsk-[A-Za-z0-9_-]{12,}|\\b(?:pk|rk)-[A-Za-z0-9_-]{16,}|\\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}|\\bAIza[0-9A-Za-z_-]{35}|\\bxox[abeoprs]-[A-Za-z0-9-]{10,}|\\bxapp-\\d-[A-Za-z0-9-]{10,}|\\bnpm_[A-Za-z0-9]{36}\\b|\\b(?:AKIA|ASIA)[0-9A-Z]{16}\\b|\\beyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{5,}|\\bBasic\\s+(?:(?=[A-Za-z0-9+/]*[0-9+/])[A-Za-z0-9+/]{12,}={0,2}|[A-Za-z0-9+/]{12,}={1,2})", ignoreCase: false },
  { source: ":\\/\\/[^/\\s:@]*:[^/\\s@$<{]+@", ignoreCase: false },
  { source: "(?<![A-Za-z0-9])(?!(?:[0-9a-f]{40}|[0-9a-f]{64})(?![A-Za-z0-9]))[A-Za-z0-9]{40,}", ignoreCase: false },
  { source: "(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*[0-9])[A-Za-z0-9_-]{40,}", ignoreCase: false },
];

/**
 * preset "secretAssign" の鍵の形 (#1710 の 2 つ目の頼み)。secretLike の 3〜7 (PEM の秘密鍵の頭・よく知られた鍵の頭・URL の中のパスワード・長い乱数らしい並び 2 つ) と同じ + 値の付いた Bearer。
 * 語があるだけの行は伏せない。語の行は isSecretAssignLine が決める。PEM・PGP の秘密鍵は、secretLike と同じく BEGIN から END までを伏せる (applyResponseRedaction の pem)
 */
export const SECRET_ASSIGN_SHAPE_PATTERNS: ReadonlyArray<{ source: string; ignoreCase: boolean }> = [
  ...SECRET_LIKE_PATTERNS.slice(2),
  { source: "\\bbearer\\s+[A-Za-z0-9._~+/=-]{8,}", ignoreCase: true },
];

/**
 * preset "secretAssign" の秘密らしい語 (大文字と小文字を区別しない)。語のうしろに英数字・_ - が続いてよい (apiToken・TOKEN_BASE・passwords)。
 * 名前の前は何でもよい (ドット・ドル・ハイフン・引用符・円記号も。this.apiToken・$password・--token)。ただし key だけの名前 (前が英数字・_ でない) と pass (前が英字でない) は単独のときだけ
 */
const SECRET_ASSIGN_WORDS = "token|secret|password|passwd|passphrase|passcode|credential|authorization|cookie|api[_-]?key|access[_-]?key|private[_-]?key|(?:ssh|master|hmac|shared|account|signing|encryption|webhook|client|auth|session)[_-]?key|(?<![A-Za-z0-9_])key|(?<![A-Za-z])pass";
/** 名前と値の間 (空白・引用符・円記号・閉じ角かっこ・型の注記を挟める) と、区切り (= : ： ?= += ||= ??= => :=。== は比べる式なので除く)、空でない値 */
const ASSIGN_TAIL = /^[\s"'`\\\]]*(?::[ \t]*[A-Za-z_][\w.<>\[\]|?]*[ \t]*(?=\|\|=|\?\?=|\+=|\?=|:=|=(?!=)))?(?:\|\|=|\?\?=|\+=|\?=|:=|=>|=(?!=)|:|：|＝)[ \t]*["'`]?[ \t]*(?=[^\s"'`,;)\]}])(\S*)/;
/** トークンの数の名前: 値が数だけなら伏せない (max_tokens・input_tokens・token_count・maxToken) */
const TOKEN_COUNT_NAME = /tokens$|token[_-]?(?:count|limit|usage|used|total|num|number|budget|size|len|length)$|(?:count|num|number|total|max|min|limit)[_-]?token$/i;
const PLAIN_NUMBER = /^\d[\d,._]*$/;
/** コマンドの引数 (二つのハイフンで始まる名前のうしろに、= か空白と、空でない値。値は引用符で始まってよい) */
const CLI_ARG = /(?<![A-Za-z0-9_-])--([A-Za-z0-9][A-Za-z0-9_-]*)(?:=|[ \t]+)["'`]?(?=[^\s"'`,;)\]}])(\S*)/;
/** コマンドの引数名が秘密らしいか (ちょうど key だけは別に見る。sort-key のような名前は除く) */
const CLI_SECRET_NAME = new RegExp(`(?:${SECRET_ASSIGN_WORDS.replace('|(?<![A-Za-z0-9_])key', '')})`, 'i');

/**
 * preset "secretAssign" の行の判定 (SGR などを除いた文字の 1 行): 秘密らしい語を含む名前のすぐうしろに区切りと空でない値がある行か。
 * 値が数だけで、名前がトークンの数 (max_tokens・input_tokens など) なら、秘密ではないので false (api_token=12345 のような数の秘密は伏せる)
 */
export function isSecretAssignLine(text: string): boolean {
  const re = new RegExp(`(?:${SECRET_ASSIGN_WORDS})[A-Za-z0-9_-]*`, "gi");
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    if (m[0] === "") { re.lastIndex += 1; continue; }
    const end = m.index + m[0].length;
    const tail = ASSIGN_TAIL.exec(text.slice(end, end + 600));
    if (!tail) continue;
    // 名前の前の部分 (英数字・_ $ が続く限り。長い並びで遅くならないよう 64 文字まで)
    let start = m.index;
    while (start > 0 && m.index - start < 64 && /[A-Za-z0-9_$]/.test(text[start - 1])) start -= 1;
    const name = text.slice(start, end);
    const value = stripTail(tail[1], /[\s"'`,;)\]}]/);
    if (PLAIN_NUMBER.test(value) && TOKEN_COUNT_NAME.test(name)) continue;
    return true;
  }
  // コマンドの引数 (--password 値・--api-token 値): 二つのハイフンで始まる引数名が秘密らしい語を含み、空白か = のうしろに空でない値がある行 (次の引数 -- で始まる語は値ではない)
  const cli = new RegExp(CLI_ARG.source, "g");
  for (let m = cli.exec(text); m !== null; m = cli.exec(text)) {
    const name = m[1];
    const value = stripTail(m[2], /[\s"'`,;)\]}]/);
    if (value.startsWith("--") || !(CLI_SECRET_NAME.test(name) || name.toLowerCase() === "key")) continue;
    if (PLAIN_NUMBER.test(value) && TOKEN_COUNT_NAME.test(name)) continue;
    return true;
  }
  return false;
}

/** 行の中の位置の範囲 [始まり, 終わり) */
export type Span = [number, number];

/** 末尾の空白を除いた長さ (正規表現で毎回 1 行ぶん走査すると、長い行の中の値ごとに全体を舐めて 2 乗に遅くなる) */
/** 行の末尾の空白を除いた長さ。同じ行で何度も呼ばれるので、直前の行の結果を使い回す (値ごとに数え直すと、長い空白の行で 2 乗になる) */
let trimEndCache: { text: string; n: number } | null = null;
function trimEndLen(text: string): number {
  if (trimEndCache && trimEndCache.text === text) return trimEndCache.n;
  let n = text.length;
  while (n > 0 && /\s/.test(text[n - 1])) n -= 1;
  trimEndCache = { text, n };
  return n;
}

/** 末尾から、set に当たる文字を除く (s.replace(/[…]+$/, '') と同じ結果。正規表現の +$ は、当たらない文字で止まる長い並びで 2 乗に遅くなるため、後ろからのループにする) */
function stripTail(s: string, set: RegExp): string {
  let n = s.length;
  while (n > 0 && set.test(s[n - 1])) n -= 1;
  return n === s.length ? s : s.slice(0, n);
}

/**
 * 値の終わり (scope: match の置き換えの範囲)。引用符で始まる値は、円記号で逃がしていない閉じる引用符まで (無ければ行の終わりまで)。
 * 引用符で囲まない値 (toEol: 名前 + 区切りの値) は、行の終わりまで (空白を含む値の残りを残さない)。ただし、同じ行の次の「秘密らしい名前 + 区切り + 値」の手前で切る (2 つ目の値は別に置き換える)。
 * コマンドの引数の値 (toEol: false) は、次の空白まで。Cookie・Authorization は行の終わりまで
 */
function valueEndAt(text: string, vs: number, name: string, toEol: boolean): number {
  const quote = vs > 0 && "\"'`".includes(text[vs - 1]) ? text[vs - 1] : "";
  let end: number;
  if (quote) {
    end = text.length;
    for (let i = vs; i < text.length; i += 1) {
      if (text[i] === "\\") { i += 1; continue; }
      if (text[i] === quote) { end = i; break; }
    }
  } else if (toEol) {
    end = trimEndLen(text);
    const next = new RegExp(`(?:${SECRET_ASSIGN_WORDS})[A-Za-z0-9_-]*`, "gi");
    next.lastIndex = vs;
    for (let m = next.exec(text); m !== null; m = next.exec(text)) {
      if (m[0] === "") { next.lastIndex += 1; continue; }
      if (!ASSIGN_TAIL.test(text.slice(m.index + m[0].length, m.index + m[0].length + 600))) continue;
      let start = m.index;
      while (start > vs && m.index - start < 64 && /[A-Za-z0-9_$]/.test(text[start - 1])) start -= 1;
      if (start > vs) { end = start; break; }
    }
    end = vs + stripTail(text.slice(vs, end), /[\s,;]/).length;
  } else {
    const raw = stripTail(/^\S*/.exec(text.slice(vs))![0], /[\s"'`,;)\]}]/);
    end = vs + raw.length;
  }
  if (/cookie|authorization/i.test(name)) end = Math.max(end, trimEndLen(text));
  return Math.max(end, vs);
}

/**
 * preset の scope: match の道具 (isSecretAssignLine と同じ見分けで、行ごとでなく値の範囲を集める)。
 * values = 置き換える値の範囲 (すべて) / names = 値の名前の範囲 (語が名前として使われている所)
 */
export function secretAssignSpans(text: string): { values: Span[]; names: Span[] } {
  const values: Span[] = [];
  const names: Span[] = [];
  const re = new RegExp(`(?:${SECRET_ASSIGN_WORDS})[A-Za-z0-9_-]*`, "gi");
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    if (m[0] === "") { re.lastIndex += 1; continue; }
    const end = m.index + m[0].length;
    const tail = ASSIGN_TAIL.exec(text.slice(end, end + 600));
    if (!tail) continue;
    let start = m.index;
    while (start > 0 && m.index - start < 64 && /[A-Za-z0-9_$]/.test(text[start - 1])) start -= 1;
    const name = text.slice(start, end);
    const value = stripTail(tail[1], /[\s"'`,;)\]}]/);
    if (PLAIN_NUMBER.test(value) && TOKEN_COUNT_NAME.test(name)) continue;
    let vs = end + tail[0].length - tail[1].length;
    // Cookie・Authorization は、「Cookie: sid=1」の sid を型の注記と読まず、区切りのすぐうしろから値とする
    if (/cookie|authorization/i.test(m[0])) { const d = /^[\s"'`\\\]]*[:=：＝][ \t]*["'`]?[ \t]*/.exec(text.slice(end)); if (d) vs = end + d[0].length; }
    const ve = valueEndAt(text, vs, m[0], true);
    names.push([m.index, end]);
    if (ve > vs) { values.push([vs, ve]); re.lastIndex = Math.max(re.lastIndex, ve); }
  }
  const cli = new RegExp(CLI_ARG.source, "g");
  for (let m = cli.exec(text); m !== null; m = cli.exec(text)) {
    const name = m[1];
    const value = stripTail(m[2], /[\s"'`,;)\]}]/);
    if (value.startsWith("--") || !(CLI_SECRET_NAME.test(name) || name.toLowerCase() === "key")) continue;
    if (PLAIN_NUMBER.test(value) && TOKEN_COUNT_NAME.test(name)) continue;
    const vs = m.index + m[0].length - m[2].length;
    const ve = valueEndAt(text, vs, name, false);
    names.push([m.index, vs]);
    if (ve > vs) { values.push([vs, ve]); cli.lastIndex = Math.max(cli.lastIndex, ve); }
  }
  return { values, names };
}

/** 日本語の秘密らしい名前 (パスワード・暗証番号と、同じ意味の語)。「トークン」「鍵」は普通の文によく出るので入れない */
const JA_SECRET_NAMES = /パスワード|パスコード|パスフレーズ|暗証番号|暗証コード|合言葉|秘密鍵/;
const JA_NAME_ONLY = /^(?:パスワード|パスコード|パスフレーズ|暗証番号|暗証コード|合言葉|秘密鍵)$/;
/** 名前のあとの「…」の値 (間に は・空白・区切りがあってよい。中は 200 字まで) */
const BRACKET_TAIL = /^[\s:：=＝は]*[「『（]([^」』）\n]{1,200})[」』）]/;
/** 日本語の名前のあとの 区切り (: ： = ＝。名前を引用符で囲んでもよい) と値 */
const JA_SEP_TAIL = /^["'`]?[ \t]*[:：=＝][ \t]*["'`「『（]?[ \t]*(?=[^\s"'`])(\S*)/;
/** 数字か記号 (全角を含む) */
const DIGIT_OR_SYMBOL = /[0-9０-９!-\/:-@\[-`{-~！-／：-＠［-｀｛-～]/;

/** 区切りのあとの値らしさ: 4 文字以上で、数字か記号を含む (普通の文を伏せすぎない) */
const plausibleValue = (v: string): boolean => v.length >= 4 && DIGIT_OR_SYMBOL.test(v);
/** 日本語の混じる値らしさ: 半角の文字 (全角の英数字・記号は半角にして見る) が 4 つ以上続き、その中に数字か記号がある並びを含む
 * (本番Zq7-9x の Zq7-9x・あ1234 の 1234)。半角英数字8文字以上 のような案内の文は、半角の並びが短いので値とみなさない */
const plausibleMixed = (v: string): boolean => {
  const a = v.replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  if (/^[\x20-\x7e]+$/.test(a)) return plausibleValue(a.trim());
  if ((a.match(/[\x21-\x7e]{4,}/g) ?? []).some((run) => DIGIT_OR_SYMBOL.test(run))) return true;
  // 半角の並びが短くても、数字か記号を含み、案内の文の語 (文字・桁・以上・入力・半角 など) が無ければ値とみなす (さくら12桜・本番Zq7)
  return a.length >= 4 && DIGIT_OR_SYMBOL.test(a) && !GUIDE_WORDS.test(a);
};
/** 案内の文によく出る語 (「半角英数字8文字以上」「2回入力」「（必須）」など。値の中には、まず出ない) */
const GUIDE_WORDS = /文字|桁|以上|以下|以内|未満|回|入力|設定|変更|半角|全角|英数|英字|数字|記号|大文字|小文字|必須|任意|例|参照|詳細/;
/** 「…」の中の値らしさ: 4 文字以上で、名前そのもの (「パスワード」を忘れた方は…) でなく、空白なしの ASCII か数字・記号を含む */
function plausibleBracketValue(inner: string, namesOnly: RegExp, open = '「'): boolean {
  const b = inner.trim();
  if (b.length < 4 || JA_NAME_ONLY.test(b) || namesOnly.test(b)) return false;
  // 全角の英数字・記号は半角にして見る。日本語の文字が混じる (画面の案内の文) なら伏せない。空白があるなら、数字か記号を含むものだけ
  const a = b.replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  // 日本語の文字が混じる値: 「…」の中は、数字か記号のある半角の並び (4 文字以上) を含むときだけ伏せる (前の版 818445f9 で伏せていた「本番Zq7-9x」を残さない。案内の文は伏せない)。
  // 『…』（…）の中は伏せない (パスワード（英数字8文字以上）を入力 のような括弧の説明の文が多いため)
  if (!/^[\x20-\x7e]+$/.test(a)) return open === '「' && plausibleMixed(a);
  return /\s/.test(a) ? DIGIT_OR_SYMBOL.test(a) : true;
}

/**
 * preset の補い (HM-336): 日本語の名前 (パスワード・暗証番号など) + 区切り (: ： = ＝) + 値 (数字か記号を含む 4 文字以上)、
 * 秘密らしい名前 (英語・日本語) のすぐあと (は・空白・区切りがあってよい) の「…」の中の値 (名前そのものの文は除く)。
 * values = 値の範囲 / names = 名前の範囲。どちらの preset も、行ごと (scope 省略) は values があれば伏せ、scope: match は values を置き換える
 */
export function extraSecretSpans(text: string): { values: Span[]; names: Span[] } {
  const values: Span[] = [];
  const names: Span[] = [];
  const namesOnly = new RegExp(`^(?:${SECRET_ASSIGN_WORDS})[A-Za-z0-9_-]*$`, 'i');
  const bracket = (nameStart: number, end: number): void => {
    const t = BRACKET_TAIL.exec(text.slice(end, end + 260));
    if (!t) return;
    const open = t[0].search(/[「『（]/);
    if (!plausibleBracketValue(t[1], namesOnly, t[0][open])) return;
    const vs = end + open + 1;
    names.push([nameStart, end]);
    values.push([vs, vs + t[1].length]);
  };
  const ja = new RegExp(JA_SECRET_NAMES.source, 'g');
  for (let m = ja.exec(text); m !== null; m = ja.exec(text)) {
    const end = m.index + m[0].length;
    const sep = JA_SEP_TAIL.exec(text.slice(end, end + 300));
    if (sep) {
      // 値の前に「『（ があったなら、閉じる括弧までが値 (そのあとの文を巻き込まない)
      const opened = /[「『（]/.test(sep[0].slice(0, sep[0].length - sep[1].length));
      const value = stripTail(opened ? sep[1].split(/[」』）]/)[0] : sep[1], /[\s"'`,;)\]}。、」』）]/);
      if (plausibleValue(value)) {
        const vs = end + sep[0].length - sep[1].length;
        names.push([m.index, end]);
        values.push([vs, vs + value.length]);
        ja.lastIndex = Math.max(ja.lastIndex, vs + value.length);
        continue;
      }
      // 括弧の中が補足 (例: パスワード：（本番環境）<値>) で値に見えないときは、括弧のあとに続く値も見る (前の版と同じく、残さない)
      if (opened) {
        const whole = stripTail(sep[1], /[\s"'`,;)\]}。、」』）]/);
        const vs = end + sep[0].length - sep[1].length;
        const rest = sep[1].replace(/^[^」』）]*[」』）]/, '');
        const closed = rest !== sep[1];
        let after = stripTail(rest, /[\s"'`,;)\]}。、」』）]/);
        let to = vs + whole.length;
        // 閉じる括弧のあとに空白をはさんで値が来る形 (パスワード：（本番） <値>)
        if (closed && after === '') {
          const next = /^[ \t\u3000]+(\S+)/.exec(text.slice(vs + sep[1].length, vs + sep[1].length + 300));
          if (next) { after = stripTail(next[1], /[\s"'`,;)\]}。、」』）]/); to = vs + sep[1].length + next[0].length - next[1].length + after.length; }
        }
        if (closed && after !== '' && plausibleMixed(after)) {
          names.push([m.index, end]);
          values.push([vs, to]);
          ja.lastIndex = Math.max(ja.lastIndex, to);
          continue;
        }
      }
    }
    bracket(m.index, end);
  }
  const en = new RegExp(`(?:${SECRET_ASSIGN_WORDS})[A-Za-z0-9_-]*`, 'gi');
  for (let m = en.exec(text); m !== null; m = en.exec(text)) {
    if (m[0] === '') { en.lastIndex += 1; continue; }
    bracket(m.index, m.index + m[0].length);
  }
  return { values, names };
}

/** 配列の後ろに足す (push(...配列) は、要素が数十万あると呼び出しの引数の上限で落ちる。1MB の 1 行など) */
function pushAll<T>(dst: T[], src: readonly T[]): void { for (const x of src) dst.push(x); }

/**
 * 見る前に、行の形をそろえた写しを作る (HM-338。形ごとに型を足さず、そろえる段を 1 か所に置く)。元の行は変えない。
 * 1. Markdown の強調 (** __ `) を外す  2. 名前を囲む 「」『』"" を外す (名前 = 秘密らしい英語・日本語の名前)
 * 3. 全角の空白を半角にする  4. 括弧「『（ の内側の空白を詰める
 * 当たったときは、写しの範囲を元の行の範囲に戻して置き換える (toOriginal)。そろえる所が無い行は null
 */
function normalizeForRedaction(text: string): { norm: string; toOriginal: (sp: Span) => Span } | null {
  if (!/[*_`\u3000「『」』"“”（）]/.test(text)) return null;
  let s = text.replace(/\u3000/g, " ");
  let idx: number[] = [];
  for (let i = 0; i < s.length; i += 1) idx.push(i);
  const drop = (ranges: Span[]): void => {
    if (ranges.length === 0) return;
    let out = "";
    const oi: number[] = [];
    let pos = 0;
    for (const [a, b] of ranges) {
      out += s.slice(pos, a);
      for (let i = pos; i < a; i += 1) oi.push(idx[i]);
      pos = b;
    }
    out += s.slice(pos);
    for (let i = pos; i < s.length; i += 1) oi.push(idx[i]);
    s = out;
    idx = oi;
  };
  const collect = (re: RegExp, pick: (m: RegExpExecArray) => Span[]): Span[] => {
    const out: Span[] = [];
    for (let m = re.exec(s); m !== null; m = re.exec(s)) {
      if (m[0] === "") { re.lastIndex += 1; continue; }
      for (const sp of pick(m)) out.push(sp);
    }
    return out;
  };
  drop(collect(/\*\*|`|(?<![A-Za-z0-9])__|__(?![A-Za-z0-9])/g, (m) => [[m.index, m.index + m[0].length]]));
  drop(collect(new RegExp(`([「『"“])([A-Za-z0-9_.$-]{0,32}?(?:${JA_SECRET_NAMES.source}|${SECRET_ASSIGN_WORDS})[A-Za-z0-9_-]{0,32})([」』"”])`, "gi"), (m) => [[m.index, m.index + 1], [m.index + m[0].length - 1, m.index + m[0].length]]));
  drop(collect(/([「『（])[ \t]+|(?<![ \t])[ \t]+(?=[」』）])/g, (m) => (m[1] ? [[m.index + 1, m.index + m[0].length]] : [[m.index, m.index + m[0].length]])));
  if (s === text) return null;
  return { norm: s, toOriginal: ([a, b]) => [idx[a], idx[b - 1] + 1] };
}

/** 範囲を重ねてまとめ、始まりの順にする (空の範囲は除く) */
function mergeSpans(spans: Span[]): Span[] {
  const sorted = spans.filter(([s, e]) => e > s).sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: Span[] = [];
  for (const sp of sorted) {
    const last = merged[merged.length - 1];
    if (last && sp[0] <= last[1]) last[1] = Math.max(last[1], sp[1]);
    else merged.push([sp[0], sp[1]]);
  }
  return merged;
}

/** まとめた範囲 (始まりの順・重ならない) の中に、[a, b) と重なるものがあるか (二分探索。語ごとに全部を見ると 2 乗に遅くなる) */
function overlapsAny(merged: readonly Span[], a: number, b: number): boolean {
  let lo = 0;
  let hi = merged.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (merged[mid][1] <= a) lo = mid + 1; else hi = mid; }
  return lo < merged.length && merged[lo][0] < b;
}

/** 範囲を重ねてまとめ、kept (terminal なら色の指定 SGR だけが残った行) の text 上の範囲を rep に置き換える。範囲の中の色の指定は残す */
function replaceSpans(kept: string, spans: Span[], rep: string, sgr: boolean): string {
  const sorted = spans.filter(([s, e]) => e > s).sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: Span[] = [];
  for (const sp of sorted) {
    const last = merged[merged.length - 1];
    if (last && sp[0] <= last[1]) last[1] = Math.max(last[1], sp[1]);
    else merged.push([sp[0], sp[1]]);
  }
  let out = "";
  let pos = 0;
  let mi = 0;
  for (const piece of sgr ? kept.split(/(\x1b\[[0-9;:]*m)/) : [kept]) {
    if (sgr && SGR.test(piece)) { out += piece; continue; }
    for (let i = 0; i < piece.length; i += 1, pos += 1) {
      while (mi < merged.length && merged[mi][1] <= pos) mi += 1;
      if (mi < merged.length && pos >= merged[mi][0]) { if (pos === merged[mi][0]) out += rep; continue; }
      out += piece[i];
    }
  }
  return out;
}

/** 欄の名前の最後の語がこれなら、値を伏せる (preset のとき) */
export const SECRET_KEY_LAST_WORDS: readonly string[] = ["password", "passwords", "passwd", "passphrase", "passcode", "otp", "secret", "secrets", "token", "credential", "credentials", "authorization", "cookie", "cookies", "apikey"];
/**
 * 最後の語が key なら、その前の語がこれのとき伏せる (許す語の一覧。PR #1676 の 3 回目のレビュー・harbor の決め)。
 * primary_key・sort_key・cache_key・idempotency_key・object_key のような秘密でない欄は伏せない。欄の名前がちょうど key のときは伏せる (harbor の KEY= の行と同じ)
 */
export const SECRET_KEY_KEY_PREFIXES: readonly string[] = ["api", "secret", "private", "access", "ssh", "master", "hmac", "shared", "account", "signing", "encryption", "webhook", "client", "auth", "session"];

/**
 * 欄の名前が秘密を表すか: 名前を語 (snake_case・kebab-case・camelCase・空白) に分け、最後の語で決める
 * (token_endpoint・tokenCount・passwordPolicy・secretSanta・accessKeyId・token_type は伏せない)。
 * password に数字が付くもの (password2)・password_confirmation も伏せる。pin は端子の番号などと紛れるので入れない (限り: 伏せ漏れ)
 */
/**
 * 欄の名前が秘密を表すときの伏せ方: all = 文字と数 / strings = 文字だけ (最後の語が tokens: 件数の欄の数は残し、文字の秘密は伏せる。
 * PR #1676 の 5 回目のレビューの Nit 3) / false = 伏せない
 */
export type SecretKind = "all" | "strings" | false;
export function secretKeyKind(name: string): SecretKind {
  if (isSecretKeyName(name)) return "all";
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[^A-Za-z0-9]+/).filter(Boolean);
  return (words[words.length - 1] ?? "").toLowerCase() === "tokens" ? "strings" : false;
}

export function isSecretKeyName(name: string): boolean {
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w.toLowerCase());
  const last = words[words.length - 1] ?? "";
  const prev = words[words.length - 2];
  if (SECRET_KEY_LAST_WORDS.includes(last) || /^password\d+$/.test(last)) return true;
  if (last === "confirmation") return prev === "password";
  if (last === "key") return words.length === 1 || (prev !== undefined && SECRET_KEY_KEY_PREFIXES.includes(prev));
  return false;
}

/** 端末の制御の並び: OSC・DCS などの文字列・CSI・そのほかの ESC の並び・残りの制御文字 (タブ・改行・\r は残す) */
const ESCAPES = /\x1b[\]P^_X][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[ -/]*[0-~]|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;
const SGR = /^\x1b\[[0-9;:]*m$/;

const FIELD = /^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)*$/;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** 宣言の誤り (文言の配列)。空なら正しい */
/** 点検で error にする指摘: 道の形でない見る欄 (fields)。その欄は使われず、何も伏せずに秘密が流れる */
export function isFatalRedactionProblem(message: string): boolean {
  return /見る欄「[^」]*」は、応答の本体からの道/.test(message);
}

export function responseRedactionProblems(r: unknown): string[] {
  if (!isRecord(r)) return ["応答の伏せ字 (responseRedaction) の形が誤っています"];
  const out: string[] = [];
  const known = new Set(["preset", "patterns", "ignoreCase", "scope", "replacement", "fields", "terminal"]);
  for (const k of Object.keys(r)) if (!known.has(k)) out.push(`応答の伏せ字に、知らない欄「${k}」があります`);
  if (r.preset !== undefined && r.preset !== "secretLike" && r.preset !== "secretAssign") out.push(`決まった型の組「${String(r.preset)}」はありません (secretLike か secretAssign)`);
  const pats = r.patterns;
  if (pats !== undefined && !Array.isArray(pats)) out.push("伏せる型 (patterns) は文字の並びにしてください");
  const list = Array.isArray(pats) ? pats : [];
  if (r.preset === undefined && list.length === 0) out.push("伏せる型 (patterns) か、決まった型の組 (preset) を 1 つ以上書いてください (何も伏せません)");
  list.forEach((p, i) => {
    if (typeof p !== "string" || !p) { out.push(`伏せる型 ${i + 1} が空です`); return; }
    try { new RegExp(p); } catch (e) { out.push(`伏せる型「${p}」が正規表現として読めません (${(e as Error).message})`); return; }
    if (new RegExp(p).test("")) out.push(`伏せる型「${p}」は空の文字にも合うので、すべての行を伏せます`);
  });
  if (new Set(list).size !== list.length) out.push("伏せる型 (patterns) が重なっています");
  if (r.ignoreCase !== undefined && typeof r.ignoreCase !== "boolean") out.push("ignoreCase は真偽にしてください");
  if (r.terminal !== undefined && typeof r.terminal !== "boolean") out.push("terminal は真偽にしてください");
  if (r.scope !== undefined && r.scope !== "line" && r.scope !== "match") out.push(`伏せる範囲「${String(r.scope)}」はありません (line か match)`);
  if (r.replacement !== undefined && typeof r.replacement !== "string") out.push("置き換える文字 (replacement) は文字にしてください");
  if (r.fields !== undefined) {
    if (!Array.isArray(r.fields) || r.fields.length === 0) out.push("見る欄 (fields) は 1 つ以上にしてください (省くと応答の中の文字列をすべて見ます)");
    else for (const f of r.fields) if (typeof f !== "string" || !FIELD.test(f)) out.push(`見る欄「${String(f)}」は、応答の本体からの道 (例: screen・data.text) にしてください`);
  }
  return out;
}

/** 1 行に当てる関数を作る。宣言が誤っていれば、その型は使わない (点検が知らせる) */
export function redactLineFn(r: ResponseRedaction): (line: string) => string {
  return lineTools(r).fn;
}

/** 1 行の道具: 伏せる関数・行を丸ごと伏せる関数 (terminal なら色の指定を残す)・見分けに使う文字 (terminal なら制御の並びを除く) */
function lineTools(r: ResponseRedaction): { fn: (line: string) => string; mask: (line: string) => string; text: (line: string) => string } {
  const compile = (p: string, f: string): RegExp | null => { try { return new RegExp(p, f); } catch { return null; } };
  const own = (r.patterns ?? []).filter((p) => typeof p === "string" && p !== "").map((p) => compile(p, r.ignoreCase === false ? "" : "i")).filter((x): x is RegExp => x !== null);
  const presetSource = r.preset === "secretLike" ? SECRET_LIKE_PATTERNS : r.preset === "secretAssign" ? SECRET_ASSIGN_SHAPE_PATTERNS : [];
  const preset = presetSource.map((p) => compile(p.source, p.ignoreCase ? "i" : "")).filter((x): x is RegExp => x !== null);
  const assign = r.preset === "secretAssign";
  // scope: match のときの、値でなく並びを置き換える型 (鍵の形。secretLike は値の付いた Bearer も足す) と、secretLike の語の型 (語が名前として使われていない所に残ると行ごと伏せる)
  const shapeSource = r.preset === "secretLike" ? [...SECRET_LIKE_PATTERNS.slice(2), SECRET_ASSIGN_SHAPE_PATTERNS[SECRET_ASSIGN_SHAPE_PATTERNS.length - 1]] : r.preset === "secretAssign" ? SECRET_ASSIGN_SHAPE_PATTERNS : [];
  const shapeG = shapeSource.map((p) => compile(p.source, p.ignoreCase ? "ig" : "g")).filter((x): x is RegExp => x !== null);
  const wordsG = r.preset === "secretLike" ? SECRET_LIKE_PATTERNS.slice(0, 2).map((p) => compile(p.source, "ig")).filter((x): x is RegExp => x !== null) : [];
  const hasPreset = r.preset === "secretLike" || assign;
  const rep = typeof r.replacement === "string" ? r.replacement : DEFAULT_REDACTION_REPLACEMENT;
  // 自分の型を合った所だけ置き換える (空に合う型は置き換えない: 行の文字の間すべてに入ってしまう)
  const global = r.scope === "match" ? own.map((x) => new RegExp(x.source, `${x.flags}g`)) : [];
  const mask = (line: string): string => rep + (r.terminal === true ? (line.match(ESCAPES) ?? []).filter((e) => SGR.test(e)).join("") : "");
  const text = (line: string): string => (r.terminal === true ? line.replace(ESCAPES, "") : line);
  const fn = (line: string): string => {
    // 端末の文字: 色の指定だけを残し、色の指定を除いた文字で見分ける。伏せた行にも色の指定を残す
    const kept = r.terminal === true ? line.replace(ESCAPES, (e) => (SGR.test(e) ? e : "")) : line;
    const text = r.terminal === true ? kept.replace(ESCAPES, "") : line;
    const masked = () => rep + (r.terminal === true ? (kept.match(ESCAPES) ?? []).join("") : "");
    // preset に scope: match を選んだら、値と鍵の形に当たった所だけを置き換える (語だけを置き換えると値が残るので、名前は残して値を置き換える)
    if (r.scope === "match" && hasPreset) {
      // 見る前に形をそろえた写し (HM-338)。当たりは写しの位置で集め、置き換えは元の行の位置に戻す
      const nz = normalizeForRedaction(text);
      const view = nz ? nz.norm : text;
      const spans: Span[] = [];
      const ownSpans: Span[] = [];
      const covered: Span[] = [];
      const found = secretAssignSpans(view);
      pushAll(spans, found.values);
      pushAll(covered, found.names);
      pushAll(covered, found.values);
      const extra = extraSecretSpans(view);
      pushAll(spans, extra.values);
      pushAll(covered, extra.names);
      pushAll(covered, extra.values);
      for (const re of shapeG) {
        re.lastIndex = 0;
        for (let m = re.exec(view); m !== null; m = re.exec(view)) {
          if (m[0] === "") { re.lastIndex += 1; continue; }
          spans.push([m.index, m.index + m[0].length]);
        }
      }
      pushAll(covered, spans);
      const coveredSorted = mergeSpans(covered);
      // secretLike: 語が名前として使われていない所 (値を見分けられない) に残るなら、行ごと伏せる (行ごとで伏せる行は、match でも漏らさない)
      for (const re of wordsG) {
        re.lastIndex = 0;
        for (let m = re.exec(view); m !== null; m = re.exec(view)) {
          if (m[0] === "") { re.lastIndex += 1; continue; }
          const a = m.index;
          const b = a + m[0].length;
          if (!overlapsAny(coveredSorted, a, b)) return masked();
        }
      }
      // secretAssign: 値の代入と見分けた行なのに範囲が取れないときは、行ごと伏せる
      if (assign && spans.length === 0 && isSecretAssignLine(view)) return masked();
      for (const re of global) {
        re.lastIndex = 0;
        for (let m = re.exec(text); m !== null; m = re.exec(text)) {
          if (m[0] === "") { re.lastIndex += 1; continue; }
          ownSpans.push([m.index, m.index + m[0].length]);
        }
      }
      const all: Span[] = nz ? spans.map(nz.toOriginal) : spans;
      pushAll(all, ownSpans);
      return all.length === 0 ? kept : replaceSpans(kept, all, rep, r.terminal === true);
    }
    // preset (scope が line か省いたとき) は行ごと伏せる
    const hit = (v: string): boolean => preset.some((re) => re.test(v)) || (assign && isSecretAssignLine(v)) || (hasPreset && extraSecretSpans(v).values.length > 0);
    if (hit(text)) return masked();
    // 形をそろえた写し (Markdown の強調・名前を囲む括弧・全角の空白・括弧の内側の空白。HM-338) でも見る
    if (hasPreset) { const nz = normalizeForRedaction(text); if (nz && hit(nz.norm)) return masked(); }
    if (r.scope === "match") return global.reduce((acc, re) => acc.replace(re, (m) => (m === "" ? m : rep)), kept);
    return own.some((re) => re.test(text)) ? masked() : kept;
  };
  return { fn, mask, text };
}

/** 欄の名前で伏せるか (preset のとき。秘密を表す語の欄) */
function secretKeyFn(r: ResponseRedaction): (key: string) => SecretKind {
  return r.preset === "secretLike" || r.preset === "secretAssign" ? secretKeyKind : () => false;
}

/** 秘密の欄の値: 文字と数を置き換える (入れ子の中も。password: 123456 も漏らさない)。真偽・null はそのまま。件数の欄 (token_count) は最後の語で外れる */
function maskAll(v: unknown, rep: string, numbers = true): unknown {
  if (typeof v === "string" || (numbers && (typeof v === "number" || typeof v === "bigint"))) return rep;
  if (Array.isArray(v)) return v.map((x) => maskAll(x, rep, numbers));
  if (isRecord(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, maskAll(x, rep, numbers)]));
  return v;
}

interface Ctx { fn: (line: string) => string; mask: (line: string) => string; text: (line: string) => string; secretKey: (key: string) => SecretKind; rep: string; pem: boolean }

/**
 * PEM の秘密鍵の印の、行の中の最後の位置 (無ければ -1)。正規表現の [\s\S]*? で BEGIN から END を探すと、END の無い BEGIN が多い文字で
 * 2 乗に遅くなる (4 回目のレビューの S2) ので、行ごとに indexOf で 1 回だけ走査する
 */
function lastPemMark(t: string, mark: "-----BEGIN " | "-----END "): number {
  let at = t.lastIndexOf(mark);
  while (at >= 0) {
    const close = t.indexOf("-----", at + mark.length);
    if (close >= 0 && t.slice(at + mark.length, close).replace(/ BLOCK$/, "").endsWith("PRIVATE KEY") && /^[A-Z ]*$/.test(t.slice(at + mark.length, close))) return at;
    at = at === 0 ? -1 : t.lastIndexOf(mark, at - 1);
  }
  return -1;
}

/** 文字・配列・入れ子の中の文字列をすべて、行ごとに伏せる。秘密を表す名前の欄は値ごと伏せる (元は変えない) */
function redactDeep(v: unknown, c: Ctx): unknown {
  if (typeof v === "string") {
    // PEM の秘密鍵 (preset のとき): BEGIN の行から END の行までを、行の数を変えずに 1 行ずつ丸ごと伏せる。END が無ければ文字の終わりまで
    let inPem = false;
    return v.split("\n").map((l) => {
      // \r\n の \r は行の終わりとして残す
      const cr = l.endsWith("\r");
      const body = cr ? l.slice(0, -1) : l;
      if (c.pem && (inPem || body.includes("-----"))) {
        const t = c.text(body);
        const b = lastPemMark(t, "-----BEGIN ");
        const e = lastPemMark(t, "-----END ");
        const touched = inPem || b >= 0;
        inPem = b > e ? true : e >= 0 ? false : inPem;
        if (touched) return c.mask(body) + (cr ? "\r" : "");
      }
      return c.fn(body) + (cr ? "\r" : "");
    }).join("\n");
  }
  if (Array.isArray(v)) return v.map((x) => redactDeep(x, c));
  if (isRecord(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, c.secretKey(k) ? maskAll(x, c.rep, c.secretKey(k) === "all") : redactDeep(x, c)]));
  return v;
}

/** 道 (a.b) の先を伏せる。途中が無ければ何もしない (自分の欄だけを見る)。配列の途中は、要素ごとに同じ道をたどる */
function redactAt(v: unknown, path: string[], c: Ctx, secret: SecretKind): unknown {
  if (path.length === 0) return secret ? maskAll(v, c.rep, secret === "all") : redactDeep(v, c);
  if (Array.isArray(v)) return v.map((x) => redactAt(x, path, c, secret));
  if (!isRecord(v) || !Object.hasOwn(v, path[0])) return v;
  return { ...v, [path[0]]: redactAt(v[path[0]], path.slice(1), c, secret === "all" ? secret : c.secretKey(path[0]) || secret) };
}

/**
 * 応答の本体 (JSON を読んだ値か、文字) に伏せ字を当てた値を返す (元は変えない)。
 * fields を書くと、その欄の下だけを見る。応答が文字のときは、fields に依らず文字全体を見る
 */
export function applyResponseRedaction(body: unknown, r: ResponseRedaction | undefined): unknown {
  if (!r) return body;
  const lt = lineTools(r);
  const c: Ctx = { fn: lt.fn, mask: lt.mask, text: lt.text, secretKey: secretKeyFn(r), rep: typeof r.replacement === "string" ? r.replacement : DEFAULT_REDACTION_REPLACEMENT, pem: r.preset === "secretLike" || r.preset === "secretAssign" };
  if (typeof body === "string" || !r.fields || r.fields.length === 0) return redactDeep(body, c);
  return r.fields.reduce<unknown>((acc, f) => (typeof f === "string" && FIELD.test(f) ? redactAt(acc, f.split("."), c, false) : acc), body);
}

/**
 * 流し (SSE) の出来事の data: の行 1 本に当てる (応答の流しの relay.redaction。#1653)。
 * 行が JSON なら読んだ値に当てて JSON に戻し (fields はその値からの道)、JSON でなければ文字として当てる。
 * 伏せる所が無ければ、元の行をそのまま返す
 */
export function redactStreamLine(line: string, r: ResponseRedaction | undefined): string {
  if (!r) return line;
  let parsed: unknown;
  try { parsed = JSON.parse(line); } catch { return applyResponseRedaction(line, r) as string; }
  // 伏せる所が無ければ元の行のまま (書き直すと、大きな整数の桁・空白・エスケープが変わる)
  const out = JSON.stringify(applyResponseRedaction(parsed, r));
  return out === JSON.stringify(parsed) ? line : out;
}
