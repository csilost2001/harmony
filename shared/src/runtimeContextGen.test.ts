import { describe, expect, it } from "vitest";
import type { DesignDocInput } from "./designDocument.js";
import { generateRuntimeContext, prismaModelName, readSettingCatalog, settingTsType } from "./runtimeContextGen.js";
import { isSafeTypeText, normalizeSignature, parseSignature, tsTypeOf } from "./fnSignature.js";

type Fns = Record<string, { signature: string; returnType: string; description: string }>;
const flow = (id: string, exprs: string[], functions?: Fns) => ({
  meta: { id, name: id },
  ...(functions ? { context: { catalogs: { functions } } } : {}),
  actions: [{ id: "act-001", name: "a", trigger: "click", steps: exprs.map((e, i) => ({ id: `s${i}`, kind: "compute", description: "", expression: e })) }],
});
const settingTable = (physicalName = "setting") => ({
  id: "t-setting", physicalName,
  columns: [{ id: "c-key", physicalName: "key" }, { id: "c-value", physicalName: "value" }],
});
const seed = (rows: unknown[], tableId = "t-setting") => ({ kind: "seed-data", name: "SettingDefaults", tableId, rows });
const input = (over: Partial<DesignDocInput>): DesignDocInput => ({ project: { name: "p" }, screens: [], flows: [], tables: [], ...over }) as DesignDocInput;
const fnEntry = (signature: string): Fns[string] => ({ signature, returnType: "any", description: "" });
const file = (r: ReturnType<typeof generateRuntimeContext>, path: string) => r.files.find((f) => f.path === path)?.content;

describe("generateRuntimeContext (#1648)", () => {
  it("式に出ない名前空間の部品は作らない (報告だけ)", () => {
    const r = generateRuntimeContext(input({ flows: [flow("f", ["1 + 1"])] as never }));
    expect(r.files.map((f) => f.path)).toEqual(["runtime-context-report.md"]);
    expect(r.uses).toEqual({ identity: false, request: false, setting: false, fn: false });
  });

  it("@identity だけでも caller-context.ts を作る。@request の一覧に無い名前は知らせる", () => {
    const r = generateRuntimeContext(input({ flows: [flow("f", ["@identity.sub", "@request.headers"])] as never }));
    expect(r.files.map((f) => f.path)).toContain("src/common/caller-context.ts");
    expect(r.problems).toEqual(["@request.headers は読めません (名前は tokenSha256 / method / path)"]);
  });

  it("設定: 目録のキーから名前を作り、目録から作れない @setting.* と、同じ名前になるキーを知らせる", () => {
    const r = generateRuntimeContext(input({
      tables: [settingTable()] as never,
      genericDefinitions: [seed([{ key: "agent.propose.perCard", value: "3" }, { key: "agentPropose.perCard", value: "4" }])],
      flows: [flow("割り当て", ["@setting.agentProposePerCard", "@setting.proposePerCard"])] as never,
    }));
    expect(r.settings).toBe(1);
    expect(file(r, "src/common/settings.service.ts")).toContain("agentProposePerCard: 3,");
    expect(r.problems).toEqual([
      "設定のキー「agent.propose.perCard」と「agentPropose.perCard」が、同じ式の名前 @setting.agentProposePerCard になります。先のキーを既定にしました",
      "@setting.proposePerCard (割り当て) は設定の目録のキーから作れません。実行のときは null になります (check:design の警告と同じ)",
    ]);
  });

  it("設定の目録が無いのに @setting.* があれば知らせる。key / value の列が無いテーブルも知らせる", () => {
    expect(generateRuntimeContext(input({ flows: [flow("f", ["@setting.retryMax"])] as never })).problems)
      .toEqual(["式に @setting.* がありますが、設定の目録 (テーブル setting / settings の seed-data) がありません。設定を読む部品を生成しませんでした"]);
    const problems: string[] = [];
    expect(readSettingCatalog(input({ tables: [{ id: "t-setting", physicalName: "setting", columns: [{ physicalName: "name" }] }] as never, genericDefinitions: [seed([{ name: "x" }])] }), problems)).toBe(null);
    expect(problems[0]).toContain("key と value");
  });

  it("関数: 標準の名前で引数の数が合えば中身まで生成し、合わなければ手書きに回す。目録に無い @fn.* を知らせる", () => {
    const r = generateRuntimeContext(input({
      flows: [flow("f", ["@fn.uuid()", "@fn.slug(@t)", "@fn.maskSecrets(@x)", "@fn.unknownFn()"], {
        uuid: fnEntry("uuid(): string"),
        slug: fnEntry("slug(text: string): string"),
        maskSecrets: fnEntry("maskSecrets(text: string, keep?: integer): string"),
      })] as never,
    }));
    expect(r.standardFunctions).toEqual(["uuid"]);
    expect(r.handwrittenFunctions).toEqual(["maskSecrets", "slug"]);
    expect(r.problems).toEqual([
      "関数 @fn.slug は標準の関数 (slug(text: string, max: integer, fallback?: string): string) と引数の数が違うので、手書きに回しました",
      "@fn.unknownFn (f) が、どの処理フローの関数の目録 (context.catalogs.functions) にもありません",
    ]);
    expect(file(r, "src/common/fn.ts")).toContain("export {\n  maskSecrets,\n  slug,\n} from './fn.handwritten';");
    const hand = r.files.find((f) => f.path === "src/common/fn.handwritten.ts");
    expect(hand?.writeOnce).toBe(true);
    expect(hand?.content).toContain("export function maskSecrets(text: string, keep?: number): string {");
  });

  it("同じ関数の signature が処理フローで違えば知らせる (引数の名前の違いだけなら知らせない)", () => {
    const r = generateRuntimeContext(input({
      flows: [
        flow("a", ["@fn.roleAtLeast(@identity, 'x')"], { roleAtLeast: fnEntry("roleAtLeast(identity: object, min: string): boolean") }),
        flow("b", [], { roleAtLeast: fnEntry("roleAtLeast(who: object, role: string): boolean") }),
        flow("c", [], { roleAtLeast: fnEntry("roleAtLeast(who: object): boolean") }),
      ] as never,
    }));
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0]).toContain("「a」のものを使いました");
  });
});

describe("generateRuntimeContext の崩れやすい入力 (#1648 のレビュー)", () => {
  it("手書きの雛形: 省略できる引数のあとは省略できるものにし、予約語の引数に _ を付け、非同期の関数に注意を書く", () => {
    const r = generateRuntimeContext(input({
      flows: [flow("f", [], { save: fnEntry("save(path?: string, default: string): Promise<boolean>") })] as never,
    }));
    const hand = file(r, "src/common/fn.handwritten.ts") ?? "";
    expect(hand).toContain("export function save(path?: string, _default?: string): Promise<boolean> {");
    expect(hand).toContain("Service は await を付けて呼ぶ");
  });

  it("関数の名前が予約語なら生成せず知らせる", () => {
    const r = generateRuntimeContext(input({ flows: [flow("f", [], { delete: fnEntry("delete(id: string): void") })] as never }));
    expect(r.handwrittenFunctions).toEqual([]);
    expect(r.problems).toEqual(["関数 @fn.delete の名前は JavaScript の予約語なので、生成できません。目録の名前を変えてください"]);
  });

  it("注釈を閉じる文字・改行を、注釈の外へ出さない", () => {
    const r = generateRuntimeContext(input({
      tables: [settingTable()] as never,
      genericDefinitions: [{ ...seed([{ key: "a.b", value: "1" }]), name: "Defaults\nconst x = 1;" }],
      flows: [flow("f", [], { odd: { signature: "odd(): string", returnType: "string", description: "閉じる */ 文" } })] as never,
    }));
    expect(file(r, "src/common/fn.handwritten.ts")).toContain("閉じる * / 文");
    expect(file(r, "src/common/settings.service.ts")).toContain("(Defaults const x = 1;)");
  });

  it("設定のキー __proto__ も、既定値の表の自分の項目にする", () => {
    const r = generateRuntimeContext(input({ tables: [settingTable()] as never, genericDefinitions: [seed([{ key: "__proto__", value: "1" }])] }));
    expect(file(r, "src/common/settings.service.ts")).toContain('  ["__proto__"]: 1,');
  });

  it("説明の欄の @request は知らせない (式の欄だけを読む)", () => {
    const f = { ...flow("f", ["@request.method"]), meta: { id: "f", name: "f", description: "@request.headers は読まない" } };
    expect(generateRuntimeContext(input({ flows: [f] as never })).problems).toEqual([]);
  });
});

describe("差し戻しの指摘 (#1678 のレビュー)", () => {
  it("S2: 中括弧の型はそのまま写し (中の型の名前は直す)、写せない object は Record<string, any>", () => {
    expect(tsTypeOf("{ width: integer, height: integer, date: date }")).toBe("{ width: number, height: number, date: string }");
    expect(tsTypeOf("object")).toBe("Record<string, any>");
    expect(tsTypeOf("Promise<{ path: string, size: integer }>")).toBe("Promise<{ path: string, size: number }>");
    expect(tsTypeOf("{ a: number }[]")).toBe("{ a: number }[]");
  });

  it("S3: signature に返りの型が無ければ、目録の returnType を使う (非同期の注意も)", () => {
    const r = generateRuntimeContext(input({
      flows: [flow("f", [], { load: { signature: "load(id: string)", returnType: "Promise<string>", description: "" } })] as never,
    }));
    const hand = file(r, "src/common/fn.handwritten.ts") ?? "";
    expect(hand).toContain("export function load(id: string): Promise<string> {");
    expect(hand).toContain("Service は await を付けて呼ぶ");
  });

  it("S4: プロジェクト共通の目録 (catalogs/external.json) の関数も読む", () => {
    const r = generateRuntimeContext(input({
      projectCatalogs: { functions: { uuid: fnEntry("uuid(): string"), mask: fnEntry("mask(text: string): string") } },
      flows: [flow("f", ["@fn.uuid()", "@fn.mask(@x)"])] as never,
    }));
    expect([r.standardFunctions, r.handwrittenFunctions, r.problems]).toEqual([["uuid"], ["mask"], []]);
  });

  it("細かい 2・3: 式で 1 つの名前にならないキーと、精度が落ちる既定値を知らせる", () => {
    const r = generateRuntimeContext(input({
      tables: [settingTable()] as never,
      genericDefinitions: [seed([{ key: "a-b.c", value: "1" }, { key: "big.id", value: "9007199254740993" }])],
    }));
    expect(r.problems).toEqual([
      "設定のキー「a-b.c」から作った名前「a-bC」は、式では 1 つの名前として読めません (- などは演算子になる)。キーを英数字と . だけにしてください",
      "設定「big.id」の既定値 9007199254740993 は、数として読むと精度が落ちます (±2^53-1 の外)。文字の値 (引用符つき) にしてください",
    ]);
  });
});

describe("再レビューの指摘 (#1678 の 2 回目)", () => {
  it("M1: 型に使える文字でない型は写さず Record<string, any> にし、知らせる", () => {
    const payload = "{ a: string }; (function(){ console.log('INJECTED-RAN') })(); export function zz(): { b: string }";
    const seen: string[] = [];
    expect(tsTypeOf(payload, (t) => seen.push(t))).toBe("Record<string, any>");
    expect(seen).toEqual([payload]);
    expect(["{ a: string }\n; x", "a = b", "{ a: string ", "string; x", "{ a: 'x y' }", "`x`"].map((t) => isSafeTypeText(t))).toEqual([false, false, false, false, false, false]);
    expect(["{ a?: string; b: 'x' | \"y\" }", "Record<string, number>[]", "Promise<{ ok: boolean }>"].map((t) => isSafeTypeText(t))).toEqual([true, true, true]);
    const r = generateRuntimeContext(input({ flows: [flow("f", [], { inj: fnEntry(`inj(a: string): ${payload}`) })] as never }));
    // 注釈 (説明として残す signature。*/ は逃がしてある) の外には出ない
    const code = (file(r, "src/common/fn.handwritten.ts") ?? "").split("\n").filter((l) => !/^\s*(\/\/|\/\*\*)/.test(l));
    expect(code.filter((l) => l.includes("INJECTED-RAN"))).toEqual([]);
    expect(file(r, "src/common/fn.handwritten.ts")).toContain("export function inj(a: string): Record<string, any> {");
    expect(r.problems.some((p) => p.startsWith("関数 @fn.inj の返りの型「"))).toBe(true);
  });

  it("N-a: 一番外の型は 1 つ (中括弧の型を 2 つ並べたものは写さない。| でつないだものはよい)", () => {
    expect(["{ a: string } { }", "string string", "{ a: string } []x", "string[] { }"].map((t) => isSafeTypeText(t))).toEqual([false, false, false, false]);
    expect(["{ a: string } | { b: number }", "string[][]", "[string, number]", "Record<string, { a: string }[]>"].map((t) => isSafeTypeText(t))).toEqual([true, true, true, true]);
    const seen: string[] = [];
    expect(tsTypeOf("{ a: string } { }", (t) => seen.push(t))).toBe("Record<string, any>");
    expect(seen).toEqual(["{ a: string } { }"]);
  });

  it("N-b: 分からない総称型は <…> ごと any、typeof・keyof を含む型は any にし、知らせる", () => {
    const notes: string[] = [];
    const ty = (t: string) => tsTypeOf(t, (_, note) => notes.push(note ?? ""));
    expect(ty("Map<string, User>")).toBe("any");
    expect(ty("{ m: Map<string, User>, p: Promise<User>, r: Record<string, Tag[]> }")).toBe("{ m: any, p: Promise<any>, r: Record<string, any[]> }");
    expect(ty("Set<Promise<string>>[]")).toBe("any[]");
    expect(ty("typeof x")).toBe("any");
    expect(ty("{ k: keyof T }")).toBe("any");
    expect(ty("Date<string>")).toBe("any");
    expect(ty("Promise")).toBe("any");
    // 知らせは、<…> ごと・typeof / keyof で丸めたものだけ (ただの分からない名前 User は、黙って any。新 S1)
    expect(notes.length).toBe(7);
    expect(notes.every((n) => n.length > 0)).toBe(true);
    // 決まった名前だけの型は知らせない
    const quiet: string[] = [];
    tsTypeOf("Promise<Record<string, integer[]>>", (t) => quiet.push(t));
    expect(quiet).toEqual([]);
  });

  it("型の知らせに、引数の型か返りの型かを出す (差し戻し 4 の Nit)", () => {
    const r = generateRuntimeContext(input({ flows: [flow("f", [], { gen: fnEntry("gen(m: Map<string, User>, n: { a: string } { }): Map<string, User>") })] as never }));
    expect(r.problems.filter((p) => p.startsWith("関数 @fn.gen の"))).toEqual([
      "関数 @fn.gen の引数 m の型「Map<string, User>」: 分からない総称型 Map<…> は、<…> ごと any にしました",
      "関数 @fn.gen の引数 n の型「{ a: string } { }」は、型に使える文字・形 (英数字・_・空白・: , ; ? { } [ ] < > | と、引用符で囲んだ英数字。一番外の型は 1 つ) でないので、Record<string, any> にしました",
      "関数 @fn.gen の返りの型「Map<string, User>」: 分からない総称型 Map<…> は、<…> ごと any にしました",
    ]);
  });

  it("新 S1: 中括弧の中の分からない名前は any にし、項目の名前と文字の型は変えない", () => {
    expect(tsTypeOf("{ profile: User, tags: Tag[], date: date, kind: 'a' | 'b', when?: Date }")).toBe("{ profile: any, tags: any[], date: string, kind: 'a' | 'b', when?: Date }");
    expect(tsTypeOf("Identity")).toBe("any");
  });

  it("細かい 3: 返りの型の無い signature は、目録の returnType で比べる", () => {
    expect(normalizeSignature("noret(a: string)", "Promise<boolean>")).toBe(normalizeSignature("noret(b: string): Promise<boolean>", "any"));
    expect(normalizeSignature("noret(a: string)", "string")).not.toBe(normalizeSignature("noret(a: string): boolean"));
  });
});

describe("部品", () => {
  it("prismaModelName は PRISMA_SCHEMA.md の単数形の規則", () => {
    expect(["settings", "setting", "app_settings", "categories", "addresses", "statuses", "progress"].map(prismaModelName))
      .toEqual(["Setting", "Setting", "AppSetting", "Category", "Address", "Status", "Progress"]);
  });

  it("parseSignature と tsTypeOf", () => {
    expect(parseSignature("f(a: string, b?: integer, c: Record<string, number>): boolean")).toEqual({
      params: [{ name: "a", type: "string", optional: false }, { name: "b", type: "integer", optional: true }, { name: "c", type: "Record<string, number>", optional: false }],
      returnType: "boolean",
    });
    expect(parseSignature("not a signature")).toBe(null);
    expect(["string", "integer", "boolean", "object", "string[]", "void", "Promise<boolean>"].map((t) => tsTypeOf(t))).toEqual(["string", "number", "boolean", "Record<string, any>", "string[]", "void", "Promise<boolean>"]);
    expect([3, "x", true, null, [1], { a: 1 }].map(settingTsType)).toEqual(["number", "string", "boolean", "string | null", "unknown", "unknown"]);
  });
});
