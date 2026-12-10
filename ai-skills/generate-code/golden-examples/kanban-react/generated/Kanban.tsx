'use client';
/**
 * カンバン (Harmony の生成の雛形。KANBAN.md。そのまま写す。手で直さない)。
 * - 列は設定 (<ビュー定義>.kanban.ts) の lanes。1 列に複数の状態をまとめたときは、カードに状態の呼び名を出す
 * - カードを引いて別の列に落とすと、人が起こせる遷移の口を呼ぶ。行けない列には落とせない
 * - 触れる端末とキーボードでは、カードの「移す先」で選ぶ (行ける列だけが並ぶ)
 * - すぐに動かして見せ、失敗なら元に戻して知らせる。409 (版が合わない・先に動かされた) なら読み直す。成功しても読み直す (新しい版を読む)
 * - 携帯の幅では列を縦に並べる (md 以上で横)
 */
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { allowedLanes, buildMoveRequest, dropTarget, groupRows, withState, type KanbanConfig, type KanbanRow } from './kanban-model';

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
  const [view, setView] = useState<KanbanRow[]>(rows);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const dragging = useRef<KanbanRow | null>(null);
  useEffect(() => { setView(rows); }, [rows]);

  const groups = groupRows(config, view);
  const keyOf = (r: KanbanRow) => r[config.keyColumn];

  async function moveTo(row: KanbanRow, laneId: string) {
    const move = dropTarget(config, row, laneId);
    if (!move || busy) return;
    const before = view;
    setMessage(null);
    setBusy(true);
    setView(withState(config, view, keyOf(row), move.to));
    const req = buildMoveRequest(config, move, row);
    try {
      const res = await (fetcher ?? fetch)(req.url, {
        method: req.method,
        headers: req.body ? { 'Content-Type': 'application/json' } : undefined,
        body: req.body ? JSON.stringify(req.body) : undefined,
      });
      if (res.ok) { await reload(); return; }
      setView(before);
      if (res.status === 409) {
        setMessage('ほかの人か処理に先に動かされました。読み直しました');
        await reload();
      } else setMessage(`動かせませんでした (${res.status})`);
    } catch {
      setView(before);
      setMessage('動かせませんでした (つながりません)');
    } finally {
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
    <section aria-label={config.title} className="space-y-2">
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
                return (
                  <div key={String(keyOf(row))} role="listitem">
                  <article
                    draggable={targets.length > 0}
                    onDragStart={onDragStart(row)}
                    className={`rounded border border-gray-200 bg-white p-2 text-sm shadow-sm ${targets.length ? 'cursor-grab' : ''}`}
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
