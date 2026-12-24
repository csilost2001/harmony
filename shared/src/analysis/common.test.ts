import { describe, expect, it } from "vitest";
import { genericDefinitionRefs } from "./common.js";

describe("genericDefinitionRefs (汎用定義の参照の拾い方)", () => {
  it("名前の文字は保存の検査と同じ ([A-Za-z0-9_-])。ハイフン・数字で始まる名前も拾う (#1798)", () => {
    const text = JSON.stringify({
      a: "generic-definitions/component-definition/OrderValidator",
      b: "generic-definitions/message/stock-shortage",
      c: "generic-definitions/exception-type/2fa_required.json",
    });
    expect([...genericDefinitionRefs(text)].sort()).toEqual(["component-definition/OrderValidator", "exception-type/2fa_required", "message/stock-shortage"]);
  });
});
