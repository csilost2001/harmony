/** harmony.json の techStack.auth: 前段の署名つきの印 (signedHeader) と、その欄 (#1634) */
import { describe, expect, it } from "vitest";
import { buildHarmonyAjv } from "@harmony/shared";
import schema from "../../../schemas/v3/harmony.v3.schema.json";
import common from "../../../schemas/v3/common.v3.schema.json";

const ajv = buildHarmonyAjv();
ajv.addSchema(common);
// techStack の部分だけを検査する (プロジェクトの残りの欄の決まりに左右されないように)
const validate = ajv.compile({ ...((schema as { properties: Record<string, unknown> }).properties.techStack as object), $defs: (schema as { $defs?: unknown }).$defs, $id: "techstack-test" });
const project = (auth: Record<string, unknown>) => ({ auth });

describe("techStack.auth — signedHeader (#1634)", () => {
  it("方式 signedHeader と、ヘッダー名・公開鍵の置き場所を書ける (欄は任意)", () => {
    const ok = validate(project({ method: "signedHeader", headerName: "Tsunagi-Identity", jwks: "/etc/tsunagi/identity/jwks.json" }));
    expect(validate.errors ?? []).toEqual([]);
    expect(ok).toBe(true);
    expect(validate(project({ method: "signedHeader" }))).toBe(true);
    expect(validate(project({ method: "session" }))).toBe(true);
  });

  it("空の文字・知らない欄・知らない方式は誤り", () => {
    expect(validate(project({ method: "signedHeader", headerName: "" }))).toBe(false);
    expect(validate(project({ method: "signedHeader", audience: "harbor" }))).toBe(false);
    expect(validate(project({ method: "signed" }))).toBe(false);
  });
});
