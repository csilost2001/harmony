/**
 * 応答の流し (SSE) の編集 (#1635 の 2 段目)。
 * 「流し (SSE) を中継する」を入れると、上流 (外部システムと道)・行ごとの手書きの関数・流す出来事・ping・時間の上限を書ける。
 * 仕様: docs/spec/screen-layout.md §6.2
 */
import { responseStreamProblems, type ResponseStream } from "@harmony/shared";
import type { HttpResponseSpec } from "../../types/v3";

interface Props {
  response: HttpResponseSpec;
  index: number;
  onChange: (patch: Partial<HttpResponseSpec>) => void;
}

const SSE = "text/event-stream";

/** 1 以上の整数だけを数にする (空欄・誤りは undefined) */
const toPosInt = (raw: string): number | undefined => {
  const n = Number(raw.trim());
  return raw.trim() !== "" && Number.isInteger(n) && n >= 1 ? n : undefined;
};

export function ResponseStreamEditor({ response, index, onChange }: Props) {
  const st = response.stream;
  const tid = (k: string) => `response-stream-${k}-${index}`;
  const set = (patch: Partial<ResponseStream>) => onChange({ stream: { ...(st as ResponseStream), ...patch } });
  const toggle = (on: boolean) => {
    if (on) onChange({ stream: { relay: { systemRef: "", path: "" } }, contentType: response.contentType || SSE });
    else onChange({ stream: undefined });
  };
  const problems = st ? responseStreamProblems(st, response.contentType) : [];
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
              <input id={tid("system")} className="form-control form-control-sm" value={st.relay?.systemRef ?? ""} data-testid={tid("system")}
                placeholder="例: runner" onChange={(e) => set({ relay: { ...st.relay, systemRef: e.target.value } })} />
            </div>
            <div className="col">
              <label className="form-label small mb-0" htmlFor={tid("path")}>上流の流しの道</label>
              <input id={tid("path")} className="form-control form-control-sm" value={st.relay?.path ?? ""} data-testid={tid("path")}
                placeholder="例: /rpc/sessions.read" onChange={(e) => set({ relay: { ...st.relay, path: e.target.value } })} />
            </div>
          </div>
          <div className="row g-1 mb-1">
            <div className="col">
              <label className="form-label small mb-0" htmlFor={tid("filter-module")}>行ごとの関数 (手書き・省くとそのまま流す)</label>
              <input id={tid("filter-module")} className="form-control form-control-sm" value={st.lineFilter?.module ?? ""} data-testid={tid("filter-module")}
                placeholder="例: server/src/stream/redact.ts"
                onChange={(e) => {
                  const module = e.target.value;
                  if (!module && !st.lineFilter?.export) { const { lineFilter: _x, ...rest } = st; void _x; onChange({ stream: rest }); return; }
                  set({ lineFilter: { ...st.lineFilter, module } });
                }} />
            </div>
            <div className="col-3">
              <label className="form-label small mb-0" htmlFor={tid("filter-export")}>関数の名前</label>
              <input id={tid("filter-export")} className="form-control form-control-sm" value={st.lineFilter?.export ?? ""} data-testid={tid("filter-export")}
                placeholder="例: redactSecrets"
                onChange={(e) => {
                  const v = e.target.value.trim();
                  const { export: _e, ...lf } = st.lineFilter ?? { module: "" };
                  void _e;
                  set({ lineFilter: v ? { ...lf, export: v } : lf });
                }} />
            </div>
          </div>
          <div className="row g-1 mb-1">
            <div className="col">
              <label className="form-label small mb-0" htmlFor={tid("events")}>流す出来事 (読点か , で区切る)</label>
              <input id={tid("events")} className="form-control form-control-sm" defaultValue={(st.events ?? []).join(", ")} data-testid={tid("events")}
                placeholder="例: screen, run, bye"
                onBlur={(e) => {
                  const events = [...new Set(e.target.value.split(/[,、\s]+/).map((x) => x.trim()).filter(Boolean))];
                  if (events.length) set({ events });
                  else { const { events: _x, ...rest } = st; void _x; onChange({ stream: rest }); }
                }} />
            </div>
            <div className="col-3">
              <label className="form-label small mb-0" htmlFor={tid("heartbeat")}>ping (秒)</label>
              <input id={tid("heartbeat")} className="form-control form-control-sm" inputMode="numeric" defaultValue={st.heartbeatSeconds ?? ""} data-testid={tid("heartbeat")}
                placeholder="例: 15"
                onBlur={(e) => { const v = toPosInt(e.target.value); const { heartbeatSeconds: _x, ...rest } = st; void _x; onChange({ stream: v ? { ...rest, heartbeatSeconds: v } : rest }); e.target.value = v ? String(v) : ""; }} />
            </div>
            <div className="col-3">
              <label className="form-label small mb-0" htmlFor={tid("max")}>閉じるまで (秒)</label>
              <input id={tid("max")} className="form-control form-control-sm" inputMode="numeric" defaultValue={st.maxDurationSeconds ?? ""} data-testid={tid("max")}
                placeholder="例: 600"
                onBlur={(e) => { const v = toPosInt(e.target.value); const { maxDurationSeconds: _x, ...rest } = st; void _x; onChange({ stream: v ? { ...rest, maxDurationSeconds: v } : rest }); e.target.value = v ? String(v) : ""; }} />
            </div>
          </div>
          <p className="small text-muted mb-1">出来事の中身の型は、処理フローの「出来事のカタログ」(context.catalogs.events) に書きます。経路・役の確かめは、このアクションの工程のままです。</p>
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
