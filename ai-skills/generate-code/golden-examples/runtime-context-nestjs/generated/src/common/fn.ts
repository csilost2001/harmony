// 生成: npm run export:runtime-context (#1648)。手で直さない (設計を直して作り直す)。
// @fn.* (関数の目録 context.catalogs.functions) の実装。標準の関数は中身まで、ほかは fn.handwritten.ts から読み込む (式の仕様 §4.6)

import { randomInt, randomUUID } from 'node:crypto';

// 標準に無い関数は、手書きのファイルに書く (無い関数・名前の違いは、ここの読み込みが型検査で落ちる)
export {
  hashPassword,
  roleAtLeast,
} from './fn.handwritten';

const parseJson = (value: unknown): { ok: boolean; value?: unknown } => {
  // JSON として読める「文字」だけを読む (文字でない値は、JSON の文字でない)
  if (typeof value !== 'string') return { ok: false };
  try { return { ok: true, value: JSON.parse(value) }; } catch { return { ok: false }; }
};

/** fill(template: string, values: object, max?: integer): string: {{名前}} を values の値で埋める (無い名前は空)。max を越えたら例外 */
export function fill(template: unknown, values: Record<string, unknown>, max?: number): string {
  const text = String(template ?? '').replace(/\{\{\s*([^}\s]+)\s*\}\}/g, (_, k: string) => (values && Object.prototype.hasOwnProperty.call(values, k) ? String(values[k] ?? '') : ''));
  if (max !== undefined && text.length > max) throw new Error(`穴埋めの結果が ${max} 文字を越えた`);
  return text;
}

/** isJson(value: any): boolean: JSON として読める文字か (文字でない値は false) */
export const isJson = (value: unknown): boolean => parseJson(value).ok;

/** jsonEnum(value: string, values: string): boolean: JSON の文字で、values (| で区切る。空の候補は数えない) のどれかか */
export function jsonEnum(value: unknown, values: string): boolean {
  const p = parseJson(value);
  // 空の候補 ("a|" の後ろ) は選べる値にしない
  return p.ok && typeof p.value === 'string' && String(values).split('|').filter((v) => v !== '').includes(p.value);
}

/** jsonInt(value: string, min: integer, max: integer): boolean: JSON の整数で、min 以上 max 以下か */
export function jsonInt(value: unknown, min: number, max: number): boolean {
  const p = parseJson(value);
  return p.ok && typeof p.value === 'number' && Number.isInteger(p.value) && p.value >= min && p.value <= max;
}

/** jsonNull(value: string): boolean: JSON の null か */
export const jsonNull = (value: unknown): boolean => { const p = parseJson(value); return p.ok && p.value === null; };

/** jsonText(value: any): string: JSON の文字列の引用符の内側に入れる形 (null は空文字・物と配列は JSON の文字にしてから) */
export function jsonText(value: unknown): string {
  const text = value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  return JSON.stringify(text).slice(1, -1);
}

/** randomDigits(n: integer): string: n 桁の数字の文字 (頭の 0 も残す。暗号に使える乱数) */
export function randomDigits(n: number): string {
  if (!Number.isInteger(n) || n < 0) throw new RangeError(`randomDigits の桁数は 0 以上の整数: ${n}`);
  return Array.from({ length: n }, () => String(randomInt(0, 10))).join('');
}

/** slug(text: string, max: integer, fallback?: string): string: 小文字の英数字とハイフンだけにして max 文字までに切る。何も残らなければ fallback (省くと空文字) */
export function slug(text: unknown, max: number, fallback = ''): string {
  const s = String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
  return s || fallback;
}

/** uuid(): string: UUID (v4) の文字 */
export const uuid = (): string => randomUUID();
