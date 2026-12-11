/**
 * ビュー定義のカンバン (kanban) の schema の受け付けと拒否 (#1684: cardLink・readOnlyWhen・narrowLayout)。
 * 題材は ai-skills/generate-code/golden-examples/kanban-react/design.json のビュー定義。
 */
import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { buildHarmonyAjv } from "@harmony/shared";
import type Ajv2020 from "ajv/dist/2020";
import design from "../../../ai-skills/generate-code/golden-examples/kanban-react/design.json";

const v3Dir = resolve(__dirname, "../../../schemas/v3");
const loadJson = (path: string): object => JSON.parse(readFileSync(path, "utf-8")) as object;

let validate: ReturnType<InstanceType<typeof Ajv2020>["compile"]>;
beforeAll(() => {
  const ajv = buildHarmonyAjv();
  ajv.addSchema(loadJson(join(v3Dir, "common.v3.schema.json")));
  validate = ajv.compile(loadJson(join(v3Dir, "view-definition.v3.schema.json")));
});

type Rec = Record<string, unknown>;
const vd = (patch: Rec = {}): Rec => {
  const v = {
    uuid: "00000000-0000-4000-8000-000000000001", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
    ...structuredClone(design.viewDefinitions[0]),
  } as unknown as Rec;
  v.kanban = { ...(v.kanban as Rec), ...patch };
  return v;
};
const errors = (): string => JSON.stringify(validate.errors ?? []);

describe("ビュー定義 kanban の schema (#1684)", () => {
  it("見本のビュー定義 (cardLink・readOnlyWhen を持つ) を受け付ける", () => {
    expect(validate(vd()), errors()).toBe(true);
  });

  it("cardLink: params は省ける。narrowLayout は stack / scroll。readOnlyWhen の values は文字・数・真偽", () => {
    for (const patch of [
      { cardLink: { screenId: "card-detail" } },
      { cardLink: { screenId: "card-detail", params: { cardId: "id", tab_name: "title" } } },
      { narrowLayout: "stack" },
      { narrowLayout: "scroll" },
      { narrowLayout: "tabs" }, // #1691
      { readOnlyWhen: { column: "state", values: ["Done", 1, 2.5, true, false] } },
      { readOnlyWhen: { column: "claimedBy" } },
    ]) expect(validate(vd(patch)), JSON.stringify(patch) + errors()).toBe(true);
  });

  it("拒否: cardLink に screenId が無い・余分な項目・画面の id でない値・列でない params", () => {
    for (const cardLink of [
      {},
      { params: { cardId: "id" } },
      { screenId: "card-detail", href: "/cards/:id" },
      { screenId: "/cards/:id" },
      { screenId: "card-detail", params: { cardId: "Not Identifier" } },
      { screenId: "card-detail", params: { cardId: 1 } },
      { screenId: "card-detail", params: { "1bad": "id" } },
      "/cards/:id",
    ]) expect(validate(vd({ cardLink })), JSON.stringify(cardLink)).toBe(false);
  });

  it("拒否: readOnlyWhen に column が無い・values が空・values に物や null・余分な項目", () => {
    for (const readOnlyWhen of [
      {},
      { values: ["a"] },
      { column: "state", values: [] },
      { column: "state", values: [{ a: 1 }] },
      { column: "state", values: [null] },
      { column: "state", values: ["a", "a"] },
      { column: "state", expr: "state == 'Done'" },
      { column: "Not Identifier" },
    ]) expect(validate(vd({ readOnlyWhen })), JSON.stringify(readOnlyWhen)).toBe(false);
  });

  it("拒否: narrowLayout が stack / scroll / tabs 以外", () => {
    for (const narrowLayout of ["grid", "", "tab", 1, null]) expect(validate(vd({ narrowLayout })), String(narrowLayout)).toBe(false);
  });
});
