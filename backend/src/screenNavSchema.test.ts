/**
 * 一覧と画面のつながりの形 (#1650): 一覧の行の選択・行のリンク (presentation.selection / rowLink)、
 * 部品のリンクの引数 (props.params)・幅ごとの出し分け (props.hideOn) を、スキーマが受け付け、誤った形を拒否すること。
 */
import { describe, it, expect, beforeAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { buildHarmonyAjv } from "@harmony/shared";

const ROOT = path.resolve(import.meta.dirname, "../..");
const SCHEMAS = path.join(ROOT, "schemas", "v3");
const read = (p: string) => JSON.parse(fs.readFileSync(p, "utf-8"));

let screenValid: (d: unknown) => boolean;
beforeAll(() => {
  const ajv = buildHarmonyAjv();
  for (const f of fs.readdirSync(SCHEMAS).filter((n) => n.endsWith(".json"))) ajv.addSchema(read(path.join(SCHEMAS, f)));
  const s = ajv.getSchema(read(path.join(SCHEMAS, "screen.v3.schema.json")).$id)!;
  screenValid = (d) => s(d) as boolean;
});

const screen = () => read(path.join(ROOT, "examples/retail/harmony/screens/cart.json"));
const withList = (presentation: Record<string, unknown>) => {
  const s = screen();
  s.items.push({ id: "rows", label: "一覧", type: { kind: "array", itemType: "json" }, direction: "out", presentation: { kind: "table", ...presentation } });
  return s;
};
const withNodeProps = (props: Record<string, unknown>) => {
  const s = screen();
  s.layout.nodes.push({ id: "toX", type: "link", props: { label: "X", screenRef: "cart", ...props } });
  return s;
};

describe("一覧の行の選択・行のリンク (screen-item の presentation)", () => {
  it("正しい形を受け付ける", () => {
    expect(screenValid(withList({ selection: "single" }))).toBe(true);
    expect(screenValid(withList({ selection: "none", rowLink: { screenRef: "session-detail", params: { id: "@row.id", projectId: "@route.projectId" }, column: "title" } }))).toBe(true);
    expect(screenValid(withList({ rowLink: { screenRef: "session-detail" } }))).toBe(true);
  });
  it("誤った形を拒否する", () => {
    expect(screenValid(withList({ selection: "multiple" }))).toBe(false);
    expect(screenValid(withList({ rowLink: { params: { id: "@row.id" } } }))).toBe(false);
    expect(screenValid(withList({ rowLink: { screenRef: "x", params: { id: "" } } }))).toBe(false);
    expect(screenValid(withList({ rowLink: { screenRef: "x", params: { "a b": "1" } } }))).toBe(false);
    expect(screenValid(withList({ rowLink: { screenRef: "x", target: "_blank" } }))).toBe(false);
  });
});

describe("部品のリンクの引数・幅ごとの出し分け (LayoutNodeProps)", () => {
  it("正しい形を受け付ける", () => {
    expect(screenValid(withNodeProps({ params: { projectId: "@item.projectId", tab: "open" } }))).toBe(true);
    expect(screenValid(withNodeProps({ hideOn: ["narrow"] }))).toBe(true);
    expect(screenValid(withNodeProps({ hideOn: ["medium", "wide"] }))).toBe(true);
  });
  it("誤った形を拒否する", () => {
    expect(screenValid(withNodeProps({ params: { projectId: 1 } }))).toBe(false);
    expect(screenValid(withNodeProps({ params: { projectId: "" } }))).toBe(false);
    expect(screenValid(withNodeProps({ hideOn: [] }))).toBe(false);
    expect(screenValid(withNodeProps({ hideOn: ["phone"] }))).toBe(false);
    expect(screenValid(withNodeProps({ hideOn: ["narrow", "narrow"] }))).toBe(false);
  });
});
