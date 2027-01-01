/**
 * 画面の生成の指示書の「部品の並び」(#1855): 同梱のサンプルの全画面で、レイアウトの部品の ID が全部、その画面の指示書に出る。
 * 項目に結ばない部品 (見出し・文・区画・ボタン) も出て、順と入れ子 (字下げ) が分かる。
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { walkLayout, type LayoutNode } from "@harmony/shared";
import { buildGenerationBrief } from "./generationBrief.js";
import { loadDesignInputFromRoot } from "./designInput.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SAMPLES = fs.readdirSync(path.join(REPO, "examples")).filter((d) => fs.existsSync(path.join(REPO, "examples", d, "harmony.json")));

describe("画面の生成の指示書: 部品の並び (#1855)", () => {
  it("サンプルがある", () => expect(SAMPLES.length).toBeGreaterThan(0));

  for (const sample of SAMPLES) {
    it(`${sample}: 全画面で、レイアウトの部品の ID が全部、指示書の「部品の並び」に出る`, async () => {
      const root = path.join(REPO, "examples", sample);
      const { input } = await loadDesignInputFromRoot(root);
      let checked = 0;
      for (const screen of input.screens) {
        const nodes = (screen.layout?.nodes ?? []) as LayoutNode[];
        if (!nodes.length) continue;
        const brief = await buildGenerationBrief(root, { screenId: screen.id });
        const start = brief.indexOf("## 部品の並び");
        expect(start, `${screen.id} に「部品の並び」が無い`).toBeGreaterThan(-1);
        const section = brief.slice(start, brief.indexOf("\n## ", start + 1));
        walkLayout(nodes, (n, _p, depth) => {
          checked++;
          // ID が、入れ子の深さどおりの字下げで出る
          expect(section, `${screen.id} の部品 ${n.id}`).toContain(`\n${"  ".repeat(depth)}- \`${n.id}\``);
        });
      }
      expect(checked).toBeGreaterThan(0);
    });
  }

  it("項目に結ばない部品 (見出し・文・区画・ボタン) は種類と言葉と強さ、項目に結んだ部品は項目を指すだけ", async () => {
    const root = path.join(REPO, "examples", "retail");
    const { input } = await loadDesignInputFromRoot(root);
    const screen = input.screens.find((s) => {
      let hit = false;
      walkLayout((s.layout?.nodes ?? []) as LayoutNode[], (n) => { if (n.type === "heading" && n.props?.text) hit = true; });
      return hit;
    });
    expect(screen).toBeDefined();
    const brief = await buildGenerationBrief(root, { screenId: screen!.id });
    const start = brief.indexOf("## 部品の並び");
    const section = brief.slice(start, brief.indexOf("\n## ", start + 1));
    walkLayout((screen!.layout?.nodes ?? []) as LayoutNode[], (n) => {
      const line = section.split("\n").find((l) => l.trimStart().startsWith(`- \`${n.id}\` `)) ?? "";
      if (n.type === "heading") expect(line).toContain(`「${n.props?.text}」`);
      if (n.itemRef) expect(line).toContain(`→ 項目 \`${n.itemRef}\``);
      if (n.type === "button" && n.props?.variant === "primary") expect(line).toContain(" 主");
    });
  });

  it("レイアウトの無い画面では出さない", async () => {
    const root = path.join(REPO, "examples", "retail");
    const { input } = await loadDesignInputFromRoot(root);
    const screen = input.screens.find((s) => !s.layout?.nodes?.length);
    if (!screen) return; // サンプルの全画面にレイアウトがある
    expect(await buildGenerationBrief(root, { screenId: screen.id })).not.toContain("## 部品の並び");
  });
});
