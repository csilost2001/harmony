/**
 * 「前回の編集の続き」の帯 (#1764)。中身が原本と違う続きがあるときだけ出す (同じなら出さない。useLeftoverDraft)。
 * 窓 (モーダル) にしない: 開いた画面を見ながら、続けるか捨てるかを決められる。
 * 「捨てる」は、保存していない変更を失うので、確認の窓を出す。
 */
import { useState } from "react";
import { DiscardConfirmDialog } from "./ConfirmDialogs";
import type { LeftoverDifferent } from "../../hooks/useLeftoverDraft";
import { resumeBannerText } from "../../utils/editSessionHints";
import "../../styles/editMode.css";

export interface ResumeDraftBannerProps {
  leftover: LeftoverDifferent;
  onContinue: () => void | Promise<void>;
  onDiscard: () => void | Promise<void>;
}

export function ResumeDraftBanner({ leftover, onContinue, onDiscard }: ResumeDraftBannerProps) {
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <div className="edit-resume-banner" role="status" data-testid="resume-banner">
        <i className="bi bi-clock-history" aria-hidden="true" />
        <span className="edit-resume-banner__text">
          <strong>前回の編集の続き:</strong> <span data-testid="resume-banner-count">{resumeBannerText(leftover.count)}</span>
          {!leftover.canDiscard && (
            <span className="edit-resume-banner__note" data-testid="resume-discard-unavailable">
              (どのページ (画面デザイン / 画面項目) で作ったか分からないため、ここでは捨てられません)
            </span>
          )}
        </span>
        <button type="button" className="edit-mode-btn edit-mode-btn-primary" onClick={() => { void onContinue(); }} data-testid="resume-continue">
          続ける
        </button>
        {leftover.canDiscard && (
          <button type="button" className="edit-mode-btn edit-mode-btn-secondary" onClick={() => setConfirming(true)} data-testid="resume-discard">
            捨てる
          </button>
        )}
      </div>
      {confirming && (
        <DiscardConfirmDialog
          onConfirm={() => { setConfirming(false); void onDiscard(); }}
          onCancel={() => setConfirming(false)}
        />
      )}
    </>
  );
}
