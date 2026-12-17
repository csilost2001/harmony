// 折り返しで割れた秘密の値を、前後の行とつないで伏せる (HB-762)。
// server/src/common/fn/mask-wrap.ts の写し (CLI は server を読み込めない)。server を直したら、ここも直す (cli/test/mask.test.mjs が結果がそろうことを確かめる)

/** 1 文字の表示の幅 (全角は 2。半角のカナと記号 U+FF61〜U+FFDC・U+FFE8〜U+FFEE は 1) */
const charWidth = (cp) => (cp < 0x2e80 || (cp >= 0xff61 && cp <= 0xffdc) || (cp >= 0xffe8 && cp <= 0xffee) ? 1 : 2);
/** 表示の幅 */
const width = (s) => [...s].reduce((n, ch) => n + charWidth(ch.codePointAt(0) ?? 0), 0);

/** 幅いっぱいとみなす最小の幅 (これ未満の行は、折り返しの行とみなさない) */
const MIN_FULL = 20;

/**
 * 画面の行 (色の指定を除いたもの) のうち、幅いっぱいで切れた行を次の行とつないで 1 つの値として判定し、伏せる所を mark に置き換えた行を返す。
 * 行の数は変えない。当たらなければ元の行のまま。守りを強める方向だけ (つないだ判定で当たった所を、元の行の判定に足す)。
 * maskText は、文を伏せて mark に置き換えた文を返す関数
 */
export function maskWrappedLines(lines, maskText, mark) {
  const out = lines.slice();
  for (const [i, j] of wrappedGroups(lines)) joinGroup(lines, i, j, maskText, mark, out);
  return out;
}

// 値の文字 (鍵・URL・代入の値に出る ASCII)。切れ目の前後がどちらもこれのときだけ、値が割れたとみなす (空白や日本語で終わる行は、値の途中で切れていない)
const VALUE_END = /[A-Za-z0-9_\-.\/+=%&?:~#@!*$]$/;
const VALUE_START = /^\s*[A-Za-z0-9_\-.\/+=%&?:~#@!*$]/;

// 鍵の形の片 (8 文字以上の値の文字の続きで、英字と数字の両方を含む)。続きの行がこれで始まるときは、幅いっぱいでなくてもつなぐ
const KEY_PIECE = /^\s*(?=[A-Za-z0-9_\-.\/+=%&?:~#@!*$]*[A-Za-z])(?=[A-Za-z0-9_\-.\/+=%&?:~#@!*$]*[0-9])[A-Za-z0-9_\-.\/+=%&?:~#@!*$]{8,}/;

/**
 * 幅いっぱいで切れた行と、その続きの行のまとまり [始め, 終わり] (2 行以上のものだけ)。
 * 幅いっぱいは、末尾の空白を除いた幅が、いちばん長い行の幅 - 1 以上 (画面の幅を受け取らないので、行から見積もる)。
 * 見積もりが外れるとき (前の広い幅の行が残る・幅の数え方が端末と違う) に片を出さないよう、伏せる向きに倒す:
 * 続きの行が鍵の形の片で始まり、その行より狭くない (折り返しの続きは、切れた行より広くならない) なら、幅いっぱいでなくても (20 以上なら) つなぐ (HB-762 の補足)
 */
export function wrappedGroups(lines) {
  const trimmed = lines.map((l) => l.trimEnd());
  const widths = trimmed.map(width);
  const full = Math.max(MIN_FULL, Math.max(0, ...lines.map(width)) - 1);
  const cut = (j) =>
    widths[j] >= MIN_FULL && VALUE_END.test(trimmed[j]) && VALUE_START.test(lines[j + 1]) && (widths[j] >= full || (KEY_PIECE.test(lines[j + 1]) && widths[j] + 1 >= widths[j + 1]));
  const groups = [];
  let i = 0;
  while (i < lines.length) {
    let j = i;
    while (j + 1 < lines.length && cut(j)) j++;
    if (j > i) groups.push([i, j]);
    i = j + 1;
  }
  return groups;
}

/** まとまりの行を、続きの行の先頭の空白と、続きのある行の末尾の空白を除いてつないだ文 */
export function joinWrapped(lines, from, to) {
  return lines.slice(from, to + 1).map((l, k) => (k === 0 ? l : l.trimStart())).map((l, k) => (from + k < to ? l.trimEnd() : l)).join('');
}

function joinGroup(lines, from, to, maskText, mark, out) {
  // つないだ文に入れる範囲 (続きの行は先頭の空白を、続きのある行は末尾の空白を入れない)
  const span = [];
  let joined = '';
  for (let l = from; l <= to; l++) {
    const start = l === from ? 0 : lines[l].length - lines[l].trimStart().length;
    const end = l < to ? lines[l].trimEnd().length : lines[l].length;
    span[l] = [start, Math.max(start, end)];
    joined += lines[l].slice(span[l][0], span[l][1]);
  }
  const masked = maskText(joined);
  if (masked === joined) return;
  const parts = masked.split(mark);
  let covered = new Array(joined.length).fill(false);
  let at = parts[0].length;
  for (let p = 1; p < parts.length; p++) {
    const next = p === parts.length - 1 ? joined.length - parts[p].length : joined.indexOf(parts[p], at);
    if (next < at) {
      // 伏せた所を元の文に当てはめられないときは、伏せる向きに倒す (まとまりの行をすべて伏せる)
      covered = covered.fill(true);
      break;
    }
    for (let k = at; k < next; k++) covered[k] = true;
    at = next + parts[p].length;
  }
  let pos = 0;
  for (let l = from; l <= to; l++) {
    const [start, end] = span[l];
    let line = lines[l].slice(0, start);
    let inMask = false;
    for (let c = start; c < end; c++, pos++) {
      if (covered[pos]) {
        if (!inMask) line += mark;
        inMask = true;
      } else {
        inMask = false;
        line += lines[l][c];
      }
    }
    out[l] = line + lines[l].slice(end);
  }
}
