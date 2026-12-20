/**
 * 性質の試験 (ランダムな入力・種つき。#1557 の 35): shareStructure。落ちたら、種と入力が出る (@harmony/shared の forAll)。
 * - 結果は next と深く等しい (前の物を使い回しても、中身は next のまま)
 * - prev と next が深く等しければ、結果は prev そのもの
 * - 変わっていない部分木は、prev と同じ参照 (1 か所だけ変えたとき、その道の外は全部 prev の物)
 * - prev も next も書き換えない
 */
import { describe, expect, it } from "vitest";
import { cloneJson, deepEqualJson, forAll, type Gen } from "@harmony/shared";
import { shareStructure } from "./storyShare";

type Json = unknown;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** 作った JSON を、少しだけ直した物 (葉の置き換え・キーの追加と削除・配列の挿入・削除・並べ替え) */
function edit(g: Gen, v: Json): Json {
  const out = cloneJson(v);
  const nodes: Array<Record<string, unknown> | unknown[]> = [];
  const collect = (x: unknown) => { if (Array.isArray(x)) { nodes.push(x); x.forEach(collect); } else if (isObj(x)) { nodes.push(x); Object.values(x).forEach(collect); } };
  collect(out);
  for (let n = g.int(1, 3); n > 0 && nodes.length > 0; n--) {
    const node = g.pick(nodes);
    if (Array.isArray(node)) {
      const r = g.rand();
      if (r < 0.3) node.splice(g.int(0, node.length), 0, g.json(2));
      else if (r < 0.55 && node.length) node.splice(g.int(0, node.length - 1), 1);
      else if (r < 0.8 && node.length > 1) node.reverse();
      else if (node.length) node[g.int(0, node.length - 1)] = g.leaf();
    } else {
      const keys = Object.keys(node);
      const r = g.rand();
      if (r < 0.4 || keys.length === 0) node[g.pick(["k", "name", "x", g.word()])] = g.json(2);
      else if (r < 0.6) delete node[g.pick(keys)];
      else node[g.pick(keys)] = g.leaf();
    }
  }
  return out;
}

const pair = (g: Gen): { prev: Json; next: Json } => {
  const prev = g.json(4);
  return { prev, next: g.bool(0.15) ? g.json(4) : g.bool(0.2) ? cloneJson(prev) : edit(g, prev) };
};

describe("shareStructure (性質の試験)", () => {
  it("結果は next と深く等しい。prev も next も書き換えない", () => {
    forAll("next と等しい", { seed: 401, runs: 500 }, pair, ({ prev, next }) => {
      const p0 = JSON.stringify(prev), n0 = JSON.stringify(next);
      const r = shareStructure(prev, next);
      expect(deepEqualJson(r, next)).toBe(true);
      expect(JSON.stringify(prev)).toBe(p0);
      expect(JSON.stringify(next)).toBe(n0);
    });
  });

  it("prev と next が深く等しければ、結果は prev そのもの", () => {
    forAll("等しければ prev", { seed: 402, runs: 500 }, (g) => { const prev = g.json(4); return { prev, next: cloneJson(prev) }; }, ({ prev, next }) => {
      expect(shareStructure(prev, next)).toBe(prev);
    });
  });

  it("1 か所だけ変えたとき、その道の外の部分木は、すべて prev と同じ参照", () => {
    forAll("道の外は同じ参照", { seed: 403, runs: 500 }, (g) => {
      const prev = g.json(4);
      const next = cloneJson(prev);
      // 道: 葉まで、ランダムに下りる。最後の葉だけを、前と違う値にする
      const path: Array<string | number> = [];
      let cur: unknown = next;
      for (;;) {
        const kids: Array<string | number> = Array.isArray(cur) ? cur.map((_, i) => i) : isObj(cur) ? Object.keys(cur) : [];
        if (kids.length === 0 || g.bool(0.15)) break;
        const k = g.pick(kids);
        path.push(k);
        cur = (cur as Record<string | number, unknown>)[k];
      }
      return { prev, next, path, changeTo: `CHANGED-${g.word()}` };
    }, ({ prev, next, path, changeTo }) => {
      if (path.length === 0) return true; // 根だけ (葉を直す道が無い)
      // 道の終点を、前と違う値にする
      let holder: unknown = next;
      for (const k of path.slice(0, -1)) holder = (holder as Record<string | number, unknown>)[k];
      (holder as Record<string | number, unknown>)[path[path.length - 1]] = changeTo;
      const r = shareStructure(prev, next);
      expect(deepEqualJson(r, next)).toBe(true);
      // 道を下りながら、道に載らない子が prev と同じ参照か確かめる
      let rn: unknown = r, pn: unknown = prev;
      for (const k of path) {
        const kids = Array.isArray(rn) ? rn.map((_, i) => i) : Object.keys(rn as object);
        for (const c of kids) {
          if (c === k) continue;
          const rc = (rn as Record<string | number, unknown>)[c], pc = (pn as Record<string | number, unknown>)[c];
          if (pc !== undefined && deepEqualJson(rc, pc)) expect(rc, `道の外の ${String(c)}`).toBe(pc);
        }
        rn = (rn as Record<string | number, unknown>)[k];
        pn = (pn as Record<string | number, unknown>)[k];
      }
    });
  });

  it("配列は、id が同じ要素を、並べ替え・挿入・削除のあとも前の物のまま使い回す (id が重ならない配列)", () => {
    forAll("id で使い回す", { seed: 404, runs: 400 }, (g) => {
      const items = Array.from({ length: g.int(1, 8) }, (_, i) => ({ id: `s${i}`, body: g.json(2) }));
      const shuffled = [...items];
      for (let i = shuffled.length - 1; i > 0; i--) { const j = g.int(0, i); [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]; }
      const next = cloneJson(shuffled.filter(() => g.bool(0.8)));
      if (g.bool(0.5)) next.splice(g.int(0, next.length), 0, { id: "new", body: g.json(2) });
      return { prev: items, next };
    }, ({ prev, next }) => {
      const r = shareStructure(prev, next) as Array<{ id: string }>;
      expect(deepEqualJson(r, next)).toBe(true);
      for (const item of r) {
        const before = prev.find((p) => p.id === item.id);
        if (before) expect(item, `id ${item.id}`).toBe(before); // 中身が同じ (clone しただけ) なので、前の物
      }
    });
  });
});
