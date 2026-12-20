/**
 * 性質の試験 (ランダムな入力・種つき。#1557 の 35): 応答の伏せ字 (applyResponseRedaction)。落ちたら、種と入力が出る (propertyTest.ts)。
 * - 秘密らしい名前 + 区切り + ランダムな値を差し込んだ行は、preset (secretLike・secretAssign) × scope (line・match) のどの組み合わせでも、値が出力に残らない
 * - preset を省いた・型 (patterns) の無い宣言は、文を変えない
 */
import { describe, expect, it } from "vitest";
import { applyResponseRedaction, type ResponseRedaction } from "./responseRedaction.js";
import { forAll, type Gen } from "./propertyTest.js";

/** 名前: 秘密らしい語で終わる (secretLike は語を含む行を丸ごと、secretAssign は名前 + 区切り + 値の行を伏せる) */
const NAMES = ["password", "passwd", "PASSWORD", "secret", "client_secret", "apiKey", "api_key", "access_token", "accessToken", "TOKEN", "auth_token", "private_key", "db.password", "$secret", "--password", "X-Api-Key", "Authorization", "Cookie", "Set-Cookie", "pass"];
/** 日本語の名前 (パスワード・暗証番号と同じ意味の語。「トークン」「鍵」は入れない) */
const JA_NAMES = ["パスワード", "パスコード", "パスフレーズ", "暗証番号", "暗証コード", "合言葉", "秘密鍵"];
const SEPARATORS = ["=", ": ", " = ", ":", " : ", "=>", " := ", "：", "=\"", "＝", " ＝ ", "： "];
/** 値: 前後の文には出ない文字 (Z・Q) を先頭に付けた、長さの違う英数字。出力に残っていれば、伏せ漏れ */
const secretValue = (g: Gen): string => `ZQ${g.word(6, 24).replace(/[-.]/g, "x")}Q${g.int(0, 9999)}`;
/** 前後の文: 日本語・小文字の語・記号。Z・Q・秘密らしい語は含まない */
const sentence = (g: Gen): string => Array.from({ length: g.int(0, 5) }, () => g.pick(["これは", "説明の文", "です。", "status", "ok", "result", "(1)", "[a]", "—", "😀", "line", "count 3", ""])).join(" ");

/** 名前の書き方: そのまま・引用符で囲む (JSON のキー・全角の区切りが引用符のあとに来る形) */
const quoteName = (g: Gen, name: string): string => g.pick([name, name, `"${name}"`, `'${name}'`, `「${name}」`, `『${name}』`, `**${name}**`, `__${name}__`, `\`${name}\``]);
/** 区切りの前後に、全角の空白を挟む (パスワード　：　値) */
const pad = (g: Gen, sep: string): string => (g.bool(0.25) ? `\u3000${sep}\u3000` : sep);
/** 値を括弧で囲む (内側に空白があってもよい): 名前『値』・名前（値）・名前「値」 */
const wrap = (g: Gen, v: string): string => { const [o, c] = g.pick([["「", "」"], ["『", "』"], ["（", "）"]]); const sp = g.bool(0.3) ? " " : ""; return `${o}${sp}${v}${sp}${c}`; };

interface Case { before: string[]; name: string; sep: string; value: string; after: string; lines: string[]; at: number; text: string }
function makeCase(g: Gen): Case {
  const before = Array.from({ length: g.int(0, 3) }, () => sentence(g));
  const value = secretValue(g);
  const prefix = g.pick(["", "  ", "export ", "- ", "\t", "{ "]);
  const form = g.int(0, 4);
  // 0〜1: 英語の名前 + 区切り + 値 (名前は引用符で囲むこともある) / 2: 日本語の名前 + 区切り + 値 / 3: JSON の文字の 1 行 / 4: 名前のすぐあとの「値」
  let core: string;
  let name: string;
  let sep: string;
  if (form <= 1) { name = g.pick(NAMES); sep = g.pick(SEPARATORS); core = `${quoteName(g, name)}${pad(g, sep)}${value}`; }
  else if (form === 2) { name = g.pick(JA_NAMES); sep = g.pick(["：", ": ", "＝", "=", " ： "]); core = g.bool(0.3) ? `${quoteName(g, name)}${sep}${wrap(g, value)}` : `${quoteName(g, name)}${pad(g, sep)}${value}`; }
  else if (form === 3) { name = g.pick(["Cookie", "Set-Cookie", "Authorization", "password", ...JA_NAMES]); sep = g.pick([": ", "：", " : "]); core = `"${name}"${sep}"${value}"`; }
  else { name = g.pick([...JA_NAMES, "password", "token", "secret", "Cookie", "Authorization", "pass"]); sep = g.pick(["", "は", " ", "：", ": ", "＝"]); core = `${name}${sep}${wrap(g, value)}`; }
  const secretLine = `${prefix}${core}${g.pick(["", "\"", " ;", ",", "です"])}${g.bool(0.5) ? ` ${sentence(g)}` : ""}`;
  const after = sentence(g);
  const lines = [...before, secretLine, after];
  return { before, name, sep, value, after, lines, at: before.length, text: lines.join(g.pick(["\n", "\n", "\r\n"])) };
}

const COMBOS: ResponseRedaction[] = (["secretLike", "secretAssign"] as const).flatMap((preset) => (["line", "match"] as const).map((scope) => ({ preset, scope })));

describe("applyResponseRedaction (性質の試験)", () => {
  for (const r of COMBOS) {
    it(`preset ${r.preset} × scope ${r.scope}: 秘密らしい名前 + 区切り + 値の行の、値が出力に残らない`, () => {
      forAll(`${r.preset}/${r.scope}`, { seed: 201 }, makeCase, (c) => {
        const out = applyResponseRedaction(c.text, r);
        expect(typeof out).toBe("string");
        expect(out as string, `値 ${c.value} が残っている`).not.toContain(c.value);
        // 値を含まない行 (前後の文) は、そのまま残る (伏せすぎない)
        expect(out as string).toContain(c.after === "" ? "" : c.after);
      });
    });
    it(`preset ${r.preset} × scope ${r.scope}: JSON の欄の名前が秘密のとき、入れ子の中の値も伏せる`, () => {
      forAll(`${r.preset}/${r.scope}/json`, { seed: 202 }, (g) => ({ name: g.pick(["password", "apiKey", "access_token", "client_secret"]), value: secretValue(g), depth: g.int(0, 3), keep: sentence(g) }), (c) => {
        let body: unknown = { [c.name]: c.value, note: c.keep };
        for (let i = 0; i < c.depth; i++) body = { level: i, items: [body, { other: "x" }] };
        const out = JSON.stringify(applyResponseRedaction(body, r));
        expect(out).not.toContain(c.value);
      });
    });
  }

  it("preset を省いた・型の無い宣言は、文を変えない (どんな文でも)", () => {
    const declarations: Array<ResponseRedaction | undefined> = [undefined, {}, { scope: "match" }, { scope: "line" }, { ignoreCase: true }, { replacement: "XX" }, { patterns: [] }, { patterns: [""] }, { terminal: false }, { fields: ["a.b"] }];
    forAll("宣言なし", { seed: 203 }, (g) => ({ text: g.bool(0.5) ? makeCase(g).text : g.string(120), json: g.json(3) }), ({ text, json }) => {
      for (const d of declarations) {
        expect(applyResponseRedaction(text, d)).toBe(text);
        expect(applyResponseRedaction(json, d)).toEqual(json);
      }
    });
  });

  it("自分の型 (patterns) の合った所だけを置き換える (scope: match)。合わない文は変えない", () => {
    forAll("patterns", { seed: 204 }, (g) => ({ value: secretValue(g), before: sentence(g), after: sentence(g) }), ({ value, before, after }) => {
      const text = `${before}\nid-${value}-end\n${after}`;
      const out = applyResponseRedaction(text, { patterns: ["id-ZQ\\w+-end"], scope: "match", replacement: "<R>" }) as string;
      expect(out).not.toContain(value);
      expect(out).toBe(`${before}\n<R>\n${after}`);
      expect(applyResponseRedaction(`${before}\n${after}`, { patterns: ["id-ZQ\\w+-end"], scope: "match" })).toBe(`${before}\n${after}`);
    });
  });
});
