/**
 * generate-code の雛形の小さな穴 (#1652) の検査。雛形のコードの塊を取り出して、実際に動かして確かめる。
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const SKILL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../ai-skills/generate-code");
const template = (name: string) => fs.readFileSync(path.join(SKILL, "templates/backend/typescript-nestjs", name), "utf8");

/** 雛形の中の、先頭のコメントが `// <file>` の typescript の塊 */
function block(markdown: string, file: string): string {
  const found = [...markdown.matchAll(/```typescript\n([\s\S]*?)```/g)].map((m) => m[1]).find((code) => code.startsWith(`// ${file}\n`));
  expect(found, `${file} の塊が雛形にある`).toBeDefined();
  return found!;
}

/** 塊を CommonJS にして、別の realm で動かす (BigInt.prototype の書き換えを、試験のプロセスに残さない) */
function run(code: string, modules: Record<string, unknown>): vm.Context {
  const js = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true } }).outputText;
  const context = vm.createContext({ exports: {}, require: (id: string) => modules[id], process: { env: {} } });
  vm.runInContext(js, context);
  return context;
}

describe("BigInt の JSON (#1652 の 1)", () => {
  const load = () =>
    run(block(template("PRISMA_SCHEMA.md"), "src/prisma/prisma.service.ts"), {
      "@nestjs/common": { Injectable: () => () => undefined },
      "@prisma/client": { PrismaClient: class {} },
    });

  it("prisma.service を読み込むだけで (main.ts を通らない単体の試験・ジョブでも)、bigint を JSON にできる", () => {
    expect(vm.runInContext("JSON.stringify({ id: 12n, total: -3n })", load())).toBe('{"id":12,"total":-3}');
  });

  it("境の値 ±(2^53-1) は数にし、2^53 は丸めも文字にもせず投げる", () => {
    const context = load();
    const evaluate = (code: string): unknown => vm.runInContext(code, context);
    expect(evaluate("JSON.stringify([9007199254740991n, -9007199254740991n])")).toBe("[9007199254740991,-9007199254740991]");
    expect(evaluate("exports.toSafeNumber(9007199254740991n)")).toBe(Number.MAX_SAFE_INTEGER);
    for (const value of ["9007199254740992n", "-9007199254740992n", "9007199254740993n"]) {
      expect(() => evaluate(`JSON.stringify({ id: ${value} })`), value).toThrow("number で正確に表せません");
      expect(() => evaluate(`exports.toSafeNumber(${value})`), value).toThrow("number で正確に表せません");
    }
  });
});

describe("入力の無い口の 400 (#1652 の 2)", () => {
  it("main.ts の ValidationPipe は forbidUnknownValues: false にする", async () => {
    let options: unknown;
    run(block(template("CONTROLLER.md"), "src/main.ts"), {
      "@nestjs/core": { NestFactory: { create: async () => ({ useGlobalPipes: () => undefined, listen: async () => undefined }) } },
      "@nestjs/common": { ValidationPipe: class { constructor(o: unknown) { options = o; } } },
      "./app.module": { AppModule: class {} },
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(options).toMatchObject({ transform: true, forbidUnknownValues: false });
  });

  it("inputs[] が無いアクションは Request DTO を作らない、と Controller の雛形と生成ファイル一覧に書く", () => {
    expect(template("CONTROLLER.md")).toMatch(/`inputs\[\]` が無いアクションは、Request DTO を作らず/);
    expect(fs.readFileSync(path.join(SKILL, "SKILL.md"), "utf8")).toMatch(/inputs\[\] が無いアクションには作らない/);
  });
});

describe("interval のジョブの最初の 1 回 (#1652 の 3)", () => {
  it("起動してから interval 後であること・すぐ要るときは startup のジョブ、と JOB.md に書く", () => {
    const row = template("JOB.md").split("\n").find((line) => line.startsWith("| `schedule.kind = interval`"));
    expect(row).toContain("最初の 1 回は、起動してから interval 後");
    expect(row).toContain("schedule.kind = startup");
  });
});
