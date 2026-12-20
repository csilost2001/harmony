// server/src/common/fn/mask-named.ts の写し (CLI は server を読み込めない)。server を直したら、ここも直す (cli/test/mask.test.mjs が結果がそろうことを確かめる)。
// 名前の後ろの値を伏せる規則のうち、全角の区切り・Authorization・Cookie・pass・日本語の名前の分 (HB-823・docs/handwritten/c823-mask-named.md)。
// secret-check.ts の maskSecrets が 1 行ずつ通す。伏せるだけで、保存を断る規則 (findSecrets) には入れない。

const MASK = '[伏せた]';

/** 区切り (半角と全角の : =) と、その前後の空白 (\s は全角の空白も含む) */
const SEP = `["'\\x60]?\\s*[=:＝：]\\s*`;
const FULL_EQ = `["'\\x60]?\\s*＝\\s*`;
const FULL_COLON = `["'\\x60]?\\s*：\\s*`;
// 値の 1 文字 (空白・引用符・日本語を除く ASCII)
const CH = '[!#-&(-_a-~]';
// 値の 1 かたまり。先に当てた鍵の仮の印と伏せた印は、途中で切らずに 1 文字と同じに読む (切ると、印の残りが文に出て、鍵の末尾が見える)
const UNIT = `(?:〈伏せ済み〉|\\[伏せた\\]|${CH})`;
// 囲み: 引用符と、Markdown のバッククォート。バッククォートの中は、空白で始まらない ASCII (と仮の印) だけを値と読む (囲みの閉じから次の囲みまでを値と読まない)
const TICKED = '\\x60{1,2}(?!\\s)(?:〈伏せ済み〉|\\[伏せた\\]|[ -_a-~])+\\x60{1,2}';
const QUOTED = `"[^"]*"|'[^']*'|${TICKED}`;
const VALUE = `(${QUOTED}|${UNIT}+)`;

// 値でないもの: 変数・穴・参照・伏せ字・コードの呼び出し
const PLACEHOLDER = /^(?:[$<{@\[*=>]|-----|[A-Za-z_][A-Za-z0-9_.]*\(|process\.env\.)/;
// 属性の参照 (req.headers.cookie)。新しい名前 (Authorization・Cookie・pass・日本語) だけで通す
// 仮の印・伏せた印があるときは、印のほかに英数字が無いときだけ通す (印の前後に値の残りがあれば伏せる)
const hole = (inner) => {
  const rest = inner.replace(/〈伏せ済み〉|\[伏せた\]/g, '');
  return rest === inner ? PLACEHOLDER.test(inner) : !/[A-Za-z0-9]/.test(rest);
};
const PROPERTY = /^[A-Za-z_]+(?:\??\.[A-Za-z_]+)+[;,)]*$/;
const bare = (v) => v.replace(/^(?:["']|\x60+)/, '').replace(/(?:["']|\x60+)$/, '');
// トークンの数の話
const NUMBERS = /^\d+(?:[,._]\d+)*[`)\]}]*[.,;]?$/;

const rule = (source, keep, flags = 'gi') => ({ re: new RegExp(source, flags), keep });

const short = (v) => bare(v).length < 3;
const placeholder = (v) => hole(bare(v));

// 全角の区切りの、今までの名前。半角の区切りは今までの規則が当てる
const OLD_NAMES = '(?:password|passwd|secret|api[_-]?key|access[_-]?key)';
const fullWidth= [
  rule(`((?:password|passwd|secret|api[_-]?key|access[_-]?key|(?<![a-z])key)${FULL_EQ})${VALUE}`, placeholder),
  rule(`(${OLD_NAMES}${FULL_COLON})${VALUE}`, (v) => placeholder(v) || short(v)),
  rule(`(tokens?${FULL_EQ})${VALUE}`, (v) => placeholder(v) || NUMBERS.test(bare(v))),
  rule(`(tokens?${FULL_COLON})${VALUE}`, (v) => placeholder(v) || short(v) || NUMBERS.test(bare(v))),
];

// Markdown のバッククォートで名前か値を囲んだ、半角の区切り (今までの規則はバッククォートを読まない)。
// 数だけの値は、= ではトークンの名前のときだけ通す (トークンの数の話)。型・真偽の名前 (`token`: `string`) は、口や表の説明なので通す
const TYPE_WORD = /^(?:true|false|null|nil|none|undefined|boolean|string|number|integer|object|array)[`:;,.)\]}]*$/i;
const TOKEN = 'tokens?';
const TICK_NAMES = `(?:${OLD_NAMES}|${TOKEN})`;
const number = (v) => NUMBERS.test(bare(v));
const typeWord = (v) => TYPE_WORD.test(bare(v));
const tickedKeep = (v) => placeholder(v) || typeWord(v);
const ticked = [
  rule(`(${OLD_NAMES}\\x60\\s*=\\s*)${VALUE}`, tickedKeep),
  rule(`(${OLD_NAMES}["']?\\s*=\\s*)(${TICKED})`, tickedKeep),
  rule(`(${TOKEN}\\x60\\s*=\\s*)${VALUE}`, (v) => tickedKeep(v) || number(v)),
  rule(`(${TOKEN}["']?\\s*=\\s*)(${TICKED})`, (v) => tickedKeep(v) || number(v)),
  rule(`(${TICK_NAMES}\\x60\\s*:\\s*)${VALUE}`, (v) => tickedKeep(v) || short(v) || number(v)),
  rule(`(${TICK_NAMES}["']?\\s*:\\s*)(${TICKED})`, (v) => tickedKeep(v) || short(v) || number(v)),
];

const SCHEMES = '(?:Bearer|Basic|Digest|Token|ApiKey|Api-Key|OAuth|Bot|Negotiate|NTLM|SharedKey)';
const SCHEME_ONLY = new RegExp(`^${SCHEMES}$`, 'i');
const SCHEME_HEAD = new RegExp(`^${SCHEMES}\\s+`, 'i');
// 鍵の接頭辞だけ (Bearer ata_… のような、例の書き方)
const PREFIX_ONLY = /^[A-Za-z]{2,12}[_-]$/;

const authorization= [
  // Digest・AWS の署名は、値がいくつも続くので行の終わりまで
  rule(`(authorization${SEP}["'\\x60]?)((?:Digest|AWS4-HMAC-SHA256)[ \\t]+(?![ \\t])(?:〈伏せ済み〉|\\[伏せた\\]|[ -~])*(?:〈伏せ済み〉|\\[伏せた\\]|[!-~]))`, (v) => placeholder(v.replace(/^\S+[ \t]+/, ''))),
  rule(`(authorization${SEP})(${QUOTED}|(?:${SCHEMES}\\s+)?(?:${QUOTED}|${UNIT}+))`, (v) => {
    const inner = bare(bare(v).replace(SCHEME_HEAD, ''));
    return inner === '' || SCHEME_ONLY.test(inner) || PREFIX_ONLY.test(inner) || hole(inner) || PROPERTY.test(inner) || (!SCHEME_HEAD.test(bare(v)) && inner.length < 3);
  }),
];

// Cookie は「a=1; b=2」の並びを丸ごと。; と空白で区切り、値の中の引用符は = の直後だけ
const PIECE = `(?:\\[伏せた\\]|〈伏せ済み〉|(?<==)"[^"]*"|(?<==)\x60[^\x60]*\x60|[!#-&(-:<-_a-~])+`;
const cookie= [
  rule(`((?<![A-Za-z])(?:set-)?cookie${SEP})(${QUOTED}|${PIECE}(?:;[ \\t\\u3000]*${PIECE})*)`, (v) => {
    const inner = bare(v);
    // すべての組の値が、伏せ済み・変数・穴のときは通す
    if (inner.split(';').every((p) => hole(bare(p.slice(p.indexOf('=') + 1).trim())))) return true;
    return (!inner.includes(';') && hole(inner)) || PROPERTY.test(inner) || inner.length < 3;
  }),
];

// pass の値でない語 (試験の件数・真偽・型)
const NOT_PASS = /^(?:\d{1,5}(?:[/,.]\d+)*%?|true|false|null|nil|none|ok|ng|yes|no|undefined|boolean|string|number|integer|object|array|fail|failed)[`:;,.)\]}]*$/i;
const pass= [
  rule(`((?<![A-Za-z])pass["'\\x60]?\\s*[=＝]\\s*)${VALUE}`, (v) => placeholder(v) || PROPERTY.test(bare(v)) || NOT_PASS.test(bare(v))),
  // 「1st pass: check the log」のような英語の文は通す (英字だけの語のうしろに、空白と英字が続く)
  rule(`((?<![A-Za-z])pass["'\\x60]?\\s*[:：]\\s*)${VALUE}`, (v, after) =>
    placeholder(v) || short(v) || PROPERTY.test(bare(v)) || NOT_PASS.test(bare(v)) || (/^[A-Za-z]?[a-z]+$/.test(v) && /^ +[A-Za-z]/.test(after))),
];

// 日本語の名前は、パスワード・パスコード・暗証番号だけ。値は 4 文字以上で、数字か記号を含むもの (道・ファイル名・方式の名前は通す)
const FILE = /^(?:\.{0,2}\/|~\/|docs\/|https?:)|\.(?:md|ts|tsx|js|mjs|json|txt|env|yml|yaml|html)(?::\d+)*$/i;
const ALGORITHM = /^(?:SHA|AES|RSA|MD|PBKDF)-?\d+$/i;
const japanese= [
  rule(`((?:パスワード|パスコード|暗証番号)${SEP})${VALUE}`, (v) => {
    const inner = bare(v);
    return placeholder(v) || inner.length < 4 || !/[0-9!#$%^&*+=?@~]/.test(inner) || FILE.test(inner) || ALGORITHM.test(inner) || PROPERTY.test(inner);
  }),
];

// 日本語のかぎかっこ 「」『』 と全角の（）で囲んだ値 (HB-825)。中が ASCII (と仮の印) だけのときを値と読む (日本語の文は当たらない)
const INSIDE = '(?:〈伏せ済み〉|\\[伏せた\\]|[ -~\\t\\u3000])+';
const BRACKETED = `(「${INSIDE}」|『${INSIDE}』|（${INSIDE}）)`;
// 名前のうしろ: = 、: 、「は」。名前を引用符やかぎかっこで囲んだ形も読む
const NAME_END = `["'\\x60」』]?\\s*`;
const AFTER = { eq: `${NAME_END}[=＝]\\s*`, colon: `${NAME_END}[:：]\\s*`, wa: `${NAME_END}は\\s*[、,]?\\s*` };
// 道として通す形は、次のどちらかだけ (通す側を決める。乱数は /・./・docs/ で始まっても伏せる)。
// 1) 小文字の名前を / でつないだもの (server/src/common)。数字があれば道と読まない
const DIRECTORY = /^(?:[a-z][a-z._-]*\/)+[a-z._-]*$/;
// 2) FILE の形で、区切りの間の部分がどれも、小文字の語・全部大文字の語 (README)・版や章の番号 (v2・c823)・4 桁までの数のもの
const PART = /^(?:[a-z]+|[A-Z]{3,}|v\d{1,2}|[a-z](?:\d|\d{3})|\d{1,4}[a-z]?)$/;
// 拡張子のある名前は、大文字で始まる語 (PromptTemplates・versionWatch) と、語のうしろの数 (oauth2・e2e) も部分に読む
const NAME_PART = /^(?:[a-z]*(?:[A-Z][a-z]+)+|[a-z]+\d+|[a-z]\d{1,2}[a-z])$/;
const EXTENSION = /\.(?:md|ts|tsx|js|mjs|json|txt|env|yml|yaml|html|sh|png|svg|css|sql|prisma)(?::\d+)*$/i;
const pathName = (v) => {
  if (!FILE.test(v) && !EXTENSION.test(v)) return false;
  const named = EXTENSION.test(v);
  // 行やポートの番号 (:42) と、道の中の穴 ({id}・<名前>) は落としてから見る
  return v.replace(/:\d{1,5}(?=[:/]|$)|\{[a-z]+\}|<[a-z]+>|\[[a-z]{1,20}\]/gi, '').split(/[\/._:~*\s,-]+/)
    .every((p) => p === '' || PART.test(p) || (named && NAME_PART.test(p)));
};
// 値らしい字 (数字か記号)。日本語の名前と、「は」の形は、これが無い 4 文字未満・英字だけの語を通す
const VALUE_LIKE = /[0-9!#$%^&*+=?@~]/;

const inside = (v) => bare(v.slice(1, -1).trim());
const notValue = (inner) =>
  inner === '' || hole(inner) || SCHEME_ONLY.test(inner) || PREFIX_ONLY.test(inner) || TYPE_WORD.test(inner.replace(/\[\]/g, '')) ||
  (!/〈伏せ済み〉|\[伏せた\]/.test(inner) && (ALGORITHM.test(inner) || DIRECTORY.test(inner) || pathName(inner)));
const wordy = (inner) => inner.length < 4 || !VALUE_LIKE.test(inner);

const ALL = ['eq', 'colon', 'wa'];
const tooShort = (inner, sep) => sep === 'colon' && inner.length < 3;
const BRACKET_NAMES = [
  { name: OLD_NAMES, seps: ALL, keep: tooShort },
  { name: '(?<![a-z])key', seps: ['eq'], keep: () => false },
  { name: TOKEN, seps: ALL, keep: (s, sep) => tooShort(s, sep) || NUMBERS.test(s) },
  {
    // 方式の名前が、かっこの外にある形 (Bearer 「…」) と中にある形の両方
    name: 'authorization', seps: ALL, before: `(?:${SCHEMES}\\s+)?`,
    keep: (s, sep) => {
      const rest = bare(s.replace(SCHEME_HEAD, ''));
      return notValue(rest) || PROPERTY.test(rest) || (rest === s && tooShort(rest, sep));
    },
  },
  {
    name: '(?<![A-Za-z])(?:set-)?cookie', seps: ALL,
    keep: (s) => s.split(';').every((p) => hole(bare(p.slice(p.indexOf('=') + 1).trim()))) || PROPERTY.test(s) || s.length < 3,
  },
  { name: '(?<![A-Za-z])pass', seps: ALL, keep: (s, sep) => tooShort(s, sep) || PROPERTY.test(s) || NOT_PASS.test(s) },
  { name: '(?:パスワード|パスコード|暗証番号)', seps: ALL, keep: (s) => wordy(s) || PROPERTY.test(s) },
];
const bracketed = BRACKET_NAMES.flatMap(({ name, seps, before = '', keep }) => seps.map((sep) =>
  rule(`(${name}${AFTER[sep]}${before})${BRACKETED}`, (v) => {
    const inner = inside(v);
    // 「は」は文にも出るので、値らしい字があるものだけ
    return notValue(inner) || (sep === 'wa' && wordy(inner)) || keep(inner, sep);
  })));

// 名前の囲みと、値の囲み (HB-827)。太字・* や _ の囲み・かぎかっこで囲んだ名前 (**名前**: 値・**名前:** 値・「名前」: 値)、
// 太字の値、「は」の後ろの引用符・バッククォート・囲みの無い値。上の規則が当てない形だけを足す。名前ごとの通し方は BRACKET_NAMES と同じ。
// 名前の後ろの囲みはこの 1 か所で読む (比べる用にそろえた写しは作らない。理由は docs/handwritten/c823-mask-named.md)
const WRAP = '[*_~」』】]';
const CLOSERS = `[*_~"'\\x60」』】]{0,6}\\s*`;
const SEPARATOR = { eq: '[=＝]', colon: '[:：]', wa: 'は\\s*[、,]?' };
// 区切りの後ろ: 名前の囲みの閉じ (**名前:** 値) と、値の太字の開き
const OPENING = '(?:[*_~]{1,3}\\s+)?';
const BOLD = '[*_~]{0,6}';
// 「__名前:__ 値」は、前の規則が区切りの後ろの __ を値と読んで伏せる。その印の後ろに残る値も読む (名前の前が __ のときだけ)
const HELD_WRAP = '(?:(?:〈伏せ済み〉|\\[伏せた\\])\\s*(?=[^\\s〈\\[]))?';
const ascii = (chars) => `(?:〈伏せ済み〉|\\[伏せた\\]|[${chars}\\t\\u3000])+`;
const ENCLOSED = `${BRACKETED.slice(1, -1)}|"${ascii(' !#-~')}"|'${ascii(' -&(-~')}'|${TICKED}`;
const AUTH_LINE = '(?:Digest|AWS4-HMAC-SHA256)[ \\t]+(?![ \\t])(?:〈伏せ済み〉|\\[伏せた\\]|[ -~])*(?:〈伏せ済み〉|\\[伏せた\\]|[!-~])';
const isEnclosed = (v) => /^["'\x60「『（]/.test(v);
// 囲みの無い「は」の値は、どこまでが値かが弱いので、8 文字以上で英字と数字の両方を含むものだけ (HB-823 のような番号や版は通す)
const strong = (v) => v.length >= 8 && /[A-Za-z]/.test(v) && /[0-9]/.test(v);
const english = (v, after) => /^[A-Za-z]?[a-z]+$/.test(v) && /^ +[A-Za-z]/.test(after);

// pass は試験の結果の話で普通に出るので、コミットの番号・道・カードの番号・日時は通す (この章で足した形だけ。窓口の条件)
// 日時 (年は無くてもよい・時刻だけ・範囲・区切りの無い形・ログの名前の形)
const DAY = '(?:(?:\\d{4}[-/])?\\d{1,2}[-/]\\d{1,2}|20\\d{2}[01]\\d[0-3]\\d)';
const ZONE = '(?: ?(?:Z|JST|UTC|[+-]\\d{2}:?\\d{2}))?';
const CLOCK = `(?:\\d{1,2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)?|[0-2]\\d-[0-5]\\d(?:-[0-5]\\d)?)${ZONE}`;
const COMPACT_DAY = '20\\d{2}-?[01]\\d-?[0-3]\\d';
const MOMENT = `(?:${COMPACT_DAY}[T_ -]?[0-2]\\d[0-5]\\d(?:[0-5]\\d)?${ZONE}|${DAY}(?:[T_ -]?${CLOCK})?|${CLOCK})`;
// 道の段の部分 (. _ - @ * で分けたもの) は、語の形だけ。大文字・小文字・数字がばらばらに混じる部分が 1 つでもあれば、乱数とみて道と読まない
const STEP_WORD = /^(?:(?:[a-z]+|[A-Z]+s?|[A-Z]*[a-z]*(?:[A-Z][a-z]+)+(?:[A-Z]{2,3})?)?\d{0,12}[a-z]?|[A-Z]\d(?:[A-Z][a-z]{2,})+|[a-z]{0,2}\d{1,3}[a-z]{1,2}\d{0,2})$/;
const HEX = /^[0-9a-f]{7,40}$/;
// [id]・[[...slug]]・(group)・{id}・<名前> も段に読む
const HOLE_STEP = /^(?:\[{1,2}[A-Za-z.]+\]{1,2}|\([a-z-]+\)|\{[A-Za-z]+\}|<[A-Za-z]+>)$/;
const stepName = (s) => HOLE_STEP.test(s) || s.split(/[._@*-]+/).every((p) => STEP_WORD.test(p) || HEX.test(p));
const steps = (v) => v.replace(/(?::\d+)+$/, '').split('/').every(stepName);
const notePath = (v) => v.includes('/') && !/\/\//.test(v) && steps(v.replace(/^~\//, ''));
// 問い合わせ (?) と利用者の名前 (@) の付かない URL。道の部分は、上の段と同じに見る
const noteUrl = (v) => {
  const m = /^https?:\/\/[A-Za-z0-9.-]+(?::\d+)?(\/[^?@]*)?$/.exec(v);
  return m !== null && steps((m[1] ?? '').replace('#', '/'));
};
// 番号 (#12・HB-827・c827・PR #12 と、その並び) と、リポジトリの名前の付いた番号 (harbor#12・harbor #12)
const TICKET = '(?:#|(?:HB|HM|QA|TG|GH|PR|hb|hm|qa|tg)[-#]?|(?:PRs?|[Ii]ssues?) ?#?|c)';
const REPO_TICKET = /^([A-Za-z][A-Za-z0-9._/-]*) ?#\d{1,6}$/;
const PASS_NOTE = [
  /^[0-9a-f]{7,40}(?:\.{2,3}[0-9a-f]{7,40})?$/,
  /^\.[a-z][a-z._-]*$/,
  // 版 (v1.2.3・node@26.1.0)
  /^(?:[a-z]+@)?v?\d{1,4}(?:\.\d{1,4}){1,3}$/,
  new RegExp(`^${TICKET}\\d+(?:(?: ?[/~+] ?| |\\.\\.)(?:${TICKET})?\\d+)*$`),
  new RegExp(`^${MOMENT}(?:(?: ?[-~] ?|\\.\\.)${MOMENT})?(?:\\.(?:log|txt|json|jsonl|csv|md|png))?$`),
];
const noteItem = (v) => PASS_NOTE.some((re) => re.test(v)) || notePath(v) || (/\.log$/.test(v) && stepName(v)) || noteUrl(v) || steps(REPO_TICKET.exec(v)?.[1] ?? '?');
// 読点や , で並べたものは、どれも番号・道・日時のときだけ通す (数だけの続き #12,13 は番号の続き)
const noteList = (v) => v.replace(/ \(([^()]+)\)$/, ', $1').split(/ ?[,、] ?/).every((p, i) => noteItem(p) || (i > 0 && /^\d{1,5}$/.test(p)));
const passNote = (inner) => [inner, inner.replace(/[.,;:)\]]+$/, '')].some(noteList);

function wrappedRule({ name, before = '', keep }, sep) {
  const plain = name.includes('cookie') ? `${PIECE}(?:;[ \\t\\u3000]*${PIECE})*` : `${name === 'authorization' ? `${AUTH_LINE}|` : ''}${UNIT}+`;
  // Digest は行の終わりまでを値と読むので、方式の名前として先に読まない
  const scheme = name === 'authorization' ? `(?:(?!Digest[ \\t])${SCHEMES}\\s+)?` : before;
  const re = new RegExp(`(${name})(${CLOSERS}${SEPARATOR[sep]}\\s*${OPENING}${HELD_WRAP}${BOLD}${scheme}${BOLD})(${ENCLOSED}|${plain})`, 'gi');
  return (text) => text.replace(re, (all, head, mid, value, at, whole) => {
    const enclosed = isEnclosed(value);
    const held = /〈伏せ済み〉|\[伏せた\]/.test(mid);
    if (held && whole.slice(at - 2, at) !== '__') return all;
    // 囲みの無い形は、名前か値に太字などの囲みがあるものと、「は」の形だけ (ほかは上の規則が決める)
    if (!held && !new RegExp(WRAP).test(mid) && sep !== 'wa') return all;
    // 値の太字の閉じは残す
    const open = /[*_~]{1,3}$/.exec(mid)?.[0] ?? '';
    const close = !enclosed && open ? /[*_~]{0,3}$/.exec(value)?.[0] ?? '' : '';
    const body = value.slice(0, value.length - close.length);
    const inner = enclosed ? inside(body) : bare(body);
    if (notValue(inner) || keep(inner, sep) || (name.endsWith('pass') && passNote(inner))) return all;
    if (sep === 'wa' && (enclosed ? wordy(inner) : !strong(inner) || PROPERTY.test(inner))) return all;
    if (sep === 'colon' && name.endsWith('pass') && english(body, whole.slice(at + all.length))) return all;
    // 囲まない「PR #12」「harbor #12」は、語だけが値と読まれるので通す
    if (name.endsWith('pass') && /^[A-Za-z]+$/.test(body) && /^ #\d/.test(whole.slice(at + all.length))) return all;
    const q = enclosed ? body[0] : '';
    return `${head}${mid}${q}${MASK}${enclosed ? body.slice(-1) : ''}${close}`;
  });
}

const WRAPPED_RULES = BRACKET_NAMES.flatMap((named) => named.seps.map((sep) => wrappedRule(named, sep)));

const RULES= [...fullWidth, ...ticked, ...authorization, ...cookie, ...pass, ...japanese, ...bracketed];

// バッククォートで囲んだ道・方式・型の名前だけのもの (「Cookie：`docs/…` を見る」) は、値でないので通す
const codeName = (v) => {
  const inner = bare(v);
  return v.startsWith('\x60') && (FILE.test(inner) || ALGORITHM.test(inner) || SCHEME_ONLY.test(inner) || TYPE_WORD.test(inner));
};

/** 1 行の中の、名前の後ろの値だけを [伏せた] にする。引用符は残す。当たらなければ同じ文 */
export function maskNamed(line) {
  const masked = RULES.reduce((text, { re, keep }) => text.replace(re, (all, name, value, at, whole) => {
    if (bare(value) === '' || codeName(value) || keep(value, whole.slice(at + all.length))) return all;
    // かぎかっことかっこは残して、中だけを伏せる
    if (/^[「『（]/.test(value)) return `${name}${value[0]}${MASK}${value.slice(-1)}`;
    const q = /^["'\x60]/.test(value) && value.length > 1 && value.endsWith(value[0]) ? value[0] : '';
    return `${name}${q}${MASK}${q}`;
  }), line);
  return WRAPPED_RULES.reduce((text, apply) => apply(text), masked);
}
