/**
 * 新しい画面の遷移の id (shared の newScreenTransitionId。#1827) が、スキーマの遷移の id の決まり (LocalId: 使える文字と長さ) に、
 * 長い画面の ID 2 つ (画面の ID の上限の長さ) でも収まるか。決まりは schemas/v3 のファイルから読む (スキーマが変わったら、ここで分かる)
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { newScreenTransitionId } from "@harmony/shared";

const SCHEMAS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../schemas/v3");
const COMMON = JSON.parse(fs.readFileSync(path.join(SCHEMAS, "common.v3.schema.json"), "utf-8"));
const HARMONY = JSON.parse(fs.readFileSync(path.join(SCHEMAS, "harmony.v3.schema.json"), "utf-8"));
const LOCAL_ID = COMMON.$defs.LocalId as { pattern: string; maxLength?: number; minLength?: number };
const ENTITY_ID = COMMON.$defs.EntityId as { allOf: Array<{ pattern?: string }>; maxLength: number };
const fitsLocalId = (id: string) => new RegExp(LOCAL_ID.pattern).test(id) && id.length >= (LOCAL_ID.minLength ?? 0) && id.length <= (LOCAL_ID.maxLength ?? Infinity);
const fitsEntityId = (id: string) => ENTITY_ID.allOf.every((p) => !p.pattern || new RegExp(p.pattern).test(id)) && id.length <= ENTITY_ID.maxLength;

describe("画面の遷移の id とスキーマの決まり (#1827)", () => {
  it("遷移の id の欄は LocalId で、遷移元・遷移先は画面の ID (EntityId)", () => {
    const props = HARMONY.$defs.ScreenTransitionEntry.properties;
    expect(props.id.$ref).toBe("common.v3.schema.json#/$defs/LocalId");
    expect(props.sourceScreenId.$ref).toBe("common.v3.schema.json#/$defs/EntityId");
  });

  it("長い画面の ID 2 つ (上限の長さ) でも、同じ組の 2 本目・100 本目でも、決まりに収まり、今ある id と重ならない", () => {
    const long = (head: string) => (head + "-x1".repeat(ENTITY_ID.maxLength)).slice(0, ENTITY_ID.maxLength).replace(/-$/, "z");
    const s = long("s"), t = long("t");
    expect([s.length, t.length]).toEqual([ENTITY_ID.maxLength, ENTITY_ID.maxLength]);
    expect(fitsEntityId(s) && fitsEntityId(t)).toBe(true);
    const many = [`${s}--${t}`, ...Array.from({ length: 98 }, (_, i) => `${s}--${t}--${i + 2}`)];
    for (const used of [[], [`${s}--${t}`], many]) {
      const id = newScreenTransitionId(s, t, used);
      expect(fitsLocalId(id), id).toBe(true);
      expect(used).not.toContain(id);
    }
  });

  it("古いデータで画面の id が決まりに合わないときの番号 (tr-NN) も、決まりに収まる", () => {
    expect(fitsLocalId(newScreenTransitionId("画面1", "s2", []))).toBe(true);
  });
});
