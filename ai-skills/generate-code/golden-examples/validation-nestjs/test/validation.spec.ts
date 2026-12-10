// 生成した DTO と ValidationPipe の振る舞いの試験 (jest + ts-jest。tsconfig は experimentalDecorators と emitDecoratorMetadata が true (NestJS の既定))
import { Controller, Post, ValidationPipe } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { validateSync } from "class-validator";
import { createValidationPipe, RequestInput } from "../generated/backend/common/validation-pipe";
import { CardSaveAct001RequestDto } from "../generated/backend/card-save/dto/card-save-act-001-request.dto";
import { CardSaveAct002RequestDto } from "../generated/backend/card-save/dto/card-save-act-002-request.dto";
import { CardSaveAct003RequestDto } from "../generated/backend/card-save/dto/card-save-act-003-request.dto";

const run = (metatype: new () => object, value: unknown, type: "body" | "query" = "body") =>
  createValidationPipe().transform(value, { type, metatype });
const replyOf = async (metatype: new () => object, value: unknown, type: "body" | "query" = "body") => {
  try {
    await run(metatype, value, type);
    return { status: 0, body: {} as Record<string, unknown> };
  } catch (e) {
    const error = e as { getResponse(): Record<string, unknown>; getStatus(): number };
    return { status: error.getStatus(), body: error.getResponse() };
  }
};
/** 誤りの欄と理由 (設計の本文の details か errors か fieldErrors) */
const errorsOf = async (metatype: new () => object, value: unknown, type: "body" | "query" = "body") => {
  const { body } = await replyOf(metatype, value, type);
  return (body.details ?? body.errors ?? body.fieldErrors ?? {}) as Record<string, string>;
};

describe("生成した DTO", () => {
  const ok = { projectId: 1, title: "題", kind: "work" };

  it("正しい値と、任意の項目の省略を通す", async () => {
    await expect(errorsOf(CardSaveAct001RequestDto, ok)).resolves.toEqual({});
    await expect(errorsOf(CardSaveAct001RequestDto, { ...ok, branch: "", priority: null, dependsOn: [1, 2, 3] })).resolves.toEqual({});
  });

  it("必須・長さ・列挙・範囲・形・型の誤りを、欄ごとの理由で返す", async () => {
    await expect(errorsOf(CardSaveAct001RequestDto, { projectId: "x", kind: "other", priority: 6, branch: "A B", dependsOn: [1, 2, 3, 4] })).resolves.toEqual({
      projectId: "projectIdは整数で指定してください",
      title: "題を入力してください",
      kind: "kindは work / research / bug のどれかにしてください",
      priority: "優先度は 1 から 5 まで",
      branch: "branchの形式が正しくありません",
      dependsOn: "先に済ませるカードは 3 件まで",
    });
    await expect(errorsOf(CardSaveAct001RequestDto, { ...ok, title: "a".repeat(201) })).resolves.toEqual({ title: "題は 200 文字まで" });
  });

  it("NG の応答は、設計の NG の道の status と本文で返す", async () => {
    await expect(replyOf(CardSaveAct001RequestDto, { projectId: 1, title: "題" })).resolves.toEqual({
      status: 400,
      body: { code: "VALIDATION_ERROR", message: "入力値が不正です。", details: { kind: "kindは必須です" } },
    });
    await expect(replyOf(CardSaveAct003RequestDto, { cardId: "x" })).resolves.toEqual({ status: 422, body: { errors: { cardId: "cardIdは整数で指定してください" } } });
    // 設計に本文の定義が無いときは { fieldErrors }
    await expect(replyOf(CardSaveAct002RequestDto, { limit: "0" }, "query")).resolves.toEqual({ status: 400, body: { fieldErrors: { limit: "件数は 1 から 100 まで" } } });
  });

  it("multipart: 文字列の値は型を直し、ファイルは本文に無くても通す", async () => {
    await expect(run(CardSaveAct003RequestDto, { cardId: "3" })).resolves.toMatchObject({ cardId: 3 });
    // condition が「null でないとき」だけの rules は、空文字も確かめる
    await expect(errorsOf(CardSaveAct003RequestDto, { cardId: "3", caption: "" })).resolves.toEqual({ caption: "説明は 2 文字以上" });
  });

  it("任意の欄の空文字は、未指定と見なす", async () => {
    await expect(run(CardSaveAct001RequestDto, { projectId: 1, title: "題", kind: "work", priority: "", branch: "" })).resolves.toMatchObject({ priority: undefined, branch: "" });
  });

  it("パスの値と本文を合わせて確かめる (RequestInput)", async () => {
    @Controller("api/projects/:projectId/cards")
    class CardsController {
      @Post()
      create(@RequestInput() dto: CardSaveAct001RequestDto) {
        return dto;
      }
    }
    const module = await Test.createTestingModule({ controllers: [CardsController] }).compile();
    const app = module.createNestApplication();
    app.useGlobalPipes(createValidationPipe());
    await app.listen(0);
    const post = async (path: string, body: unknown) => {
      const res = await fetch(`${await app.getUrl()}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    try {
      await expect(post("/api/projects/7/cards", { title: "題", kind: "work" })).resolves.toEqual({ status: 201, body: { projectId: 7, title: "題", kind: "work" } });
      await expect(post("/api/projects/abc/cards", { title: "題", kind: "work", projectId: 1 })).resolves.toEqual({
        status: 400,
        body: { code: "VALIDATION_ERROR", message: "入力値が不正です。", details: { projectId: "projectIdは整数で指定してください" } },
      });
    } finally {
      await app.close();
    }
  });

  it("欄の無い DTO (入力の無い口) は 400 にしない (#1652)", async () => {
    class EmptyDto {}
    await expect(run(EmptyDto, {}, "query")).resolves.toBeInstanceOf(EmptyDto);
    // 設定を外すと落ちることも確かめる (この試験が何も見ていない状態にしない)
    await expect(new ValidationPipe({ forbidUnknownValues: true }).transform({}, { type: "query", metatype: EmptyDto })).rejects.toMatchObject({ status: 400 });
    expect(validateSync(new EmptyDto())).toHaveLength(1);
    expect(validateSync(new EmptyDto(), { forbidUnknownValues: false })).toHaveLength(0);
  });

  it("クエリの文字列は、型を直してから確かめる", async () => {
    await expect(run(CardSaveAct002RequestDto, { limit: "20", mine: "false" }, "query")).resolves.toMatchObject({ limit: 20, mine: false });
    await expect(run(CardSaveAct002RequestDto, { limit: "" }, "query")).resolves.toBeInstanceOf(CardSaveAct002RequestDto);
    await expect(errorsOf(CardSaveAct002RequestDto, { limit: "101", mine: "yes" }, "query")).resolves.toEqual({
      limit: "件数は 1 から 100 まで",
      mine: "mineは真偽値で指定してください",
    });
  });
});
