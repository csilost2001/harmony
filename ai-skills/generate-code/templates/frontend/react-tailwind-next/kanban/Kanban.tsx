'use client';
/**
 * カンバン (Harmony の生成の雛形。KANBAN.md。そのまま写す。手で直さない)。
 * - 列は設定 (<ビュー定義>.kanban.ts) の lanes。1 列に複数の状態をまとめたときは、カードに状態の呼び名を出す
 * - カードを引いて別の列に落とすと、人が起こせる遷移の口を呼ぶ。行けない列には落とせない
 * - 触れる端末とキーボードでは、カードの「移す先」で選ぶ (行ける列だけが並ぶ)
 * - 動かしている途中は、仮の状態 (鍵 → 先の状態) を最新の rows に重ねて見せる。失敗なら仮の状態を消す (途中で届いた rows は消さない)
 * - 409 は code で分ける: 条件に合わない (TRANSITION_GUARD_FAILED) / ほかの人か処理が先に動かした (読み直す)
 * - 成功したら読み直す (新しい版を読む)。読み直しが失敗しても、動かしたことは戻さない
 * - 呼び出しは 1 つずつ。途中でほかのカードを落とすと知らせる
 * - 携帯の幅では列を縦に並べる (md 以上で横)
 */
import { useEffect, useRef, useState, type DragEvent } from 'react';
import {
  allowedLanes, buildMoveRequest, describeMoveFailure, dropTarget, groupRows, withOverrides,
  type KanbanConfig, type KanbanRow,
} from './kanban-model';

export interface KanbanProps {
  config: KanbanConfig;
  /** 一覧の問い合わせの結果 (config.cardColumns・groupBy・keyColumn・versionColumn の列を持つ行) */
  rows: KanbanRow[];
  /** 読み直す (動かした後・409 の後) */
  reload: () => void | Promise<void>;
  /** 呼び出し (既定は fetch。認証の見出しを付けるときなどに渡す) */
  fetcher?: (url: string, init: RequestInit) => Promise<Response>;
}

export function Kanban({ config, rows, reload, fetcher }: KanbanProps) {
  // 仮の状態。動かせたもの (settled) は、そのときの rows が新しく届くまで残す (読み直しの前に元の列へ跳ねない)
  const [pending, setPending] = useState<ReadonlyMap<unknown, { to: string; settledOn?: KanbanRow[] }>>(new Map());
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const dragging = useRef<KanbanRow | null>(null);
  const latestRows = useRef(rows);
  useEffect(() => { latestRows.current = rows; }, [rows]);

  const overrides = new Map<unknown, string>();
  for (const [k, p] of pending) if (!p.settledOn || p.settledOn === rows) overrides.set(k, p.to);
  const view = withOverrides(config, rows, overrides);
  const groups = groupRows(config, view);
  const keyOf = (r: KanbanRow) => r[config.keyColumn];
  const setPendingOf = (key: unknown, p: { to: string; settledOn?: KanbanRow[] } | null) => setPending((prev) => {
    const next = new Map(prev);
    for (const [k, v] of next) if (v.settledOn && v.settledOn !== latestRows.current) next.delete(k); // 新しい rows が届いたものは片付ける
    if (p === null) next.delete(key); else next.set(key, p);
    return next;
  });

  async function moveTo(row: KanbanRow, laneId: string) {
    const move = dropTarget(config, row, laneId);
    if (!move) return;
    if (busyRef.current) { setMessage('ほかのカードを動かしている途中です。終わってから動かしてください'); return; }
    const key = keyOf(row);
    busyRef.current = true;
    setBusy(true);
    setMessage(null);
    setPendingOf(key, { to: move.to });
    const req = buildMoveRequest(config, move, row);
    const init: RequestInit = { method: req.method };
    if (req.body) { init.headers = { 'Content-Type': 'application/json' }; init.body = JSON.stringify(req.body); }
    let res: Response | null = null;
    try {
      res = await (fetcher ?? fetch)(req.url, init);
    } catch {
      res = null;
    }
    try {
      if (!res) {
        setPendingOf(key, null);
        setMessage('動かせませんでした (つながりません)');
        return;
      }
      if (!res.ok) {
        const body: unknown = await res.json().catch(() => null);
        const f = describeMoveFailure(res.status, body);
        setPendingOf(key, null);
        setMessage(f.message);
        if (f.reload) await Promise.resolve(reload()).catch(() => undefined);
        return;
      }
      // 動かせた。新しい rows が届くまで仮の状態を残す。読み直しの失敗では戻さない (知らせるだけ)
      setPendingOf(key, { to: move.to, settledOn: latestRows.current });
      setMessage(null); // 呼び出し中に出した「動かしている途中です」を消す
      try {
        await reload();
      } catch {
        setMessage('動かしましたが、読み直せませんでした。あとで読み直してください');
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const onDragStart = (row: KanbanRow) => (e: DragEvent) => {
    dragging.current = row;
    e.dataTransfer?.setData('text/plain', String(keyOf(row)));
  };
  const onDragOver = (laneId: string) => (e: DragEvent) => {
    const row = dragging.current;
    if (row && dropTarget(config, row, laneId)) e.preventDefault(); // 落とせる列だけ
  };
  const onDrop = (laneId: string) => (e: DragEvent) => {
    e.preventDefault();
    const row = dragging.current;
    dragging.current = null;
    if (row) void moveTo(row, laneId);
  };

  return (
    <section aria-label={config.title} aria-busy={busy} className="space-y-2">
      {message && (
        <p role="alert" className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">{message}</p>
      )}
      <div data-kanban-lanes className="flex flex-col gap-3 md:flex-row md:items-start md:overflow-x-auto">
        {config.lanes.map((lane) => {
          const items = groups.get(lane.id) ?? [];
          return (
            <div
              key={lane.id}
              role="list"
              aria-label={lane.label}
              data-lane={lane.id}
              onDragOver={onDragOver(lane.id)}
              onDrop={onDrop(lane.id)}
              className="flex w-full flex-col gap-2 rounded-lg bg-gray-100 p-2 md:w-64 md:shrink-0"
            >
              <h3 className="flex items-center justify-between px-1 text-sm font-semibold text-gray-700">
                <span>{lane.label}</span>
                <span className="text-xs font-normal text-gray-500">{items.length}</span>
              </h3>
              {items.map((row) => {
                const targets = allowedLanes(config, row);
                const state = String(row[config.groupBy] ?? '');
                const moving = pending.has(keyOf(row)) && !pending.get(keyOf(row))!.settledOn;
                return (
                  <div key={String(keyOf(row))} role="listitem">
                    <article
                      draggable={targets.length > 0}
                      onDragStart={onDragStart(row)}
                      aria-busy={moving}
                      className={`rounded border border-gray-200 bg-white p-2 text-sm shadow-sm ${targets.length ? 'cursor-grab' : ''} ${moving ? 'opacity-60' : ''}`}
                    >
                      {config.cardColumns.map((c) => (
                        <div key={c.name} className="truncate" title={c.label}>{String(row[c.name] ?? '')}</div>
                      ))}
                      {lane.states.length > 1 && (
                        <span className="mt-1 inline-block rounded bg-gray-200 px-1.5 text-xs text-gray-700">{config.stateLabels[state] ?? state}</span>
                      )}
                      {targets.length > 0 && (
                        <select
                          aria-label="移す先"
                          value=""
                          disabled={busy}
                          onChange={(e) => { if (e.target.value) void moveTo(row, e.target.value); }}
                          className="mt-2 block w-full rounded border border-gray-300 px-1 py-0.5 text-xs"
                        >
                          <option value="">移す先…</option>
                          {targets.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                        </select>
                      )}
                    </article>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </section>
  );
}
