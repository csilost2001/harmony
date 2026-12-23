/**
 * 名前を入れるだけで、新しいワークスペースを作って開く窓 (#1782)。
 * 場所は、サーバの既定のフォルダの直下 (作る前に、どこに作られるかを出す)。場所を変えたい人は「場所を選んで開く」へ。
 * フォルダの道は、ここからは渡さない (サーバが名前からフォルダ名を決め、同じ名前があれば断る)。
 */
import { useEffect, useId, useRef, useState } from "react";
import { previewCreateWorkspace, createNamedWorkspace, type CreatePreview } from "../../store/workspaceStore";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { isPlainEnter } from "../../utils/imeKeys";

interface Props {
  onClose: () => void;
  /** 作って開いたあと (開いたワークスペースの ID) */
  onCreated: (wsId: string) => void;
  /** 「場所を選んで開く」へ切り替える */
  onPickLocation: () => void;
  /** 作られる既定のフォルダ (名前を入れる前に見せる) */
  location: string;
}

export function CreateWorkspaceDialog({ onClose, onCreated, onPickLocation, location }: Props) {
  const [name, setName] = useState("");
  const [preview, setPreview] = useState<{ name: string; result: CreatePreview } | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleId = useId();
  const hintId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const seqRef = useRef(0);
  useFocusTrap(dialogRef, true, creating ? undefined : onClose);

  const trimmed = name.trim();
  // 確かめた結果が、いまの名前のものか (打っている途中は、前の名前の結果を使わない)
  const current = preview && preview.name === trimmed ? preview.result : null;
  const canCreate = !!current && current.ok && !creating;

  useEffect(() => {
    const seq = ++seqRef.current;
    if (!trimmed) return;
    const t = window.setTimeout(() => {
      previewCreateWorkspace(trimmed)
        .then((result) => { if (seq === seqRef.current) setPreview({ name: trimmed, result }); })
        .catch((e) => { if (seq === seqRef.current) setPreview({ name: trimmed, result: { ok: false, reason: e instanceof Error ? e.message : String(e), location } }); });
    }, 250);
    return () => window.clearTimeout(t);
  }, [trimmed, location]);

  const handleCreate = async () => {
    if (!canCreate) return;
    setCreating(true);
    setError(null);
    try {
      const wsId = await createNamedWorkspace(trimmed);
      onCreated(wsId);
    } catch (e) {
      // 入れた名前は残し、その場で理由を出す (同じ名前・書けないフォルダなど)
      setError(e instanceof Error ? e.message : String(e));
      setCreating(false);
    }
  };

  const where = current?.location ?? location;

  return (
    <div className="tbl-modal-overlay" onClick={creating ? undefined : onClose}>
      <div ref={dialogRef} className="tbl-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={(e) => e.stopPropagation()} style={{ maxWidth: "520px" }} data-testid="create-workspace-dialog">
        <div className="tbl-modal-title" id={titleId}>新しいワークスペースを作る</div>

        <label className="tbl-field">
          <span>名前</span>
          <input
            type="text"
            value={name}
            onChange={(e) => { setName(e.target.value); setError(null); }}
            onKeyDown={(e) => {
              if (isPlainEnter(e.nativeEvent)) { e.preventDefault(); void handleCreate(); }
            }}
            placeholder="例: 受注管理"
            autoFocus
            maxLength={80}
            aria-describedby={hintId}
            data-testid="create-workspace-name"
          />
        </label>

        <div id={hintId} style={{ fontSize: "0.82rem", color: "var(--hm-fg-muted)", margin: "0 0 10px" }} data-testid="create-workspace-location">
          作る場所: <code style={{ fontFamily: "monospace", wordBreak: "break-all", color: "var(--hm-fg)" }}>{where}</code>
          <div style={{ marginTop: "4px" }}>
            名前のフォルダを、ここに新しく作ります (すでにあるフォルダは上書きしません)。
          </div>
        </div>

        {trimmed && current && !current.ok && (
          <div role="alert" data-testid="create-workspace-problem" style={{
            padding: "8px 12px",
            background: "color-mix(in srgb, var(--hm-hue-red) 12%, transparent)",
            border: "1px solid color-mix(in srgb, var(--hm-hue-red) 40%, transparent)",
            borderRadius: "4px",
            marginBottom: "10px",
            color: "color-mix(in srgb, var(--hm-hue-red) 70%, var(--hm-fg))",
            fontSize: "0.85rem",
          }}>
            <i className="bi bi-exclamation-circle" /> {current.reason}
          </div>
        )}

        {error && (
          <div role="alert" data-testid="create-workspace-error" style={{
            padding: "8px 12px",
            background: "color-mix(in srgb, var(--hm-hue-red) 12%, transparent)",
            border: "1px solid color-mix(in srgb, var(--hm-hue-red) 40%, transparent)",
            borderRadius: "4px",
            marginBottom: "10px",
            color: "color-mix(in srgb, var(--hm-hue-red) 70%, var(--hm-fg))",
            fontSize: "0.85rem",
          }}>
            <i className="bi bi-x-circle" /> {error}
          </div>
        )}

        <p style={{ fontSize: "0.8rem", color: "var(--hm-fg-muted)", margin: "0 0 4px" }}>
          別の場所に作る・すでにあるフォルダを開くなら{" "}
          <button type="button" className="tbl-btn tbl-btn-ghost" style={{ padding: "1px 8px", fontSize: "0.8rem" }} onClick={onPickLocation} disabled={creating}>
            <i className="bi bi-folder2-open" /> 場所を選んで開く
          </button>
        </p>

        <div className="tbl-modal-btns">
          <button className="tbl-btn tbl-btn-ghost" onClick={onClose} disabled={creating}>キャンセル</button>
          <button className="tbl-btn tbl-btn-primary" onClick={() => void handleCreate()} disabled={!canCreate} data-testid="create-workspace-submit">
            {creating ? "作成中..." : "作成して開く"}
          </button>
        </div>
      </div>
    </div>
  );
}
