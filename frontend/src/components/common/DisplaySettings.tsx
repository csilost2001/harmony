/**
 * ヘッダーの「表示の設定」。文字サイズ・密度 (表の行の余白)・コントラストを選ぶ。このブラウザにだけ保存される。
 */
import { useEffect, useRef, useState } from "react";
import {
  CONTRAST_LABELS, DEFAULT_DISPLAY_PREFS, DENSITY_LABELS, FONT_SCALE_LABELS, setDisplayPrefs, useDisplayPrefs,
  type Contrast, type Density, type FontScale,
} from "../../theme/displayPrefs";
import { MOTION_LABELS, setMotionPref, useMotionPref, type MotionPref } from "../../theme/motionPrefs";
import { onHeaderPanelRequest } from "../../utils/headerPanels";
import { FEATURE_LEVEL_LABELS, setFeatureLevel, useFeatureLevel, type FeatureLevel } from "../../store/featureLevelStore";
import { SettingsBackupDialog } from "./SettingsBackupDialog";
import "../../styles/displaySettings.css";

function Choice<T extends string>({ name, label, value, labels, onChange }: { name: string; label: string; value: T; labels: Record<T, string>; onChange: (v: T) => void }) {
  return (
    <fieldset className="disp-field">
      <legend>{label}</legend>
      <div className="disp-choices">
        {(Object.keys(labels) as T[]).map((k) => (
          <label key={k} className={`disp-choice${value === k ? " is-on" : ""}`}>
            <input type="radio" name={name} value={k} checked={value === k} onChange={() => onChange(k)} data-testid={`disp-${name}-${k}`} />
            {labels[k]}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** showButton=false: 帯にボタンを出さない (帯の「その他」・コマンドパレットから開く #1763) */
export function DisplaySettings({ showButton = true }: { showButton?: boolean } = {}) {
  const prefs = useDisplayPrefs();
  const motion = useMotionPref();
  const featureLevel = useFeatureLevel();
  const [open, setOpen] = useState(false);
  const [backup, setBackup] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);

  useEffect(() => onHeaderPanelRequest("display", () => setOpen(true)), []);
  useEffect(() => onHeaderPanelRequest("settings-backup", () => setBackup(true)), []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!rootRef.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const changed = prefs.fontScale !== "standard" || prefs.density !== "standard" || prefs.contrast !== "standard" || motion !== "auto";

  return (
    <span className="disp-wrap" ref={rootRef} onKeyDown={(e) => { if (open && e.key === "Escape") { e.stopPropagation(); setOpen(false); } }}>
      {showButton && (
        <button type="button" className="common-header-icon-btn" data-testid="display-settings-open"
          title="表示の設定 (見せる機能・文字サイズ・密度・コントラスト)" aria-label="表示の設定" aria-haspopup="dialog" aria-expanded={open}
          onClick={() => setOpen((v) => !v)}>
          <i className="bi bi-type" />
          {changed && <span className="disp-dot" aria-hidden="true" />}
        </button>
      )}
      {open && (
        <div className="disp-pop" role="dialog" aria-label="表示の設定" data-testid="display-settings">
          <Choice<FeatureLevel> name="featureLevel" label="見せる機能" value={featureLevel} labels={FEATURE_LEVEL_LABELS} onChange={setFeatureLevel} />
          <small data-testid="disp-feature-level-note">
            {featureLevel === "basic"
              ? "基本だけ: メニューはよく使う 8 項目 (一番下の「すべて表示」で全部)、処理フローのブロックは 8 種 (「すべてのブロック」で全部)、画面デザイナのめったに使わない設定は「詳しい設定」に畳みます。設計で使っている種類と、値の入っている設定はいつも出します。Ctrl+K はいつも全部を探せます。"
              : "すべて: メニュー・ブロック・設定を全部出します。"}
          </small>
          <Choice<FontScale> name="fontScale" label="文字サイズ" value={prefs.fontScale} labels={FONT_SCALE_LABELS} onChange={(v) => setDisplayPrefs({ fontScale: v })} />
          <Choice<Density> name="density" label="密度 (表の行の余白)" value={prefs.density} labels={DENSITY_LABELS} onChange={(v) => setDisplayPrefs({ density: v })} />
          <Choice<Contrast> name="contrast" label="コントラスト (淡い文字と罫線)" value={prefs.contrast} labels={CONTRAST_LABELS} onChange={(v) => setDisplayPrefs({ contrast: v })} />
          <Choice<MotionPref> name="motion" label="動き (図のズーム・パネルの開閉・通知のアニメーション)" value={motion} labels={MOTION_LABELS} onChange={setMotionPref} />
          <small>このブラウザにだけ保存されます。配色 (ライト / ダーク) は、帯の「その他」の「配色」で切り替えます。設計の見本 (画面デザインの紙面・帳票) と印刷は、この設定を受けません。</small>
          <div className="disp-actions">
            <button type="button" className="btn btn-sm btn-secondary" onClick={() => { setOpen(false); setBackup(true); }} title="表示・通知・お気に入り・スニペット・一覧の設定を、ファイルで持ち出す・読み込む" data-testid="settings-backup-open">設定の書き出し・読み込み…</button>
            <button type="button" className="btn btn-sm btn-secondary" disabled={!changed} data-testid="display-settings-reset"
              onClick={() => { setDisplayPrefs(DEFAULT_DISPLAY_PREFS); setMotionPref("auto"); }}>標準に戻す</button>
          </div>
        </div>
      )}
      {backup && <SettingsBackupDialog onClose={() => setBackup(false)} />}
    </span>
  );
}
