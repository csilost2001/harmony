/**
 * jsonTextEdit.ts — JSON のファイルの文字列に、欄を 1 行だけ足す・直す・消す (ほかの文字は 1 文字も変えない)。
 *
 * 保存の形を移す命令 (storageMigration.ts) が、設計のファイルに並び (order) の 1 行を足す・外すのに使う。
 * ふつうの保存 (writeJSON) はファイル全体を共通の書き方で書き直すので、古い書き方のファイルでは差分がファイル全体に広がる。
 * 移す変更は「order の 1 行だけ」の差分にしたい (git で読みやすく、ほかの直しと混ざらない)。#1829
 */

/** 値の終わり (文字列・数・オブジェクト・配列・リテラル) の次の位置 */
function skipValue(t: string, i: number): number {
  const c = t[i];
  if (c === '"') {
    i++;
    while (i < t.length) { if (t[i] === "\\") { i += 2; continue; } if (t[i] === '"') return i + 1; i++; }
    return -1;
  }
  if (c === "{" || c === "[") {
    let depth = 0;
    while (i < t.length) {
      const ch = t[i];
      if (ch === '"') { i = skipValue(t, i); if (i < 0) return -1; continue; }
      if (ch === "{" || ch === "[") depth++;
      else if (ch === "}" || ch === "]") { depth--; if (depth === 0) return i + 1; }
      i++;
    }
    return -1;
  }
  while (i < t.length && !/[,}\]\s]/.test(t[i])) i++;
  return i;
}
const skipWs = (t: string, i: number): number => { while (i < t.length && /\s/.test(t[i])) i++; return i; };

interface Member { key: string; keyStart: number; valueStart: number; valueEnd: number }

/** オブジェクト (開き括弧の位置 open) の直下の欄。読めなければ null */
function membersOf(t: string, open: number): { members: Member[]; close: number } | null {
  if (t[open] !== "{") return null;
  const members: Member[] = [];
  let i = skipWs(t, open + 1);
  if (t[i] === "}") return { members, close: i };
  while (i < t.length) {
    if (t[i] !== '"') return null;
    const keyStart = i;
    const keyEnd = skipValue(t, i);
    if (keyEnd < 0) return null;
    let key: string;
    try { key = JSON.parse(t.slice(keyStart, keyEnd)) as string; } catch { return null; }
    i = skipWs(t, keyEnd);
    if (t[i] !== ":") return null;
    const valueStart = skipWs(t, i + 1);
    const valueEnd = skipValue(t, valueStart);
    if (valueEnd < 0) return null;
    members.push({ key, keyStart, valueStart, valueEnd });
    i = skipWs(t, valueEnd);
    if (t[i] === ",") { i = skipWs(t, i + 1); continue; }
    if (t[i] === "}") return { members, close: i };
    return null;
  }
  return null;
}

/** 道 (欄の名前の並び。空 = いちばん外) のオブジェクトの開き括弧の位置 */
function objectAt(t: string, pathKeys: readonly string[]): number | null {
  let open = skipWs(t, 0);
  for (const k of pathKeys) {
    const m = membersOf(t, open);
    const hit = m?.members.find((x) => x.key === k);
    if (!hit || t[hit.valueStart] !== "{") return null;
    open = hit.valueStart;
  }
  return t[open] === "{" ? open : null;
}

const indentBefore = (t: string, pos: number): string => {
  const lineStart = t.lastIndexOf("\n", pos - 1) + 1;
  const m = /^[ \t]*/.exec(t.slice(lineStart, pos));
  return m ? m[0] : "";
};

/**
 * 道のオブジェクトに、欄 key = 値 を書く。もうあれば値だけを置き換え、無ければ after の欄 (前にあるものから探す) の次の行に足す
 * (after の欄がどれも無ければ、オブジェクトの先頭に足す)。
 * valueText を渡すと、値をその文字列のまま書く (複数行の値は、ファイルの中の深さに合わせて字下げした文字列を渡す)。無ければ JSON.stringify の 1 行。
 * 書けない形 (読めない・1 行に詰めた JSON) なら null (呼ぶ側はふつうの書き方で書く)
 */
export function setJsonMemberText(text: string, pathKeys: readonly string[], key: string, value: unknown, after: readonly string[], valueText?: string): string | null {
  const open = objectAt(text, pathKeys);
  if (open === null) return null;
  const m = membersOf(text, open);
  if (!m) return null;
  const json = valueText ?? JSON.stringify(value);
  const cur = m.members.find((x) => x.key === key);
  if (cur) return text.slice(0, cur.valueStart) + json + text.slice(cur.valueEnd);
  const anchor = after.map((a) => m.members.find((x) => x.key === a)).find(Boolean);
  if (anchor) {
    if (text.lastIndexOf("\n", anchor.keyStart - 1) < open) return null; // 1 行に詰めた JSON
    const indent = indentBefore(text, anchor.keyStart);
    return `${text.slice(0, anchor.valueEnd)},\n${indent}${JSON.stringify(key)}: ${json}${text.slice(anchor.valueEnd)}`;
  }
  const first = m.members[0];
  if (!first) return null; // 空のオブジェクトの字下げは決められない
  if (text.lastIndexOf("\n", first.keyStart - 1) < open) return null;
  const indent = indentBefore(text, first.keyStart);
  return `${text.slice(0, first.keyStart)}${JSON.stringify(key)}: ${json},\n${indent}${text.slice(first.keyStart)}`;
}

/** 道の欄の値の文字列 (ファイルの中のそのまま)。無ければ null */
export function jsonMemberValueText(text: string, pathKeys: readonly string[], key: string): string | null {
  const open = objectAt(text, pathKeys);
  if (open === null) return null;
  const hit = membersOf(text, open)?.members.find((x) => x.key === key);
  return hit ? text.slice(hit.valueStart, hit.valueEnd) : null;
}

/** 道のオブジェクトの直下の欄の値の文字列を全部 (名前 → ファイルの中のそのまま)。道が無ければ null。欄が多いときに 1 つずつ探すより速い (#1830) */
export function jsonMemberValueTexts(text: string, pathKeys: readonly string[]): Map<string, string> | null {
  const open = objectAt(text, pathKeys);
  if (open === null) return null;
  const m = membersOf(text, open);
  if (!m) return null;
  return new Map(m.members.map((x) => [x.key, text.slice(x.valueStart, x.valueEnd)]));
}

/** 道のオブジェクトから、欄 key の行を消す (無ければそのまま)。書けない形なら null */
export function removeJsonMemberText(text: string, pathKeys: readonly string[], key: string): string | null {
  const open = objectAt(text, pathKeys);
  if (open === null) return null;
  const m = membersOf(text, open);
  if (!m) return null;
  const idx = m.members.findIndex((x) => x.key === key);
  if (idx < 0) return text;
  const cur = m.members[idx];
  if (idx > 0) {
    // 前の欄の値の終わりから、この欄の値の終わりまでを消す (「, \n  "order": 10」)
    const prev = m.members[idx - 1];
    return text.slice(0, prev.valueEnd) + text.slice(cur.valueEnd);
  }
  const next = m.members[idx + 1];
  if (next) return text.slice(0, cur.keyStart) + text.slice(next.keyStart);
  // 欄が 1 つだけ
  return text.slice(0, open + 1) + text.slice(m.close);
}
