import { describe, it, expect } from "vitest";
import { checkIdentifierScopes } from "./identifierScope";
import type { ProcessFlow } from "../types/v3";

// #1355: fixture builder の input を fixture-friendly な loose type に変更し、test author が
// branded string (LocalId / Identifier 等) のキャストを書かなくても test 内 literal を渡せるようにする。
function makeGroup(partial: Record<string, unknown>): ProcessFlow {
  return ({
    meta: { id: "a", uuid: "11111111-1111-4111-8111-111111111111", name: "x", flowType: "screen", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
    actions: [],
    ...partial,
  } as unknown) as ProcessFlow;
}

describe("checkIdentifierScopes — inputs / outputs", () => {
  it("inputs で宣言された識別子は参照 OK", () => {
    const issues = checkIdentifierScopes(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        inputs: [{ name: "userId", type: "number" }],
        steps: [
          { id: "s1", kind: "compute", description: "", expression: "@userId + 1", outputBinding: "doubled" },
        ],
      }],
    }));
    expect(issues).toHaveLength(0);
  });

  it("@inputs 全体参照 (@inputs.items) は OK (structured inputs がある場合)", () => {
    const issues = checkIdentifierScopes(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        inputs: [{ name: "items", type: { kind: "array", itemType: "number" } }],
        steps: [{
          id: "s1", kind: "loop", description: "",
          loopKind: "collection",
          collectionSource: "@inputs.items",
          collectionItemName: "item",
          steps: [],
        }],
      }],
    }));
    expect(issues).toHaveLength(0);
  });

  it("@outputs 全体参照は OK (structured outputs がある場合)", () => {
    const issues = checkIdentifierScopes(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        outputs: [{ name: "result", type: "string" }],
        steps: [{
          id: "s1", kind: "compute", description: "",
          expression: "@outputs.result",
          outputBinding: "x",
        }],
      }],
    }));
    expect(issues).toHaveLength(0);
  });

  it("未定義 @identifier を検出", () => {
    const issues = checkIdentifierScopes(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [
          { id: "s1", kind: "compute", description: "", expression: "@unknownVar * 2", outputBinding: "r" },
        ],
      }],
    }));
    expect(issues).toHaveLength(1);
    expect(issues[0].identifier).toBe("unknownVar");
    expect(issues[0].code).toBe("UNKNOWN_IDENTIFIER");
  });
});

describe("checkIdentifierScopes — outputBinding が後続ステップで参照可能", () => {
  it("step1.outputBinding → step2 で参照 OK", () => {
    const issues = checkIdentifierScopes(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        inputs: [{ name: "x", type: "number" }],
        steps: [
          { id: "s1", kind: "compute", description: "", expression: "@x * 2", outputBinding: { name: "doubled" } },
          { id: "s2", kind: "compute", description: "", expression: "@doubled + 1", outputBinding: { name: "r" } },
        ],
      }],
    }));
    expect(issues).toHaveLength(0);
  });
});

describe("checkIdentifierScopes — ambient 変数", () => {
  it("ambientVariables で宣言されれば参照 OK", () => {
    const issues = checkIdentifierScopes(makeGroup({
      context: { ambientVariables: [{ name: "requestId", type: "string" }] },
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [
          { id: "s1", kind: "externalSystem", description: "", systemRef: "x",
            idempotencyKey: "key-@requestId" },
        ],
      }],
    }));
    expect(issues).toHaveLength(0);
  });
});

describe("checkIdentifierScopes — ループ変数のスコープ", () => {
  it("ループ配下では collectionItemName が参照可能", () => {
    const issues = checkIdentifierScopes(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        inputs: [{ name: "items", type: "string" }],
        steps: [
          {
            id: "lp", kind: "loop", description: "",
            loopKind: "collection", collectionSource: "@items",
            collectionItemName: "item",
            steps: [
              { id: "s1", kind: "compute", description: "", expression: "@item.quantity", outputBinding: "q" },
            ],
          },
        ],
      }],
    }));
    expect(issues).toHaveLength(0);
  });

  it("ループ外では item は未定義", () => {
    const issues = checkIdentifierScopes(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        inputs: [{ name: "items", type: "string" }],
        steps: [
          {
            id: "lp", kind: "loop", description: "",
            loopKind: "collection", collectionSource: "@items",
            collectionItemName: "item",
            steps: [],
          },
          { id: "s-after", kind: "compute", description: "", expression: "@item.quantity", outputBinding: "q" },
        ],
      }],
    }));
    expect(issues.some((i) => i.identifier === "item")).toBe(true);
  });
});

describe("checkIdentifierScopes — ValidationStep.fieldErrorsVar (#1221 で明示必須化、暗黙束縛廃止)", () => {
  it("明示宣言された fieldErrorsVar が ngBodyExpression で参照可能", () => {
    const issues = checkIdentifierScopes(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [
          {
            id: "s1", kind: "validation", description: "", conditions: "",
            rules: [{ field: "x", type: "required" }],
            fieldErrorsVar: "fieldErrors",
            inlineBranch: { ok: [], ng: [], ngBodyExpression: "{ errors: @fieldErrors }" },
          },
        ],
      }],
    }));
    expect(issues).toHaveLength(0);
  });

  it("カスタム fieldErrorsVar 名で宣言し参照可能", () => {
    const issues = checkIdentifierScopes(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [
          {
            id: "s1", kind: "validation", description: "", conditions: "",
            rules: [{ field: "x", type: "required" }],
            fieldErrorsVar: "myErrors",
          },
          {
            id: "s2", kind: "return", description: "",
            bodyExpression: "{ errors: @myErrors }",
          },
        ],
      }],
    }));
    expect(issues).toHaveLength(0);
  });

  it("fieldErrorsVar 未宣言だと暗黙束縛されず @fieldErrors 参照は UNKNOWN_IDENTIFIER", () => {
    // schema-level required ガードが効くため通常は到達不可、それでも runtime cross-validator が
    // 暗黙束縛を提供しないことを明示する regression test (旧仕様: 'fieldErrors' を自動 known 化)
    const issues = checkIdentifierScopes(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [
          {
            id: "s1", kind: "validation", description: "",
            rules: [],
            inlineBranch: {
              ok: [],
              ng: [
                { id: "s1-ng", kind: "return", description: "", bodyExpression: "{ errors: @fieldErrors }" },
              ],
            },
            // intentionally omit fieldErrorsVar to verify implicit binding is gone
          },
        ],
      }],
    }));
    expect(issues.length).toBeGreaterThan(0);
    expect(issues[0].code).toBe("UNKNOWN_IDENTIFIER");
    expect(issues[0].identifier).toBe("fieldErrors");
  });
});

describe("checkIdentifierScopes — @conv.* は検査対象外", () => {
  it("@conv.msg.* などは未定義扱いしない (別機能で解決)", () => {
    const issues = checkIdentifierScopes(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [
          {
            id: "s1", kind: "validation", description: "", conditions: "",
            rules: [{ field: "x", type: "custom", message: "@conv.msg.required" }],
          },
        ],
      }],
    }));
    expect(issues).toHaveLength(0);
  });
});

describe("checkIdentifierScopes — @env.* catalog 参照", () => {
  it("context.catalogs.envVars で宣言された @env.CLAUDE_API_BASE_URL は参照 OK", () => {
    const issues = checkIdentifierScopes(makeGroup({
      context: {
        catalogs: {
          envVars: {
            CLAUDE_API_BASE_URL: {
              type: "string",
              description: "Claude API base URL",
              default: "https://api.anthropic.com",
            },
          },
        },
      },
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [{
          id: "s1", kind: "externalSystem", description: "",
          systemRef: "claudeApi",
          httpCall: { method: "POST", path: "@env.CLAUDE_API_BASE_URL + '/v1/messages'" },
        }],
      }],
    }));
    expect(issues).toHaveLength(0);
  });

  it("未宣言の @env.UNKNOWN_KEY は UNKNOWN_IDENTIFIER", () => {
    const issues = checkIdentifierScopes(makeGroup({
      context: { catalogs: { envVars: {} } },
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [{
          id: "s1", kind: "externalSystem", description: "",
          systemRef: "claudeApi",
          httpCall: { method: "POST", path: "@env.UNKNOWN_KEY + '/v1/messages'" },
        }],
      }],
    }));
    expect(issues).toHaveLength(1);
    expect(issues[0].identifier).toBe("env.UNKNOWN_KEY");
    expect(issues[0].code).toBe("UNKNOWN_IDENTIFIER");
  });

  it("@env.CLAUDE_API_BASE_URL.subfield は未サポートとして reject", () => {
    const issues = checkIdentifierScopes(makeGroup({
      context: {
        catalogs: {
          envVars: {
            CLAUDE_API_BASE_URL: { type: "string" },
          },
        },
      },
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [{
          id: "s1", kind: "compute", description: "",
          expression: "@env.CLAUDE_API_BASE_URL.subfield",
          outputBinding: "x",
        }],
      }],
    }));
    expect(issues).toHaveLength(1);
    expect(issues[0].identifier).toBe("env.CLAUDE_API_BASE_URL.subfield");
  });
});

describe("checkIdentifierScopes — SQL 内の @identifier", () => {
  it("SQL 内の @ 参照も検査", () => {
    const issues = checkIdentifierScopes(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        inputs: [{ name: "customerId", type: "number" }],
        steps: [
          {
            id: "s1", kind: "dbAccess", description: "",
            tableName: "customers", operation: "SELECT",
            sql: "SELECT id FROM customers WHERE id = @customerId AND org_id = @unknownOrg",
          },
        ],
      }],
    }));
    expect(issues.some((i) => i.identifier === "unknownOrg")).toBe(true);
    expect(issues.every((i) => i.identifier !== "customerId")).toBe(true);
  });
});

describe("checkIdentifierScopes — 組み込み関数 BUILTIN_AMBIENTS", () => {
  it("@fn.calcTax(...) は UNKNOWN_IDENTIFIER を出さない", () => {
    const issues = checkIdentifierScopes(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        inputs: [{ name: "amount", type: "number" }],
        steps: [
          { id: "s1", kind: "compute", description: "", expression: "@fn.calcTax(@amount)", outputBinding: "tax" },
        ],
      }],
    }));
    expect(issues.filter((i) => i.identifier === "fn")).toHaveLength(0);
  });

  it("@now は UNKNOWN_IDENTIFIER を出さない", () => {
    const issues = checkIdentifierScopes(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [
          { id: "s1", kind: "compute", description: "", expression: "@now.toISOString()", outputBinding: "ts" },
        ],
      }],
    }));
    expect(issues.filter((i) => i.identifier === "now")).toHaveLength(0);
  });

  it("@uuid は UNKNOWN_IDENTIFIER を出さない", () => {
    const issues = checkIdentifierScopes(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [
          { id: "s1", kind: "compute", description: "", expression: "@uuid", outputBinding: "id" },
        ],
      }],
    }));
    expect(issues.filter((i) => i.identifier === "uuid")).toHaveLength(0);
  });

  it("@secret.token は UNKNOWN_IDENTIFIER を出さない", () => {
    const issues = checkIdentifierScopes(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [
          { id: "s1", kind: "compute", description: "", expression: "@secret.token", outputBinding: "tok" },
        ],
      }],
    }));
    expect(issues.filter((i) => i.identifier === "secret")).toHaveLength(0);
  });

  it("@conv.tax.standard.rate は UNKNOWN_IDENTIFIER を出さない", () => {
    const issues = checkIdentifierScopes(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        inputs: [{ name: "subtotal", type: "number" }],
        steps: [
          { id: "s1", kind: "compute", description: "", expression: "@subtotal * @conv.tax.standard.rate", outputBinding: "tax" },
        ],
      }],
    }));
    expect(issues.filter((i) => i.identifier === "conv")).toHaveLength(0);
    expect(issues.filter((i) => i.identifier === "subtotal")).toHaveLength(0);
  });

  it("未知識別子はそのまま検出される (BUILTIN_AMBIENTS による誤 suppress なし)", () => {
    const issues = checkIdentifierScopes(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [
          { id: "s1", kind: "compute", description: "", expression: "@reallyUnknownVar + 1", outputBinding: "r" },
        ],
      }],
    }));
    expect(issues.some((i) => i.identifier === "reallyUnknownVar")).toBe(true);
  });

  // #1285: Generic Definition Catalog refs + Top-level entity / catalog refs を
  // 一括で table-driven テスト。catalog 参照系の broken-ref は別 validator
  // (processFlowAntipatternValidator Check 31) が担うため identifierScope は skip するだけで OK。
  describe.each([
    // Generic Definition Catalog (14 kind 全件)
    ["msg",        "@msg.AmountRequired"],
    ["validation", "@validation.AmountPositiveRange"],
    ["rule",       "@rule.DeficitWarning"],
    ["const",      "@const.TransactionLimits.maxAmount"],
    ["event",      "@event.transaction.created"],
    ["logEvent",   "@logEvent.TransactionAuditCreated"],
    ["logConfig",  "@logConfig.DefaultLogConfig"],
    ["behavior",   "@behavior.FormDirtyConfirmExit"],
    ["contract",   "@contract.TransactionCreateRequest"],
    ["type",       "@type.Money"],
    ["exception",  "@exception.TransactionNotFoundException"],
    ["policy",     "@policy.BackendRetryPolicy"],
    ["component",  "@component.BalanceCalculator"],
    // Top-level entity / catalog refs (9 prefix)
    ["screen",     "@screen.userForm.item.email.value"],
    ["table",      "@table.users.field.id.value"],
    ["view",       "@view.v_monthly_summary.field.total_amount"],
    ["viewer",     "@viewer.transactionListViewer"],
    ["layout",     "@layout.defaultLayout"],
    ["seq",        "@seq.orderNumberSeq"],
    ["flow",       "@flow.createOrder"],
    ["system",     "@system.stripeApi"],
    ["ext",        "@ext.retail"],
  ])("#1285: @%s 参照は UNKNOWN_IDENTIFIER を出さない", (prefix, expression) => {
    it(`expression="${expression}" で suppress される`, () => {
      const issues = checkIdentifierScopes(makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          steps: [
            { id: "s1", kind: "compute", description: "", expression, outputBinding: "r" },
          ],
        }],
      }));
      expect(issues.filter((i) => i.identifier === prefix)).toHaveLength(0);
    });
  });

  it("#1285: ValidationRule.message 内の @msg.<Name> も検出されない (household-budget dogfood で発見した実シナリオ)", () => {
    const issues = checkIdentifierScopes(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        inputs: [{ name: "amount", type: "number" }],
        steps: [
          {
            id: "s1", kind: "validation", description: "",
            fieldErrorsVar: "fieldErrors",
            rules: [
              { field: "amount", type: "required", severity: "error", message: "@msg.AmountRequired" },
              { field: "amount", type: "range", min: 1, max: 100000000, severity: "error", message: "@msg.AmountOutOfRange" },
            ],
          },
        ],
      }],
    }));
    expect(issues.filter((i) => i.identifier === "msg")).toHaveLength(0);
  });
});

describe("checkIdentifierScopes - TransactionScopeStep onRollback @error ambient", () => {
  it("allows @error inside transactionScope.onRollback", () => {
    const issues = checkIdentifierScopes(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [{
          id: "tx", kind: "transactionScope", description: "",
          steps: [
            { id: "s1", kind: "compute", description: "", expression: "1", outputBinding: "value" },
          ],
          onRollback: [
            { id: "rb1", kind: "return", description: "", bodyExpression: "{ message: @error.message }" },
          ],
        }],
      }],
    }));
    expect(issues.filter((i) => i.identifier === "error")).toHaveLength(0);
  });

  it("reports @error outside transactionScope.onRollback", () => {
    const issues = checkIdentifierScopes(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [
          { id: "s1", kind: "return", description: "", bodyExpression: "{ message: @error.message }" },
        ],
      }],
    }));
    const errorIssues = issues.filter((i) => i.identifier === "error");
    expect(errorIssues).toHaveLength(1);
    expect(errorIssues[0].code).toBe("UNKNOWN_IDENTIFIER");
  });

  // ケース C: walkSteps が onRollback 内の nested step (branch.condition / 内部 return.bodyExpression)
  // にも onRollbackKnown を再帰継承することを確認
  it("inherits @error inside nested onRollback steps", () => {
    const issues = checkIdentifierScopes(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [{
          id: "tx", kind: "transactionScope", description: "",
          steps: [
            { id: "s1", kind: "compute", description: "", expression: "1", outputBinding: "value" },
          ],
          onRollback: [{
            id: "branch", kind: "branch", description: "",
            branches: [{
              condition: "@error.code == 'STOCK_SHORTAGE'",
              steps: [
                { id: "rb1", kind: "return", description: "", bodyExpression: "{ code: @error.code }" },
              ],
            }],
          }],
        }],
      }],
    }));
    expect(issues.filter((i) => i.identifier === "error")).toHaveLength(0);
  });
});

describe("checkIdentifierScopes — WorkflowStep result handlers", () => {
  it("onApproved 内で未宣言識別子を UNKNOWN_IDENTIFIER として検出する", () => {
    const issues = checkIdentifierScopes(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [{
          id: "wf", kind: "workflow", description: "",
          pattern: "approval-sequential", approvers: [],
          onApproved: [
            { id: "s1", kind: "compute", description: "", expression: "@undeclared + 1", outputBinding: "r" },
          ],
        }],
      }],
    }));
    expect(issues).toHaveLength(1);
    expect(issues[0].identifier).toBe("undeclared");
    expect(issues[0].code).toBe("UNKNOWN_IDENTIFIER");
  });

  it("onRejected 内で先行 step の outputBinding を参照可能", () => {
    const issues = checkIdentifierScopes(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [
          { id: "s1", kind: "compute", description: "", expression: "'req-1'", outputBinding: { name: "requestId" } },
          {
            id: "wf", kind: "workflow", description: "",
            pattern: "approval-sequential", approvers: [],
            onRejected: [
              { id: "s2", kind: "return", description: "", bodyExpression: "{ requestId: @requestId }" },
            ],
          },
        ],
      }],
    }));
    expect(issues).toHaveLength(0);
  });

  it("onApproved 内で WorkflowStep 自身の outputBinding を参照可能", () => {
    const issues = checkIdentifierScopes(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [{
          id: "wf", kind: "workflow", description: "",
          pattern: "approval-sequential", approvers: [],
          outputBinding: { name: "workflowResult" },
          onApproved: [
            { id: "s1", kind: "compute", description: "", expression: "@workflowResult.status", outputBinding: { name: "status" } },
          ],
        }],
      }],
    }));
    expect(issues).toHaveLength(0);
  });

  it("onTimeout 内で BUILTIN (@now / @uuid) を参照可能", () => {
    const issues = checkIdentifierScopes(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [{
          id: "wf", kind: "workflow", description: "",
          pattern: "approval-sequential", approvers: [],
          onTimeout: [
            { id: "s1", kind: "compute", description: "", expression: "@now.toISOString() + @uuid", outputBinding: "timeoutId" },
          ],
        }],
      }],
    }));
    expect(issues).toHaveLength(0);
  });
});

describe("checkIdentifierScopes — ValidationStep inlineBranch", () => {
  it("inlineBranch.ok 内で未宣言識別子を UNKNOWN_IDENTIFIER として検出する", () => {
    const issues = checkIdentifierScopes(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [{
          id: "v1", kind: "validation", description: "",
          rules: [],
          inlineBranch: {
            ok: [
              { id: "s1", kind: "compute", description: "", expression: "@undeclared + 1", outputBinding: "r" },
            ],
            ng: [],
          },
        }],
      }],
    }));
    expect(issues).toHaveLength(1);
    expect(issues[0].identifier).toBe("undeclared");
    expect(issues[0].code).toBe("UNKNOWN_IDENTIFIER");
  });

  it("inlineBranch.ng 内で明示宣言された fieldErrorsVar を参照可能", () => {
    const issues = checkIdentifierScopes(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [{
          id: "v1", kind: "validation", description: "",
          rules: [],
          fieldErrorsVar: "fieldErrors",
          inlineBranch: {
            ok: [],
            ng: [
              { id: "s1", kind: "return", description: "", bodyExpression: "{ errors: @fieldErrors }" },
            ],
          },
        }],
      }],
    }));
    expect(issues).toHaveLength(0);
  });

  it("inlineBranch.ok 内で先行 step の outputBinding を参照可能", () => {
    const issues = checkIdentifierScopes(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [
          { id: "s0", kind: "compute", description: "", expression: "'r'", outputBinding: { name: "requestId" } },
          {
            id: "v1", kind: "validation", description: "",
            rules: [],
            inlineBranch: {
              ok: [
                { id: "s1", kind: "return", description: "", bodyExpression: "{ requestId: @requestId }" },
              ],
              ng: [],
            },
          },
        ],
      }],
    }));
    expect(issues).toHaveLength(0);
  });
});

// #1289: @var.<scope>.<name> grammar-aware check (RFC #1264 verdict 実装)
describe("checkIdentifierScopes — #1289 @var.<scope>.<name> grammar-aware", () => {
  describe("flowParameter scope", () => {
    it("@var.flowParameter.<name> が action.inputs に存在 → OK", () => {
      const issues = checkIdentifierScopes(makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          inputs: [{ name: "customerId", type: "number" }],
          steps: [
            { id: "s1", kind: "compute", description: "", expression: "@var.flowParameter.customerId * 2", outputBinding: { name: "doubled" } },
          ],
        }],
      }));
      expect(issues.filter((i) => i.identifier.startsWith("var.flowParameter"))).toHaveLength(0);
    });

    it("@var.flowParameter.<name> が action.inputs に無い → UNKNOWN_IDENTIFIER", () => {
      const issues = checkIdentifierScopes(makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          inputs: [{ name: "customerId", type: "number" }],
          steps: [
            { id: "s1", kind: "compute", description: "", expression: "@var.flowParameter.unknownInput", outputBinding: { name: "x" } },
          ],
        }],
      }));
      expect(issues.some((i) => i.identifier === "var.flowParameter.unknownInput")).toBe(true);
    });

    it("@var.flowParameter (name 欠落) → error", () => {
      const issues = checkIdentifierScopes(makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          steps: [
            { id: "s1", kind: "compute", description: "", expression: "@var.flowParameter", outputBinding: { name: "x" } },
          ],
        }],
      }));
      expect(issues.some((i) => i.identifier === "var.flowParameter")).toBe(true);
    });
  });

  describe("action scope", () => {
    it("@var.action.<name> が先行 step の outputBinding に存在 → OK (retail dogfood 実例)", () => {
      const issues = checkIdentifierScopes(makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          steps: [
            {
              id: "tx-step", kind: "transactionScope", description: "",
              steps: [
                { id: "inner", kind: "compute", description: "", expression: "1", outputBinding: { name: "value" } },
              ],
              outputBinding: { name: "txResult" },
            },
            { id: "next", kind: "return", description: "", bodyExpression: "{ committed: @var.action.txResult.committed }" },
          ],
        }],
      }));
      expect(issues.filter((i) => i.identifier.startsWith("var.action"))).toHaveLength(0);
    });

    it("@var.action.<name> が action scope に無い → UNKNOWN_IDENTIFIER", () => {
      const issues = checkIdentifierScopes(makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          steps: [
            { id: "s1", kind: "compute", description: "", expression: "@var.action.notDeclared", outputBinding: { name: "x" } },
          ],
        }],
      }));
      expect(issues.some((i) => i.identifier === "var.action.notDeclared")).toBe(true);
    });
  });

  describe("loop scope", () => {
    it("@var.loop.<collectionItemName> → OK (loop iteration item 参照)", () => {
      const issues = checkIdentifierScopes(makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          inputs: [{ name: "items", type: { kind: "array", itemType: "number" } }],
          steps: [{
            id: "loop1", kind: "loop", description: "",
            loopKind: "collection",
            collectionSource: "@inputs.items",
            collectionItemName: "item",
            steps: [
              { id: "inner", kind: "compute", description: "", expression: "@var.loop.item * 2", outputBinding: { name: "doubled" } },
            ],
          }],
        }],
      }));
      expect(issues.filter((i) => i.identifier.startsWith("var.loop"))).toHaveLength(0);
    });

    it("@var.loop.<collectionIndexName> → OK (collection loop index 参照、#1264 verdict 観点 3)", () => {
      const issues = checkIdentifierScopes(makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          inputs: [{ name: "items", type: { kind: "array", itemType: "number" } }],
          steps: [{
            id: "loop1", kind: "loop", description: "",
            loopKind: "collection",
            collectionSource: "@inputs.items",
            collectionItemName: "item",
            collectionIndexName: "idx",
            steps: [
              { id: "inner", kind: "compute", description: "", expression: "@var.loop.idx + 1", outputBinding: { name: "nextIdx" } },
            ],
          }],
        }],
      }));
      expect(issues.filter((i) => i.identifier.startsWith("var.loop"))).toHaveLength(0);
    });

    it("@var.loop.<name> が enclosing loop に無い → UNKNOWN_IDENTIFIER", () => {
      const issues = checkIdentifierScopes(makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          inputs: [{ name: "items", type: { kind: "array", itemType: "number" } }],
          steps: [{
            id: "loop1", kind: "loop", description: "",
            loopKind: "collection",
            collectionSource: "@inputs.items",
            collectionItemName: "item",
            steps: [
              { id: "inner", kind: "compute", description: "", expression: "@var.loop.notDeclared", outputBinding: { name: "x" } },
            ],
          }],
        }],
      }));
      expect(issues.some((i) => i.identifier === "var.loop.notDeclared")).toBe(true);
    });

    it("@var.loop.<name> を loop 外で参照 → UNKNOWN_IDENTIFIER (loop item は外に leak しない)", () => {
      const issues = checkIdentifierScopes(makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          inputs: [{ name: "items", type: { kind: "array", itemType: "number" } }],
          steps: [
            {
              id: "loop1", kind: "loop", description: "",
              loopKind: "collection",
              collectionSource: "@inputs.items",
              collectionItemName: "item",
              steps: [],
            },
            { id: "after", kind: "compute", description: "", expression: "@var.loop.item", outputBinding: { name: "x" } },
          ],
        }],
      }));
      expect(issues.some((i) => i.identifier === "var.loop.item")).toBe(true);
    });
  });

  describe("step scope", () => {
    it("@var.step.<stepId>.<name> が outputBinding.name と一致 → OK", () => {
      const issues = checkIdentifierScopes(makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          steps: [
            { id: "fetch-step", kind: "compute", description: "", expression: "1", outputBinding: { name: "userData" } },
            { id: "use", kind: "return", description: "", bodyExpression: "{ name: @var.step.fetch-step.userData }" },
          ],
        }],
      }));
      expect(issues.filter((i) => i.identifier.startsWith("var.step"))).toHaveLength(0);
    });

    it("@var.step.<unknown-id> → UNKNOWN_IDENTIFIER", () => {
      const issues = checkIdentifierScopes(makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          steps: [
            { id: "s1", kind: "compute", description: "", expression: "@var.step.no-such-step.field", outputBinding: { name: "x" } },
          ],
        }],
      }));
      expect(issues.some((i) => i.identifier === "var.step.no-such-step")).toBe(true);
    });

    it("@var.step.<id>.<wrongName> → outputBinding.name mismatch detected", () => {
      const issues = checkIdentifierScopes(makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          steps: [
            { id: "fetch-step", kind: "compute", description: "", expression: "1", outputBinding: { name: "correctName" } },
            { id: "use", kind: "return", description: "", bodyExpression: "@var.step.fetch-step.wrongName" },
          ],
        }],
      }));
      expect(issues.some((i) => i.identifier === "var.step.fetch-step.wrongName")).toBe(true);
    });
  });

  describe("tx scope", () => {
    it("@var.tx.<txStepId>.committed (予約値) → OK (expose 不要)", () => {
      const issues = checkIdentifierScopes(makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          steps: [
            {
              id: "tx-confirm", kind: "transactionScope", description: "",
              steps: [
                { id: "inner", kind: "compute", description: "", expression: "1", outputBinding: { name: "v" } },
              ],
            },
            { id: "check", kind: "return", description: "", bodyExpression: "{ ok: @var.tx.tx-confirm.committed }" },
          ],
        }],
      }));
      expect(issues.filter((i) => i.identifier.startsWith("var.tx"))).toHaveLength(0);
    });

    it("@var.tx.<txStepId>.error / .diagnostics (予約値) → OK", () => {
      const issues = checkIdentifierScopes(makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          steps: [
            {
              id: "tx-confirm", kind: "transactionScope", description: "",
              steps: [
                { id: "inner", kind: "compute", description: "", expression: "1", outputBinding: { name: "v" } },
              ],
            },
            { id: "log-err", kind: "log", description: "", level: "error", message: "${@var.tx.tx-confirm.error.code} / ${@var.tx.tx-confirm.diagnostics}" },
          ],
        }],
      }));
      expect(issues.filter((i) => i.identifier.startsWith("var.tx"))).toHaveLength(0);
    });

    it("@var.tx.<unknown-id> → UNKNOWN_IDENTIFIER", () => {
      const issues = checkIdentifierScopes(makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          steps: [
            { id: "s1", kind: "compute", description: "", expression: "@var.tx.no-such-tx.committed", outputBinding: { name: "x" } },
          ],
        }],
      }));
      expect(issues.some((i) => i.identifier === "var.tx.no-such-tx")).toBe(true);
    });

    it("@var.tx.<stepId> で <stepId> が非 transactionScope → UNKNOWN_IDENTIFIER", () => {
      const issues = checkIdentifierScopes(makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          steps: [
            { id: "compute-step", kind: "compute", description: "", expression: "1", outputBinding: { name: "v" } },
            { id: "wrong", kind: "return", description: "", bodyExpression: "@var.tx.compute-step.committed" },
          ],
        }],
      }));
      expect(issues.some((i) => i.identifier === "var.tx.compute-step")).toBe(true);
    });
  });

  describe("global scope (silent pass、project-level)", () => {
    it("@var.global.<name> は silent pass (本 PR scope 外、別 validator 担当)", () => {
      const issues = checkIdentifierScopes(makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          steps: [
            { id: "s1", kind: "compute", description: "", expression: "@var.global.tenantId", outputBinding: { name: "x" } },
          ],
        }],
      }));
      expect(issues.filter((i) => i.identifier.startsWith("var.global"))).toHaveLength(0);
    });
  });

  describe("shorthand @var.<name> (lexical chain auto-infer)", () => {
    it("@var.<name> が known scope に存在 → OK", () => {
      const issues = checkIdentifierScopes(makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          inputs: [{ name: "amount", type: "number" }],
          steps: [
            { id: "s1", kind: "compute", description: "", expression: "@var.amount * 2", outputBinding: { name: "doubled" } },
          ],
        }],
      }));
      expect(issues.filter((i) => i.identifier.startsWith("var."))).toHaveLength(0);
    });

    it("@var.<name> が known scope に無い → UNKNOWN_IDENTIFIER", () => {
      const issues = checkIdentifierScopes(makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          steps: [
            { id: "s1", kind: "compute", description: "", expression: "@var.notDeclared", outputBinding: { name: "x" } },
          ],
        }],
      }));
      expect(issues.some((i) => i.identifier === "var.notDeclared")).toBe(true);
    });

    it("@var 単独 (path 欠落) → error", () => {
      const issues = checkIdentifierScopes(makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          steps: [
            { id: "s1", kind: "compute", description: "", expression: "@var", outputBinding: { name: "x" } },
          ],
        }],
      }));
      expect(issues.some((i) => i.identifier === "var")).toBe(true);
    });
  });

  describe("tryCatch.errorVar (catch block 内 named binding)", () => {
    it("catch branch 内で @var.<errorVar> 参照 → OK", () => {
      const issues = checkIdentifierScopes(makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          steps: [
            {
              id: "br1", kind: "branch", description: "",
              branches: [
                {
                  id: "catch", code: "A",
                  condition: { kind: "tryCatch", errorCode: "VALIDATION_FAILED", errorVar: "caughtError" },
                  steps: [
                    { id: "log", kind: "log", description: "", level: "error", message: "${@var.caughtError.code}: ${@var.caughtError.message}" },
                  ],
                },
              ],
            },
          ],
        }],
      }));
      expect(issues.filter((i) => i.identifier.startsWith("var.caughtError"))).toHaveLength(0);
    });

    it("catch branch 外 (兄弟 branch) で errorVar 参照 → UNKNOWN_IDENTIFIER (scope leak しない)", () => {
      const issues = checkIdentifierScopes(makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          steps: [
            {
              id: "br1", kind: "branch", description: "",
              branches: [
                {
                  id: "catch", code: "A",
                  condition: { kind: "tryCatch", errorCode: "VALIDATION_FAILED", errorVar: "caughtError" },
                  steps: [],
                },
                {
                  id: "other", code: "B",
                  condition: { kind: "expression", expression: "@var.caughtError" },
                  steps: [],
                },
              ],
            },
          ],
        }],
      }));
      expect(issues.some((i) => i.identifier === "var.caughtError")).toBe(true);
    });
  });

  describe("retail dogfood で実発生する canonical 形式の regression", () => {
    it("@var.action.txResult.committed (TX expose 予約値) → OK", () => {
      const issues = checkIdentifierScopes(makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          steps: [
            {
              id: "tx-confirm", kind: "transactionScope", description: "",
              steps: [
                { id: "inner", kind: "compute", description: "", expression: "1", outputBinding: { name: "v" } },
              ],
              outputBinding: { name: "txResult" },
            },
            { id: "after", kind: "return", description: "", bodyExpression: "@var.action.txResult.committed" },
            { id: "alt", kind: "compute", description: "", expression: "@var.action.txResult.error.code === 'STOCK_SHORTAGE'", outputBinding: { name: "isShortage" }, runIf: "@var.action.txResult.committed == false" },
          ],
        }],
      }));
      expect(issues.filter((i) => i.identifier.startsWith("var"))).toHaveLength(0);
    });
  });

  // #1289 独立レビュー follow-up: TX inner var leak 防止 (process-flow-variables.md §3.7)
  describe("#1289 follow-up: TX inner var leak 防止", () => {
    it("TX 内の outputBinding を TX 外で shorthand @<innerVar> 参照 → UNKNOWN_IDENTIFIER (leak しない)", () => {
      const issues = checkIdentifierScopes(makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          steps: [
            {
              id: "tx-confirm", kind: "transactionScope", description: "",
              steps: [
                { id: "inner-step", kind: "compute", description: "", expression: "1", outputBinding: { name: "secretInnerVar" } },
              ],
              outputBinding: { name: "txResult" },
            },
            // TX 外で TX inner の outputBinding 名を shorthand 参照 → spec §3.7 違反、leak 防止が機能していれば UNKNOWN
            { id: "leak-attempt", kind: "return", description: "", bodyExpression: "@secretInnerVar" },
          ],
        }],
      }));
      expect(issues.some((i) => i.identifier === "secretInnerVar")).toBe(true);
    });

    it("TX 内の outputBinding を TX 外で @var.<innerVar> shorthand 参照 → UNKNOWN_IDENTIFIER", () => {
      const issues = checkIdentifierScopes(makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          steps: [
            {
              id: "tx-confirm", kind: "transactionScope", description: "",
              steps: [
                { id: "inner-step", kind: "compute", description: "", expression: "1", outputBinding: { name: "secretInnerVar" } },
              ],
              outputBinding: { name: "txResult" },
            },
            { id: "leak-attempt", kind: "return", description: "", bodyExpression: "@var.secretInnerVar" },
          ],
        }],
      }));
      expect(issues.some((i) => i.identifier === "var.secretInnerVar")).toBe(true);
    });

    it("TX 外の outputBinding (TX wrapper 自身) は引き続き参照可 (TX 完了後の通常変数として)", () => {
      const issues = checkIdentifierScopes(makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          steps: [
            {
              id: "tx-confirm", kind: "transactionScope", description: "",
              steps: [
                { id: "inner-step", kind: "compute", description: "", expression: "1", outputBinding: { name: "secretInnerVar" } },
              ],
              outputBinding: { name: "txResult" },
            },
            // TX wrapper 自身 (`txResult`) は parent known に居る → shorthand 参照 OK
            { id: "ok", kind: "return", description: "", bodyExpression: "@txResult" },
          ],
        }],
      }));
      expect(issues.filter((i) => i.identifier === "txResult")).toHaveLength(0);
    });

    it("TX 内 step が TX 内で先行 step の outputBinding を参照 → OK (TX scope 内では引き続き見える)", () => {
      const issues = checkIdentifierScopes(makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          steps: [
            {
              id: "tx-confirm", kind: "transactionScope", description: "",
              steps: [
                { id: "step-a", kind: "compute", description: "", expression: "1", outputBinding: { name: "a" } },
                { id: "step-b", kind: "compute", description: "", expression: "@a + 1", outputBinding: { name: "b" } },
              ],
            },
          ],
        }],
      }));
      expect(issues).toHaveLength(0);
    });

    it("TX.onCommit 内で TX 内 step の outputBinding 参照 → OK (commit context)", () => {
      const issues = checkIdentifierScopes(makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          steps: [
            {
              id: "tx-confirm", kind: "transactionScope", description: "",
              steps: [
                { id: "step-a", kind: "compute", description: "", expression: "1", outputBinding: { name: "committedValue" } },
              ],
              onCommit: [
                { id: "log-success", kind: "log", description: "", level: "info", message: "committed: ${@committedValue}" },
              ],
            },
          ],
        }],
      }));
      expect(issues).toHaveLength(0);
    });
  });

  // #1289 独立レビュー follow-up: extractReferences regex の path 部 digit-start 許容
  describe("#1289 follow-up: path 部 digit-start 許容", () => {
    it("@var.step.<stepId>.404-not-found 形式の参照 (response-id / outcome-id) を正しく parse", () => {
      // step の outputBinding.name と 404-not-found は一致しないため step scope 検証で
      // mismatch error が出る (= regex が 404-not-found を path として正しく抽出している証拠)
      const issues = checkIdentifierScopes(makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          steps: [
            { id: "fetch-step", kind: "compute", description: "", expression: "1", outputBinding: { name: "data" } },
            { id: "use", kind: "return", description: "", bodyExpression: "@var.step.fetch-step.404-not-found" },
          ],
        }],
      }));
      // path[2]="404-not-found" が抽出されて name 比較に到達、mismatch error として捕捉
      expect(issues.some((i) => i.identifier === "var.step.fetch-step.404-not-found")).toBe(true);
    });

    it("path 部 digit-start を含む参照が完全に extract される (regex 部分一致で切れない)", () => {
      // 旧 regex `[a-zA-Z_]` のみで digit-start path segment 不可だったため
      // `@var.action.txResult` の後ろに `.committed` が続いても segment 名が `committed` なので OK だった。
      // 本 fix の趣旨は digit-start 識別子 (例: outcome-id `404-not-found`) を含む path を扱えるようにすること。
      // 副作用として通常の camelCase path は引き続き正しく動くことを確認:
      const issues = checkIdentifierScopes(makeGroup({
        actions: [{
          id: "a1", name: "f", trigger: "click",
          inputs: [{ name: "amount", type: "number" }],
          steps: [
            { id: "s1", kind: "compute", description: "", expression: "@var.flowParameter.amount", outputBinding: { name: "doubled" } },
          ],
        }],
      }));
      expect(issues.filter((i) => i.identifier.startsWith("var.flowParameter"))).toHaveLength(0);
    });
  });
});

describe("checkIdentifierScopes — 配下の工程 (subSteps) は親の本体のあとに走査する", () => {
  it("親 (繰り返し) の本体で宣言した変数を、子が参照しても未宣言にならない", () => {
    const issues = checkIdentifierScopes(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [
          {
            id: "s1", kind: "loop", description: "", loopKind: "count", countExpression: "3",
            steps: [{ id: "s2", kind: "compute", description: "", expression: "1", outputBinding: { name: "acc" } }],
            subSteps: [{ id: "s3", kind: "compute", description: "", expression: "@var.acc + 1" }],
          },
        ],
      }],
    }));
    expect(issues.filter((i) => i.code === "UNKNOWN_IDENTIFIER")).toHaveLength(0);
  });

  it("子の中で、まだ宣言されていない変数を参照すれば、未宣言になる (入れ子の中も検査される)", () => {
    const issues = checkIdentifierScopes(makeGroup({
      actions: [{
        id: "a1", name: "f", trigger: "click",
        steps: [{ id: "s1", kind: "compute", description: "", expression: "1", subSteps: [{ id: "s3", kind: "compute", description: "", expression: "@var.nothing + 1" }] }],
      }],
    }));
    expect(issues.some((i) => i.code === "UNKNOWN_IDENTIFIER" && i.identifier === "var.nothing")).toBe(true);
  });
});

describe("checkIdentifierScopes — 組み込みの @identity (#1645)", () => {
  const flow = (sql: string, ambient?: string) => ({
    ...(ambient ? { context: { ambientVariables: [{ name: ambient, type: "string" }] } } : {}),
    actions: [{ id: "act-001", steps: [{ id: "step-01", kind: "dbAccess", sql }] }],
  }) as unknown as ProcessFlow;
  const identifiers = (f: ProcessFlow) => checkIdentifierScopes(f).map((i) => i.identifier);

  it("決まった名前と、名前の無い @identity (全体) は、宣言なしで参照できる", () => {
    const sql = "SELECT @identity.kind, @identity.sub, @identity.role, @identity.scopes.length, @identity.via, @identity.claims.deviceId, @identity?.sub, @fn.roleAtLeast(@identity, 'writer'), !@fn.isAgent(@identity)";
    expect(identifiers(flow(sql))).toEqual([]);
  });

  it("一覧に無い名前・名前の無い claims・値の下の名前はエラー", () => {
    expect(identifiers(flow("SELECT @identity.deviceId, @identity?.deviceId, @identity.claims, @identity.sub.x")))
      .toEqual(["identity.deviceId", "identity.deviceId", "identity.claims", "identity.sub.x"]);
  });

  it("角括弧の書き方はエラー (名前の確かめをすり抜けない)。claims の項目の下は通る", () => {
    expect(identifiers(flow("SELECT @identity['deviceId'], @identity?.['sub'], @identity.sub['x'], @identity.scopes[0], @identity.claims['x']")))
      .toEqual(["identity", "identity", "identity.sub", "identity.scopes", "identity.claims"]);
    expect(identifiers(flow("SELECT @identity.claims.groups[0], [@identity], @fn.f([@identity.sub])"))).toEqual([]);
  });

  it("値の下の名前は length もエラー。scopes に続けられるのは length と includes だけ", () => {
    expect(identifiers(flow("SELECT @identity.sub.length, @identity.role?.length, @identity.scopes.foo, @identity.scopes.length.x")))
      .toEqual(["identity.sub.length", "identity.role.length", "identity.scopes.foo", "identity.scopes.length.x"]);
    expect(identifiers(flow("SELECT @identity.scopes.length, @identity.scopes.includes('a'), @identity.scopes?.includes('b')"))).toEqual([]);
  });

  it("identity を ambientVariables・inputs・結果の変数の名前に使うとエラー", () => {
    expect(identifiers(flow("SELECT 1", "identity"))).toEqual(["identity"]);
    const declared = {
      actions: [{
        id: "act-001",
        inputs: [{ name: "identity", type: "string" }],
        steps: [{ id: "step-01", kind: "compute", expression: "1", outputBinding: { name: "identity" } }],
      }],
    } as unknown as ProcessFlow;
    expect(identifiers(declared)).toEqual(["identity", "identity"]);
  });
});

describe("checkIdentifierScopes — 組み込みの @setting・@request (#1648)", () => {
  const flow = (sql: string, input?: string) => ({
    actions: [{ id: "act-001", ...(input ? { inputs: [{ name: input, type: "string" }] } : {}), steps: [{ id: "step-01", kind: "dbAccess", sql }] }],
  }) as unknown as ProcessFlow;
  const identifiers = (f: ProcessFlow) => checkIdentifierScopes(f).map((i) => i.identifier);

  it("@setting.<名前> は、宣言なしで参照できる (値の下の項目・添字も)", () => {
    expect(identifiers(flow("SELECT @setting.retryMax, @setting.agentProposePerCard > 0, @setting.list[0], @setting.limits.perDay"))).toEqual([]);
  });

  it("名前の無い @setting はエラー", () => {
    expect(identifiers(flow("SELECT @setting, @setting['retry.max']"))).toEqual(["setting", "setting"]);
  });

  it("省略できる参照 (?.) も同じに確かめる", () => {
    expect(identifiers(flow("SELECT @setting?.retryMax, @request?.method, @request?.tokenSha256"))).toEqual([]);
    expect(identifiers(flow("SELECT @request?.headers"))).toEqual(["request.headers"]);
  });

  it("@request は tokenSha256 / method / path だけ。名前の無いもの・一覧に無い名前・値の下の名前・角括弧はエラー", () => {
    expect(identifiers(flow("SELECT @request.tokenSha256, @request.method, @request.path"))).toEqual([]);
    expect(identifiers(flow("SELECT @request, @request.headers, @request.path.length, @request['path']")))
      .toEqual(["request", "request.headers", "request.path.length", "request"]);
  });

  it("request・setting は予約の名前: 変数に宣言するとエラーで、@request・@setting は組み込みとして確かめる (#1678 の再レビュー)", () => {
    const issues = checkIdentifierScopes(flow("SELECT @request.anything, @setting.x", "request"));
    expect(issues.map((i) => i.identifier)).toEqual(["request", "request.anything"]);
    expect(issues[0].message).toContain("request は要求の頭を指す組み込みの名前です");
    const declared = {
      context: { ambientVariables: [{ name: "setting", type: "object" }] },
      actions: [{ id: "act-001", steps: [{ id: "step-01", kind: "compute", expression: "1", outputBinding: { name: "request" } }] }],
    } as unknown as ProcessFlow;
    expect(checkIdentifierScopes(declared).map((i) => i.identifier)).toEqual(["setting", "request"]);
  });
});

describe("checkIdentifierScopes — 流しの応答の式 (#1673)", () => {
  const flow = (query: Record<string, string>, where: string) => makeGroup({
    actions: [{
      id: "a1", name: "f", trigger: "click",
      inputs: [{ name: "id", type: "string" }],
      steps: [{ id: "s1", kind: "dbAccess", description: "", tableId: "t", operation: "SELECT", outputBinding: { name: "session" } }],
      responses: [{ id: "r", status: 200, stream: { relay: { systemRef: "x", path: "/p", query }, sources: [{ event: "run", tableId: "t", where, watchColumns: ["a"], intervalSeconds: 1 }] } }],
    }],
  });
  it("入力・工程の結果の変数を使う式は通り、無い名前は知らせる", () => {
    expect(checkIdentifierScopes(flow({ id: "@session.id", lines: "300" }, "id = @inputs.id"))).toEqual([]);
    const issues = checkIdentifierScopes(flow({ id: "@sesion.id" }, "id = @nope"));
    expect(issues.map((i) => i.path)).toEqual(["actions[0].responses[0].stream.relay.query.id", "actions[0].responses[0].stream.sources[0].where"]);
    expect(issues.map((i) => i.identifier)).toEqual(["sesion", "nope"]);
  });
});
