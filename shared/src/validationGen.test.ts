import { describe, expect, it } from "vitest";
import { actionConstraints, bodyToTs, generateValidation, guardOf } from "./validationGen.js";

// 出力全体の見本との照合と、生成した画面の確かめの振る舞いは backend/src/validationGen.golden.test.ts
describe("検証の生成: 欄の制約", () => {
  it("無条件に通る工程だけを DTO にし、分岐の中・入れ子の欄・custom・止めない severity は Service に回す", () => {
    const action = {
      inputs: [{ name: "name", type: "string" }, { name: "file", type: { kind: "object" } }],
      steps: [
        { id: "b", kind: "branch", branches: [{ id: "x", condition: "@inputs.name != null", steps: [{ id: "v1", kind: "validation", rules: [{ field: "name", type: "maxLength", length: 5 }] }] }] },
        { id: "v2", kind: "validation", rules: [
          { field: "file.bytes", type: "range", max: 10 },
          { field: "name", type: "custom", condition: "@fn.x(@inputs.name)" },
          { field: "name", type: "maxLength", length: 8, severity: "msg" },
          { field: "name", type: "maxLength", length: 9, severity: "noaccept" },
          { field: "name", type: "minLength", length: 2, condition: "@inputs.other == 1" },
          { field: "name", type: "range", min: 1 },
          { field: "name", type: "regex", patternRef: "@conv.regex.none" },
        ] },
      ],
    };
    const r = actionConstraints(action as never);
    // noaccept (値を受け付けない) は止める側なので DTO にする
    expect(r.fields.find((f) => f.name === "name")).toEqual({ name: "name", label: "name", kind: "string", patterns: [], maxLength: { value: 9, message: "nameは 9 文字までです" } });
    expect(r.manual.map((m) => m.reason)).toEqual([
      "条件のある道の検証 (分岐・繰り返し・runIf の中か、先に成功で返る道がある)",
      "入れ子の欄",
      "custom の式 (真なら違反)",
      "severity が msg (処理を止めない)",
      "条件 (condition) つき",
      "欄の型に当てられない (range)",
      "正規表現 (pattern / patternRef) が決まらないか、誤っている",
    ]);
  });

  it("「値があるときだけ」の condition を見分ける", () => {
    expect(guardOf("@inputs.a != null", "a")).toBe("present");
    expect(guardOf("@inputs.a !== null && @inputs.a !== ''", "a")).toBe("nonEmpty");
    expect(guardOf("@inputs.b != null", "a")).toBeNull();
    expect(guardOf("@inputs.a != null || @inputs.b", "a")).toBeNull();
  });

  it("先に成功で返る道があれば、あとの検証は DTO にしない。誤りで返る道だけなら DTO にする。識別子でない入力の名前は使わない", () => {
    const action = (status: number) => ({
      inputs: [{ name: "name", type: "string" }, { name: "a b", type: "string" }],
      responses: [{ id: "r", status }],
      steps: [
        { id: "b", kind: "branch", branches: [{ id: "x", condition: "@inputs.op == 'x'", steps: [{ id: "ret", kind: "return", responseId: "r" }] }] },
        { id: "v", kind: "validation", rules: [{ field: "name", type: "required" }] },
      ],
    });
    expect(actionConstraints(action(200) as never).manual).toHaveLength(1);
    const r = actionConstraints(action(404) as never);
    expect(r.manual).toEqual([]);
    expect(r.fields.map((f) => f.name)).toEqual(["name"]);
  });

  const one = (inputs: unknown[], rules: unknown[], more: Record<string, unknown> = {}) =>
    actionConstraints({ inputs, steps: [{ id: "v", kind: "validation", fieldErrorsVar: "e", rules }], ...more } as never);

  it("NG の本文の式は、読めるものだけ TypeScript にする", () => {
    expect(bodyToTs("{ code: 'X', details: @e }", "e")).toBe('{ "code": "X", "details": fieldErrors }');
    expect(bodyToTs("${ { errors: @e, list: [1, true] } }", "e")).toBe('{ "errors": fieldErrors, "list": [1, true] }');
    expect(bodyToTs("{ code: @conv.msg.x }", "e", { messages: { x: { template: "誤り" } } })).toBe('{ "code": "誤り" }');
    expect(bodyToTs("{ at: @now }", "e")).toBeNull();
    expect(bodyToTs("{ a: process.env.X }", "e")).toBeNull();
    expect(bodyToTs("{ a: 1 }; boom()", "e")).toBeNull();
  });

  it("本文を読めないとき・NG の道に返す以外の処理があるときは、そう知らせる", () => {
    const action = (ng: unknown[]) => ({ inputs: [{ name: "a", type: "string" }], responses: [{ id: "r", status: 422 }], steps: [{ id: "v", kind: "validation", inlineBranch: { ok: [], ng }, rules: [{ field: "a", type: "maxLength", length: 1 }] }] });
    const unreadable = actionConstraints(action([{ id: "x", kind: "return", responseId: "r", bodyExpression: "{ at: @now }" }]) as never);
    expect(unreadable.reply).toMatchObject({ status: 422, body: "{ fieldErrors }" });
    expect(unreadable.reply.notes.join()).toContain("設計の NG の本文は { at: @now }、pipe は { fieldErrors }");
    const effect = actionConstraints(action([{ id: "d", kind: "dbAccess" }, { id: "x", kind: "return", responseId: "r" }]) as never);
    expect(effect.fields[0].maxLength).toBeUndefined();
    expect(effect.manual[0].reason).toContain("返す以外の処理");
  });

  it("同じ欄で空文字の扱いが違う rules は、「null でないとき」の方を Service に回す", () => {
    const input = [{ name: "a", type: "string" }];
    const r = one(input, [
      { field: "a", type: "regex", pattern: "^x", condition: "@inputs.a != null && @inputs.a != ''" },
      { field: "a", type: "minLength", length: 2, condition: "@inputs.a != null" },
    ]);
    expect(r.fields[0].checkEmpty).toBeUndefined();
    expect(r.fields[0].patterns).toHaveLength(1);
    expect(r.manual.map((m) => m.reason)).toEqual(["同じ欄の rules で、空文字の扱いが違う"]);
    expect(one(input, [{ field: "a", type: "minLength", length: 2, condition: "@inputs.a != null" }]).fields[0].checkEmpty).toBe(true);
  });

  it("整数の enum の空の値は 0 にしない。ファイルは DTO に入れず multipart にする", () => {
    expect(one([{ name: "n", type: "integer" }], [{ field: "n", type: "enum", values: ["", "1"] }]).manual).toHaveLength(1);
    const r = one([{ name: "id", type: "integer" }, { name: "f", type: { kind: "file" }, required: true }], [{ field: "f", type: "required" }, { field: "f.bytes", type: "range", max: 1 }]);
    expect(r.multipart).toBe(true);
    expect(r.fields.map((f) => f.name)).toEqual(["id"]);
    expect(r.manual.map((m) => m.field)).toEqual(["f", "f", "f.bytes"]);
  });

  it("確かめられない型・識別子でない名前・解けないメッセージは知らせる", () => {
    const r = one([{ name: "user-id", type: "string" }, { name: "d", type: { kind: "domain", domainKey: "Email" } }, { name: "a", type: "string" }], [{ field: "a", type: "required", message: "@conv.msg.none" }]);
    expect(r.problems).toHaveLength(3);
    expect(r.fields.find((f) => f.name === "a")?.required?.message).toBe("aは必須です");
  });

  it("画面の文は画面の値が勝ったときだけ使う。数字で始まるイベント名でも変数名にする", () => {
    const { files } = generateValidation({
      project: { name: "t" }, tables: [],
      flows: [{ meta: { id: "f" }, actions: [{ id: "a", inputs: [{ name: "x", type: "string" }], steps: [{ id: "v", kind: "validation", rules: [{ field: "x", type: "maxLength", length: 200, message: "200 まで" }] }] }] }],
      screens: [{ id: "s", items: [
        { id: "x", type: "string", maxLength: 300, errorMessages: { maxLength: "300 まで" } },
        { id: "1b", type: "string", direction: "out", events: [{ id: "2click", handlerFlowId: "f", argumentMapping: { x: "@screen.s.item.x" } }] },
      ] }],
    } as never);
    const screen = files.find((f) => f.path.endsWith("s.validation.ts"))!.content;
    expect(screen).toContain('maxLength: [200, "200 まで"]');
    expect(screen).toContain("export const item1b2clickChecks");
  });
});
