/**
 * 規約 (conventions/catalog.json) を 1 件ずつ読む・探す・足す・直す・消す (#1624)。
 *
 * 規約は大きくなる (メッセージが数百件・数万文字)。全体を読む get_conventions と全体を置き換える save_conventions だけでは、
 * AI クライアントの結果の上限を超えて読めず、全体を写して渡すこともできない。そこで:
 * - listConventionEntries: 区分・キーの前方一致・文の一部で絞り、件数と開始位置で区切って返す
 * - planConventionUpdate: 複数件の追加・変更・削除を、スキーマで 1 件ずつ検査し、結果 (予行) と書いたあとの全体を作る
 *
 * 区分は、規約のスキーマの区分 (msg・regex・limit など、fieldKeys も) と、拡張の区分 (extensionCategories.<名前>) 。
 * 拡張の区分は、規約にすでにあるものだけを受ける (打ち間違いで新しい区分ができないように)。
 */
import fs from "fs/promises";
import path from "path";
import type { ErrorObject, ValidateFunction } from "ajv";
import { buildHarmonyAjv } from "@harmony/shared";
import { selectAjvErrors } from "./ajvMessages.js";
import { SCHEMAS_DIR } from "./storageCore.js";

const SCHEMA_ID = "https://raw.githubusercontent.com/csilost2001/harmony/main/schemas/v3/conventions.v3.schema.json";

/** 区分ではない、規約の最上位の項目 */
const NOT_CATEGORIES = new Set(["$schema", "version", "description", "updatedAt", "i18n", "extensionCategories"]);

type Doc = Record<string, unknown>;
const isRecord = (v: unknown): v is Doc => !!v && typeof v === "object" && !Array.isArray(v);

let schemaPromise: Promise<{ categories: string[]; validatorOf: (category: string) => ValidateFunction | undefined }> | null = null;

/** 規約のスキーマから、区分の一覧と、区分ごとの検査関数 (properties/<区分>) を作る */
function loadSchema() {
  schemaPromise ??= (async () => {
    const ajv = buildHarmonyAjv();
    for (const name of ["common.v3.schema.json", "conventions.v3.schema.json"]) {
      ajv.addSchema(JSON.parse(await fs.readFile(path.join(SCHEMAS_DIR, "v3", name), "utf-8")));
    }
    const schema = JSON.parse(await fs.readFile(path.join(SCHEMAS_DIR, "v3", "conventions.v3.schema.json"), "utf-8")) as { properties: Record<string, unknown> };
    const categories = Object.keys(schema.properties).filter((k) => !NOT_CATEGORIES.has(k));
    const cache = new Map<string, ValidateFunction | undefined>();
    const validatorOf = (category: string) => {
      if (!cache.has(category)) cache.set(category, ajv.getSchema(`${SCHEMA_ID}#/properties/${category}`));
      return cache.get(category);
    };
    return { categories, validatorOf };
  })();
  return schemaPromise;
}

/** スキーマにある区分 (msg・regex・limit… と fieldKeys) */
export async function builtInCategories(): Promise<string[]> {
  return (await loadSchema()).categories;
}

/** 規約にある拡張の区分 (extensionCategories の下の名前) */
function extensionCategoriesOf(doc: Doc): string[] {
  return isRecord(doc.extensionCategories) ? Object.keys(doc.extensionCategories) : [];
}

/** 区分の入れ物 (無ければ undefined)。拡張の区分は extensionCategories.<名前> */
function containerOf(doc: Doc, category: string, builtIns: string[]): Doc | undefined {
  if (builtIns.includes(category)) return isRecord(doc[category]) ? doc[category] as Doc : undefined;
  const ext = isRecord(doc.extensionCategories) ? doc.extensionCategories : undefined;
  return ext && isRecord(ext[category]) ? ext[category] as Doc : undefined;
}

export interface ConventionEntry { category: string; key: string; value?: unknown }

export interface ListFilter {
  category?: string;
  keyPrefix?: string;
  /** キーか値の文の一部 (大文字小文字は区別しない。空白で区切ると AND) */
  query?: string;
  keysOnly?: boolean;
}

/** 規約の区分ごとの件数 (全体を返すと大きすぎるときの要約) */
export async function summarizeConventions(doc: Doc): Promise<{ categories: Record<string, number>; extensionCategories: Record<string, number> }> {
  const builtIns = await builtInCategories();
  const categories: Record<string, number> = {};
  for (const c of builtIns) { const box = containerOf(doc, c, builtIns); if (box) categories[c] = Object.keys(box).length; }
  const extensionCategories: Record<string, number> = {};
  for (const c of extensionCategoriesOf(doc)) extensionCategories[c] = Object.keys(containerOf(doc, c, builtIns) ?? {}).length;
  return { categories, extensionCategories };
}

/** 絞り込んだ 1 件ずつの一覧 (区分の順はスキーマの順、拡張の区分はそのあと。区分の中はファイルの順) */
export async function listConventionEntries(doc: Doc, f: ListFilter): Promise<ConventionEntry[]> {
  const builtIns = await builtInCategories();
  const all = [...builtIns, ...extensionCategoriesOf(doc).filter((c) => !builtIns.includes(c))];
  if (f.category !== undefined && !all.includes(f.category)) {
    throw new Error(`区分 ${f.category} はありません。使える区分: ${all.join(" / ")}`);
  }
  const terms = (f.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const out: ConventionEntry[] = [];
  for (const category of f.category !== undefined ? [f.category] : all) {
    const box = containerOf(doc, category, builtIns);
    if (!box) continue;
    for (const [key, value] of Object.entries(box)) {
      if (f.keyPrefix && !key.startsWith(f.keyPrefix)) continue;
      if (terms.length) {
        const hay = `${key}\n${typeof value === "string" ? value : JSON.stringify(value)}`.toLowerCase();
        if (!terms.every((t) => hay.includes(t))) continue;
      }
      out.push(f.keysOnly ? { category, key } : { category, key, value });
    }
  }
  return out;
}

export interface UpdateOp { op: "set" | "remove"; category: string; key: string; value?: unknown }
export interface UpdateResult { op: UpdateOp["op"]; category: string; key: string; result: "added" | "updated" | "unchanged" | "removed" | "notFound" | "invalid"; before?: unknown; after?: unknown; errors?: string[] }

const formatErrors = (errors: ErrorObject[]) => errors.slice(0, 5).map((e) => `${e.instancePath || "/"} ${e.message ?? ""}${e.params ? ` ${JSON.stringify(e.params)}` : ""}`.trim());
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * 追加・変更・削除をまとめて当てた結果を作る (doc は変えない)。1 件でも invalid (形の違反) か notFound (消すものが無い) があれば、書いてはいけない (ok: false)。
 * 同じ区分・キーを 2 度指定すると、あとのものが勝つ (順に当てる)
 */
export async function planConventionUpdate(doc: Doc, ops: UpdateOp[]): Promise<{ ok: boolean; changed: boolean; results: UpdateResult[]; next: Doc }> {
  const { categories: builtIns, validatorOf } = await loadSchema();
  const next = structuredClone(doc);
  const results: UpdateResult[] = [];
  for (const o of ops) {
    const base = { op: o.op, category: o.category, key: o.key };
    const isBuiltIn = builtIns.includes(o.category);
    if (!isBuiltIn && !extensionCategoriesOf(next).includes(o.category)) {
      results.push({ ...base, result: "invalid", errors: [`区分 ${o.category} はありません。使える区分: ${[...builtIns, ...extensionCategoriesOf(next)].join(" / ")} (新しい拡張の区分は、拡張の定義と designer__save_conventions で作る)`] });
      continue;
    }
    if (typeof o.key !== "string" || !o.key) { results.push({ ...base, result: "invalid", errors: ["key は空でない文字列で指定してください"] }); continue; }
    let box = containerOf(next, o.category, builtIns);
    const before = box && Object.prototype.hasOwnProperty.call(box, o.key) ? box[o.key] : undefined;
    if (o.op === "remove") {
      if (before === undefined || !box) { results.push({ ...base, result: "notFound" }); continue; }
      delete box[o.key];
      results.push({ ...base, result: "removed", before });
      continue;
    }
    if (o.value === undefined) { results.push({ ...base, result: "invalid", errors: ["value は必須です"] }); continue; }
    if (isBuiltIn) {
      const validate = validatorOf(o.category);
      if (validate && !validate({ [o.key]: o.value })) {
        results.push({ ...base, result: "invalid", after: o.value, errors: formatErrors(selectAjvErrors(validate.errors ?? [])) });
        continue;
      }
    } else if (!isRecord(o.value)) {
      results.push({ ...base, result: "invalid", after: o.value, errors: ["拡張の区分の値は JSON のオブジェクトで指定してください"] });
      continue;
    }
    if (!box) {
      box = {};
      if (isBuiltIn) next[o.category] = box;
      else (next.extensionCategories as Doc)[o.category] = box;
    }
    box[o.key] = structuredClone(o.value);
    results.push({ ...base, result: before === undefined ? "added" : same(before, o.value) ? "unchanged" : "updated", ...(before !== undefined ? { before } : {}), after: o.value });
  }
  const ok = results.every((r) => r.result !== "invalid" && r.result !== "notFound");
  const changed = results.some((r) => r.result === "added" || r.result === "updated" || r.result === "removed");
  return { ok, changed, results, next };
}
