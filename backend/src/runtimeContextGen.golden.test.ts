/**
 * 式の名前空間の読み替えの生成 (#1648) を、ai-skills/generate-code/golden-examples/runtime-context-nestjs の見本と照合し、
 * 生成した部品を読み込んで動かす。
 * 道具を意図して変えたあとは `UPDATE_GOLDEN=1 npm --prefix backend test -- runtimeContextGen` で書き直す。
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import ts from "typescript";
import { CALLER_CONTEXT_TS, generateRuntimeContext, type DesignDocInput } from "@harmony/shared";
import { afterAll, describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../ai-skills/generate-code/golden-examples");
const golden = join(root, "runtime-context-nestjs");
const design = (): DesignDocInput => JSON.parse(readFileSync(join(golden, "design.json"), "utf8")) as DesignDocInput;

const filesUnder = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesUnder(join(dir, e.name)) : [join(dir, e.name)]));

// 生成した settings.service.ts は @nestjs/common と PrismaService を読むので、仮の部品を添えた写しを動かす
const work = mkdtempSync(join(tmpdir(), "runtime-context-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));
const load = async <T>(rel: string): Promise<T> => {
  cpSync(join(golden, "generated"), work, { recursive: true });
  writeFileSync(join(work, "tsconfig.json"), JSON.stringify({ compilerOptions: { experimentalDecorators: true, target: "ES2022" } }));
  mkdirSync(join(work, "src/prisma"), { recursive: true });
  writeFileSync(join(work, "src/prisma/prisma.service.ts"), "export class PrismaService {}\n");
  mkdirSync(join(work, "node_modules/@nestjs/common"), { recursive: true });
  writeFileSync(join(work, "node_modules/@nestjs/common/package.json"), JSON.stringify({ name: "@nestjs/common", main: "index.js" }));
  writeFileSync(join(work, "node_modules/@nestjs/common/index.js"), "exports.Injectable = () => (target) => target;\n");
  return (await import(/* @vite-ignore */ pathToFileURL(join(work, rel)).href)) as T;
};

describe("generateRuntimeContext の見本", () => {
  it("見本の設計から、golden-examples/runtime-context-nestjs/generated と同じ出力になる (UPDATE_GOLDEN=1 で書き直す)", () => {
    const { files, uses, settings, standardFunctions, handwrittenFunctions, problems } = generateRuntimeContext(design());
    const out = join(golden, "generated");
    if (process.env.UPDATE_GOLDEN) {
      for (const f of files) { mkdirSync(dirname(join(out, f.path)), { recursive: true }); writeFileSync(join(out, f.path), f.content); }
    }
    expect(files.map((f) => f.path).sort()).toEqual(filesUnder(out).map((f) => relative(out, f)).sort());
    for (const f of files) expect(f.content, f.path).toBe(readFileSync(join(out, f.path), "utf8"));
    expect(files.filter((f) => f.writeOnce).map((f) => f.path)).toEqual(["src/common/fn.handwritten.ts"]);
    expect({ uses, settings, standardFunctions, handwrittenFunctions, problems }).toEqual({
      uses: { identity: true, request: true, setting: true, fn: true },
      settings: 5,
      standardFunctions: ["fill", "isJson", "jsonEnum", "jsonInt", "jsonNull", "jsonText", "randomDigits", "slug", "uuid"],
      handwrittenFunctions: ["hashPassword", "roleAtLeast"],
      problems: [],
    });
  });

  it("生成物は、e2e の雛形 (generate-tests の E2E_SPEC.md) と同じ ES2020 の lib・strict で型検査に通り、設定は目録の既定値の型で読める", async () => {
    await load("src/common/caller-context.ts");
    // Service の書き方 (SERVICE.md「式の名前空間の部品」) を真似た使い方
    writeFileSync(join(work, "src/usage.ts"), [
      "import { SettingsService } from './common/settings.service';",
      "import * as fn from './common/fn';",
      "import { callerFrom, requestHeadFrom, NO_REQUEST } from './common/caller-context';",
      "export async function run(service: SettingsService): Promise<string> {",
      "  const setting = await service.all();",
      "  const max: number = setting.retryMax + setting.agentProposePerCard;",
      "  const mode: string = setting.reviewMode;",
      "  const until: string | null = setting.usageTemporaryOpenUntil;",
      "  const head = requestHeadFrom({ method: 'GET', headers: {} });",
      "  const hashed: string = await fn.hashPassword('x');",
      "  return [max, mode, until, head.path, NO_REQUEST.method, callerFrom().kind, fn.slug('a', 3, 'x'), fn.fill('{{a}}', { a: 1 }), hashed].join(',');",
      "}",
    ].join("\n"));
    writeFileSync(join(work, "src/prisma/prisma.service.ts"), "export class PrismaService { setting!: { findMany(args: unknown): Promise<unknown[]> } }\n");
    writeFileSync(join(work, "node_modules/@nestjs/common/index.d.ts"), "export declare function Injectable(): ClassDecorator;\n");
    const files = filesUnder(join(work, "src")).filter((f) => f.endsWith(".ts"));
    const program = ts.createProgram(files, {
      strict: true, noEmit: true, target: ts.ScriptTarget.ES2020, lib: ["lib.es2020.d.ts"], module: ts.ModuleKind.CommonJS,
      moduleResolution: ts.ModuleResolutionKind.Node10, experimentalDecorators: true, types: ["node"], skipLibCheck: true,
      typeRoots: [join(dirname(fileURLToPath(import.meta.url)), "../../node_modules/@types")], ignoreDeprecations: "6.0",
    });
    const messages = ts.getPreEmitDiagnostics(program).map((d) => `${d.file ? relative(work, d.file.fileName) : ""}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`);
    expect(messages).toEqual([]);
  });

  it("signature に書いたコードは、生成物の中で実行されない (型に使える文字だけを写す。#1678 の再レビュー M1)", async () => {
    const payload = "inj(a: string): { a: string }; (function(){ (globalThis as Record<string, unknown>).__injectedRan = 'INJECTED-RAN' })(); export function zz(): { b: string }";
    const d = design();
    const fns = (d.flows[0] as unknown as { context: { catalogs: { functions: Record<string, unknown> } } }).context.catalogs.functions;
    fns.inj = { signature: payload, returnType: "object", description: "" };
    // 中括弧の型を 2 つ並べると、2 つ目が関数の本体になり、雛形の throw がモジュールの直下に残る (読み込むだけで例外。差し戻し 3 の N-a)
    fns.twoBraces = { signature: "twoBraces(a: string): { a: string } { }", returnType: "object", description: "" };
    fns.injArg = { signature: "injArg(a: { x: string }); (function(){ (globalThis as Record<string, unknown>).__injectedRan = 'INJECTED-ARG' })(); function q(b: string): string", returnType: "string", description: "" };
    const r = generateRuntimeContext(d);
    const dir = mkdtempSync(join(tmpdir(), "runtime-context-inj-"));
    try {
      for (const f of r.files) { mkdirSync(dirname(join(dir, f.path)), { recursive: true }); writeFileSync(join(dir, f.path), f.content); }
      // esbuild で読み込む (tsx・ts-node --transpile-only と同じく、型検査をしない)
      await import(/* @vite-ignore */ pathToFileURL(join(dir, "src/common/fn.handwritten.ts")).href);
      expect((globalThis as Record<string, unknown>).__injectedRan).toBeUndefined();
      expect(r.problems.filter((p) => p.includes("@fn.inj"))).not.toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      delete (globalThis as Record<string, unknown>).__injectedRan;
    }
  });

  it("ジョブの見本 (retail-runtime-nestjs) の caller-context.ts は、生成と同じ中身", () => {
    expect(readFileSync(join(root, "retail-runtime-nestjs/src/common/caller-context.ts"), "utf8")).toBe(CALLER_CONTEXT_TS);
  });

  it("設定: キーから作った名前で引け、DB に無いキーは目録の既定値で読む (null にならない)", async () => {
    const m = await load<{
      settingsFromRows: (rows: Array<{ key: string; value: unknown }>) => Record<string, unknown>;
      SETTING_KEYS: Record<string, string>;
      SettingsService: new (prisma: unknown) => { all(): Promise<Record<string, unknown>> };
    }>("src/common/settings.service.ts");
    expect(m.SETTING_KEYS.agentProposePerCard).toBe("agent.propose.perCard");
    const s = m.settingsFromRows([{ key: "retry.max", value: 5 }, { key: "review.mode", value: "\"auto\"" }, { key: "extra.newKey", value: true }]);
    expect({ ...s }).toEqual({ retryMax: 5, agentProposePerCard: 3, reviewMode: "auto", usageTemporaryOpenUntil: null, noticeText: "そのままの文", extraNewKey: true });
    // 設定のキーが __proto__ でも、表の外を書き換えない
    expect(Object.getPrototypeOf(m.settingsFromRows([{ key: "__proto__", value: "{\"x\":1}" }]))).toBe(null);
    const service = new m.SettingsService({ setting: { findMany: async () => [{ key: "agent.propose.perCard", value: 7 }] } });
    expect((await service.all()).agentProposePerCard).toBe(7);
  });

  it("標準の関数: uuid・slug (3 つ目の引数は何も残らないとき)・fill・jsonInt。手書きの関数は雛形のまま例外", async () => {
    const fn = await load<Record<string, (...a: unknown[]) => unknown>>("src/common/fn.ts");
    expect(fn.uuid()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(fn.slug("Fix: ログイン画面 の Bug!!", 24, "card")).toBe("fix-bug");
    expect(fn.slug("日本語だけ", 24, "card")).toBe("card");
    expect(fn.slug("a-very-long-title-that-is-cut", 10)).toBe("a-very-lon");
    expect(fn.fill("{{ n }} 件・{{missing}}・{{constructor}}", { n: 3 })).toBe("3 件・・");
    expect(fn.jsonInt("3", 0, 10)).toBe(true);
    expect(fn.jsonInt("3.5", 0, 10)).toBe(false);
    expect(fn.jsonInt("x", 0, 10)).toBe(false);
    // JSON として読める「文字」か (文字でない値は false。§4.6)
    expect([fn.isJson(null), fn.jsonNull(null), fn.jsonInt(5, 0, 10), fn.isJson(true)]).toEqual([false, false, false, false]);
    expect([fn.isJson("null"), fn.jsonNull("null"), fn.isJson(" 1 ")]).toEqual([true, true, true]);
    // 引数の確かめ: 空の候補は選べない・桁数は 0 以上の整数・物は JSON の文字にする
    expect([fn.jsonEnum('""', "a|"), fn.jsonEnum('"a"', "a|"), fn.jsonEnum('"b"', "a|b")]).toEqual([false, true, true]);
    expect(() => fn.randomDigits(2.7)).toThrow(RangeError);
    expect(() => fn.randomDigits(-1)).toThrow(RangeError);
    expect(fn.randomDigits(0)).toBe("");
    expect(fn.randomDigits(6)).toMatch(/^\d{6}$/);
    expect([fn.jsonText({ a: 1 }), fn.jsonText('a"b'), fn.jsonText(null), fn.jsonText(3)]).toEqual(['{\\"a\\":1}', 'a\\"b', "", "3"]);
    expect(() => fn.roleAtLeast({}, "writer")).toThrow("TODO(手書き): @fn.roleAtLeast");
    expect(readFileSync(join(golden, "generated/src/common/fn.handwritten.ts"), "utf8")).toContain("export function hashPassword(text: string): Promise<string> {");
  });

  it("要求の頭: Bearer のトークンは sha256 だけを持つ。要求の無い呼び出しは、どれも null", async () => {
    const c = await load<{
      requestHeadFrom: (req: unknown) => { tokenSha256: string | null; method: string | null; path: string | null };
      NO_REQUEST: unknown;
      systemContext: (n: string) => unknown;
    }>("src/common/caller-context.ts");
    const head = c.requestHeadFrom({ method: "post", url: "/api/cards?x=1", headers: { authorization: "Bearer tok-123" } });
    expect(head).toEqual({ tokenSha256: createHash("sha256").update("tok-123").digest("hex"), method: "POST", path: "/api/cards" });
    expect(c.requestHeadFrom({ headers: { authorization: "Basic abc" } })).toEqual({ tokenSha256: null, method: null, path: null });
    expect(c.NO_REQUEST).toEqual({ tokenSha256: null, method: null, path: null });
    expect(Object.isFrozen(c.NO_REQUEST)).toBe(true);
  });
});
