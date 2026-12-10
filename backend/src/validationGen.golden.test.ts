/**
 * 入力の検証の生成 (#1647) を、ai-skills/generate-code/golden-examples/validation-nestjs の見本と照合する。
 * 道具を意図して変えたあとは `UPDATE_GOLDEN=1 npm --prefix backend test -- validationGen` で書き直す。
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { generateValidation, type DesignDocInput } from "@harmony/shared";
import { describe, expect, it } from "vitest";

const golden = join(dirname(fileURLToPath(import.meta.url)), "../../ai-skills/generate-code/golden-examples/validation-nestjs");
const design = (): DesignDocInput => JSON.parse(readFileSync(join(golden, "design.json"), "utf8")) as DesignDocInput;

const filesUnder = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesUnder(join(dir, e.name)) : [join(dir, e.name)]));

describe("generateValidation の見本", () => {
  it("見本の設計から、golden-examples/validation-nestjs/generated と同じ出力になる (UPDATE_GOLDEN=1 で書き直す)", () => {
    const { files, dtos, screens, manual, problems } = generateValidation(design());
    const out = join(golden, "generated");
    if (process.env.UPDATE_GOLDEN) {
      for (const f of files) { mkdirSync(dirname(join(out, f.path)), { recursive: true }); writeFileSync(join(out, f.path), f.content); }
    }
    expect(files.map((f) => f.path).sort()).toEqual(filesUnder(out).map((f) => relative(out, f)).sort());
    for (const f of files) expect(f.content, f.path).toBe(readFileSync(join(out, f.path), "utf8"));
    expect({ dtos, screens, manual, problems }).toEqual({ dtos: 3, screens: 1, manual: 3, problems: [] });
  });

  it("画面の確かめ: 必須・長さ・範囲・列挙・形を、項目の ID ごとに返す", async () => {
    // 生成物そのものを読み込んで動かす (型検査の範囲の外なので、道は組み立てて渡す)
    const file = pathToFileURL(join(golden, "generated/frontend/validation/card-form.validation.ts")).href;
    const { checkSaveClick, checkItems } = (await import(/* @vite-ignore */ file)) as Record<"checkSaveClick" | "checkItems", (v: Record<string, unknown>) => Record<string, string>>;
    expect(checkSaveClick({ title: "題", kind: "work", priority: "3", branch: "feat/x" })).toEqual({});
    expect(checkSaveClick({ title: "", kind: "other", priority: "6", branch: "A B" })).toEqual({
      title: "題を入力してください",
      kind: "種類は work / research / bug のどれかにしてください",
      priority: "優先度は 1 から 5 まで",
      branch: "ブランチの形式が正しくありません",
    });
    expect(checkSaveClick({ title: "a".repeat(201), kind: "bug", priority: "1.5" })).toEqual({ title: "題は 200 文字まで", priority: "優先度は整数で入力してください" });
    // サロゲートペアは 1 文字に数える (class-validator の MaxLength と同じ)
    expect(checkSaveClick({ title: "𠮷".repeat(200), kind: "bug" })).toEqual({});
    // 処理に渡さない項目は、画面項目の制約だけを確かめる
    expect(checkItems({ memo: "12345678901" })).toEqual({ memo: "控えは 10 文字までです" });
  });
});
