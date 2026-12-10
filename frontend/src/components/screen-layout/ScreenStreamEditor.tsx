/**
 * 画面の流し (SSE) の編集 (#1635 の 2 段目)。画面デザイナで何も選んでいないときの「画面の設定」に出す。
 * つなぐ処理フローのアクション (応答に流しを持つもの) を選び、出来事ごとに置き換える値・読み直すかを書く。
 * 文字の欄は入力中は下書きを持ち、欄を離れたときに反映する (1 文字ごとに取り消しの履歴を積まない)。
 * 仕様: docs/spec/screen-layout.md §6.2
 */
import { useEffect, useId, useMemo, useState } from "react";
import { normalizeScreenStream, screenStreamProblems, type ScreenStream, type ScreenStreamOn, type StreamFlowLike } from "@harmony/shared";
import { loadAllProcessFlows } from "../../store/processFlowStore";
import { reportFailure } from "../../utils/failureToast";
import { KeyValueRows } from "../common/KeyValueRows";

interface Props {
  value: ScreenStream | undefined;
  editable: boolean;
  /** 置き換える先の候補 (画面項目と部品) */
  targets: Array<{ id: string; label: string }>;
  hasRefreshInterval: boolean;
  /** 画面の経路 (つなぐ道の :名前 を埋められるかの点検に使う) */
  screenPath?: string;
  onChange: (v: ScreenStream | undefined) => void;
}

type FlowLite = StreamFlowLike & { meta: { id: string; name?: string }; actions?: Array<{ id?: string; name?: string; responses?: Array<{ stream?: { events?: string[] } }> }> };

const hasStream = (a: NonNullable<FlowLite["actions"]>[number]) => Array.isArray(a?.responses) && a.responses.some((r) => !!r?.stream);
const actionsOf = (f: FlowLite | undefined) => (Array.isArray(f?.actions) ? f!.actions : []);

export function ScreenStreamEditor({ value: rawValue, editable, targets, hasRefreshInterval, screenPath, onChange }: Props) {
  const uid = useId();
  const value = useMemo(() => normalizeScreenStream(rawValue), [rawValue]);
  const [draft, setDraft] = useState<ScreenStream | undefined>(value);
  const [lastValue, setLastValue] = useState(value);
  if (lastValue !== value) { setLastValue(value); setDraft(value); }
  const [flows, setFlows] = useState<FlowLite[] | null>(null);
  const [flowsVersion, setFlowsVersion] = useState(0);
  const enabled = !!value;
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    loadAllProcessFlows()
      .then((m) => { if (alive) setFlows([...m.values()] as unknown as FlowLite[]); })
      .catch((e) => reportFailure(e, "画面デザイナの処理フローの読み込み"));
    return () => { alive = false; };
  }, [enabled, flowsVersion]);
  /** 選択肢を開くたびに読み直す (別のタブで流しの応答を足したときに出るように)。1 回の RPC で全件 */
  const refreshFlows = () => setFlowsVersion((v) => v + 1);

  const targetIds = useMemo(() => new Set(targets.map((t) => t.id)), [targets]);
  // 点検は原本の形のまま (崩れた形も指摘する)
  const problems = useMemo(() => (rawValue && flows ? screenStreamProblems(rawValue, flows, targetIds, { hasRefreshInterval, screenPath }) : []), [rawValue, flows, targetIds, hasRefreshInterval, screenPath]);

  if (!enabled || !draft) {
    return (
      <label className="sld-check-row">
        <input type="checkbox" checked={false} disabled={!editable} data-testid="screen-stream-toggle"
          onChange={() => onChange({ processFlowId: "", actionId: "", on: [{ event: "" }] })} />
        <span>サーバの流し (SSE) で描き直す</span>
      </label>
    );
  }

  const commit = (next: ScreenStream) => { setDraft(next); onChange(next); };
  const setOn = (i: number, fn: (o: ScreenStreamOn) => ScreenStreamOn, now = false) => {
    const next = { ...draft, on: draft.on.map((o, k) => (k === i ? fn(o) : o)) };
    if (now) commit(next); else setDraft(next);
  };
  const done = () => { if (draft !== value) onChange(draft); };
  const streamFlows = (flows ?? []).filter((f) => actionsOf(f).some(hasStream));
  const flow = (flows ?? []).find((f) => f.meta.id === draft.processFlowId);
  const actions = actionsOf(flow).filter(hasStream);
  const action = actions.find((a) => a.id === draft.actionId);
  const events = [...new Set((action?.responses ?? []).flatMap((r) => (Array.isArray(r.stream?.events) ? r.stream!.events.filter((e): e is string => typeof e === "string") : [])))];

  return (
    <div className="sld-stream" data-testid="screen-stream-editor">
      <label className="sld-check-row">
        <input type="checkbox" checked disabled={!editable} data-testid="screen-stream-toggle" onChange={() => onChange(undefined)} />
        <span>サーバの流し (SSE) で描き直す</span>
      </label>
      <div className="sld-row">
        <label className="sld-field-label" htmlFor={`${uid}-flow`}>つなぐ処理フロー</label>
        <select id={`${uid}-flow`} className="sld-input" value={draft.processFlowId} disabled={!editable} data-testid="screen-stream-flow" onFocus={refreshFlows}
          onChange={(e) => commit({ ...draft, processFlowId: e.target.value, actionId: "" })}>
          <option value="">{flows ? "（選ぶ）" : "（読み込み中…）"}</option>
          {draft.processFlowId && !streamFlows.some((f) => f.meta.id === draft.processFlowId) && <option value={draft.processFlowId}>{draft.processFlowId} (流しの応答がありません)</option>}
          {streamFlows.map((f) => <option key={f.meta.id} value={f.meta.id}>{f.meta.name ?? f.meta.id}</option>)}
        </select>
      </div>
      <div className="sld-row">
        <label className="sld-field-label" htmlFor={`${uid}-action`}>アクション</label>
        <select id={`${uid}-action`} className="sld-input" value={draft.actionId} disabled={!editable || !draft.processFlowId} data-testid="screen-stream-action"
          onChange={(e) => commit({ ...draft, actionId: e.target.value })}>
          <option value="">（選ぶ）</option>
          {draft.actionId && !actions.some((a) => a.id === draft.actionId) && <option value={draft.actionId}>{draft.actionId}</option>}
          {actions.map((a) => <option key={a.id} value={a.id}>{a.name ? `${a.name} (${a.id})` : a.id}</option>)}
        </select>
      </div>
      {events.length > 0 && <p className="sld-hint">このアクションが流す出来事: {events.join("、")}</p>}

      <h3 className="sld-field-label">出来事ごとの描き直し</h3>
      {draft.on.map((o, i) => (
        <div key={i} className="sld-stream-on" data-testid={`screen-stream-on-${i}`}>
          <div className="sld-row sld-row-inline">
            <input className="sld-input" value={o.event} disabled={!editable} placeholder="例: run" aria-label="出来事の名前" list={events.length ? `${uid}-events` : undefined}
              data-testid={`screen-stream-event-${i}`} onChange={(e) => setOn(i, (x) => ({ ...x, event: e.target.value }))} onBlur={done} />
            <label className="sld-check-row">
              <input type="checkbox" checked={!!o.reload} disabled={!editable} data-testid={`screen-stream-reload-${i}`}
                onChange={(e) => setOn(i, (x) => { const { reload: _r, ...rest } = x; void _r; return e.target.checked ? { ...rest, reload: true } : rest; }, true)} />
              <span>読み直す</span>
            </label>
            <button type="button" className="sld-btn" disabled={!editable || draft.on.length <= 1} title="この出来事を取り除く"
              data-testid={`screen-stream-remove-${i}`} onClick={() => commit({ ...draft, on: draft.on.filter((_, k) => k !== i) })}><i className="bi bi-x-lg" /></button>
          </div>
          {(o.set ?? []).map((st, j) => (
            <div key={j} className="sld-row sld-row-inline sld-stream-set">
              <select className="sld-input" value={st.target} disabled={!editable} aria-label="置き換える先" data-testid={`screen-stream-target-${i}-${j}`}
                onChange={(e) => setOn(i, (x) => ({ ...x, set: (x.set ?? []).map((y, k) => (k === j ? { ...y, target: e.target.value } : y)) }), true)}>
                <option value="">（置き換える先）</option>
                {st.target && !targetIds.has(st.target) && <option value={st.target}>{st.target} (ありません)</option>}
                {targets.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
              </select>
              <span aria-hidden="true">←</span>
              <input className="sld-input sld-mono" value={st.from} disabled={!editable} placeholder="例: $.status" aria-label="出来事の中身のどこを使うか"
                data-testid={`screen-stream-from-${i}-${j}`} onChange={(e) => setOn(i, (x) => ({ ...x, set: (x.set ?? []).map((y, k) => (k === j ? { ...y, from: e.target.value } : y)) }))} onBlur={done} />
              <button type="button" className="sld-btn" disabled={!editable} title="この置き換えを取り除く"
                onClick={() => setOn(i, (x) => { const set = (x.set ?? []).filter((_, k) => k !== j); const { set: _s, ...rest } = x; void _s; return set.length ? { ...rest, set } : rest; }, true)}><i className="bi bi-x" /></button>
            </div>
          ))}
          <button type="button" className="sld-btn" disabled={!editable} data-testid={`screen-stream-add-set-${i}`}
            onClick={() => setOn(i, (x) => ({ ...x, set: [...(x.set ?? []), { target: "", from: "$." }] }), true)}><i className="bi bi-plus-lg" /> 置き換える値を足す</button>
        </div>
      ))}
      {events.length > 0 && <datalist id={`${uid}-events`}>{events.map((e) => <option key={e} value={e} />)}</datalist>}
      <button type="button" className="sld-btn" disabled={!editable} data-testid="screen-stream-add-on"
        onClick={() => commit({ ...draft, on: [...draft.on, { event: "" }] })}><i className="bi bi-plus-lg" /> 出来事を足す</button>

      <h3 className="sld-field-label">つなぐ道の問い合わせ</h3>
      <p className="sld-hint">値は定数か、<code>@route.&lt;経路の名前&gt;</code> (画面の経路の :名前) か、<code>@item.&lt;画面項目&gt;</code> (いまの値)。</p>
      <KeyValueRows value={draft.query} disabled={!editable} testId="screen-stream-query" inputClassName="sld-input" buttonClassName="sld-btn"
        keyLabel="問い合わせの名前" valueLabel="問い合わせの値" keyPlaceholder="例: ansi" valuePlaceholder="例: 1"
        onChange={(q) => { const { query: _q, ...rest } = draft; void _q; commit(q ? { ...rest, query: q } : rest); }} />

      <div className="sld-row">
        <label className="sld-field-label" htmlFor={`${uid}-live`}>つながっているかを渡す先</label>
        <select id={`${uid}-live`} className="sld-input" value={draft.liveTarget ?? ""} disabled={!editable} data-testid="screen-stream-live-target"
          onChange={(e) => { const { liveTarget: _l, ...rest } = draft; void _l; commit(e.target.value ? { ...rest, liveTarget: e.target.value } : rest); }}>
          <option value="">（渡さない）</option>
          {draft.liveTarget && !targetIds.has(draft.liveTarget) && <option value={draft.liveTarget}>{draft.liveTarget} (ありません)</option>}
          {targets.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
        </select>
        <p className="sld-hint">切れたら false になります。部品は古い値で止まらず、読み直しに戻れます。</p>
      </div>

      <h3 className="sld-field-label">つながらないとき</h3>
      <label className="sld-check-row">
        <input type="checkbox" checked={draft.fallback?.useRefreshInterval !== false} disabled={!editable} data-testid="screen-stream-fallback-refresh"
          onChange={(e) => {
            const { useRefreshInterval: _u, ...fb } = draft.fallback ?? {};
            void _u;
            const nextFb = e.target.checked ? fb : { ...fb, useRefreshInterval: false };
            const { fallback: _f, ...rest } = draft;
            void _f;
            commit(Object.keys(nextFb).length ? { ...rest, fallback: nextFb } : rest);
          }} />
        <span>つながっていない間は、間隔の読み直しを使う</span>
      </label>
      <div className="sld-row">
        <label className="sld-field-label" htmlFor={`${uid}-retry`}>つなぎ直すまで (秒)</label>
        <input id={`${uid}-retry`} className="sld-input sld-num" inputMode="numeric" disabled={!editable} placeholder="例: 60 (空欄は 60 秒)" data-testid="screen-stream-retry"
          key={String(draft.fallback?.retryAfterSeconds ?? "")} defaultValue={draft.fallback?.retryAfterSeconds ?? ""}
          onBlur={(e) => {
            const n = Number(e.target.value.trim());
            const v = e.target.value.trim() !== "" && Number.isInteger(n) && n >= 1 ? n : undefined;
            if (e.target.value.trim() !== "" && v === undefined) e.target.value = String(draft.fallback?.retryAfterSeconds ?? "");
            if (v === draft.fallback?.retryAfterSeconds || (e.target.value.trim() !== "" && v === undefined)) return;
            const { retryAfterSeconds: _r, ...fb } = draft.fallback ?? {};
            void _r;
            const nextFb = v ? { ...fb, retryAfterSeconds: v } : fb;
            const { fallback: _f, ...rest } = draft;
            void _f;
            commit(Object.keys(nextFb).length ? { ...rest, fallback: nextFb } : rest);
          }} />
      </div>
      {problems.length > 0 && (
        <ul className="sld-issues" data-testid="screen-stream-problems">
          {problems.map((p, k) => (
            <li key={k} className={`sld-inline-issue sld-issue-${p.severity}`}>{p.message}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
