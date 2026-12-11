/**
 * 長い文を行の配列でも書ける (#1686)。対象: 処理フローの dbAccess の `sql`・`naturalQuery`、compute 工程の `expression`。
 *
 * - 書き方は 2 つ: 文字列 1 つ、または文字列の配列 (1 要素 1 行・空にはしない)
 * - 意味は同じ: 配列は "\n" でつないだ 1 つの文字列と同じ
 * - 読む側は、この欄を必ず `textOf` を通して読む (文字列のメソッドを直接呼ばない)
 * - 書き換える側 (画面の編集欄) は、書かれた形を保つ (配列なら行の配列で、文字列なら文字列で戻す = `fromEditorText` / `fromEditorTextAs`)
 *
 * 理由: 長い SQL が JSON の 1 行になると、条件を 1 つずつ足す 2 つの変更が git で必ず衝突し、差分も読めない。
 * 仕様: docs/spec/process-flow-runtime-conventions.md 1.6「長い文を行の配列で書く」
 */

/** 文字列 1 つ、または行の配列 (1 要素 1 行) */
export type MultilineText = string | string[];

/** 行の配列でも書ける欄の名前 (処理フローの dbAccess.sql・dbAccess.naturalQuery・compute.expression)。名前で欄を探す走査が使う */
export const MULTILINE_TEXT_KEYS: ReadonlySet<string> = new Set(["sql", "naturalQuery", "expression"]);

/** 文字列か、1 行以上の文字列だけの配列か */
export function isMultilineText(v: unknown): v is MultilineText {
  return typeof v === "string" || (Array.isArray(v) && v.length > 0 && v.every((l) => typeof l === "string"));
}

/** 1 つの文字列として読む。配列は "\n" でつなぐ。読めない値 (未設定・数値・文字列でない行を含む配列・空の配列) は undefined */
export function textOf(v: unknown): string | undefined {
  if (typeof v === "string") return v;
  if (Array.isArray(v) && isMultilineText(v)) return (v as string[]).join("\n");
  return undefined;
}

/** `textOf` で読み、読めなければ空文字列 */
export function textOrEmpty(v: unknown): string {
  return textOf(v) ?? "";
}

/** 画面の編集欄に見せる文字列 (配列は改行でつなぐ) */
export function toEditorText(v: unknown): string {
  return textOrEmpty(v);
}

/** 書かれた形。lines = 行の配列、text = 文字列 1 つ */
export type MultilineForm = "lines" | "text";

/** 値の書かれた形。空 (空文字列・空の配列)・未設定・読めない値は undefined (形が分からない)。編集欄が、空にしたあとも形を覚えておくのに使う */
export function formOf(v: unknown): MultilineForm | undefined {
  if (Array.isArray(v)) return isMultilineText(v) ? "lines" : undefined;
  return typeof v === "string" && v !== "" ? "text" : undefined;
}

/**
 * 画面の編集欄の文字列を、覚えた形 (`formOf`) で保存する形に戻す。lines なら行で分けた配列、text なら文字列のまま。
 * 空 (空白だけを含む) にしたら undefined (欄を消す)。配列が空になることはない
 */
export function fromEditorTextAs(form: MultilineForm, text: string): MultilineText | undefined {
  if (!text.trim()) return undefined;
  return form === "lines" ? text.split(/\r\n|\r|\n/) : text;
}

/** 画面の編集欄の文字列を、もとの値と同じ形で保存する形に戻す (もとが配列なら行の配列、文字列 (または未設定) なら文字列のまま) */
export function fromEditorText(original: unknown, text: string): MultilineText | undefined {
  return fromEditorTextAs(Array.isArray(original) ? "lines" : "text", text);
}
