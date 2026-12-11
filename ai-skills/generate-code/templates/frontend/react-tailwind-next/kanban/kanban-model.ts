/**
 * カンバンの判定 (Harmony の生成の雛形。KANBAN.md。そのまま写す。手で直さない)。
 * 列 (lanes) は状態をまとめた見出し。カードを別の列へ落とすと、設定の moves から (元の状態, 落とす列) の動きを引き、その呼び先を呼ぶ。
 * moves に無い動き (人が起こせない遷移・行けない先) は落とせない。
 * カードのリンク (cardLink)・読むだけのカード (readOnlyWhen)・携帯の幅の並べ方 (narrowLayout。tabs は #1691) もここで決める (#1684)。
 */

export type KanbanRow = Record<string, unknown>;

export interface KanbanCall {
  method: string;
  /** `:名前` は、その入力の値で埋める */
  path: string;
  keyInput: string;
  /** 同じ鍵の値を渡す、ほかの必須の鍵の入力 (無ければ省く) */
  keyAliases?: string[];
  /** 先の状態を入れる入力。呼び先が状態を決めるなら null */
  toInput: string | null;
  /** 版を入れる入力。null なら版を渡さない */
  versionInput: string | null;
}

export interface KanbanMove {
  from: string;
  to: string;
  lane: string;
  call: KanbanCall;
}

/** カード全体のリンク。path は `:名前` / `:名前?` の形。args は 引数 (道の `:名前` と問い合わせ) → 行の列 */
export interface KanbanCardLink {
  screenId: string;
  path: string;
  args: Array<{ name: string; column: string }>;
}

/** 読むだけのカードの条件。values が無ければ、列の値が真 (JavaScript の truthy) のとき。あればそのどれかと等しいとき */
export interface KanbanReadOnlyWhen {
  column: string;
  values?: Array<string | number | boolean>;
}

export interface KanbanConfig {
  id: string;
  title: string;
  /** 状態の値を持つ列 */
  groupBy: string;
  /** 行の鍵の列 */
  keyColumn: string;
  /** 版の列 (楽観ロック)。null なら版を使わない */
  versionColumn: string | null;
  /** 携帯の幅 (md 未満) での列の並べ方。stack = 縦に積む / scroll = 横に並べ、スナップ付きで横に送る / tabs = 列の名前のタブで 1 列ずつ切り替える */
  narrowLayout: KanbanNarrowLayout;
  /** カード全体を、その画面へのリンクにする。無ければリンクにしない */
  cardLink?: KanbanCardLink;
  /** 読むだけのカード (引けない・「移す先」が無い)。無ければ、すべて動かせる */
  readOnlyWhen?: KanbanReadOnlyWhen;
  /** カードに出す列 */
  cardColumns: Array<{ name: string; label: string }>;
  /** 状態の呼び名 */
  stateLabels: Record<string, string>;
  lanes: KanbanLane[];
  moves: KanbanMove[];
}

/** 列。states の状態のカードを 1 列にまとめる */
export interface KanbanLane {
  id: string;
  label: string;
  states: string[];
}

export type KanbanNarrowLayout = 'stack' | 'scroll' | 'tabs';

export interface KanbanRequest {
  method: string;
  url: string;
  body?: Record<string, unknown>;
}

const stateOf = (config: KanbanConfig, row: KanbanRow): string => String(row[config.groupBy] ?? '');

/** 状態の列の id (どの列にも無ければ null。そのカードは出さない) */
export function laneOf(config: KanbanConfig, state: string): string | null {
  return config.lanes.find((l) => l.states.includes(state))?.id ?? null;
}

/** 列ごとの行 (列の順。行の順は渡した順のまま) */
export function groupRows(config: KanbanConfig, rows: readonly KanbanRow[]): Map<string, KanbanRow[]> {
  const out = new Map<string, KanbanRow[]>(config.lanes.map((l) => [l.id, []]));
  for (const r of rows) {
    const lane = laneOf(config, stateOf(config, r));
    if (lane) out.get(lane)!.push(r);
  }
  return out;
}

/** 読むだけのカードか。values が無ければ列の値が真 (偽になるのは 空の文字・0・false・null・undefined) のとき、あればそのどれかと厳密に等しいとき */
export function isReadOnly(config: Pick<KanbanConfig, 'readOnlyWhen'>, row: KanbanRow): boolean {
  const rule = config.readOnlyWhen;
  if (!rule) return false;
  const v = row[rule.column];
  return rule.values ? rule.values.some((x) => x === v) : Boolean(v);
}

/**
 * カードのリンクの href (shared の buildScreenHref と同じ解釈。試験で突き合わせる)。
 * 道の `:名前` は、道の区切りの途中 (`item-:名前`) でも行の値で埋め (encodeURIComponent)、省ける `:名前?` が空なら前の `/` ごと消す。
 * 道に無い引数は問い合わせの文字列 (値が空のものは付けない)。
 * cardLink が無い・省けない引数の値が空・値が文字・数・真偽でない (物・Date・配列) ならリンクにしない (null。描画は止めない)
 */
export function buildCardHref(config: Pick<KanbanConfig, 'cardLink'>, row: KanbanRow): string | null {
  const link = config.cardLink;
  if (!link) return null;
  const empty = (v: unknown) => v === undefined || v === null || v === '';
  const scalar = (v: unknown) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint';
  const valueOf = (name: string): unknown => {
    const a = link.args.find((x) => x.name === name);
    return a ? row[a.column] : undefined;
  };
  const used = new Set<string>();
  let broken = false;
  const path = link.path.replace(/(\/?):([A-Za-z_][A-Za-z0-9_]*)(\?)?/g, (all: string, slash: string, name: string, optional?: string) => {
    used.add(name);
    const v = valueOf(name);
    if (empty(v)) {
      if (optional) return '';
      broken = true;
      return all;
    }
    if (!scalar(v)) {
      broken = true;
      return all;
    }
    return `${slash}${encodeURIComponent(String(v))}`;
  });
  const query: string[] = [];
  for (const a of link.args) {
    const v = row[a.column];
    if (used.has(a.name) || empty(v)) continue;
    if (!scalar(v)) broken = true;
    else query.push(`${encodeURIComponent(a.name)}=${encodeURIComponent(String(v))}`);
  }
  if (broken) return null;
  return `${path || '/'}${query.length ? `?${query.join('&')}` : ''}`;
}

/** その行を、その列に落としたときの動き (落とせなければ null。読むだけのカードは動かせない) */
export function dropTarget(config: KanbanConfig, row: KanbanRow, laneId: string): KanbanMove | null {
  if (isReadOnly(config, row)) return null;
  const from = stateOf(config, row);
  return config.moves.find((m) => m.from === from && m.lane === laneId) ?? null;
}

/** その行を落とせる列 (列の順) */
export function allowedLanes(config: KanbanConfig, row: KanbanRow): Array<{ id: string; label: string }> {
  return config.lanes.filter((l) => dropTarget(config, row, l.id)).map((l) => ({ id: l.id, label: l.label }));
}

/** 呼び出し。パスの `:名前` を入力の値で埋め、残りの入力は本文 (GET / DELETE は問い合わせの文字列) */
export function buildMoveRequest(config: Pick<KanbanConfig, 'keyColumn' | 'versionColumn'>, move: KanbanMove, row: KanbanRow): KanbanRequest {
  const values: Record<string, unknown> = { [move.call.keyInput]: row[config.keyColumn] };
  for (const alias of move.call.keyAliases ?? []) values[alias] = row[config.keyColumn];
  if (move.call.toInput) values[move.call.toInput] = move.to;
  if (move.call.versionInput && config.versionColumn) values[move.call.versionInput] = row[config.versionColumn];
  const rest = { ...values };
  const url = move.call.path.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, (_, name: string) => {
    const v = rest[name];
    delete rest[name];
    return encodeURIComponent(String(v ?? ''));
  });
  const method = move.call.method.toUpperCase();
  if (method === 'GET' || method === 'DELETE') {
    const q = new URLSearchParams(Object.entries(rest).map(([k, v]) => [k, String(v)])).toString();
    return { method, url: q ? `${url}?${q}` : url };
  }
  return { method, url, body: rest };
}

/** 条件の式 (state-machine の guardExpression) が偽のときの 409 の code。版のぶつかりと分けて知らせる */
export const GUARD_FAILED_CODE = 'TRANSITION_GUARD_FAILED';

/**
 * 呼び出しの失敗の知らせ方。body は応答の JSON (読めなければ null)。
 * - 409 で code が TRANSITION_GUARD_FAILED: 条件に合わない (読み直さない。本文の message を添える)
 * - ほかの 409 (CONCURRENT_UPDATE・INVALID_STATE_TRANSITION・版の食い違いの code など): ほかの人か処理が先に動かした (読み直す)
 * - それ以外: 状態の番号と本文の message
 */
export function describeMoveFailure(status: number, body: unknown): { message: string; reload: boolean } {
  const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const detail = typeof b.message === 'string' && b.message ? `: ${b.message}` : '';
  if (status === 409 && b.code === GUARD_FAILED_CODE) return { message: `条件に合わないので動かせません${detail}`, reload: false };
  if (status === 409) return { message: 'ほかの人か処理に先に動かされました。読み直しました', reload: true };
  return { message: `動かせませんでした (${status})${detail}`, reload: false };
}

/** 動かしている途中の仮の状態 (鍵 → 先の状態) を、最新の行に重ねる。届いた行は消さない */
export function withOverrides(config: KanbanConfig, rows: readonly KanbanRow[], overrides: ReadonlyMap<unknown, string>): KanbanRow[] {
  if (!overrides.size) return [...rows];
  return rows.map((r) => {
    const key = r[config.keyColumn];
    return overrides.has(key) ? { ...r, [config.groupBy]: overrides.get(key)! } : r;
  });
}
