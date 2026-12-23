/**
 * 応答の流し (SSE) の編集 (#1635 の 2 段目)。
 * 「流し (SSE) を中継する」を入れると、上流 (外部システムと道)・行ごとの手書きの関数・流す出来事・ping・時間の上限を書ける。
 * 入れると contentType を text/event-stream にし、外すと text/event-stream の contentType を取り除く。
 * 原本の形が崩れていても (AI や手書きの誤り) 落ちないよう、配列・物かどうかを確かめてから読む。
 * 仕様: docs/spec/screen-layout.md §6.2
 */
import { useId, useState } from "react";
import { responseStreamProblems, type ResponseStream, type ResponseStreamPollSource } from "@harmony/shared";
import { KeyValueRows } from "../common/KeyValueRows";
import { ResponseRedactionPanel } from "./ResponseRedactionPanel";
import type { HttpResponseSpec } from "../../types/v3";

interface Props {
  response: HttpResponseSpec;
  index: number;
  /** 外部システムの目録のキー (選択肢と「目録に無い」の表示に使う) */
  externalSystems?: string[];
  onChange: (patch: Partial<HttpResponseSpec>) => void;
}

const SSE = "text/event-stream";
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** 1 以上の整数だけを数にする (空欄・誤りは undefined) */
const toPosInt = (raw: string): number | undefined => {
  const n = Number(raw.trim());
  return raw.trim() !== "" && Number.isInteger(n) && n >= 1 ? n : undefined;
};

/** 欄を取り除いた流し */
function without<K extends keyof ResponseStream>(st: ResponseStream, k: K): ResponseStream {
  const next = { ...st };
  delete next[k];
  return next;
}

export function ResponseStreamEditor({ response, index, externalSystems = [], onChange }: Props) {
  const uid = useId();
  const st = isRecord(response.stream) ? (response.stream as ResponseStream) : undefined;
  const tid = (k: string) => `response-stream-${k}-${index}`;
  const relay = isRecord(st?.relay) ? st!.relay : { systemRef: "", path: "" };
  const lineFilter = isRecord(st?.lineFilter) ? st!.lineFilter : undefined;
  const events = Array.isArray(st?.events) ? st!.events.filter((e): e is string => typeof e === "string") : [];
  const setStream = (next: ResponseStream) => onChange({ stream: next });
  const toggle = (on: boolean) => {
    if (on) onChange({ stream: { relay: { systemRef: "", path: "" } }, contentType: SSE });
    else onChange({ stream: undefined, ...(response.contentType === SSE ? { contentType: undefined } : {}) });
  };
  const problems = st ? responseStreamProblems(st, response.contentType) : [];
  const systemRef = str(relay.systemRef);
  const unknownSystem = !!systemRef && externalSystems.length > 0 && !externalSystems.includes(systemRef);
  const setLineFilter = (module: string, exp: string) => {
    if (!st) return;
    if (!module && !exp) { setStream(without(st, "lineFilter")); return; }
    setStream({ ...st, lineFilter: { module, ...(exp ? { export: exp } : {}) } });
  };
  /** 数の欄: 値が変わったときだけ反映する (Tab で通り抜けただけで変更ありにしない) */
  const numBlur = (k: "heartbeatSeconds" | "maxDurationSeconds", raw: string, el: HTMLInputElement) => {
    if (!st) return;
    const v = toPosInt(raw);
    el.value = v ? String(v) : (raw.trim() === "" ? "" : String(st[k] ?? ""));
    if (raw.trim() !== "" && v === undefined) return; // 誤った値は反映せず元に戻す
    if (v === st[k]) return;
    setStream(v ? { ...st, [k]: v } : without(st, k));
  };
  return (
    <div className="response-stream-editor" style={{ marginLeft: 12, marginBottom: 6, fontSize: "0.8rem" }}>
      <label className="d-flex align-items-center gap-1" style={{ cursor: "pointer" }}>
        <input type="checkbox" checked={!!st} onChange={(e) => toggle(e.target.checked)} data-testid={tid("toggle")} />
        <span>流し (SSE) を中継する</span>
      </label>
      {st && (
        <div style={{ borderLeft: "2px solid var(--hm-border)", paddingLeft: 8, marginTop: 4 }}>
          <div className="row g-1 mb-1">
            <div className="col-4">
              <label className="form-label small mb-0" htmlFor={tid("system")}>上流の外部システム</label>
              <input id={tid("system")} className="form-control form-control-sm" value={systemRef} data-testid={tid("system")}
                list={externalSystems.length ? `${uid}-systems` : undefined}
                placeholder="例: runner" onChange={(e) => setStream({ ...st, relay: { ...relay, systemRef: e.target.value } })} />
              {externalSystems.length > 0 && <datalist id={`${uid}-systems`}>{externalSystems.map((k) => <option key={k} value={k} />)}</datalist>}
              {unknownSystem && <div className="small" style={{ color: "var(--hm-warning)" }} data-testid={tid("system-unknown")}>外部システムの目録に「{systemRef}」がありません</div>}
            </div>
            <div className="col">
              <label className="form-label small mb-0" htmlFor={tid("path")}>上流の流しの道</label>
              <input id={tid("path")} className="form-control form-control-sm" value={str(relay.path)} data-testid={tid("path")}
                placeholder="例: /rpc/sessions.read" onChange={(e) => setStream({ ...st, relay: { ...relay, path: e.target.value } })} />
            </div>
          </div>
          <div className="mb-1">
            <span className="form-label small mb-0 d-block">上流の問い合わせ (?名前=値。値は式。工程のあとの値を使える)</span>
            <KeyValueRows value={isRecord(relay.query) ? (relay.query as Record<string, string>) : undefined} testId={tid("query")}
              keyLabel="問い合わせの名前" valueLabel="問い合わせの値 (式)" keyPlaceholder="例: id" valuePlaceholder="例: @session.id"
              onChange={(q) => { const r = { ...relay }; if (q) r.query = q; else delete r.query; setStream({ ...st, relay: r }); }} />
          </div>
          {/* 上流の行の伏せ字 (#1653): 行ごとの関数より先に当てる */}
          <ResponseRedactionPanel
            value={isRecord(relay.redaction) ? relay.redaction : undefined}
            testIdPrefix={tid("redaction")}
            showProblems={false}
            label="上流の行の秘密らしい行を伏せる (伏せ字。行ごとの関数より先に当てる)"
            note="上流から届いた出来事の data: の行ごとに、行ごとの関数より先に当てます。行が JSON なら中の文字を (見る欄は JSON からの道)、JSON でなければ行の文字を見ます。"
            onChange={(next) => { const r = { ...relay }; if (next) r.redaction = next; else delete r.redaction; setStream({ ...st, relay: r }); }}
          />
          <div className="row g-1 mb-1">
            <div className="col">
              <label className="form-label small mb-0" htmlFor={tid("filter-module")}>行ごとの関数 (手書き・省くとそのまま流す)</label>
              <input id={tid("filter-module")} className="form-control form-control-sm" value={str(lineFilter?.module)} data-testid={tid("filter-module")}
                placeholder="例: server/src/stream/redact.ts"
                onChange={(e) => setLineFilter(e.target.value, str(lineFilter?.export))} />
            </div>
            <div className="col-3">
              <label className="form-label small mb-0" htmlFor={tid("filter-export")}>関数の名前</label>
              <input id={tid("filter-export")} className="form-control form-control-sm" value={str(lineFilter?.export)} data-testid={tid("filter-export")}
                placeholder="例: redactSecrets"
                onChange={(e) => setLineFilter(str(lineFilter?.module), e.target.value.trim())} />
            </div>
          </div>
          <div className="row g-1 mb-1">
            <div className="col">
              <label className="form-label small mb-0" htmlFor={tid("events")}>流す出来事 (読点か , で区切る)</label>
              {/* 値が外から変わったら (取り消し・行の削除) 欄を作り直す */}
              <input key={events.join("\u0000")} id={tid("events")} className="form-control form-control-sm" defaultValue={events.join(", ")} data-testid={tid("events")}
                placeholder="例: screen, run, bye"
                onBlur={(e) => {
                  const next = [...new Set(e.target.value.split(/[,、\s]+/).map((x) => x.trim()).filter(Boolean))];
                  if (next.join("\u0000") === events.join("\u0000")) return; // 変わっていなければ反映しない
                  setStream(next.length ? { ...st, events: next } : without(st, "events"));
                }} />
            </div>
            <div className="col-3">
              <label className="form-label small mb-0" htmlFor={tid("heartbeat")}>生存確認の間隔 (秒)</label>
              <input key={String(st.heartbeatSeconds ?? "")} id={tid("heartbeat")} className="form-control form-control-sm" inputMode="numeric" defaultValue={st.heartbeatSeconds ?? ""} data-testid={tid("heartbeat")}
                placeholder="例: 15" onBlur={(e) => numBlur("heartbeatSeconds", e.target.value, e.target)} />
            </div>
            <div className="col-3">
              <label className="form-label small mb-0" htmlFor={tid("max")}>閉じるまで (秒)</label>
              <input key={String(st.maxDurationSeconds ?? "")} id={tid("max")} className="form-control form-control-sm" inputMode="numeric" defaultValue={st.maxDurationSeconds ?? ""} data-testid={tid("max")}
                placeholder="例: 600" onBlur={(e) => numBlur("maxDurationSeconds", e.target.value, e.target)} />
            </div>
          </div>
          <SourcesEditor sources={Array.isArray(st.sources) ? st.sources : []} tid={tid}
            onChange={(sources) => setStream(sources.length ? { ...st, sources } : without(st, "sources"))} />
          <p className="small text-muted mb-1">出来事の中身 (SSE の data の JSON) の型は、処理フローの「出来事のカタログ」(context.catalogs.events) に書きます。経路・役の確かめは、このアクションの工程のままです。</p>
          {problems.length > 0 && (
            <ul className="small mb-1" data-testid={tid("problems")} style={{ color: "var(--hm-warning)" }}>
              {problems.map((m) => <li key={m}>{m}</li>)}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/** 定期的に表を読み、見る列の組が変わったら出来事を出す源 (#1673) */
function SourcesEditor({ sources, tid, onChange }: { sources: ResponseStreamPollSource[]; tid: (k: string) => string; onChange: (s: ResponseStreamPollSource[]) => void }) {
  // 源ごとの key (原本には保存しない)。打った値を key に入れると、1 文字ごとに枠が作り直されて入力の位置が外れるので、
  // 足す・消すに合わせて動かす番号にする (消したときに、ほかの源の下書きが隣へ移らない)
  const [keys, setKeys] = useState<{ ids: number[]; seq: number }>(() => ({ ids: sources.map((_, i) => i), seq: sources.length }));
  if (keys.ids.length !== sources.length) {
    // 外から数が変わったとき (足した・取り消し) は、足りない分に新しい番号を振る / 余った分を落とす
    const ids = keys.ids.slice(0, sources.length);
    let seq = keys.seq;
    while (ids.length < sources.length) ids.push(seq++);
    setKeys({ ids, seq });
  }
  const keyOf = (i: number) => keys.ids[i] ?? `new-${i}`;
  const set = (i: number, patch: Partial<ResponseStreamPollSource>) => onChange(sources.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const drop = <K extends keyof ResponseStreamPollSource>(i: number, k: K) => onChange(sources.map((s, j) => { if (j !== i) return s; const n = { ...s }; delete n[k]; return n; }));
  return (
    <div className="mb-1">
      <span className="form-label small mb-0 d-block">定期的に読む出来事の源 (上流に無い出来事を、表を読んで作る)</span>
      {sources.map((src, i) => (
        <div key={keyOf(i)} style={{ border: "1px solid var(--hm-border)", borderRadius: 4, padding: 4, marginBottom: 4 }} data-testid={tid(`source-${i}`)}>
          <div className="row g-1 mb-1">
            <div className="col-3"><input className="form-control form-control-sm" aria-label={`源 ${i + 1} の出来事`} value={src.event ?? ""} placeholder="例: run" data-testid={tid(`source-event-${i}`)} onChange={(e) => set(i, { event: e.target.value })} /></div>
            <div className="col-3"><input className="form-control form-control-sm" aria-label={`源 ${i + 1} の表`} value={src.tableId ?? ""} placeholder="例: run" data-testid={tid(`source-table-${i}`)} onChange={(e) => set(i, { tableId: e.target.value })} /></div>
            <div className="col"><input className="form-control form-control-sm" aria-label={`源 ${i + 1} の条件`} value={src.where ?? ""} placeholder="例: id = @run.id" data-testid={tid(`source-where-${i}`)} onChange={(e) => (e.target.value ? set(i, { where: e.target.value }) : drop(i, "where"))} /></div>
          </div>
          <div className="row g-1 mb-1">
            <div className="col">
              <input key={(src.watchColumns ?? []).join("\u0000")} className="form-control form-control-sm" aria-label={`源 ${i + 1} の見る列`} defaultValue={(src.watchColumns ?? []).join(", ")} placeholder="例: state, last_input_at" data-testid={tid(`source-watch-${i}`)}
                onBlur={(e) => { const cols = [...new Set(e.target.value.split(/[,、\s]+/).map((x) => x.trim()).filter(Boolean))]; if (cols.join("\u0000") !== (src.watchColumns ?? []).join("\u0000")) set(i, { watchColumns: cols }); }} />
            </div>
            <div className="col-3">
              <input key={String(src.intervalSeconds ?? "")} className="form-control form-control-sm" inputMode="numeric" aria-label={`源 ${i + 1} の間隔 (秒)`} defaultValue={src.intervalSeconds ?? ""} placeholder="例: 1" data-testid={tid(`source-interval-${i}`)}
                onBlur={(e) => { const n = toPosInt(e.target.value); if (n === undefined) { e.target.value = src.intervalSeconds ? String(src.intervalSeconds) : ""; return; } if (n !== src.intervalSeconds) set(i, { intervalSeconds: n }); }} />
            </div>
            <div className="col-auto"><button type="button" className="btn btn-sm btn-link text-danger p-0" title="この源を取り除く" data-testid={tid(`source-remove-${i}`)} onClick={() => { setKeys((k) => ({ ...k, ids: k.ids.filter((_, j) => j !== i) })); onChange(sources.filter((_, j) => j !== i)); }}>×</button></div>
          </div>
          <span className="small text-muted d-block">中身 (名前 → 列。省くと見る列をそのまま。日時は ISO の文字列)</span>
          <KeyValueRows value={src.payload} testId={tid(`source-payload-${i}`)} keyLabel={`源 ${i + 1} の中身の名前`} valueLabel={`源 ${i + 1} の中身の列`} keyPlaceholder="例: lastInput" valuePlaceholder="例: last_input_at"
            onChange={(p) => (p ? set(i, { payload: p }) : drop(i, "payload"))} />
          <div className="row g-1 mt-1">
            <div className="col"><input className="form-control form-control-sm" aria-label={`源 ${i + 1} の閉じる列`} value={src.closeOnChange?.column ?? ""} placeholder="閉じる列 (例: session_id)" data-testid={tid(`source-close-column-${i}`)}
              onChange={(e) => { const column = e.target.value; const reason = src.closeOnChange?.reason ?? ""; if (!column && !reason) drop(i, "closeOnChange"); else set(i, { closeOnChange: { column, reason } }); }} /></div>
            <div className="col"><input className="form-control form-control-sm" aria-label={`源 ${i + 1} の閉じる理由`} value={src.closeOnChange?.reason ?? ""} placeholder="bye の理由 (例: session)" data-testid={tid(`source-close-reason-${i}`)}
              onChange={(e) => { const reason = e.target.value; const column = src.closeOnChange?.column ?? ""; if (!column && !reason) drop(i, "closeOnChange"); else set(i, { closeOnChange: { column, reason } }); }} /></div>
          </div>
        </div>
      ))}
      <button type="button" className="btn btn-sm btn-outline-secondary py-0" data-testid={tid("source-add")} onClick={() => onChange([...sources, { event: "", tableId: "", watchColumns: [], intervalSeconds: 1 }])}>+ 源を足す</button>
    </div>
  );
}
