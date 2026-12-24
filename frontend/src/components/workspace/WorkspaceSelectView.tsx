import { useState, useEffect, type CSSProperties } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  getState,
  subscribe as subscribeStore,
  loadWorkspaces,
  isWorkspaceRequestInFlight,
  openWorkspace,
  getStarters,
  openSample,
  type StartersInfo,
} from "../../store/workspaceStore";
import { mcpBridge } from "../../mcp/mcpBridge";
import { AddWorkspaceDialog } from "./WorkspaceListView";
import { reportFailure } from "../../utils/failureToast";
import { CreateWorkspaceDialog } from "./CreateWorkspaceDialog";

export function WorkspaceSelectView() {
  const navigate = useNavigate();
  const [state, setState] = useState(getState());
  const [showAdd, setShowAdd] = useState(false);
  const location = useLocation();
  // URL で直接開いたワークスペースを断られて戻ってきたときは、その理由を出す (知らない保存の形など。#1828)
  const [actionError, setActionError] = useState<string | null>(() => {
    const openError = (location.state as { openError?: unknown } | null)?.openError;
    return typeof openError === "string" && openError ? openError : null;
  });
  const [showCreate, setShowCreate] = useState(false);
  /** サンプルの一覧と、作られる場所 (null = まだ聞いていない) */
  const [starters, setStarters] = useState<StartersInfo | null>(null);
  const [sampleId, setSampleId] = useState<string | null>(null);
  /** サンプルを開いている最中 (二度押しを防ぐ) */
  const [busy, setBusy] = useState<"continue" | "new" | null>(null);

  useEffect(() => {
    return subscribeStore(() => setState(getState()));
  }, []);

  useEffect(() => {
    mcpBridge.startWithoutEditor();
    // onStatusChange は登録時に現在ステータスで即時発火する (mcpBridge.ts の仕様)。
    // 「既接続」状態での即時発火時に loadWorkspaces() を呼ぶと、AppShell が既に実施した
    // load と 2 重になる。loadWorkspaces() は loading=true を立てるため AppShell の
    // スプラッシュが再表示 → WorkspaceSelectView アンマウント → 再マウント → 再び即時発火
    // という無限ループを引き起こす (#806 PR #813 修正)。
    //
    // 対策: 最初の即時発火 (prev=null の時) は「load が必要かどうか」を判定してから呼ぶ。
    // 「load が必要」= まだ loading 中 or workspaces 未取得 (AppShell の load が未完了)。
    // 再接続イベント (disconnected → connected の遷移) は常に reload する。
    let prevStatus: string | null = null;
    const unsubStatus = mcpBridge.onStatusChange((s) => {
      const isReconnect = prevStatus !== null && prevStatus !== "connected" && s === "connected";
      prevStatus = s;
      if (s !== "connected") return;
      if (!isReconnect) {
        // 初回即時発火: AppShell が既に load 完了している場合は skip して 2 重 load を防ぐ。
        // 一覧取得 / open が実行中なら、その完了で state が更新されるので重ねて取得しない
        // (open 中の splash で本画面が再マウントされるたびに取得が重なっていた)
        const { loading } = getState();
        if (!loading || isWorkspaceRequestInFlight()) return;
      }
      loadWorkspaces().catch((err) => reportFailure(err, "ワークスペースの選択の読み込み"));
    });
    return () => { unsubStatus(); };
  }, []);

  // サンプルの一覧と、新しく作る場所を聞く (つながるたびに。何も作らない)
  useEffect(() => {
    let cancelled = false;
    const unsub = mcpBridge.onStatusChange((s) => {
      if (s !== "connected") return;
      getStarters()
        .then((info) => { if (!cancelled) setStarters(info); })
        .catch((err) => {
          if (cancelled) return;
          setStarters({ lockdown: false, samples: [], samplesUnavailable: `サンプルの一覧を読めませんでした: ${err instanceof Error ? err.message : String(err)}`, createUnavailable: null, location: "" });
        });
    });
    return () => { cancelled = true; unsub(); };
  }, []);

  const { workspaces, lockdown } = state;
  const recentWorkspaces = workspaces.slice(0, 5);
  const hiddenCount = workspaces.length - 5;
  const visibleError = actionError ?? (state.error === "e2e bypass" ? null : state.error);
  const samples = starters?.samples ?? [];
  const sample = samples.find((x) => x.id === sampleId) ?? samples[0] ?? null;
  /** 既定のフォルダに作れない理由 (null なら作れる) */
  const createUnavailable = starters?.createUnavailable ?? null;

  const handleOpenById = async (id: string) => {
    setActionError(null);
    try {
      await openWorkspace(id, true);
      navigate("/", { replace: true });
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleSample = async (mode: "continue" | "new") => {
    if (!sample || busy) return;
    setActionError(null);
    setBusy(mode);
    try {
      await openSample(sample.id, mode);
      navigate("/", { replace: true });
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
      setBusy(null);
    }
  };

  const bigButton = (primary: boolean): CSSProperties => ({
    display: "flex",
    alignItems: "center",
    gap: "12px",
    width: "100%",
    padding: "12px 16px",
    background: primary ? "var(--hm-accent-solid)" : "transparent",
    border: primary ? "1px solid transparent" : "1px solid var(--hm-border)",
    borderRadius: "6px",
    color: primary ? "var(--hm-on-solid)" : "var(--hm-fg)",
    fontSize: "0.95rem",
    cursor: "pointer",
    textAlign: "left",
  });
  const subText = (primary: boolean): CSSProperties => ({
    display: "block",
    fontSize: "0.78rem",
    fontWeight: 400,
    marginTop: "2px",
    color: primary ? "var(--hm-on-solid)" : "var(--hm-fg-muted)",
    opacity: primary ? 0.85 : 1,
  });
  const smallButton: CSSProperties = {
    flex: 1,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: "8px",
    padding: "8px 12px",
    background: "transparent",
    border: "1px solid var(--hm-border)",
    borderRadius: "6px",
    color: "var(--hm-fg)",
    fontSize: "0.88rem",
    cursor: "pointer",
  };

  return (
    <div style={{
      minHeight: "100vh",
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      justifyContent: "center",
      background: "var(--hm-bg)",
      color: "var(--hm-fg)",
      padding: "24px",
    }}>
      <div style={{
        width: "100%",
        maxWidth: "560px",
        background: "var(--hm-surface)",
        borderRadius: "12px",
        padding: "32px 36px",
        border: "1px solid var(--hm-border)",
        boxShadow: "0 8px 32px rgba(0,0,0,0.4)",
      }}>
        <div style={{ textAlign: "center", marginBottom: "22px" }}>
          <i className="bi bi-folder2-open" style={{ fontSize: "2.4rem", color: "color-mix(in srgb, var(--hm-hue-blue) 70%, var(--hm-fg))", display: "block", marginBottom: "8px" }} />
          <h2 style={{ fontSize: "1.35rem", fontWeight: 700, color: "var(--hm-fg)", margin: 0 }}>
            ワークスペースを開く
          </h2>
          <p style={{ color: "var(--hm-fg-muted)", fontSize: "0.88rem", marginTop: "6px", marginBottom: 0 }}>
            {lockdown ? "このサーバは、決まったワークスペースだけを開きます" : "設計を入れておく場所です。サンプルを見るか、新しく作ってください"}
          </p>
        </div>

        {visibleError && (
          <div role="alert" style={{
            padding: "8px 12px",
            background: "color-mix(in srgb, var(--hm-hue-red) 15%, transparent)",
            border: "1px solid rgba(248,113,113,0.4)",
            borderRadius: "6px",
            color: "color-mix(in srgb, var(--hm-hue-red) 70%, var(--hm-fg))",
            fontSize: "0.85rem",
            marginBottom: "16px",
          }}>
            <i className="bi bi-exclamation-circle" /> {visibleError}
          </div>
        )}

        {/* サンプルを開いて見る (複製を開く。同梱の原本は変わらない) */}
        {!lockdown && (
          <section aria-labelledby="starter-sample-title" style={{ marginBottom: "14px" }} data-testid="starter-sample">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", marginBottom: "6px" }}>
              <span id="starter-sample-title" style={{ fontSize: "0.8rem", color: "var(--hm-fg-muted)" }}>サンプルを開いて見る</span>
              {samples.length > 1 && (
                <select
                  aria-label="サンプル"
                  value={sample?.id ?? ""}
                  onChange={(e) => setSampleId(e.target.value)}
                  disabled={!!busy}
                  data-testid="starter-sample-select"
                  style={{ maxWidth: "62%", fontSize: "0.82rem", padding: "2px 6px", background: "var(--hm-surface)", color: "var(--hm-fg)", border: "1px solid var(--hm-border)", borderRadius: "4px" }}
                >
                  {samples.map((x) => <option key={x.id} value={x.id}>{x.name}{x.recommended ? " (おすすめ)" : ""}</option>)}
                </select>
              )}
            </div>
            {starters === null ? (
              <button type="button" disabled style={{ ...bigButton(true), opacity: 0.6, cursor: "default" }}>
                <i className="bi bi-hourglass-split" /> サンプルを確かめています...
              </button>
            ) : !sample ? (
              <>
                <button type="button" disabled style={{ ...bigButton(true), opacity: 0.5, cursor: "not-allowed" }} data-testid="starter-sample-open" aria-describedby="starter-sample-unavailable">
                  <i className="bi bi-collection" style={{ fontSize: "1.2rem" }} />
                  <span style={{ fontWeight: 600 }}>サンプルを開いて見る</span>
                </button>
                <div id="starter-sample-unavailable" data-testid="starter-sample-unavailable" style={{ fontSize: "0.8rem", color: "var(--hm-fg-muted)", marginTop: "6px" }}>
                  <i className="bi bi-info-circle" /> {starters.samplesUnavailable ?? "サンプルがありません"}
                </div>
              </>
            ) : sample.previous ? (
              <div style={{ display: "flex", gap: "8px" }}>
                <button type="button" onClick={() => void handleSample("continue")} disabled={!!busy} style={{ ...bigButton(true), flex: 2 }} data-testid="starter-sample-continue">
                  <i className="bi bi-play-circle" style={{ fontSize: "1.2rem" }} />
                  <span>
                    <span style={{ fontWeight: 600 }}>{busy === "continue" ? "開いています..." : "前のサンプルを続きから開く"}</span>
                    <span style={subText(true)}>{sample.name} — 前の複製「{sample.previous.folder}」</span>
                  </span>
                </button>
                <button type="button" onClick={() => void handleSample("new")} disabled={!!busy || !!createUnavailable} style={{ ...bigButton(false), flex: 1, ...(createUnavailable ? { opacity: 0.5, cursor: "not-allowed" } : {}) }} data-testid="starter-sample-new" aria-describedby={createUnavailable ? "starter-create-unavailable" : undefined}>
                  <i className="bi bi-files" />
                  <span>
                    <span style={{ fontWeight: 500 }}>{busy === "new" ? "複製しています..." : "新しく複製する"}</span>
                    {/* 作る前に、どこに作られるかを出す */}
                    <span style={{ ...subText(false), wordBreak: "break-all" }}>複製先: {starters.location}</span>
                  </span>
                </button>
              </div>
            ) : (
              <button type="button" onClick={() => void handleSample("new")} disabled={!!busy || !!createUnavailable} style={{ ...bigButton(true), ...(createUnavailable ? { opacity: 0.5, cursor: "not-allowed" } : {}) }} data-testid="starter-sample-open" aria-describedby={createUnavailable ? "starter-create-unavailable" : undefined}>
                <i className="bi bi-collection" style={{ fontSize: "1.2rem" }} />
                <span>
                  <span style={{ fontWeight: 600 }}>{busy === "new" ? "複製しています..." : "サンプルを開いて見る"}</span>
                  {/* 作る前に、どこに作られるかを出す */}
                  <span style={{ ...subText(true), wordBreak: "break-all" }}>{sample.name} を {starters.location} に複製して開きます (同梱の原本は変わりません)</span>
                </span>
              </button>
            )}
          </section>
        )}

        {/* 名前を入れるだけで新しく作る (場所は既定のフォルダ) */}
        {!lockdown && (
          <button
            type="button"
            onClick={() => { setActionError(null); setShowCreate(true); }}
            disabled={!!busy || starters === null || !!createUnavailable}
            style={{ ...bigButton(false), marginBottom: createUnavailable ? "6px" : "14px", ...(createUnavailable ? { opacity: 0.5, cursor: "not-allowed" } : {}) }}
            data-testid="starter-create"
            aria-describedby={createUnavailable ? "starter-create-unavailable" : undefined}
          >
            <i className="bi bi-plus-square" style={{ fontSize: "1.2rem", color: "color-mix(in srgb, var(--hm-hue-blue) 70%, var(--hm-fg))" }} />
            <span>
              <span style={{ fontWeight: 600 }}>新しいワークスペースを作る</span>
              <span style={{ ...subText(false), wordBreak: "break-all" }}>名前を入れるだけ。場所: {starters?.location ?? "…"}</span>
            </span>
          </button>
        )}
        {/* 既定のフォルダに作れない (ワークスペースか git のリポジトリの根) ときの理由。「続きから開く」「場所を選んで開く」は使える */}
        {!lockdown && createUnavailable && (
          <div id="starter-create-unavailable" data-testid="starter-create-unavailable" style={{ fontSize: "0.8rem", color: "var(--hm-fg-muted)", marginBottom: "14px" }}>
            <i className="bi bi-info-circle" /> {createUnavailable}
          </div>
        )}

        {/* 場所を選んで開く (フォルダの道を選ぶ) / ワークスペースの一覧 */}
        {!lockdown && (
          <div style={{ display: "flex", gap: "8px", marginBottom: "16px" }}>
            <button type="button" onClick={() => setShowAdd(true)} data-testid="workspace-open-or-create" style={smallButton} disabled={!!busy}>
              <i className="bi bi-folder2-open" style={{ color: "color-mix(in srgb, var(--hm-hue-blue) 70%, var(--hm-fg))" }} />
              場所を選んで開く
            </button>
            <button type="button" onClick={() => navigate("/workspace/list")} style={smallButton} disabled={!!busy}>
              <i className="bi bi-list-ul" style={{ color: "color-mix(in srgb, var(--hm-hue-blue) 70%, var(--hm-fg))" }} />
              ワークスペースの一覧
            </button>
          </div>
        )}

        {/* 最近使ったワークスペース */}
        {recentWorkspaces.length > 0 && !lockdown && (
          <div>
            <div style={{
              fontSize: "0.78rem",
              color: "var(--hm-fg-muted)",
              textTransform: "uppercase",
              letterSpacing: "0.05em",
              marginBottom: "8px",
            }}>
              最近使ったワークスペース
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
              {recentWorkspaces.map((w) => (
                <button
                  key={w.id}
                  onClick={() => handleOpenById(w.id)}
                  title={w.path}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "10px",
                    width: "100%",
                    padding: "9px 12px",
                    background: "transparent",
                    border: "1px solid var(--hm-border)",
                    borderRadius: "5px",
                    color: "var(--hm-fg)",
                    fontSize: "0.88rem",
                    cursor: "pointer",
                    textAlign: "left",
                  }}
                >
                  <i className="bi bi-folder2" style={{ color: "color-mix(in srgb, var(--hm-hue-blue) 70%, var(--hm-fg))", flexShrink: 0 }} />
                  <div style={{ overflow: "hidden", flex: 1 }}>
                    <div style={{ fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {w.name}
                    </div>
                    <div style={{
                      fontSize: "0.76rem",
                      color: "var(--hm-fg-muted)",
                      fontFamily: "monospace",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}>
                      {w.path}
                    </div>
                  </div>
                </button>
              ))}
            </div>
            {/* D: 5 件超のヒントリンク */}
            {hiddenCount > 0 && (
              <button
                onClick={() => navigate("/workspace/list")}
                style={{
                  marginTop: "8px",
                  background: "none",
                  border: "none",
                  color: "color-mix(in srgb, var(--hm-hue-blue) 70%, var(--hm-fg))",
                  fontSize: "0.82rem",
                  cursor: "pointer",
                  padding: "2px 0",
                  textAlign: "left",
                  textDecoration: "underline",
                }}
              >
                他 {hiddenCount} 件はワークスペース一覧へ
              </button>
            )}
          </div>
        )}

        {lockdown && (
          <div style={{
            padding: "10px 14px",
            background: "color-mix(in srgb, var(--hm-hue-amber) 12%, transparent)",
            border: "1px solid rgba(251,191,36,0.4)",
            borderRadius: "6px",
            color: "color-mix(in srgb, var(--hm-hue-amber) 70%, var(--hm-fg))",
            fontSize: "0.85rem",
            display: "flex",
            alignItems: "center",
            gap: "8px",
          }}>
            <i className="bi bi-lock-fill" />
            環境変数 DESIGNER_DATA_DIR で固定中のため、ワークスペース切替はできません
          </div>
        )}
      </div>

      {showAdd && (
        <AddWorkspaceDialog
          onClose={() => setShowAdd(false)}
          onAdded={() => navigate("/", { replace: true })}
        />
      )}

      {showCreate && (
        <CreateWorkspaceDialog
          location={starters?.location ?? ""}
          onClose={() => setShowCreate(false)}
          onCreated={() => navigate("/", { replace: true })}
          onPickLocation={() => { setShowCreate(false); setShowAdd(true); }}
        />
      )}
    </div>
  );
}
