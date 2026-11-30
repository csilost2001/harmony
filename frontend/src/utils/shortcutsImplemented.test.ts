/**
 * ショートカットの一覧 (ヘルプ。utils/shortcuts.ts) と、実装の突き合わせ (改善提案 50 件 第 5 弾、#1611)。
 *
 * 一覧は手で書いているので、キーの処理を消した・変えたのに、一覧に残ることがある (押しても何も起きない項目が、ヘルプに出る)。
 * 文字のキー (Ctrl+K など) は、コードのどこにでも出てくるので機械では決められない。ここでは、確かめられるものだけを見る:
 * - 見分けやすいキー (F2・F6・F8・F10・F12・Insert・Backspace・PageUp / PageDown・Home・End・Delete) を使う項目は、そのキーの名前が、実装のどこかに書かれている
 * - 変えられるショートカット (bindId) は、台帳 (shortcutBindings.ts) にあり、実装がその id で受けている。台帳の項目は、一覧に載っている
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SHORTCUT_GROUPS } from "./shortcuts";
import { BINDABLE_SHORTCUTS } from "./shortcutBindings";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** 一覧・台帳そのものと、試験は、実装として数えない */
const NOT_IMPL = /(\.test\.tsx?$|[\\/]utils[\\/]shortcuts\.ts$|[\\/]utils[\\/]shortcutBindings\.ts$|[\\/]test[\\/])/;

function implementationText(): string {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!/\.tsx?$/.test(e.name) || NOT_IMPL.test(p)) continue;
      out.push(fs.readFileSync(p, "utf-8"));
    }
  };
  walk(SRC);
  return out.join("\n");
}
const impl = implementationText();

/** 一覧の表記 → 実装での書き方 (KeyboardEvent.key の値) */
const DISTINCT: Record<string, string[]> = {
  F2: ["F2"], F6: ["F6"], F8: ["F8"], F10: ["F10"], F12: ["F12"], Insert: ["Insert"], "または Insert": ["Insert"], Backspace: ["Backspace"],
  "PageUp / PageDown": ["PageUp", "PageDown"], Home: ["Home"], End: ["End"], Delete: ["Delete"],
};

describe("ショートカットの一覧と実装", () => {
  it("見分けやすいキーを使う項目は、そのキーの処理が実装にある", () => {
    const missing: string[] = [];
    let checked = 0;
    for (const g of SHORTCUT_GROUPS) {
      for (const e of g.entries) {
        for (const k of e.keys) {
          for (const name of DISTINCT[k] ?? []) {
            checked++;
            // "F8" / 'F8' / `F8` のどれかの形で、キーの名前として書かれている
            if (!new RegExp(`["'\`]${name}["'\`]`).test(impl)) missing.push(`${g.title}: ${e.keys.join("+")} — ${e.label.slice(0, 30)} (実装に "${name}" が無い)`);
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(10); // 一覧の形が変わって、何も確かめなくなっていないこと
    expect(missing).toEqual([]);
  });

  it("変えられるショートカット: 一覧の bindId は台帳にあり、台帳の項目は一覧に載っていて、実装がその id で受けている", () => {
    const inHelp = SHORTCUT_GROUPS.flatMap((g) => g.entries).filter((e) => e.bindId).map((e) => e.bindId as string);
    const ledger = BINDABLE_SHORTCUTS.map((b) => b.id);
    expect([...inHelp].sort()).toEqual([...ledger].sort());
    const notHandled = ledger.filter((id) => !new RegExp(`["'\`]${id}["'\`]`).test(impl));
    expect(notHandled).toEqual([]);
  });

  it("この検査が、消えた処理を見つけられる (実装に無いキーの名前は、無いと分かる)", () => {
    expect(/["'`]F19["'`]/.test(impl)).toBe(false);
    expect(/["'`]F8["'`]/.test(impl)).toBe(true);
  });
});
