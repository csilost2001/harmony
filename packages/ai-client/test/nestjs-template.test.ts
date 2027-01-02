/**
 * 生成のひな形 (ai-skills/generate-code/templates/backend/typescript-nestjs/AI_SERVICE.md) の AiRuntimeService を、
 * そのまま取り出して動かす。diary のタグ提案の設計 (catalog と工程) を使い、手元の HTTP サーバーに送る。
 *
 * - 送った中身に temperature が無い (effort と maxTokens は catalog のとおり)
 * - 答えが object.tags に入る
 * - 鍵が無いときは 503 AI_CREDENTIAL_MISSING、形が違うときは 502 AI_RESPONSE_FORMAT_VIOLATION
 *
 * @nestjs/common は、ここで使う形 (HttpException・Logger・デコレーター) だけを偽物にする。
 * 型検査: ひな形の 4 つの塊 (service・module・catalog・NestJS を使わない例) を、部品の型 (src/index.ts) で strict に検査する。
 */
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as part from "../src/index";
import { claudeMessage, startServer, type MockServer, type Reply } from "./helpers/server";

const ROOT = join(__dirname, "..", "..", "..");
const TEMPLATE = join(ROOT, "ai-skills", "generate-code", "templates", "backend", "typescript-nestjs", "AI_SERVICE.md");
const DIARY = join(ROOT, "examples", "diary", "harmony");
const KEY_ENV = "HARMONY_AI_CLIENT_TEMPLATE_TEST_KEY";

/** 文書の ```typescript の塊のうち、1 行目が marker のもの */
function codeBlock(md: string, marker: string): string {
  for (const m of md.matchAll(/```typescript\n([\s\S]*?)```/g)) if (m[1].startsWith(marker)) return m[1];
  throw new Error(`ひな形に ${marker} の塊がありません`);
}

class HttpException extends Error {
  constructor(
    readonly response: Record<string, unknown>,
    readonly status: number,
  ) {
    super(String(response.message ?? ""));
  }
  getStatus() {
    return this.status;
  }
  getResponse() {
    return this.response;
  }
}
const decorator = () => () => undefined;
const nestCommon = {
  HttpException,
  Inject: decorator,
  Injectable: decorator,
  Optional: decorator,
  Logger: class {
    debug() {}
    warn() {}
    log() {}
    error() {}
  },
};

function loadTemplate(): { AiRuntimeService: new (catalogs: unknown, store?: unknown) => { invoke(req: unknown): Promise<any> } } {
  const src = codeBlock(readFileSync(TEMPLATE, "utf8"), "// src/ai/ai-runtime.service.ts");
  const out = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true, emitDecoratorMetadata: false },
    reportDiagnostics: true,
  });
  expect(out.diagnostics ?? []).toEqual([]);
  const mod = { exports: {} as Record<string, unknown> };
  const req = (name: string) => {
    if (name === "@nestjs/common") return nestCommon;
    if (name === "@harmony/ai-client") return part;
    throw new Error(`ひな形が思わない依存を読んでいます: ${name}`);
  };
  new Function("require", "module", "exports", out.outputText)(req, mod, mod.exports);
  return mod.exports as never;
}

const NEST_COMMON_DTS = `export declare class HttpException extends Error { constructor(response: string | Record<string, unknown>, status: number); getStatus(): number; }
export declare function Inject(token: unknown): ParameterDecorator & PropertyDecorator;
export declare function Injectable(): ClassDecorator;
export declare function Optional(): ParameterDecorator;
export declare function Module(meta: unknown): ClassDecorator;
export declare class Logger { constructor(context: string); debug(m: string): void; warn(m: string): void; }
`;

describe("ひな形のコードの型検査", () => {
  it("4 つの塊が、部品の型で strict に通る (resolveJsonModule で ai-catalogs.json を読む)", () => {
    const md = readFileSync(TEMPLATE, "utf8");
    const dir = mkdtempSync(join(tmpdir(), "ai-template-"));
    try {
      mkdirSync(join(dir, "src", "ai"), { recursive: true });
      mkdirSync(join(dir, "node_modules", "@nestjs", "common"), { recursive: true });
      writeFileSync(join(dir, "node_modules", "@nestjs", "common", "index.d.ts"), NEST_COMMON_DTS);
      const files = {
        "src/ai/ai-runtime.service.ts": codeBlock(md, "// src/ai/ai-runtime.service.ts"),
        "src/ai/ai.module.ts": codeBlock(md, "// src/ai/ai.module.ts"),
        "src/ai/ai-catalog.service.ts": codeBlock(md, "// src/ai/ai-catalog.service.ts"),
        "src/suggest-tags.ts": codeBlock(md, "import { createAiClient, isAiError, resolveModelEndpoint"),
      };
      for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, f), text);
      // 生成時に merge して書く catalog の形 (diary の目録)
      const ext = JSON.parse(readFileSync(join(DIARY, "catalogs", "external.json"), "utf8"));
      writeFileSync(join(dir, "src", "ai-catalogs.json"), JSON.stringify({ modelEndpoints: ext.modelEndpoints, secrets: ext.secrets ?? {} }));
      const program = ts.createProgram(
        Object.keys(files).map((f) => join(dir, f)),
        {
          strict: true,
          noEmit: true,
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.CommonJS,
          moduleResolution: ts.ModuleResolutionKind.Node10,
          ignoreDeprecations: "6.0",
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
          resolveJsonModule: true,
          skipLibCheck: true,
          types: ["node"],
          typeRoots: [join(__dirname, "..", "node_modules", "@types")],
          paths: { "@harmony/ai-client": [join(__dirname, "..", "src", "index.ts")] },
        },
      );
      const diags = ts.getPreEmitDiagnostics(program).map((d) => `${d.file ? d.file.fileName.slice(dir.length) : ""}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`);
      expect(diags).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** 設計の工程の `@inputs.<名前>` を値に置き換える (生成する業務 Service がすること) */
const fill = (text: string, inputs: Record<string, string>) => text.replace(/@inputs\.(\w+)/g, (_, k) => inputs[k] ?? "");

describe("NestJS のひな形 AiRuntimeService (diary のタグ提案)", () => {
  let server: MockServer;
  let reply: (i: number) => Reply;
  const external = JSON.parse(readFileSync(join(DIARY, "catalogs", "external.json"), "utf8"));
  const flow = JSON.parse(readFileSync(join(DIARY, "process-flows", "ai-tag-suggest.json"), "utf8"));
  const step = flow.actions.flatMap((a: { steps: any[] }) => a.steps).find((s: { kind: string }) => s.kind === "aiCall");
  const { AiRuntimeService } = loadTemplate();

  beforeAll(async () => {
    server = await startServer((_, i) => reply(i));
  });
  afterAll(() => server.close());
  beforeEach(() => {
    server.received.length = 0;
    process.env[KEY_ENV] = "sk-ant-test-template";
  });

  const service = () =>
    new AiRuntimeService({
      // 設計の catalog のまま。送り先だけ手元のサーバーにする
      resolveModelEndpoint: (ref: string) => (external.modelEndpoints[ref] ? { ...external.modelEndpoints[ref], endpoint: server.url } : undefined),
      resolveSecret: (key: string) => (key === "anthropicApiKey" ? { source: "env", name: KEY_ENV } : undefined),
    });
  const request = () => {
    const inputs = { title: "京都の旅", body: "清水寺と伏見稲荷を歩いた。", existingTags: "[]" };
    return {
      modelRef: step.modelRef,
      messages: step.messages.map((m: { role: string; content: string }) => ({ role: m.role, content: fill(m.content, inputs) })),
      responseFormat: step.responseFormat,
      inferenceParameters: step.parameters,
      purpose: "tag-suggest",
    };
  };
  const tags = { tags: [{ slug: "kyoto-travel", name: "京都旅行", confidence: 0.9 }] };

  it("送った中身に temperature が無く、答えが object.tags に入る", async () => {
    reply = () => ({ body: claudeMessage(JSON.stringify(tags)) });
    const r = await service().invoke(request());
    expect(r.object).toEqual(tags);
    expect(r.finishReason).toBe("end_turn");
    expect(r.usage).toEqual({ inputTokens: expect.any(Number), outputTokens: expect.any(Number) });
    expect(server.received).toHaveLength(1);
    const body = server.received[0].body;
    expect(server.received[0].path).toBe("/v1/messages");
    expect(body).not.toHaveProperty("temperature");
    expect(body).not.toHaveProperty("top_p");
    expect(body).not.toHaveProperty("top_k");
    expect(body.model).toBe("claude-opus-5-6");
    expect(body.max_tokens).toBe(16000);
    expect(body.output_config.effort).toBe("low");
    expect(body.output_config.format.type).toBe("json_schema");
    expect(body.system).toContain("タグ付け専門家");
    expect(body.messages[0].content).toContain("清水寺");
  });

  it("工程の parameters が目録の defaults より優先され、temperature は送られない", async () => {
    reply = () => ({ body: claudeMessage(JSON.stringify(tags)) });
    await service().invoke({ ...request(), inferenceParameters: { temperature: 0.2, maxTokens: 800 } });
    const body = server.received[0].body;
    expect(body.max_tokens).toBe(800);
    expect(body.output_config.effort).toBe("low"); // 工程に無い欄は目録のまま
    expect(body).not.toHaveProperty("temperature");
  });

  it("鍵が無いときは 503 AI_CREDENTIAL_MISSING (送らない)", async () => {
    delete process.env[KEY_ENV];
    reply = () => ({ body: claudeMessage(JSON.stringify(tags)) });
    const e = await service().invoke(request()).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(HttpException);
    expect((e as HttpException).status).toBe(503);
    expect((e as HttpException).response).toMatchObject({ code: "AI_CREDENTIAL_MISSING", aiErrorCode: "missing_key" });
    expect(server.received).toHaveLength(0);
  });

  it("聞き直しても形が違うときは 502 AI_RESPONSE_FORMAT_VIOLATION (issues 付き)", async () => {
    reply = () => ({ body: claudeMessage(JSON.stringify({ tags: [{ slug: "Kyoto Travel", name: "京都旅行" }] })) });
    const e = await service().invoke(request()).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(HttpException);
    expect((e as HttpException).status).toBe(502);
    expect((e as HttpException).response).toMatchObject({ code: "AI_RESPONSE_FORMAT_VIOLATION", aiErrorCode: "invalid_output" });
    expect(((e as HttpException).response.issues as unknown[]).length).toBeGreaterThan(0);
    expect(server.received).toHaveLength(2); // 1 回だけ聞き直す
  });

  it("提供元の失敗は 502 AI_API_ERROR、上限は 429 AI_LIMIT_REACHED、tools は 501 で送らない", async () => {
    reply = () => ({ status: 400, body: { type: "error", error: { type: "invalid_request_error", message: "bad" } } });
    const e1 = (await service().invoke(request()).catch((x: unknown) => x)) as HttpException;
    expect([e1.status, e1.response.code, e1.response.aiErrorCode]).toEqual([502, "AI_API_ERROR", "rejected"]);

    reply = () => ({ status: 402, body: { type: "error", error: { type: "billing_error", message: "limit" } } });
    const e2 = (await service().invoke(request()).catch((x: unknown) => x)) as HttpException;
    expect([e2.status, e2.response.code]).toEqual([429, "AI_LIMIT_REACHED"]);

    server.received.length = 0;
    const e3 = (await service()
      .invoke({ ...request(), tools: [{ kind: "functionRef", ref: "x" }] })
      .catch((x: unknown) => x)) as HttpException;
    expect([e3.status, e3.response.code]).toEqual([501, "AI_FEATURE_NOT_SUPPORTED"]);
    expect(server.received).toHaveLength(0);

    const e4 = (await service().invoke({ ...request(), modelRef: "noSuchModel" }).catch((x: unknown) => x)) as HttpException;
    expect([e4.status, e4.response.code]).toEqual([500, "UNKNOWN_MODEL_REF"]);
  });
});
