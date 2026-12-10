import { describe, expect, it } from "vitest";
import { actionConstraints, guardOf } from "./validationGen.js";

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
          { field: "name", type: "minLength", length: 2, condition: "@inputs.other == 1" },
          { field: "name", type: "range", min: 1 },
          { field: "name", type: "regex", patternRef: "@conv.regex.none" },
        ] },
      ],
    };
    const r = actionConstraints(action as never);
    expect(r.fields.find((f) => f.name === "name")).toEqual({ name: "name", label: "name", kind: "string", patterns: [] });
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
});
