/**
 * カンバンの判定 (Harmony の生成の雛形。KANBAN.md。そのまま写す。手で直さない)。
 * 列 (lanes) は状態をまとめた見出し。カードを別の列へ落とすと、設定の moves から (元の状態, 落とす列) の動きを引き、その呼び先を呼ぶ。
 * moves に無い動き (人が起こせない遷移・行けない先) は落とせない。
 */

export type KanbanRow = Record<string, unknown>;

export interface KanbanCall {
  method: string;
  /** `:名前` は、その入力の値で埋める */
  path: string;
  keyInput: string;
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

export interface KanbanConfig {
  id: string;
  title: string;
  /** 状態の値を持つ列 */
  groupBy: string;
  /** 行の鍵の列 */
  keyColumn: string;
  /** 版の列 (楽観ロック)。null なら版を使わない */
  versionColumn: string | null;
  /** カードに出す列 */
  cardColumns: Array<{ name: string; label: string }>;
  /** 状態の呼び名 */
  stateLabels: Record<string, string>;
  lanes: Array<{ id: string; label: string; states: string[] }>;
  moves: KanbanMove[];
}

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

/** その行を、その列に落としたときの動き (落とせなければ null) */
export function dropTarget(config: KanbanConfig, row: KanbanRow, laneId: string): KanbanMove | null {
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

/** 行の状態を変えた写し (すぐ動かす表示と、失敗で戻すのに使う) */
export function withState(config: KanbanConfig, rows: readonly KanbanRow[], key: unknown, state: string): KanbanRow[] {
  return rows.map((r) => (r[config.keyColumn] === key ? { ...r, [config.groupBy]: state } : r));
}
