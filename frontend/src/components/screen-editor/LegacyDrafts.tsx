/**
 * 直す前の版の画面の編集の続き (#1768 仕様 4.4) の、帯・選ぶ窓・中身を見る窓。
 * 続きを黙って消さない: 捨てるのは、利用者が [捨てる] を押して確かめたときだけ。
 */
import { useState } from "react";
import { DiscardConfirmDialog, SimpleModal } from "../editing/ConfirmDialogs";
import {
  legacyChangeText, overlappingChanges, legacyPageName, type LegacyCandidate,
} from "../../utils/legacyScreenDrafts";
import type { UseLegacyScreenDraftsResult } from "./useLegacyScreenDrafts";
import "../../styles/editMode.css";

function fmt(iso: string | null): string {
  if (!iso) return "(分かりません)";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "(分かりません)";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** サーバの分の片づけられる時刻 (編集する人がいないときだけ) */
function expiresAt(c: LegacyCandidate): string | null {
  for (const s of c.sources) if (s.kind === "session" && s.expiresAt) return s.expiresAt;
  return null;
}

/** 帯に出す 1 行の名前 (例: 『項目定義』) */
function pageWord(c: LegacyCandidate): string {
  const pages = [...new Set(c.sources.map((s) => s.page))];
  if (pages.length > 1 && !pages.includes("unknown")) return "『デザイン』と『項目定義』";
  return pages[0] === "unknown" ? "どのページか分からない" : `『${legacyPageName(pages[0])}』`;
}

export interface LegacyDraftsBannerProps {
  legacy: UseLegacyScreenDraftsResult;
  /** 続けてよいか (閲覧中のときだけ)。続けられない理由 */
  continueDisabledReason: string | null;
}

/** 続きの帯。1 件なら [中身を見る] [続ける] [捨てる]、2 件以上なら件数と [選ぶ] */
export function LegacyDraftsBanner({ legacy, continueDisabledReason }: LegacyDraftsBannerProps) {
  const [confirming, setConfirming] = useState<LegacyCandidate | null>(null);
  const cs = legacy.candidates;
  if (cs.length === 0) return null;
  if (cs.length >= 2) {
    return (
      <div className="edit-resume-banner" role="status" data-testid="legacy-banner">
        <i className="bi bi-clock-history" aria-hidden="true" />
        <span className="edit-resume-banner__text">
          <strong>前の版の編集の続き:</strong> <span data-testid="legacy-banner-count">前の版の編集の続きが {cs.length} 個残っています</span>
          <span className="edit-resume-banner__note">(デザインと項目定義が別の画面だったころの、保存していない変更です)</span>
        </span>
        <button type="button" className="edit-mode-btn edit-mode-btn-primary" onClick={legacy.openChooser} data-testid="legacy-choose">選ぶ</button>
      </div>
    );
  }
  const c = cs[0];
  const exp = expiresAt(c);
  return (
    <>
      <div className="edit-resume-banner" role="status" data-testid="legacy-banner">
        <i className="bi bi-clock-history" aria-hidden="true" />
        <span className="edit-resume-banner__text">
          <strong>前の版の編集の続き:</strong>{" "}
          <span data-testid="legacy-banner-text">前の版の{pageWord(c)}の編集の続きがあります (最後の操作 {fmt(c.lastActivityAt)}・{legacyChangeText(c.changes)})</span>
          {exp && (
            <span className="edit-resume-banner__note" data-testid="legacy-banner-expires">
              (サーバの分は、編集する人がいないので {fmt(exp)} ごろに片付けられます)
            </span>
          )}
        </span>
        <button type="button" className="edit-mode-btn edit-mode-btn-secondary" onClick={() => legacy.setViewing(c)} data-testid="legacy-view">中身を見る</button>
        <button type="button" className="edit-mode-btn edit-mode-btn-primary" disabled={!!continueDisabledReason} title={continueDisabledReason ?? undefined}
          onClick={() => legacy.requestContinue(c)} data-testid="legacy-continue">
          続ける
        </button>
        <button type="button" className="edit-mode-btn edit-mode-btn-secondary" onClick={() => setConfirming(c)} data-testid="legacy-discard">捨てる</button>
      </div>
      {confirming && (
        <DiscardConfirmDialog
          onConfirm={() => { const x = confirming; setConfirming(null); void legacy.discard(x); }}
          onCancel={() => setConfirming(null)}
        />
      )}
    </>
  );
}

export interface LegacyChooserDialogProps {
  legacy: UseLegacyScreenDraftsResult;
  continueDisabledReason: string | null;
  itemLabel?: (id: string) => string;
}

/** 2 件以上のときの選ぶ窓 (自動では合わせない。1 つだけ選ぶ。ほかは消さずに残す) */
export function LegacyChooserDialog({ legacy, continueDisabledReason, itemLabel }: LegacyChooserDialogProps) {
  const [picked, setPicked] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<LegacyCandidate | null>(null);
  const cs = legacy.candidates;
  const overlap = overlappingChanges(cs, itemLabel);
  const chosen = cs.find((c) => c.key === picked) ?? null;
  return (
    <SimpleModal title={`前の版で、この画面の編集の続きが ${cs.length} つ残っています`} onClose={legacy.closeChooser}>
      <div data-testid="legacy-chooser">
        <p>1 つを選んで続けられます。ほかは消さずに残します (選んだ続きを保存するまで、原本は変わりません)。</p>
        {overlap.length > 0 && (
          <p className="text-muted" data-testid="legacy-chooser-overlap">
            同じ所を 2 つの続きで変えています: {overlap.join("・")} (どれを選んでも、ほかの続きのその変更は入りません)
          </p>
        )}
        <ul className="list-unstyled" role="radiogroup" aria-label="続ける編集">
          {cs.map((c) => (
            <li key={c.key} className="d-flex align-items-center gap-2 mb-1" data-testid="legacy-chooser-row">
              <label className="d-flex align-items-center gap-2 flex-grow-1">
                <input type="radio" name="legacy-candidate" checked={picked === c.key} onChange={() => setPicked(c.key)} />
                <span className="fw-semibold">{c.label}</span>
                <span className="text-muted">最後の操作 {fmt(c.lastActivityAt)}</span>
                <span className="text-muted">{legacyChangeText(c.changes)}</span>
                {expiresAt(c) && <span className="text-muted">(サーバの分は {fmt(expiresAt(c))} ごろに片付けられます)</span>}
              </label>
              <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => legacy.setViewing(c)} data-testid="legacy-chooser-view">違いを見る</button>
              <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => setConfirming(c)} data-testid="legacy-chooser-discard">捨てる</button>
            </li>
          ))}
        </ul>
        <div className="edit-mode-modal-footer">
          <button type="button" className="btn btn-secondary btn-sm" onClick={legacy.closeChooser} data-testid="legacy-chooser-later">
            あとで決める (閲覧のまま開く)
          </button>
          <button type="button" className="btn btn-primary btn-sm" disabled={!chosen || !!continueDisabledReason}
            title={continueDisabledReason ?? (chosen ? undefined : "続ける編集を 1 つ選んでください")}
            onClick={() => { if (chosen) legacy.requestContinue(chosen); }} data-testid="legacy-chooser-continue">
            選んだ方を続ける
          </button>
        </div>
      </div>
      {confirming && (
        <DiscardConfirmDialog
          onConfirm={() => { const x = confirming; setConfirming(null); void legacy.discard(x); }}
          onCancel={() => setConfirming(null)}
        />
      )}
    </SimpleModal>
  );
}

/** 続きを作ったあとに、保存してある内容が変わっていたときの知らせ (続ける前に出す) */
export function LegacyBaseChangedDialog({ legacy }: { legacy: UseLegacyScreenDraftsResult }) {
  const w = legacy.baseWarning;
  if (!w) return null;
  return (
    <SimpleModal title="保存してある内容が、この続きを作ったあとに変わっています" onClose={legacy.cancelBaseWarning}>
      <div data-testid="legacy-base-changed">
        <p>
          この続き ({w.candidate.label}) は {fmt(w.draftBase)} の内容をもとに作られました。保存してある内容は、そのあと {fmt(w.current)} に変わっています
          (ほかの人の保存・AI の書き込みなど)。
        </p>
        <p>続けると、保存するときに上書きの確認が出ます (変わった所を、この続きの古い内容で戻さないため)。続けなくても、この続きは消さずに残します。</p>
        <div className="edit-mode-modal-footer">
          <button type="button" className="btn btn-secondary btn-sm" onClick={legacy.cancelBaseWarning} data-testid="legacy-base-changed-cancel">やめる</button>
          <button type="button" className="btn btn-primary btn-sm" onClick={legacy.confirmBaseWarning} data-testid="legacy-base-changed-continue">知ったうえで続ける</button>
        </div>
      </div>
    </SimpleModal>
  );
}

export interface LegacyContentDialogProps {
  candidate: LegacyCandidate;
  onClose: () => void;
  itemLabel?: (id: string) => string;
  /** いまの編集に、この続きの項目を 1 つ写す (編集中のときだけ渡す。写すのは押したときだけ) */
  onCopyItem?: (itemId: string) => void;
}

/** 中身を見る: 保存してある内容との違いを、項目・部品ごとに並べる */
export function LegacyContentDialog({ candidate, onClose, itemLabel = (id) => id, onCopyItem }: LegacyContentDialogProps) {
  const ch = candidate.changes;
  const [copied, setCopied] = useState<Set<string>>(new Set());
  return (
    <SimpleModal title={`${candidate.label} の中身`} onClose={onClose}>
      <div data-testid="legacy-content">
        <p>保存してある内容と比べて、変わった所: {legacyChangeText(ch)}</p>
        {!ch ? <p className="text-muted">中身を比べられません (中身が読めないか、保存してある内容を読めていません)。</p> : (
          <>
            {ch.items.length > 0 && (
              <>
                <h3 className="h6">項目</h3>
                <ul data-testid="legacy-content-items">
                  {ch.items.map((id) => (
                    <li key={id} className="d-flex align-items-center gap-2">
                      <span>{id.startsWith("(") ? id : `${itemLabel(id)} (${id})`}</span>
                      {onCopyItem && !id.startsWith("(") && (
                        <button type="button" className="btn btn-sm btn-outline-secondary" disabled={copied.has(id)}
                          onClick={() => { onCopyItem(id); setCopied((s) => new Set(s).add(id)); }} data-testid="legacy-content-copy">
                          {copied.has(id) ? "写しました" : "今の編集に写す"}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </>
            )}
            {ch.nodes.length > 0 && (
              <>
                <h3 className="h6">部品</h3>
                <ul data-testid="legacy-content-nodes">{ch.nodes.map((id) => <li key={id}>{id}</li>)}</ul>
              </>
            )}
            {ch.settings && <p>画面の設定 (読み直しの間隔・流し) も変わっています。</p>}
            {!onCopyItem && ch.items.length > 0 && <p className="text-muted">項目を 1 つずつ今の編集に写すには、編集を始めてから開いてください。</p>}
          </>
        )}
        <div className="edit-mode-modal-footer">
          <button type="button" className="btn btn-secondary btn-sm" onClick={onClose} data-testid="legacy-content-close">閉じる</button>
        </div>
      </div>
    </SimpleModal>
  );
}
