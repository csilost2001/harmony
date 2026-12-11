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
 * - 携帯の幅の並べ方は設定の narrowLayout: stack = 列を縦に並べる (既定。md 以上で横) / scroll = 列を横に並べ、スナップ付きで横に送る /
 *   tabs = 列の名前のタブ (件数つき。role="tablist"・矢印キー) を並べ、選んだ列だけを出す (md 以上は stack と同じ。#1691)
 * - カードのリンク (cardLink): カード全体を、行の値で埋めた href の next/link の Link にする (basePath を守り、ページを読み直さずに遷移する。カードの文字がリンク。「移す先」はリンクの外)
 * - 列は section (見出しの h3 で名付け) で包み、その下の role="list" の直下は listitem だけ (aria-required-children)。ドラッグの受け口は section
 * - 読むだけのカード (readOnlyWhen): 引けない・「移す先」が無い・錠の印と読み上げの説明 (リンクにも「読むだけ」を添える。リンクは付く)
 * - 押すもの (「移す先」・カードのリンクの面・タブ) は 44px (min-h-11) 以上。narrowLayout に依らない
 * - tabs の列は role="tabpanel"。tabs では見えている列が 1 つなので、列の間は「移す先」で移すか、カードをタブへ落とす
 * - 動かせたら「『〜』へ移しました」を role="status" で知らせる。「移す先」で動かしたときは、カードが消えてもフォーカスが迷わないよう、
 *   仮に移した直後に、選んでいるタブ (tabs。見えなければ次へ) か、移した先の列の見出しへフォーカスを移す。失敗したら、元のカードの「移す先」へ戻す
 * - tabs の空の列 (tabpanel) は tabIndex=0 (中にフォーカスの入るものが無いので)
 * - 見た目 (#1691): 色・角丸・影は CSS 変数 (--kanban-*。既定の値つきの Tailwind の任意値。変数の組は KANBAN.md)。生成先が変数を決めれば差し替わる。
 *   カードの中身 (renderCard)・列の見出しの中身 (renderColumnHeader)・カードの印 (badges) は props で渡せる。渡さなければ今の描き方。
 *   引く・落とす・「移す先」・読むだけ・リンクの仕組みは、この部品の側に残す (描く関数は中身だけを描く)
 * - カードごとの操作 (renderCardActions。#1696): カードの枠の中・リンクの外 (z-10。既定は右上。--kanban-actions-* で位置を変える) に描く。
 *   読むだけのカード・動かしている途中も描く (使えるかは関数が ctx.readOnly・ctx.moving で決める)。操作の中で押しても、リンクもドラッグも動かない。
 *   Tab の順は リンク → 操作 → 「移す先」。メニューを開いている (フォーカスがある・open の要素がある) 間は、操作とカードを z-20 に上げて「移す先」とほかのカードの上に出す
 */
import Link from 'next/link';
import { useEffect, useId, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import {
  allowedLanes, buildCardHref, buildMoveRequest, describeMoveFailure, dropTarget, groupRows, isReadOnly, withOverrides,
  type KanbanConfig, type KanbanLane, type KanbanRow,
} from './kanban-model';

/** 印の色の組 (状態ごとの色の変数 --kanban-tone-<tone>-bg / -text に対応する) */
export type KanbanTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

/** カードの印 (例: 優先度・期限切れ)。tone を省くと neutral */
export interface KanbanBadge {
  label: string;
  tone?: KanbanTone;
}

/** renderCard・renderCardActions に渡すもの。描く関数は中身だけを描く (引く・「移す先」・リンク・読むだけの印は部品が付ける) */
export interface KanbanCardContext {
  /** カードのある列 */
  lane: KanbanLane;
  /** 状態の値と呼び名 */
  state: string;
  stateLabel: string;
  /** 設定のカードに出す列 (既定の描き方が出すもの) */
  columns: KanbanConfig['cardColumns'];
  /** 読むだけのカード (readOnlyWhen) か */
  readOnly: boolean;
  /** 動かしている途中か */
  moving: boolean;
  /** カードのリンクの href。リンクにしないカードは null (中身は部品がリンクで包む。描く関数で a を入れ子にしない) */
  href: string | null;
  /** 落とせる列 (「移す先」に並ぶもの) */
  targets: Array<{ id: string; label: string }>;
}

/** renderColumnHeader に渡すもの */
export interface KanbanColumnHeaderContext {
  /** 列のカードの数 */
  count: number;
  /** 列のカードの行 (並びは一覧の問い合わせの順) */
  rows: readonly KanbanRow[];
}

export interface KanbanProps {
  config: KanbanConfig;
  /** 一覧の問い合わせの結果 (config.cardColumns・groupBy・keyColumn・versionColumn の列を持つ行) */
  rows: KanbanRow[];
  /** 読み直す (動かした後・409 の後) */
  reload: () => void | Promise<void>;
  /** 呼び出し (既定は fetch。認証の見出しを付けるときなどに渡す) */
  fetcher?: (url: string, init: RequestInit) => Promise<Response>;
  /** カードの中身を描く。渡さなければ、設定の列を 1 行ずつと、まとめた列の状態の呼び名 */
  renderCard?: (row: KanbanRow, ctx: KanbanCardContext) => ReactNode;
  /** 列の見出し (h3) の中身を描く。渡さなければ、列の名前と件数 */
  renderColumnHeader?: (lane: KanbanLane, ctx: KanbanColumnHeaderContext) => ReactNode;
  /** カードの印。中身の下に並べる (renderCard を渡したときも) */
  badges?: (row: KanbanRow) => readonly KanbanBadge[];
  /**
   * カードごとの操作 (メニューのボタンなど)。カードの枠の中・リンクの外 (既定は右上) に描く。null を返せば何も足さない。
   * 読むだけのカード・動かしている途中も呼ぶので、使えるかは ctx.readOnly・ctx.moving を見て決める (#1696)
   */
  renderCardActions?: (row: KanbanRow, ctx: KanbanCardContext) => ReactNode;
}

// Tailwind が見つけられるよう、クラスは文字のまま書く (組み立てない)。色・角丸・影は --kanban-* の変数 (既定の値は KANBAN.md の表)
const NARROW_LAYOUT = {
  stack: { board: 'flex flex-col gap-3 md:flex-row md:items-start md:overflow-x-auto', lane: 'w-full md:w-64 md:shrink-0' },
  scroll: { board: 'flex flex-row items-start gap-3 overflow-x-auto snap-x snap-mandatory md:snap-none', lane: 'w-[85%] max-w-xs shrink-0 snap-start md:w-64' },
  tabs: { board: 'flex flex-col gap-3 md:flex-row md:items-start md:overflow-x-auto', lane: 'w-full md:w-64 md:shrink-0' },
} as const;

const TONE: Record<KanbanTone, string> = {
  neutral: 'bg-[color:var(--kanban-tone-neutral-bg,#e5e7eb)] text-[color:var(--kanban-tone-neutral-text,#374151)]',
  info: 'bg-[color:var(--kanban-tone-info-bg,#dbeafe)] text-[color:var(--kanban-tone-info-text,#1e40af)]',
  success: 'bg-[color:var(--kanban-tone-success-bg,#dcfce7)] text-[color:var(--kanban-tone-success-text,#166534)]',
  warning: 'bg-[color:var(--kanban-tone-warning-bg,#fef3c7)] text-[color:var(--kanban-tone-warning-text,#92400e)]',
  danger: 'bg-[color:var(--kanban-tone-danger-bg,#fee2e2)] text-[color:var(--kanban-tone-danger-text,#991b1b)]',
};
const CHIP = 'inline-block rounded-[var(--kanban-radius,0.25rem)] px-1.5 text-xs';

export function Kanban({ config, rows, reload, fetcher, renderCard, renderColumnHeader, badges, renderCardActions }: KanbanProps) {
  // 仮の状態。動かせたもの (settled) は、そのときの rows が新しく届くまで残す (読み直しの前に元の列へ跳ねない)
  const [pending, setPending] = useState<ReadonlyMap<unknown, { to: string; settledOn?: KanbanRow[] }>>(new Map());
  const [message, setMessage] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const dragging = useRef<KanbanRow | null>(null);
  // 操作 (renderCardActions) の中で押したか。押したままカードを引いても、ドラッグを始めない
  const pressedInActions = useRef(false);
  const latestRows = useRef(rows);
  useEffect(() => { latestRows.current = rows; }, [rows]);
  // 「移す先」のフォーカス: 仮に移した直後に置いた先 (parked) と、失敗したときに戻す「移す先」のカードの鍵 (refocus)
  const selectRefs = useRef(new Map<string, HTMLSelectElement>());
  const parked = useRef<HTMLElement | null>(null);
  const refocus = useRef<string | null>(null);
  useEffect(() => {
    const k = refocus.current;
    if (k === null || busy) return; // 呼び出しの途中は「移す先」が使えない (disabled) ので、終わってから戻す
    refocus.current = null;
    const el = selectRefs.current.get(k);
    const now = document.activeElement;
    // 置いた先にフォーカスが残っている (か、落ちた) ときだけ戻す。利用者がほかへ移したフォーカスは奪わない
    if (el?.isConnected && (now === parked.current || now === document.body || now === null)) el.focus();
    parked.current = null;
  });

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

  async function moveTo(row: KanbanRow, laneId: string, fromSelect = false) {
    const move = dropTarget(config, row, laneId);
    if (!move) return;
    if (busyRef.current) { setMessage('ほかのカードを動かしている途中です。終わってから動かしてください'); return; }
    const key = keyOf(row);
    busyRef.current = true;
    setBusy(true);
    setMessage(null);
    setNotice('');
    setPendingOf(key, { to: move.to });
    if (fromSelect) focusAfterMove(laneId); // カードと「移す先」は別の列へ移る (tabs では見えなくなる) ので、すぐにフォーカスを置き直す
    const failed = () => { if (fromSelect) refocus.current = String(key); };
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
        failed();
        setMessage('動かせませんでした (つながりません)');
        return;
      }
      if (!res.ok) {
        const body: unknown = await res.json().catch(() => null);
        const f = describeMoveFailure(res.status, body);
        setPendingOf(key, null);
        failed();
        setMessage(f.message);
        if (f.reload) await Promise.resolve(reload()).catch(() => undefined);
        return;
      }
      // 動かせた。新しい rows が届くまで仮の状態を残す。読み直しの失敗では戻さない (知らせるだけ)
      setPendingOf(key, { to: move.to, settledOn: latestRows.current });
      setMessage(null); // 呼び出し中に出した「動かしている途中です」を消す
      setNotice(`「${config.lanes.find((l) => l.id === laneId)?.label ?? laneId}」へ移しました`);
      parked.current = null;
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
    const t = e.target;
    if (pressedInActions.current || (t instanceof Element && t.closest('[data-kanban-card-actions]'))) {
      e.preventDefault(); // 操作の中から引いたものは、カードのドラッグにしない
      pressedInActions.current = false;
      return;
    }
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

  const uid = useId();
  const layout = NARROW_LAYOUT[config.narrowLayout] ?? NARROW_LAYOUT.stack;
  const tabbed = config.narrowLayout === 'tabs';
  // tabs: 携帯の幅で出す列 (既定は先頭の列)。md 以上ではすべての列を出す
  const [chosenLane, setChosenLane] = useState<string | null>(null);
  const shownLane = config.lanes.some((l) => l.id === chosenLane) ? chosenLane : config.lanes[0]?.id ?? null;
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const shownLaneRef = useRef(shownLane);
  useEffect(() => { shownLaneRef.current = shownLane; }, [shownLane]); // 呼び出しの途中で選び直したタブを、あとで読む
  const laneDomId = (laneId: string) => `${uid}-lane-${laneId}`;
  const chooseLane = (laneId: string, focus: boolean) => {
    setChosenLane(laneId);
    if (focus) tabRefs.current.get(laneId)?.focus();
  };
  // 「移す先」で動かしたとき: 選んでいるタブ (tabs で見えているとき) か、移した先の列の見出しへフォーカスを置く
  const focusAfterMove = (laneId: string) => {
    const lane = shownLaneRef.current;
    const tab = tabbed && lane ? tabRefs.current.get(lane) : undefined;
    tab?.focus();
    if (!(tab && document.activeElement === tab)) document.getElementById(`${uid}-${laneId}`)?.focus(); // md 以上ではタブが隠れていて、フォーカスが入らない
    parked.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  };
  const onTabKeyDown = (index: number) => (e: KeyboardEvent<HTMLButtonElement>) => {
    const n = config.lanes.length;
    const to = e.key === 'ArrowRight' ? (index + 1) % n
      : e.key === 'ArrowLeft' ? (index - 1 + n) % n
        : e.key === 'Home' ? 0
          : e.key === 'End' ? n - 1
            : -1;
    const next = config.lanes[to];
    if (!next) return;
    e.preventDefault();
    chooseLane(next.id, true);
  };

  return (
    <section aria-label={config.title} aria-busy={busy} className="space-y-2">
      {message && (
        <p
          role="alert"
          className="rounded-[var(--kanban-radius,0.25rem)] border border-[color:var(--kanban-alert-border,#fcd34d)] bg-[color:var(--kanban-alert-bg,#fffbeb)] px-3 py-2 text-sm text-[color:var(--kanban-alert-text,#78350f)]"
        >
          {message}
        </p>
      )}
      <p role="status" className="sr-only">{notice}</p>
      {tabbed && config.lanes.length > 0 && (
        <div role="tablist" aria-label="列" className="flex gap-1 overflow-x-auto md:hidden">
          {config.lanes.map((lane, index) => {
            const selected = lane.id === shownLane;
            return (
              <button
                key={lane.id}
                type="button"
                role="tab"
                id={`${uid}-tab-${lane.id}`}
                aria-selected={selected}
                aria-controls={laneDomId(lane.id)}
                tabIndex={selected ? 0 : -1}
                ref={(el) => { if (el) tabRefs.current.set(lane.id, el); else tabRefs.current.delete(lane.id); }}
                onClick={() => chooseLane(lane.id, false)}
                onKeyDown={onTabKeyDown(index)}
                onDragOver={onDragOver(lane.id)}
                onDrop={onDrop(lane.id)}
                className={`flex min-h-11 min-w-11 shrink-0 items-center gap-1.5 rounded-[var(--kanban-radius,0.25rem)] px-3 text-sm text-[color:var(--kanban-text,#374151)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--kanban-accent,#3b82f6)] ${selected ? 'bg-[color:var(--kanban-card-bg,#ffffff)] font-semibold shadow-[var(--kanban-card-shadow,0_1px_2px_0_rgb(0_0_0/0.05))] ring-1 ring-[color:var(--kanban-accent,#3b82f6)]' : 'bg-[color:var(--kanban-lane-bg,#f3f4f6)]'}`}
              >
                <span>{lane.label}</span>
                <span className="text-xs font-normal">{(groups.get(lane.id) ?? []).length}<span className="sr-only"> 件</span></span>
              </button>
            );
          })}
        </div>
      )}
      <div data-kanban-lanes data-narrow-layout={config.narrowLayout} className={layout.board}>
        {config.lanes.map((lane) => {
          const items = groups.get(lane.id) ?? [];
          // tabs で選んでいない列は、携帯の幅で隠す (md 以上では出す)。flex と hidden を同じ要素に並べない
          const display = tabbed && lane.id !== shownLane ? 'hidden md:flex' : 'flex';
          return (
            <section
              key={lane.id}
              id={laneDomId(lane.id)}
              role={tabbed ? 'tabpanel' : undefined}
              tabIndex={tabbed && items.length === 0 ? 0 : undefined}
              aria-labelledby={`${uid}-${lane.id}`}
              data-lane={lane.id}
              onDragOver={onDragOver(lane.id)}
              onDrop={onDrop(lane.id)}
              className={`${display} flex-col gap-2 rounded-[var(--kanban-lane-radius,0.5rem)] bg-[color:var(--kanban-lane-bg,#f3f4f6)] p-2 ${layout.lane}`}
            >
              <h3 id={`${uid}-${lane.id}`} tabIndex={-1} className="flex items-center justify-between rounded-[var(--kanban-radius,0.25rem)] px-1 text-sm font-semibold text-[color:var(--kanban-text,#374151)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--kanban-accent,#3b82f6)]">
                {renderColumnHeader ? renderColumnHeader(lane, { count: items.length, rows: items }) : (
                  <>
                    <span>{lane.label}</span>
                    <span className="text-xs font-normal text-[color:var(--kanban-muted,#4b5563)]">{items.length}</span>
                  </>
                )}
              </h3>
              <div role="list" aria-label={lane.label} className="flex flex-col gap-2">
                {items.map((row) => {
                  const targets = allowedLanes(config, row);
                  const state = String(row[config.groupBy] ?? '');
                  const stateLabel = config.stateLabels[state] ?? state;
                  const moving = pending.has(keyOf(row)) && !pending.get(keyOf(row))!.settledOn;
                  const readOnly = isReadOnly(config, row);
                  const href = buildCardHref(config, row);
                  const marks = badges ? badges(row) : [];
                  const ctx: KanbanCardContext = { lane, state, stateLabel, columns: config.cardColumns, readOnly, moving, href, targets };
                  const actions = renderCardActions ? renderCardActions(row, ctx) : null;
                  const hasActions = actions !== null && actions !== undefined && actions !== false;
                  const body = (
                    <>
                      {renderCard ? renderCard(row, ctx) : (
                        <>
                          {config.cardColumns.map((c) => (
                            <div key={c.name} className="truncate" title={c.label}>{String(row[c.name] ?? '')}</div>
                          ))}
                          {lane.states.length > 1 && (
                            <span className={`mt-1 ${CHIP} ${TONE.neutral}`}>{stateLabel}</span>
                          )}
                        </>
                      )}
                      {marks.length > 0 && (
                        <span data-kanban-badges className="mt-1 flex flex-wrap gap-1">
                          {marks.map((b, i) => (
                            <span key={`${i}-${b.label}`} className={`${CHIP} ${TONE[b.tone ?? 'neutral'] ?? TONE.neutral}`}>{b.label}</span>
                          ))}
                        </span>
                      )}
                    </>
                  );
                  return (
                    <div key={String(keyOf(row))} role="listitem">
                      <article
                        draggable={targets.length > 0}
                        data-read-only={readOnly ? 'true' : undefined}
                        onDragStart={onDragStart(row)}
                        onPointerDownCapture={() => { pressedInActions.current = false; }}
                        aria-busy={moving}
                        className={`relative ${hasActions ? 'min-h-[calc(var(--kanban-actions-top,0.25rem)+3rem)] focus-within:z-20 has-[[open]]:z-20' : 'min-h-11'} rounded-[var(--kanban-radius,0.25rem)] border border-[color:var(--kanban-border,#e5e7eb)] bg-[color:var(--kanban-card-bg,#ffffff)] p-2 text-sm text-[color:var(--kanban-card-text,inherit)] shadow-[var(--kanban-card-shadow,0_1px_2px_0_rgb(0_0_0/0.05))] ${targets.length ? 'cursor-grab' : ''} ${hasActions ? (readOnly ? 'pr-[calc(var(--kanban-actions-space,3rem)+1.5rem)]' : 'pr-[var(--kanban-actions-space,3rem)]') : readOnly ? 'pr-7' : ''} ${moving ? 'opacity-60' : ''}`}
                      >
                        {readOnly && (
                          <svg role="img" aria-label="読むだけ (動かせません)" viewBox="0 0 16 16" fill="currentColor" className="absolute right-1.5 top-1.5 z-10 h-4 w-4 text-[color:var(--kanban-muted,#4b5563)]">
                            <title>読むだけ (動かせません)</title>
                            <path d="M8 1a3 3 0 0 0-3 3v2H4a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V7a1 1 0 0 0-1-1h-1V4a3 3 0 0 0-3-3Zm-1.5 3a1.5 1.5 0 0 1 3 0v2h-3V4Z" />
                          </svg>
                        )}
                        {href ? (
                          <Link
                            href={href}
                            draggable={false}
                            className="block after:absolute after:inset-0 after:rounded-[var(--kanban-radius,0.25rem)] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-[color:var(--kanban-accent,#3b82f6)]"
                          >
                            {body}
                            {readOnly && <span className="sr-only">(読むだけ)</span>}
                          </Link>
                        ) : body}
                        {hasActions && (
                          <div
                            data-kanban-card-actions
                            draggable={false}
                            onPointerDownCapture={() => { pressedInActions.current = true; }} // 捕捉の段で印を立てる (中のボタンが伝わりを止めても効く)。伝わりは止めない (メニューの「外を押したら閉じる」が document で聞くので)
                            className={`absolute top-[var(--kanban-actions-top,0.25rem)] z-10 focus-within:z-20 has-[[open]]:z-20 flex items-center gap-1 ${readOnly ? 'right-[calc(var(--kanban-actions-right,0.25rem)+1.5rem)]' : 'right-[var(--kanban-actions-right,0.25rem)]'} cursor-auto`}
                          >
                            {actions}
                          </div>
                        )}
                        {targets.length > 0 && (
                          <select
                            aria-label="移す先"
                            ref={(el) => { if (el) selectRefs.current.set(String(keyOf(row)), el); }}
                            value=""
                            disabled={busy}
                            onChange={(e) => { if (e.target.value) void moveTo(row, e.target.value, true); }}
                            className="relative z-10 mt-2 block min-h-11 w-full rounded-[var(--kanban-radius,0.25rem)] border border-[color:var(--kanban-control-border,#d1d5db)] bg-[color:var(--kanban-control-bg,#ffffff)] px-2 text-sm text-[color:var(--kanban-control-text,inherit)]"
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
            </section>
          );
        })}
      </div>
    </section>
  );
}
