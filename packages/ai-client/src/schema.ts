/**
 * 答えの schema の決まり (設計 4.3) の確かめと、答えの確かめ (JSON Schema 2020-12)。
 */
import Ajv2020 from "ajv/dist/2020";
import type { ValidateFunction } from "ajv";
import type { AiIssue } from "./types";

type Schema = Record<string, unknown>;

/** どちらの AI でも動かない書き方 */
const FORBIDDEN_KEYWORDS: Record<string, string> = {
  oneOf: "oneOf は使えません。anyOf を使ってください。",
  not: "not は使えません。",
  if: "if / then / else は使えません。",
  then: "if / then / else は使えません。",
  else: "if / then / else は使えません。",
  allOf: "allOf は使えません。項目を 1 つの object にまとめてください。",
  nullable: "nullable は使えません。\"type\": [\"string\", \"null\"] のように null を型に入れてください。",
  dependentSchemas: "dependentSchemas は使えません。",
  dependentRequired: "dependentRequired は使えません。",
  patternProperties: "patternProperties は使えません。キーが決まらないものは { key, value } の配列にしてください。",
  unevaluatedProperties: "unevaluatedProperties は使えません。additionalProperties: false を使ってください。",
};

function isObject(value: unknown): value is Schema {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function typesOf(schema: Schema): string[] {
  const t = schema.type;
  if (typeof t === "string") return [t];
  if (Array.isArray(t)) return t.filter((x): x is string => typeof x === "string");
  return [];
}

function escapePointer(key: string): string {
  return key.replace(/~/g, "~0").replace(/\//g, "~1");
}

/** 4.3 の決まりに合わない所を返す。空なら合っている。アプリの試験で使う */
export function checkResponseSchema(schema: Record<string, unknown>): AiIssue[] {
  const issues: AiIssue[] = [];
  if (!isObject(schema)) {
    return [{ path: "", message: "schema は object で書いてください。" }];
  }
  if (!typesOf(schema).includes("object") || typesOf(schema).length !== 1) {
    issues.push({ path: "", message: "いちばん外は \"type\": \"object\" にしてください。" });
  }
  const defs: Record<string, Schema> = {};
  for (const key of ["$defs", "definitions"]) {
    const d = schema[key];
    if (isObject(d)) for (const [name, def] of Object.entries(d)) if (isObject(def)) defs[`#/${key}/${name}`] = def;
  }

  const walk = (node: unknown, path: string): void => {
    if (typeof node === "boolean") return;
    if (!isObject(node)) {
      issues.push({ path, message: "schema の書き方が違います (object でも true / false でもありません)。" });
      return;
    }
    for (const [kw, msg] of Object.entries(FORBIDDEN_KEYWORDS)) {
      if (kw in node) issues.push({ path: `${path}/${kw}`, message: msg });
    }
    const ref = node.$ref;
    if (ref !== undefined) {
      if (typeof ref !== "string" || !ref.startsWith("#")) {
        issues.push({ path: `${path}/$ref`, message: "外の $ref は使えません。$defs に入れて \"#/$defs/…\" で指してください。" });
      } else if (!(ref in defs)) {
        issues.push({ path: `${path}/$ref`, message: `$ref の先 (${ref}) がありません。` });
      }
    }
    const types = typesOf(node);
    const props = node.properties;
    if (types.includes("object") || props !== undefined) {
      if (props !== undefined && !isObject(props)) {
        issues.push({ path: `${path}/properties`, message: "properties は object で書いてください。" });
      }
      const ap = node.additionalProperties;
      if (ap !== undefined && ap !== false) {
        issues.push({
          path: `${path}/additionalProperties`,
          message: "additionalProperties は false にするか省いてください。キーが決まらないものは { key, value } の配列にしてください。",
        });
      } else if (!isObject(props) || Object.keys(props).length === 0) {
        if (ap === undefined && node.$ref === undefined) {
          issues.push({ path, message: "object には properties で項目を書いてください。キーが決まらないものは { key, value } の配列にしてください。" });
        }
      }
      if (isObject(props)) {
        const required = Array.isArray(node.required) ? node.required : [];
        for (const key of Object.keys(props)) {
          if (!required.includes(key)) {
            issues.push({
              path: `${path}/properties/${escapePointer(key)}`,
              message: `「${key}」を required に入れてください。無いことがある項目は null を許してください (例: "type": ["string", "null"])。`,
            });
          }
        }
        for (const [key, sub] of Object.entries(props)) walk(sub, `${path}/properties/${escapePointer(key)}`);
      }
      if (isObject(ap)) walk(ap, `${path}/additionalProperties`);
    }
    if (node.items !== undefined) {
      if (Array.isArray(node.items)) node.items.forEach((s, i) => walk(s, `${path}/items/${i}`));
      else walk(node.items, `${path}/items`);
    }
    if (Array.isArray(node.prefixItems)) node.prefixItems.forEach((s, i) => walk(s, `${path}/prefixItems/${i}`));
    if (Array.isArray(node.anyOf)) node.anyOf.forEach((s, i) => walk(s, `${path}/anyOf/${i}`));
  };

  walk(schema, "");
  for (const key of ["$defs", "definitions"]) {
    const d = schema[key];
    if (isObject(d)) for (const [name, def] of Object.entries(d)) walk(def, `/${key}/${escapePointer(name)}`);
  }

  // くり返し自分を指す $ref (間接も含む)
  const refsOf = (node: unknown, out: Set<string>): Set<string> => {
    if (Array.isArray(node)) node.forEach((n) => refsOf(n, out));
    else if (isObject(node)) {
      if (typeof node.$ref === "string") out.add(node.$ref);
      for (const [k, v] of Object.entries(node)) if (k !== "$defs" && k !== "definitions") refsOf(v, out);
    }
    return out;
  };
  const graph = new Map<string, Set<string>>();
  for (const [name, def] of Object.entries(defs)) graph.set(name, refsOf(def, new Set()));
  const reported = new Set<string>();
  for (const start of graph.keys()) {
    const seen = new Set<string>();
    const stack = [...(graph.get(start) ?? [])];
    while (stack.length > 0) {
      const next = stack.pop()!;
      if (next === start) {
        if (!reported.has(start)) {
          reported.add(start);
          issues.push({ path: start.slice(1), message: "自分をくり返し指す $ref は使えません。" });
        }
        break;
      }
      if (seen.has(next)) continue;
      seen.add(next);
      stack.push(...(graph.get(next) ?? []));
    }
  }
  return issues;
}

/** 送る形: additionalProperties を省いた object に false を足す (元の schema は変えない) */
export function normalizeResponseSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const visit = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(visit);
    if (!isObject(node)) return node;
    const out: Schema = {};
    for (const [k, v] of Object.entries(node)) {
      if (k === "properties" && isObject(v)) {
        out[k] = Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, visit(pv)]));
      } else if ((k === "$defs" || k === "definitions") && isObject(v)) {
        out[k] = Object.fromEntries(Object.entries(v).map(([dk, dv]) => [dk, visit(dv)]));
      } else if (k === "enum" || k === "const" || k === "default" || k === "examples" || k === "required") {
        out[k] = v;
      } else {
        out[k] = visit(v);
      }
    }
    if ((typesOf(out).includes("object") || isObject(out.properties)) && out.additionalProperties === undefined) {
      out.additionalProperties = false;
    }
    return out;
  };
  return visit(schema) as Record<string, unknown>;
}

/**
 * 組み立てた確かめの関数は、schema の中身 (JSON の文字) で引く。上限つき。
 * - 同じ内容の schema を毎回作り直して渡すアプリでも、増え続けない
 * - 組み立てごとに新しい Ajv を使う (同じ $id の schema を 2 回組み立てると、共有の Ajv は断るため)
 */
const MAX_COMPILED = 200;
const compiled = new Map<string, ValidateFunction>();

function compile(schema: Record<string, unknown>): ValidateFunction {
  const key = JSON.stringify(schema);
  const hit = compiled.get(key);
  if (hit) {
    compiled.delete(key);
    compiled.set(key, hit);
    return hit;
  }
  const validate = new Ajv2020({ allErrors: true, strict: false, validateFormats: false }).compile(schema);
  compiled.set(key, validate);
  if (compiled.size > MAX_COMPILED) compiled.delete(compiled.keys().next().value as string);
  return validate;
}

/** 答えを schema で確かめる。違う所を返す (空なら合っている) */
export function validateAgainstSchema(schema: Record<string, unknown>, value: unknown): AiIssue[] {
  const validate = compile(schema);
  if (validate(value)) return [];
  return (validate.errors ?? []).map((e) => ({
    path: e.instancePath || "",
    message: e.message ?? "schema に合いません",
  }));
}

/** schema として読めるか (ajv が組み立てられるか) */
export function compileIssues(schema: Record<string, unknown>): AiIssue[] {
  try {
    compile(schema);
    return [];
  } catch (e) {
    return [{ path: "", message: `schema として読めません: ${e instanceof Error ? e.message : String(e)}` }];
  }
}
