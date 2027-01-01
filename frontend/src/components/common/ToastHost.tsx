/**
 * 通知 (utils/toast.ts) の表示。画面の下に数秒だけ出す。スクリーンリーダーには role=status で伝える。
 * body の直下に出す (portal)。置き場所のヘッダーは重なりの順 (z-index) を持つので、その中に置くと、
 * 本文の欄 (画面の設計のマーカーの欄など) の下に隠れて読めなくなる (#1862)。
 */
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { decideToast, getNotifyPrefs } from "../../utils/notifyPrefs";
import { runToastRetry, subscribeToasts, type ToastMessage } from "../../utils/toast";
import "../../styles/toast.css";

const SHOWN_MS = 2600;
/** やり直せる失敗は、押す時間のために長めに出す */
const SHOWN_WITH_RETRY_MS = 9000;
/** 「まとめて出す」の通知を、最初のものから、この時間だけ貯めて、1 つにして出す */
const BATCH_MS = 4000;
let batchSeq = 0;

/** 文が入りきらず、知らせの中でスクロールが要るか。要るものだけ押せる (スマホの幅。下の本文をふさがない #1862) */
function markScrollable(el: HTMLDivElement | null) {
  if (el) el.classList.toggle("toast--scrollable", el.scrollHeight > el.clientHeight + 1);
}

/**
 * @param inHeader ヘッダーから出す知らせ。入力専用モード (集中モード) ではヘッダーと一緒に隠す
 *   (body の直下に出す前は、ヘッダーの中にあったので隠れていた。その見た目を変えない)
 */
export function ToastHost({ inHeader = false }: { inHeader?: boolean } = {}) {
  const [items, setItems] = useState<ToastMessage[]>([]);
  useEffect(() => {
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const present = (t: ToastMessage) => {
      setItems((cur) => [...cur.slice(-2), t]);
      const timer = setTimeout(() => { timers.delete(timer); setItems((cur) => cur.filter((x) => x.id !== t.id)); }, t.retry || t.undo ? SHOWN_WITH_RETRY_MS : SHOWN_MS);
      timers.add(timer);
    };
    let batched = 0;
    let batchTimer: ReturnType<typeof setTimeout> | undefined;
    const off = subscribeToasts((t) => {
      // 通知の受け取り方 (ヘッダーの通知の履歴で選ぶ)。出さない・まとめる通知も、履歴には残っている
      const how = decideToast(getNotifyPrefs(), t.kind, new Date());
      if (how === "hide") return;
      if (how === "batch") {
        batched++;
        batchTimer ??= setTimeout(() => {
          const n = batched; batched = 0; batchTimer = undefined;
          present({ id: -(++batchSeq), text: `${n} 件の通知をまとめました (ヘッダーの「通知の履歴」で見られます)`, kind: "info", at: Date.now() });
        }, BATCH_MS);
        return;
      }
      present(t);
    });
    return () => { off(); timers.forEach(clearTimeout); clearTimeout(batchTimer); };
  }, []);
  const host = typeof document !== "undefined" ? document.body : null;
  const hostClass = inHeader ? "toast-host toast-host--header" : "toast-host";
  if (items.length === 0) {
    const empty = <div className={hostClass} role="status" aria-live="polite" />;
    return host ? createPortal(empty, host) : empty;
  }
  const shown = (
    <div className={hostClass} role="status" aria-live="polite" data-testid="toast-host">
      {items.map((t) => (
        <div key={t.id} ref={markScrollable} className={`toast toast--${t.kind}`} data-testid="toast">
          <i className={`bi ${t.kind === "success" ? "bi-check-circle-fill" : t.kind === "error" ? "bi-exclamation-octagon-fill" : "bi-info-circle-fill"}`} /> {t.text}
          {t.undo && (
            <button type="button" className="toast-retry" data-testid="toast-undo"
              onClick={() => { const run = t.undo; setItems((cur) => cur.filter((x) => x.id !== t.id)); run?.(); }}>元に戻す</button>
          )}
          {t.retry && (
            <button type="button" className="toast-retry" data-testid="toast-retry"
              onClick={() => { setItems((cur) => cur.filter((x) => x.id !== t.id)); runToastRetry(t.id); }}>再試行</button>
          )}
        </div>
      ))}
    </div>
  );
  return host ? createPortal(shown, host) : shown;
}
