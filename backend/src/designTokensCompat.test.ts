/**
 * 見た目の決めごとと部品の意味の欄 (#1859) の、指示書・スキーマ・前の設計との食い違いの試験。
 *
 * 課題の最初の試し (前の版 = 欄と種類を知らない版で開いたとき) の結果を、新しい版の側の約束として固める:
 * - 前の版では、足した欄は schema-unknown-field、足した種類は schema-generic-kind の warning になった (止まらない)。
 *   新しい版では、欄と種類を使った見本 (household-budget) にスキーマの指摘が 1 件も出ない
 * - 欄を使わない同梱のサンプルは、指示書に新しい節も新しい書き添えも出ない (今までの指示書のまま)
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pickDesignTokens } from "@harmony/shared";
import { buildGenerationBrief } from "./generationBrief.js";
import { loadDesignInputFromRoot } from "./designInput.js";
import { collectSchemaIssues } from "./schemaIssues.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SAMPLES = fs.readdirSync(path.join(REPO, "examples")).filter((d) => fs.existsSync(path.join(REPO, "examples", d, "harmony.json")));
const HB = path.join(REPO, "examples", "household-budget");
const SEMANTIC = /\/ (空のとき|読み込み中:|長い文:|大事さ:)/;

describe("見た目の決めごと・部品の意味の欄 (#1859)", () => {
  it("欄と種類を使った見本 (household-budget) に、スキーマの指摘が出ない", async () => {
    const issues = await collectSchemaIssues(HB);
    const related = issues.filter((i) => /design-tokens|emptyText|emptyAction|loading|longText|maxLines|importance|見た目の決めごと/.test(`${i.message} ${i.detail ?? ""} ${i.section}`));
    expect(related).toEqual([]);
  });

  it("household-budget: 画面の指示書に「見た目の決めごと」の節と、部品の意味の書き添えが出る", async () => {
    const brief = await buildGenerationBrief(HB, { screenId: "transaction-list" });
    expect(brief).toContain("## 見た目の決めごと");
    expect(brief).toContain("design-tokens/HouseholdStyle");
    expect(brief).toContain("`--color-primary`");
    expect(brief).toContain("`--color-danger-soft`");
    expect(brief).toContain("npm run export:design-tokens");
    const layoutLine = (b: string, id: string) => {
      const start = b.indexOf("## 部品の並び");
      return b.slice(start, b.indexOf("\n## ", start + 1)).split("\n").find((l) => l.trimStart().startsWith(`- \`${id}\` `)) ?? "";
    };
    const line = layoutLine(brief, "transactionRows");
    expect(line).toContain("空のとき「まだ取引がありません");
    expect(line).toContain("次の操作のボタン「取引を入力する」 (→ 画面 `transaction-create`)");
    expect(line).toContain("読み込み中: 骨組み「取引を読み込んでいます」");
    expect(line).toContain("長い文: 1 行で切る");
    const report = await buildGenerationBrief(HB, { screenId: "monthly-report" });
    expect(layoutLine(report, "netBalance")).toContain("大事さ: 目立たせる");
  });

  for (const sample of SAMPLES.filter((s) => s !== "household-budget")) {
    it(`${sample}: 欄を使わないサンプルの指示書は、今までのまま (新しい節も書き添えも出ない)`, async () => {
      const root = path.join(REPO, "examples", sample);
      const { input } = await loadDesignInputFromRoot(root);
      expect(pickDesignTokens(input.genericDefinitions).def).toBeUndefined();
      for (const screen of input.screens.slice(0, 8)) {
        const brief = await buildGenerationBrief(root, { screenId: screen.id });
        expect(brief).not.toContain("## 見た目の決めごと");
        expect(brief).not.toMatch(SEMANTIC);
      }
    });
  }
});
