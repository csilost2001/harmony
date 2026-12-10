// 生成: npm run export:runtime-context (#1648)。手で直さない (設計を直して作り直す)。
// @fn.* (関数の目録 context.catalogs.functions) の実装。標準の関数は中身まで、ほかは fn.handwritten.ts から読み込む (式の仕様 §4.6)

import { randomUUID } from 'node:crypto';

// 標準に無い関数は、手書きのファイルに書く (無い関数・名前の違いは、ここの読み込みが型検査で落ちる)
export {
  hashPassword,
  roleAtLeast,
} from './fn.handwritten';

const parseJson = (value: unknown): { ok: boolean; value?: unknown } => {
  try { return { ok: true, value: JSON.parse(String(value)) }; } catch { return { ok: false }; }
};

/** fill(template: string, values: object, max?: integer): string: {{名前}} を values の値で埋める (無い名前は空)。max を越えたら例外 */
export function fill(template: unknown, values: Record<string, unknown>, max?: number): string {
  const text = String(template ?? '').replace(/\{\{\s*([^}\s]+)\s*\}\}/g, (_, k: string) => (values && Object.prototype.hasOwnProperty.call(values, k) ? String(values[k] ?? '') : ''));
  if (max !== undefined && text.length > max) throw new Error(`穴埋めの結果が ${max} 文字を越えた`);
  return text;
}

/** jsonInt(value: string, min: integer, max: integer): boolean: JSON の整数で、min 以上 max 以下か */
export function jsonInt(value: unknown, min: number, max: number): boolean {
  const p = parseJson(value);
  return p.ok && typeof p.value === 'number' && Number.isInteger(p.value) && p.value >= min && p.value <= max;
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
