/**
 * スキーマ検査 (AJV) の違反を、設計者が読める日本語の文にする。
 * 保存時に、違反を「警告のマーカー」として設計に残すときの本文に使う (draft-state: 保存は妨げない)。
 */
import type { ErrorObject } from "ajv";

/** 選べる値の並び。30 種までは全部、それより多いときは先頭 30 種と「ほか N 種」(#1857。前は先頭 8 種だけで、ほかがあることも書かなかった) */
export const ENUM_CHOICES_SHOWN = 30;
export function enumChoices(values: unknown): string {
  if (!Array.isArray(values)) return "";
  const shown = values.slice(0, ENUM_CHOICES_SHOWN).map(String).join(" / ");
  return values.length > ENUM_CHOICES_SHOWN ? `${shown} ほか ${values.length - ENUM_CHOICES_SHOWN} 種` : shown;
}

const last = (path: string) => path.split("/").filter(Boolean).pop() ?? "";

/**
 * `where` を渡すと、場所の言葉を差し替える (人向けの文。例「処理「注文確定」の工程 3「在庫を減らす」の欄「tableId」」)。
 * 渡さないときは、機械向けの文 (場所は「/actions/0/steps/2」の JSON Pointer)。2 つの文は、同じ違反から作る (#1785)
 */
export function describeAjvError(err: Pick<ErrorObject, "keyword" | "message" | "params" | "instancePath">, whereHuman?: string): string {
  const path = err.instancePath && err.instancePath.length > 0 ? err.instancePath : "/";
  const where = whereHuman ?? (path === "/" ? "全体" : `「${path}」`);
  const p = (err.params ?? {}) as Record<string, unknown>;
  switch (err.keyword) {
    case "required": return `${where}に、必須の項目「${String(p.missingProperty ?? "")}」がありません`;
    case "additionalProperties":
    case "unevaluatedProperties": return `${where}に、定義にない項目「${String(p.additionalProperty ?? p.unevaluatedProperty ?? "")}」があります`;
    case "type": return `${where}の型が違います (${String(p.type ?? "")} である必要があります)`;
    case "enum": return `${where}の値が、決められた選択肢にありません (${enumChoices(p.allowedValues)})`;
    case "const": return `${where}の値が、決められた値と違います`;
    case "pattern": return `${where}の形式が違います (${String(p.pattern ?? "")})`;
    case "format": return `${where}の形式が違います (${String(p.format ?? "")})`;
    case "minLength": return `${where}が短すぎます (${String(p.limit ?? "")} 文字以上)`;
    case "maxLength": return `${where}が長すぎます (${String(p.limit ?? "")} 文字まで)`;
    case "minimum": return `${where}が小さすぎます (${String(p.limit ?? "")} 以上)`;
    case "maximum": return `${where}が大きすぎます (${String(p.limit ?? "")} 以下)`;
    case "minItems": return `${where}の件数が少なすぎます (${String(p.limit ?? "")} 件以上)`;
    case "maxItems": return `${where}の件数が多すぎます (${String(p.limit ?? "")} 件まで)`;
    case "uniqueItems": return `${where}に、同じ値が重複しています`;
    case "oneOf":
    case "anyOf": return `${where}が、どの形式にも当てはまりません`;
    default: return whereHuman !== undefined ? `${where}: ${err.message ?? "スキーマに合っていません"}` : `${err.message ?? "スキーマに合っていません"} (${last(path) || "全体"})`;
  }
}

/**
 * 違反の一覧から、要確認に出す違反を選ぶ。`if` / `then` の副次的な違反 (必須の項目がないと、「then のスキーマに合わない」が重ねて出る) は、元の違反と重複するので除く。
 * (工程 26 種類の oneOf の雑音は、projectStorageSchema.ts の refineStepErrors が、その種類の定義だけに対して検査し直して除く。
 *  Ajv の schemaPath は $ref が展開されて oneOf の番号を含まないので、ここでは枝を見分けられない)
 */
export function selectAjvErrors<T extends Pick<ErrorObject, "keyword">>(errors: readonly T[]): T[] {
  const primary = errors.filter((e) => e.keyword !== "if");
  return primary.length > 0 ? primary : [...errors];
}

/** 違反の場所の、人向けの言葉。`place` は設計の中の位置の言葉 (shared の describePointer。言葉にできなければ空) */
export function ajvWhereHuman(err: Pick<ErrorObject, "keyword" | "instancePath">, place: string): string {
  const path = err.instancePath && err.instancePath.length > 0 ? err.instancePath : "/";
  if (path === "/") return "全体";
  const key = last(path);
  const isIndex = /^\d+$/.test(key);
  // 必須の項目・定義にない項目は、場所 = 項目を持つもの。ほかは、場所 = 違反した欄
  if (err.keyword === "required" || err.keyword === "additionalProperties" || err.keyword === "unevaluatedProperties") return place || (isIndex ? `${Number(key) + 1} 番目の要素` : `欄「${key}」の中`);
  const fieldWord = isIndex ? `${Number(key) + 1} 番目の要素` : `欄「${key}」`;
  return place ? `${place}の${fieldWord}` : fieldWord;
}
