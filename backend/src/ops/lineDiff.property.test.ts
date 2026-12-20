/**
 * 性質の試験 (ランダムな入力・種つき。#1557 の 35): 行差分 (unifiedDiff)。落ちたら、種と入力が出る (@harmony/shared の forAll)。
 * - 出した unified diff を a に当てると、b (改行は LF にそろえたもの) になる (行の追加・削除・同じ行の重なり・末尾の改行の有無・CRLF・空)
 * - a と b が (改行をそろえて) 同じなら、差分は空で changed: false。違えば changed: true で、差分が空でない
 * - 差分の @@ の行数は、そのブロックの中身の行数と合う
 */
import { describe, expect, it } from "vitest";
import { forAll, type Gen } from "@harmony/shared";
import { MAX_DIFF_LINES, unifiedDiff } from "./lineDiff.js";

const lf = (s: string): string => s.replace(/\r\n/g, "\n");
const tokens = (s: string): string[] => lf(s).match(/[^\n]*\n|[^\n]+$/g) ?? [];

/** unified diff を a に当てる (文脈・削除の行は、a と一致することも確かめる)。「\ No newline at end of file」は、直前の行の改行を外す */
function applyDiff(a: string, diff: string): string {
  const src = tokens(a);
  if (diff === "") return src.join(""); // 変更なし
  const rows = diff.split("\n");
  if (rows[rows.length - 1] === "") rows.pop();
  expect(rows[0]).toMatch(/^--- a\//);
  expect(rows[1]).toMatch(/^\+\+\+ b\//);
  const out: string[] = [];
  let at = 0; // src の次の行 (0 始まり)
  let i = 2;
  while (i < rows.length) {
    const h = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/.exec(rows[i]);
    expect(h, `ヘッダ: ${rows[i]}`).not.toBeNull();
    const aStart = Number(h![1]), aCount = Number(h![2]), bCount = Number(h![4]);
    const copyTo = aCount === 0 ? aStart : aStart - 1; // 行数 0 の開始は、直前の行番号
    expect(copyTo).toBeGreaterThanOrEqual(at);
    while (at < copyTo) out.push(src[at++]);
    i++;
    let seenA = 0, seenB = 0;
    let lastKind: " " | "-" | "+" | null = null;
    let lastIdx = -1; // out に積んだ最後の行 (+ と文脈) の位置
    while (i < rows.length && !rows[i].startsWith("@@")) {
      const row = rows[i];
      if (row.startsWith("\\ No newline")) {
        // 直前の行は、改行が無い行
        if (lastKind === "+" || lastKind === " ") out[lastIdx] = out[lastIdx].replace(/\n$/, "");
        if (lastKind === "-" || lastKind === " ") { /* a 側の行: src の側で改行が無いことを、下で一致の確認に使っている */ }
        i++; continue;
      }
      const kind = row[0] as " " | "-" | "+";
      const text = row.slice(1);
      const next = rows[i + 1]?.startsWith("\\ No newline") ? "" : "\n";
      if (kind === "+") { out.push(text + next); lastIdx = out.length - 1; seenB++; }
      else {
        expect(src[at], `a の ${at + 1} 行目と一致`).toBe(text + next);
        if (kind === " ") { out.push(src[at]); lastIdx = out.length - 1; seenB++; }
        at++; seenA++;
      }
      lastKind = kind;
      i++;
    }
    expect([seenA, seenB], `@@ の行数 ${rows.length}`).toEqual([aCount, bCount]);
  }
  while (at < src.length) out.push(src[at++]);
  return out.join("");
}

/** 行の並び → 文 (行の終わりの種類・最後の改行の有無をランダムに) */
function text(g: Gen, ls: string[]): string {
  const eol = g.pick(["\n", "\n", "\r\n"]);
  const body = ls.join(eol);
  return ls.length === 0 ? "" : g.bool(0.7) ? body + eol : body;
}

/** a と、a を少し直した b (行の追加・削除・入れ替え・同じ行の繰り返し。または全く別) */
function pair(g: Gen): { a: string; b: string } {
  const base = g.lines(g.pick([0, 3, 12, 40]), g.pick([2, 5, 20]));
  const edited = [...base];
  for (let n = g.int(0, 6); n > 0; n--) {
    const r = g.rand();
    const at = g.int(0, edited.length);
    if (r < 0.4) edited.splice(at, 0, ...g.lines(3, 4));
    else if (r < 0.7) edited.splice(at, g.int(1, 3));
    else if (edited.length > 1) { const j = g.int(0, edited.length - 1); [edited[at % edited.length], edited[j]] = [edited[j], edited[at % edited.length]]; }
  }
  const other = g.bool(0.1) ? g.lines(10, 5) : edited;
  return { a: text(g, base), b: g.bool(0.3) ? text(g, other) : text(g, other).replace(/\r\n/g, "\n") };
}

describe("unifiedDiff (性質の試験)", () => {
  it("差分を a に当てると b になる (改行は LF にそろう)", () => {
    forAll("差分を当てる", { seed: 301, runs: 400 }, pair, ({ a, b }) => {
      const d = unifiedDiff(a, b, "f.md");
      expect(d.tooLarge).toBe(false);
      expect(applyDiff(a, d.diff)).toBe(lf(b));
    });
  });
  it("同じなら差分は空で changed: false。違えば changed: true で差分がある", () => {
    forAll("同じ・違う", { seed: 302, runs: 400 }, pair, ({ a, b }) => {
      const same = lf(a) === lf(b);
      const d = unifiedDiff(a, b, "f.md");
      expect(d.changed).toBe(!same);
      expect(d.diff === "").toBe(same);
      const self = unifiedDiff(a, a, "f.md");
      expect(self).toEqual({ diff: "", tooLarge: false, changed: false });
      expect(unifiedDiff(a, lf(a), "f.md").changed).toBe(false); // 改行の種類だけの違いは、変更ではない
    });
  });
  it("行が多すぎるときは作らない (tooLarge)。changed は、それでも正しい", () => {
    forAll("多すぎる", { seed: 303, runs: 20 }, (g) => ({ n: MAX_DIFF_LINES + g.int(1, 50), tweak: g.bool() }), ({ n, tweak }) => {
      const a = Array.from({ length: n }, (_, i) => `l${i}\n`).join("");
      const b = tweak ? a.replace("l5\n", "L5\n") : a;
      const d = unifiedDiff(a, b, "f.md");
      expect(d).toEqual({ diff: "", tooLarge: true, changed: tweak });
    });
  });
});
