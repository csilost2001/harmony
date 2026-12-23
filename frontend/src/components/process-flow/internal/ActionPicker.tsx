/**
 * 処理フローの見出しの、アクションの選び方 (#1765)。もとはアクションの帯 (タブ・検索・深さ) の 1 段だったものを、
 * 見出しの中のドロップダウン 1 つにする。開くと、アクションの一覧 (検索つき) から選べ、編集中は、追加・名前の変更・並べ替え・削除もここから届く。
 * - アクションが 0 のときは、ドロップダウンでなく「アクションを追加」を直に出す (編集中)
 * - 選んでいるアクションの成熟度の印は、ボタンの隣に出る (押して変えられる)
 * - ボタンに重ねる・フォーカスすると、そのアクションの説明 (契機・工程の数・未解決のマーカー) が出る
 * キーボード: Enter・Space・↓ で開き、検索の欄から ↓ で一覧へ、↑↓ で移り、Enter で選ぶ。Esc で閉じてボタンへ戻る。
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { ActionDefinition, Maturity, ProcessFlow } from "../../../types/v3";
import { MaturityBadge } from "../MaturityBadge";
import { ActionHelpPopover } from "./ActionHelpPopover";
import { getActionTriggerIcon, getActionTriggerLabel } from "./actionTriggerConstants";
import type { ActionHelpState } from "./useActionHelpPopover";
import { usePopover } from "./usePopover";

export interface ActionPickerProps {
  group: ProcessFlow | null;
  activeAction: ActionDefinition | null;
  activeActionId: string | null;
  isReadonly: boolean;
  onSelectAction: (id: string) => void;
  onAddActionClick: () => void;
  onDeleteAction: (id: string) => void;
  onRenameAction: (id: string, name: string) => void;
  /** delta: -1 = 1 つ上へ、+1 = 1 つ下へ */
  onMoveAction: (id: string, delta: -1 | 1) => void;
  onChangeActionMaturity: (actionId: string, maturity: Maturity) => void;
  actionHelp: ActionHelpState | null;
  actionHelpTarget: ActionDefinition | null;
  actionHelpTargetIndex: number;
  openActionHelp: (actionId: string, anchor: HTMLElement) => void;
  scheduleCloseActionHelp: () => void;
  clearActionHelpCloseTimer: () => void;
}

/** 検索の文字に合うアクション (名前・契機の名前・契機の値) */
export function filterActions(actions: readonly ActionDefinition[], query: string): ActionDefinition[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...actions];
  return actions.filter((a) => a.name.toLowerCase().includes(q)
    || getActionTriggerLabel(a.trigger).toLowerCase().includes(q)
    || String(a.trigger).toLowerCase().includes(q));
}

export function ActionPicker(p: ActionPickerProps) {
  const { group, activeAction, activeActionId, isReadonly } = p;
  const actions = useMemo(() => group?.actions ?? [], [group]);
  const { open, setOpen, close, rootRef, triggerRef } = usePopover<HTMLDivElement>();
  const [query, setQuery] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const renameDoneRef = useRef<{ id: string; name: string } | null>(null);
  const visible = useMemo(() => filterActions(actions, query), [actions, query]);

  useEffect(() => {
    if (!open) { setQuery(""); setRenaming(null); return; }
    setTimeout(() => searchRef.current?.focus(), 0);
  }, [open]);

  const help = p.actionHelpTarget && p.actionHelp ? (
    <ActionHelpPopover
      action={p.actionHelpTarget}
      actionIndex={p.actionHelpTargetIndex}
      markers={group?.authoring?.markers ?? []}
      position={p.actionHelp}
      onPointerEnter={p.clearActionHelpCloseTimer}
      onPointerLeave={p.scheduleCloseActionHelp}
    />
  ) : null;

  // アクションが無い: 編集中は「アクションを追加」を直に出す (ドロップダウンを開かなくても見える)
  if (actions.length === 0) {
    return (
      <div className="pf-picker pf-action-picker" data-testid="pf-action-picker">
        {isReadonly ? (
          <span className="pf-action-empty" data-testid="pf-action-empty">アクションがありません</span>
        ) : (
          <button type="button" className="btn btn-sm btn-outline-primary process-flow-tab-add" onClick={p.onAddActionClick}
            title="アクションを追加 (画面のボタンを押したとき などの、処理の入口)" data-testid="pf-action-add">
            <i className="bi bi-plus-lg" /> アクションを追加
          </button>
        )}
      </div>
    );
  }

  const rows = () => Array.from(listRef.current?.querySelectorAll<HTMLElement>(".process-flow-tab") ?? []);
  const onListKey = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === "INPUT") return;
    const list = rows();
    const i = list.indexOf(document.activeElement as HTMLElement);
    if (e.key === "ArrowDown") { e.preventDefault(); list[Math.min(list.length - 1, i + 1)]?.focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); if (i <= 0) searchRef.current?.focus(); else list[i - 1]?.focus(); }
  };
  const select = (id: string) => { p.onSelectAction(id); close(true); };
  const commitRename = () => {
    // Enter のあとの blur (欄が消えるとき) で、もう一度決めない
    if (!renaming || renameDoneRef.current === renaming) return;
    renameDoneRef.current = renaming;
    const name = renaming.name.trim();
    const before = actions.find((a) => a.id === renaming.id)?.name;
    if (name && name !== before) p.onRenameAction(renaming.id, name);
    setRenaming(null);
  };

  const label = activeAction ? `${getActionTriggerLabel(activeAction.trigger)}: ${activeAction.name}` : "アクションを選ぶ";
  return (
    <div className="pf-picker pf-action-picker" ref={rootRef} data-testid="pf-action-picker">
      <button ref={triggerRef} type="button" className="btn btn-sm btn-outline-secondary pf-picker-btn pf-action-btn"
        aria-haspopup="dialog" aria-expanded={open} data-testid="pf-action-menu"
        aria-describedby={p.actionHelp && activeAction && p.actionHelp.actionId === activeAction.id ? `action-help-${activeAction.id}` : undefined}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => { if (e.key === "ArrowDown" && !open) { e.preventDefault(); setOpen(true); } }}
        onPointerEnter={(e) => { if (activeAction && !open) p.openActionHelp(activeAction.id, e.currentTarget); }}
        onPointerLeave={p.scheduleCloseActionHelp}
        onFocus={(e) => { if (activeAction && !open) p.openActionHelp(activeAction.id, e.currentTarget); }}
        onBlur={p.scheduleCloseActionHelp}>
        {activeAction && <i className={`bi ${getActionTriggerIcon(activeAction.trigger)}`} aria-hidden="true" />}
        <span className="pf-action-btn-label">{label}</span>
        {actions.length > 1 && <span className="pf-action-count" aria-label={`全 ${actions.length} 件`}>{actions.length}</span>}
        <i className="bi bi-chevron-down pf-picker-caret" aria-hidden="true" />
      </button>
      {activeAction && (
        // 成熟度の印は押して変えられる操作部品なので、ボタンの中ではなく隣に置く (axe の nested-interactive。#1611)
        <span className="process-flow-tab-badge">
          <MaturityBadge maturity={activeAction.maturity} onChange={(next) => p.onChangeActionMaturity(activeAction.id, next)} />
        </span>
      )}
      {!open && help}
      {open && (
        <div className="pf-picker-menu pf-action-menu" role="dialog" aria-label="アクション" onKeyDown={onListKey}>
          <div className="process-flow-command-search">
            <i className="bi bi-search" aria-hidden="true" />
            <input ref={searchRef} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="アクションを検索" aria-label="アクションを検索"
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") { e.preventDefault(); rows()[0]?.focus(); }
                else if (e.key === "Enter" && visible.length > 0) { e.preventDefault(); select(visible[0].id); }
              }} />
          </div>
          <ul ref={listRef} className="pf-action-list" aria-label="アクションの一覧">
            {visible.map((act) => {
              const idx = actions.findIndex((a) => a.id === act.id);
              const on = activeActionId === act.id;
              const isRenaming = renaming?.id === act.id;
              return (
                <li key={act.id} className={`process-flow-tab-wrap${on ? " active" : ""}`}>
                  <span className="process-flow-tab-badge">
                    <MaturityBadge maturity={act.maturity} onChange={(next) => p.onChangeActionMaturity(act.id, next)} />
                  </span>
                  {isRenaming ? (
                    <input className="pf-action-rename-input" value={renaming.name} autoFocus data-keep-esc aria-label={`「${act.name}」の新しい名前`}
                      data-testid="pf-action-rename-input"
                      onChange={(e) => setRenaming({ id: act.id, name: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") { e.preventDefault(); commitRename(); }
                        else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setRenaming(null); }
                      }}
                      onBlur={commitRename} />
                  ) : (
                    <button type="button" className={`process-flow-tab${on ? " active" : ""}`} aria-current={on ? "true" : undefined}
                      onClick={() => select(act.id)}>
                      <span className="process-flow-tab-trigger-icon" aria-hidden="true"><i className={`bi ${getActionTriggerIcon(act.trigger)}`} /></span>
                      {act.name}
                      <span className="process-flow-tab-trigger-label">{getActionTriggerLabel(act.trigger)}</span>
                    </button>
                  )}
                  {!isReadonly && !isRenaming && (
                    <span className="pf-action-row-ops">
                      <button type="button" className="pf-action-op" onClick={() => p.onMoveAction(act.id, -1)} disabled={idx <= 0 || !!query}
                        title={query ? "検索を消すと、並べ替えられます" : "1 つ上へ"} aria-label={`「${act.name}」を 1 つ上へ`} data-testid="pf-action-up">
                        <i className="bi bi-arrow-up" />
                      </button>
                      <button type="button" className="pf-action-op" onClick={() => p.onMoveAction(act.id, 1)} disabled={idx >= actions.length - 1 || !!query}
                        title={query ? "検索を消すと、並べ替えられます" : "1 つ下へ"} aria-label={`「${act.name}」を 1 つ下へ`} data-testid="pf-action-down">
                        <i className="bi bi-arrow-down" />
                      </button>
                      <button type="button" className="pf-action-op" onClick={() => setRenaming({ id: act.id, name: act.name })}
                        title="名前を変更" aria-label={`「${act.name}」の名前を変更`} data-testid="pf-action-rename">
                        <i className="bi bi-pencil" />
                      </button>
                      <button type="button" className="pf-action-op process-flow-tab-remove" onClick={() => p.onDeleteAction(act.id)}
                        title="アクション削除 (Ctrl+Z で戻せます)" aria-label={`「${act.name}」を削除`}>
                        <i className="bi bi-x" />
                      </button>
                    </span>
                  )}
                </li>
              );
            })}
            {visible.length === 0 && <li className="process-flow-tab-empty">一致するアクションがありません</li>}
          </ul>
          {!isReadonly && (
            <button type="button" className="pf-action-add-row process-flow-tab-add" onClick={() => { close(); p.onAddActionClick(); }}
              title="アクション追加" data-testid="pf-action-add">
              <i className="bi bi-plus-lg" /> アクションを追加
            </button>
          )}
        </div>
      )}
    </div>
  );
}
