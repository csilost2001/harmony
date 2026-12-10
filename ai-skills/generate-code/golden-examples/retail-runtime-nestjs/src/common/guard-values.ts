/**
 * 遷移の条件の式 (#1646) に渡す行の値を、式の言葉の値にそろえる土台 (#1677 の M3)。依存なし。
 * ORM と DB の組み合わせで、数の列の値の形がちがう: Prisma の BIGINT は bigint・DECIMAL は Decimal、pg を直接使うと BIGINT・DECIMAL は文字列。
 * 真偽の列も: MySQL の TINYINT(1) は数 (0 / 1)、BIT は Buffer で来る (`@row.flag == true` がいつも偽になる)。
 * そのまま式に渡すと `@row.total_amount == 1000` が偽になる。生成の <name>GuardRow が、列の種類 (export:state-machine の rowColumnSpecs[].kind) に合わせてこれを呼ぶ。
 * そろえられない値 (数でない文字・安全な整数の範囲の外) は RangeError (500)。黙って式に渡さない (式が誤って真になるのを防ぐ)。
 */

function toNumber(v: unknown, column: string): number {
  let n: number;
  if (typeof v === 'number') n = v;
  else if (typeof v === 'bigint') {
    if (v > BigInt(Number.MAX_SAFE_INTEGER) || v < BigInt(Number.MIN_SAFE_INTEGER)) throw new RangeError(`列 ${column} の値 ${v} は、条件の式で比べられる数の範囲を超えています`);
    n = Number(v);
  } else if (typeof v === 'string' && v.trim() !== '') n = Number(v);
  else if (v && typeof v === 'object' && typeof (v as { toNumber?: unknown }).toNumber === 'function') n = (v as { toNumber(): number }).toNumber();
  else throw new RangeError(`列 ${column} の値を、数として読めません`);
  if (!Number.isFinite(n)) throw new RangeError(`列 ${column} の値 ${String(v)} を、数として読めません`);
  return n;
}

/** DECIMAL・NUMERIC・FLOAT などの列 (kind: number)。null はそのまま */
export function guardNumber(v: unknown, column: string): number | null {
  return v === null || v === undefined ? null : toNumber(v, column);
}

/** INT・BIGINT などの列 (kind: integer)。整数でない値・安全な整数の範囲の外は RangeError */
export function guardInteger(v: unknown, column: string): number | null {
  if (v === null || v === undefined) return null;
  const n = toNumber(v, column);
  if (!Number.isSafeInteger(n)) throw new RangeError(`列 ${column} の値 ${String(v)} は、安全な整数の範囲の外か、整数ではありません`);
  if (typeof v === 'string' && !/^\s*-?\d+\s*$/.test(v)) throw new RangeError(`列 ${column} の値 ${v} は整数ではありません`);
  return n;
}

/** 真偽の列 (kind: boolean。BOOLEAN・TINYINT(1)・BIT)。0 / 1 の数・文字・1 バイトの Buffer を boolean に。ほかの値は RangeError */
export function guardBoolean(v: unknown, column: string): boolean | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'boolean') return v;
  let n: unknown = v;
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(v) && v.length === 1) n = v[0];
  else if (typeof v === 'string') n = ({ '1': 1, '0': 0, t: 1, f: 0, true: 1, false: 0 } as Record<string, number>)[v.trim().toLowerCase()];
  else if (typeof v === 'bigint') n = Number(v);
  if (n === 1) return true;
  if (n === 0) return false;
  throw new RangeError(`列 ${column} の値 ${String(v)} を、真偽として読めません`);
}
