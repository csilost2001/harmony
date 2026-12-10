// 生成した DTO と ValidationPipe の振る舞いの試験 (jest + ts-jest。tsconfig は experimentalDecorators と emitDecoratorMetadata が true (NestJS の既定))
import { Controller, Post } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { createValidationPipe, RequestInput } from "../generated/backend/common/validation-pipe";
import { CardSaveAct001RequestDto } from "../generated/backend/card-save/dto/card-save-act-001-request.dto";
import { CardSaveAct002RequestDto } from "../generated/backend/card-save/dto/card-save-act-002-request.dto";

const run = (metatype: new () => object, value: unknown, type: "body" | "query" = "body") =>
  createValidationPipe().transform(value, { type, metatype });
const errorsOf = async (metatype: new () => object, value: unknown, type: "body" | "query" = "body") => {
  try {
    await run(metatype, value, type);
    return {};
  } catch (e) {
    const response = (e as { getResponse(): { code: string; fieldErrors: Record<string, string> }; getStatus(): number });
    expect(response.getStatus()).toBe(400);
    expect(response.getResponse().code).toBe("VALIDATION");
    return response.getResponse().fieldErrors;
  }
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
        body: { code: "VALIDATION", fieldErrors: { projectId: "projectIdは整数で指定してください" } },
      });
    } finally {
      await app.close();
    }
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
