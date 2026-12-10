// このファイルは `npm run export:validation` が作る。手で直さず、設計 (inputs・validation の rules・画面項目) を直して作り直す。

export interface InputCheck {
  /** 画面項目の ID (values のキーと、返す誤りのキー) */
  item: string;
  type: "string" | "integer" | "number";
  required?: string;
  minLength?: [number, string];
  maxLength?: [number, string];
  min?: [number, string];
  max?: [number, string];
  patterns?: Array<[source: string, flags: string, message: string]>;
  values?: [string[], string];
  /** 型の誤りの文 */
  typeMessage?: string;
  /** 任意の欄の空文字も確かめる (サーバの DTO と同じ) */
  checkEmpty?: boolean;
}

function lengthOf(s: string): number {
  const selectors = s.match(/[^\uFE0F\uFE0E][\uFE0F\uFE0E]/g)?.length ?? 0;
  const pairs = s.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)?.length ?? 0;
  return s.length - selectors - pairs;
}

function checkOne(c: InputCheck, raw: unknown): string | undefined {
  if (raw === undefined || raw === null || (raw === "" && !c.checkEmpty)) return c.required;
  if (raw === "" && c.required) return c.required;
  const text = String(raw);
  if (c.values && !c.values[0].includes(text)) return c.values[1];
  if (c.type !== "string") {
    const n = Number(text);
    if (!Number.isFinite(n) || text.trim() === "" || (c.type === "integer" && !Number.isInteger(n))) return c.typeMessage;
    if (c.min && n < c.min[0]) return c.min[1];
    if (c.max && n > c.max[0]) return c.max[1];
    return undefined;
  }
  if (c.minLength && lengthOf(text) < c.minLength[0]) return c.minLength[1];
  if (c.maxLength && lengthOf(text) > c.maxLength[0]) return c.maxLength[1];
  for (const [source, flags, message] of c.patterns ?? []) if (!new RegExp(source, flags).test(text)) return message;
  return undefined;
}

/** 誤りのある項目だけを { 項目の ID: 文 } で返す (空なら誤りなし) */
export function checkInput(checks: InputCheck[], values: Record<string, unknown>): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const c of checks) {
    const message = checkOne(c, values[c.item]);
    if (message) errors[c.item] = message;
  }
  return errors;
}
