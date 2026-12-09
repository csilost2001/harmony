import { describe, it, expect } from "vitest";
import { checkReferentialIntegrity } from "./referentialIntegrity";
import { loadExtensionsFromBundle } from "./loadExtensions";
import type { ProcessFlow } from "../types/v3";

// #1355: fixture builder の input を loose 型に変更
function makeGroup(partial: Record<string, unknown>): ProcessFlow {
  return ({
    meta: { id: "a", uuid: "11111111-1111-4111-8111-111111111111", name: "x", flowType: "screen", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
    actions: [],
    ...partial,
  } as unknown) as ProcessFlow;
}

describe("checkReferentialIntegrity — responseRef", () => {
  it("未定義 responseId を検出", () => {
    const issues = checkReferentialIntegrity(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        responses: [{ id: "201-ok", status: 201 }],
        steps: [
          { id: "s1", kind: "return", description: "", responseId: "999-missing" },
        ],
      }],
    }));
    expect(issues).toHaveLength(1);
    expect(issues[0].code).toBe("UNKNOWN_RESPONSE_REF");
    expect(issues[0].value).toBe("999-missing");
  });

  it("定義済み responseId は問題なし", () => {
    const issues = checkReferentialIntegrity(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        responses: [{ id: "201-ok", status: 201 }],
        steps: [{ id: "s1", kind: "return", description: "", responseId: "201-ok" }],
      }],
    }));
    expect(issues).toHaveLength(0);
  });

  it("ValidationStep.inlineBranch.ngResponseId も検査", () => {
    const issues = checkReferentialIntegrity(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        responses: [],
        steps: [{
          id: "s1", kind: "validation", description: "", conditions: "",
          inlineBranch: { ok: [], ng: [], ngResponseId: "400-not-defined" },
        }],
      }],
    }));
    expect(issues.some((i) => i.code === "UNKNOWN_RESPONSE_REF")).toBe(true);
  });

  it("errorCatalog.responseId も検査", () => {
    const issues = checkReferentialIntegrity(makeGroup({
      context: { catalogs: { errors: {
        STOCK_SHORTAGE: { responseId: "409-missing" },
      } } },
      actions: [{
        id: "a1", name: "f", trigger: "click",
        responses: [{ id: "409-stock-shortage", status: 409 }],
        steps: [],
      }],
    }));
    expect(issues.some((i) => i.code === "UNKNOWN_RESPONSE_REF")).toBe(true);
  });
});

describe("checkReferentialIntegrity — errorCode", () => {
  it("errorCatalog 定義時、未登録 errorCode を検出", () => {
    const issues = checkReferentialIntegrity(makeGroup({
      context: { catalogs: { errors: { STOCK_SHORTAGE: { httpStatus: 409 } } } },
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [{
          id: "s1", kind: "dbAccess", description: "",
          tableId: "t", operation: "UPDATE",
          affectedRowsCheck: { operator: ">", expected: 0, onViolation: "throw", errorCode: "UNKNOWN_CODE" },
        }],
      }],
    }));
    expect(issues.some((i) => i.code === "UNKNOWN_ERROR_CODE")).toBe(true);
  });

  it("errorCatalog 未定義時は errorCode 検査をスキップ (後方互換)", () => {
    const issues = checkReferentialIntegrity(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [{
          id: "s1", kind: "dbAccess", description: "",
          tableId: "t", operation: "UPDATE",
          affectedRowsCheck: { operator: ">", expected: 0, onViolation: "throw", errorCode: "ANY" },
        }],
      }],
    }));
    expect(issues).toHaveLength(0);
  });

  it("BranchConditionVariant.errorCode も検査", () => {
    const issues = checkReferentialIntegrity(makeGroup({
      context: { catalogs: { errors: { STOCK_SHORTAGE: {} } } },
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [{
          id: "s1", kind: "branch", description: "",
          branches: [{
            id: "b1", code: "A",
            condition: { kind: "tryCatch", errorCode: "NOT_REGISTERED" },
            steps: [],
          }],
        }],
      }],
    }));
    expect(issues.some((i) => i.code === "UNKNOWN_ERROR_CODE")).toBe(true);
  });
});

describe("checkReferentialIntegrity — ネスト走査", () => {
  it("loop.steps 内の ReturnStep も検査", () => {
    const issues = checkReferentialIntegrity(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        responses: [{ id: "200-ok", status: 200 }],
        steps: [{
          id: "lp", kind: "loop", description: "", loopKind: "count",
          steps: [{ id: "ret", kind: "return", description: "", responseId: "missing" }],
        }],
      }],
    }));
    expect(issues).toHaveLength(1);
    expect(issues[0].path).toContain("steps[0].steps[0]");
  });

  it("externalSystem.errorHandling.outcomes.sideEffects 内も検査 (#1263 Phase X3)", () => {
    const issues = checkReferentialIntegrity(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        responses: [],
        steps: [{
          id: "ext", kind: "externalSystem", description: "", systemRef: "s",
          errorHandling: {
            outcomes: {
              failure: {
                action: "continue",
                sideEffects: [
                  { id: "ret", kind: "return", description: "", responseId: "missing" },
                ],
              },
            },
          },
        }],
      }],
    }));
    expect(issues.some((i) => i.path.includes("sideEffects"))).toBe(true);
  });
});

describe("checkReferentialIntegrity — @secret.* (#261 v1.6)", () => {
  it("secretsCatalog 定義時、未登録 @secret を検出", () => {
    const issues = checkReferentialIntegrity(makeGroup({
      context: { catalogs: {
        secrets: { stripeKey: { source: "env", name: "STRIPE_SECRET_KEY" } },
        externalSystems: {
          stripe: { name: "Stripe", auth: { kind: "bearer", tokenRef: "@secret.unknown" } },
        },
      } },
      actions: [],
    }));
    expect(issues.some((i) => i.code === "UNKNOWN_SECRET_REF")).toBe(true);
  });

  it("catalog にある @secret は OK", () => {
    const issues = checkReferentialIntegrity(makeGroup({
      context: { catalogs: {
        secrets: { stripeKey: { source: "env", name: "STRIPE_SECRET_KEY" } },
        externalSystems: {
          stripe: { name: "Stripe", auth: { kind: "bearer", tokenRef: "@secret.stripeKey" } },
        },
      } },
      actions: [],
    }));
    expect(issues).toHaveLength(0);
  });

  it("step 側 auth.tokenRef の @secret も検査", () => {
    const issues = checkReferentialIntegrity(makeGroup({
      context: { catalogs: { secrets: { stripeKey: { source: "env", name: "STRIPE_SECRET_KEY" } } } },
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [{
          id: "s1", kind: "externalSystem", description: "",
          systemRef: "stripe",
          auth: { kind: "bearer", tokenRef: "@secret.unknownKey" },
        }],
      }],
    }));
    expect(issues.some((i) => i.code === "UNKNOWN_SECRET_REF")).toBe(true);
  });

  it("secretsCatalog 未定義時は @secret 検査をスキップ (後方互換)", () => {
    const issues = checkReferentialIntegrity(makeGroup({
      context: { catalogs: { externalSystems: {
        stripe: { name: "Stripe", auth: { kind: "bearer", tokenRef: "@secret.anything" } },
      } } },
      actions: [],
    }));
    expect(issues).toHaveLength(0);
  });

  it("ENV: / SECRET: 規約文字列は @secret と無関係で後方互換", () => {
    const issues = checkReferentialIntegrity(makeGroup({
      context: { catalogs: {
        secrets: { k: { source: "env", name: "X" } },
        externalSystems: {
          stripe: { name: "Stripe", auth: { kind: "bearer", tokenRef: "ENV:STRIPE_SECRET_KEY" } },
        },
      } },
      actions: [],
    }));
    expect(issues).toHaveLength(0);
  });
});

describe("checkReferentialIntegrity — typeRef (#261)", () => {
  const extensionsWithApiError = () => loadExtensionsFromBundle({
    responseTypes: {
      namespace: "",
      responseTypes: {
        ApiError: { schema: { type: "object" } },
      },
    },
  }).extensions;

  it("extensions responseTypes 定義時、未登録 typeRef を検出", () => {
    const issues = checkReferentialIntegrity(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        responses: [{ id: "400", status: 400, bodySchema: { typeRef: "UnknownType" } }],
        steps: [],
      }],
    }), extensionsWithApiError());
    expect(issues.some((i) => i.code === "UNKNOWN_TYPE_REF")).toBe(true);
  });

  it("extensions 未指定時は typeRef 検査をスキップ (後方互換)", () => {
    const issues = checkReferentialIntegrity(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        responses: [{ id: "400", status: 400, bodySchema: { typeRef: "AnyType" } }],
        steps: [],
      }],
    }));
    expect(issues).toHaveLength(0);
  });

  it("bodySchema が string 形式なら typeRef 検査対象外", () => {
    const issues = checkReferentialIntegrity(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        responses: [{ id: "400", status: 400, bodySchema: "UnknownType" }],
        steps: [],
      }],
    }), extensionsWithApiError());
    expect(issues).toHaveLength(0);
  });
});

describe("checkReferentialIntegrity — modelRef (#941)", () => {
  it("flow level modelEndpoints に存在する modelRef は OK", () => {
    const issues = checkReferentialIntegrity(makeGroup({
      context: { catalogs: { modelEndpoints: {
        summarizeModel: { provider: "anthropic", model: "claude-haiku-4-5" },
      } } },
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [
          { id: "s1", kind: "aiCall", description: "", modelRef: "summarizeModel", messages: [] },
        ],
      }],
    } as never));
    expect(issues).toHaveLength(0);
  });

  it("project level modelEndpoints (merged) に存在する modelRef も OK", () => {
    const issues = checkReferentialIntegrity(
      makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          steps: [
            { id: "s1", kind: "aiCall", description: "", modelRef: "projectModel", messages: [] },
          ],
        }],
      } as never),
      undefined,
      { modelEndpoints: { projectModel: { provider: "openai", model: "gpt-4" } } },
    );
    expect(issues).toHaveLength(0);
  });

  it("flow level が project level を override (同名キー)", () => {
    const issues = checkReferentialIntegrity(
      makeGroup({
        context: { catalogs: { modelEndpoints: {
          shared: { provider: "anthropic", model: "claude-opus-4-7" },
        } } },
        actions: [{
          id: "a1", name: "f", trigger: "click",
          steps: [
            { id: "s1", kind: "aiCall", description: "", modelRef: "shared", messages: [] },
          ],
        }],
      } as never),
      undefined,
      { modelEndpoints: { shared: { provider: "openai", model: "gpt-4" } } },
    );
    expect(issues).toHaveLength(0);
  });

  it("タイポした modelRef を UNKNOWN_MODEL_REF として検出", () => {
    const issues = checkReferentialIntegrity(makeGroup({
      context: { catalogs: { modelEndpoints: {
        summarizeModel: { provider: "anthropic", model: "claude-haiku-4-5" },
      } } },
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [
          { id: "s1", kind: "aiCall", description: "", modelRef: "summarizModel", messages: [] },
        ],
      }],
    } as never));
    expect(issues).toHaveLength(1);
    expect(issues[0].code).toBe("UNKNOWN_MODEL_REF");
    expect(issues[0].value).toBe("summarizModel");
    expect(issues[0].path).toBe("actions[0].steps[0].modelRef");
  });

  it("modelEndpoints catalog が空でも aiCall がある場合は検出", () => {
    const issues = checkReferentialIntegrity(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [
          { id: "s1", kind: "aiCall", description: "", modelRef: "anyModel", messages: [] },
        ],
      }],
    } as never));
    expect(issues).toHaveLength(1);
    expect(issues[0].code).toBe("UNKNOWN_MODEL_REF");
  });

  it("aiAgent.modelRef も検査対象", () => {
    const issues = checkReferentialIntegrity(makeGroup({
      context: { catalogs: { modelEndpoints: {
        agentModel: { provider: "anthropic", model: "claude-opus-4-7" },
      } } },
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [
          {
            id: "s1", kind: "aiAgent", description: "",
            modelRef: "missingAgentModel",
            messages: [], tools: [{ name: "search" }],
          },
        ],
      }],
    } as never));
    expect(issues).toHaveLength(1);
    expect(issues[0].code).toBe("UNKNOWN_MODEL_REF");
    expect(issues[0].value).toBe("missingAgentModel");
  });

  it("ネスト (loop.steps 内) の aiCall.modelRef も検査", () => {
    const issues = checkReferentialIntegrity(makeGroup({
      context: { catalogs: { modelEndpoints: { good: {} } } },
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [{
          id: "lp", kind: "loop", description: "", loopKind: "count",
          steps: [
            { id: "ai", kind: "aiCall", description: "", modelRef: "bad", messages: [] },
          ],
        }],
      }],
    } as never));
    expect(issues).toHaveLength(1);
    expect(issues[0].code).toBe("UNKNOWN_MODEL_REF");
    expect(issues[0].path).toBe("actions[0].steps[0].steps[0].modelRef");
  });

  it("aiCall/aiAgent 以外の step の modelRef 風プロパティは検査対象外", () => {
    const issues = checkReferentialIntegrity(makeGroup({
      context: { catalogs: { modelEndpoints: { real: {} } } },
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [
          { id: "s1", kind: "compute", description: "", expression: "" },
        ],
      }],
    } as never));
    expect(issues).toHaveLength(0);
  });
});

describe("checkReferentialIntegrity — systemRef (#261)", () => {
  it("externalSystemCatalog 定義時、未登録 systemRef を検出", () => {
    const issues = checkReferentialIntegrity(makeGroup({
      context: { catalogs: { externalSystems: { stripe: { name: "Stripe" } } } },
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [{
          id: "s1", kind: "externalSystem", description: "",
          systemRef: "sendgrid",
        }],
      }],
    }));
    expect(issues.some((i) => i.code === "UNKNOWN_SYSTEM_REF")).toBe(true);
  });

  it("externalSystemCatalog 未定義時は systemRef 検査をスキップ (後方互換)", () => {
    const issues = checkReferentialIntegrity(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [{
          id: "s1", kind: "externalSystem", description: "",
          systemRef: "any",
        }],
      }],
    }));
    expect(issues).toHaveLength(0);
  });
});

describe("client credentials の client の id・secret の @secret 参照 (#1631)", () => {
  it("目録・工程の clientIdRef / clientSecretRef が secrets に無ければ UNKNOWN_SECRET_REF", () => {
    const issues = checkReferentialIntegrity(makeGroup({
      context: { catalogs: {
        secrets: { cid: { source: "env", name: "CID" } },
        externalSystems: { runner: { name: "Runner", auth: { kind: "oauth2", tokenUrl: "https://x", clientIdRef: "@secret.cid", clientSecretRef: "@secret.missing" } } },
      } },
      actions: [],
    }));
    expect(issues.filter((i) => i.code === "UNKNOWN_SECRET_REF").map((i) => i.path)).toEqual(["context.catalogs.externalSystems.runner.auth.clientSecretRef"]);
  });
});
