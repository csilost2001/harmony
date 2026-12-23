/**
 * 帯の右の「その他」(#1763)。帯の右は「検索・お気に入り・通知・利用者・その他」の 5 つで、どの画面でも同じ並び。
 * 文字の無いアイコンだったもの (この設計のレビュー・あゆみ・ショートカット一覧・配色・表示の設定・AI の接続) を、文字つきでここにしまう。
 * 中身のパネルはこれまでの部品 (ReviewPanel・DesignHistoryPanel・ShortcutHelp・DisplaySettings) が持ち、ここは合図 (requestHeaderPanel) で開くだけ。
 * ショートカット (? ・Ctrl+K など) とコマンドパレットからの開き方は変えない。
 * AI の接続が切れているとき (CLI 未検出・サーバー未接続・エラー) は、開かなくても分かるよう、ボタンに印と名前を付ける。
 */
import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useCodexStatus } from "../../codex/useCodexStatus";
import { setAppThemePref, useAppTheme, type AppThemePref } from "../../theme/appTheme";
import { useActiveTab } from "../../hooks/useActiveTab";
import { designOfTab } from "../../utils/designHistory";
import { requestHeaderPanel } from "../../utils/headerPanels";
import { ListContextMenu, type ContextMenuItem } from "./ListContextMenu";

const THEME_NEXT: Record<AppThemePref, AppThemePref> = { system: "light", light: "dark", dark: "system" };
const THEME_LABEL: Record<AppThemePref, string> = { system: "OS の設定に合わせる", light: "ライト", dark: "ダーク" };
const THEME_ICON: Record<AppThemePref, string> = { system: "bi-circle-half", light: "bi-sun", dark: "bi-moon-stars" };

type CodexKind = ReturnType<typeof useCodexStatus>["status"]["kind"];
const AI_LABEL: Record<CodexKind, string> = {
  authenticated: "ログイン済", unauthenticated: "未ログイン", "no-cli": "CLI 未検出", "no-server": "サーバー未接続", error: "エラー", checking: "確認中",
};
/** AI の接続が切れている (使えない) 状態 */
function isAiDisconnected(kind: CodexKind): boolean {
  return kind === "no-cli" || kind === "no-server" || kind === "error";
}

export interface HeaderMoreMenuProps {
  /** いま開いている設計の、未解決のコメントの数 (ReviewPanel から) */
  reviewOpenCount?: number;
}

export function HeaderMoreMenu({ reviewOpenCount = 0 }: HeaderMoreMenuProps) {
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  // 開いているメニューを、このボタンの押下で閉じたとき (メニューの外の押下で閉じる) に、同じ押下の click で開き直さない
  const skipClickRef = useRef(false);
  const close = () => setMenuAt(null);
  const navigate = useNavigate();
  const { pref } = useAppTheme();
  const { status } = useCodexStatus();
  const tab = useActiveTab();
  const design = designOfTab(tab?.type, tab?.resourceId);
  const aiDown = isAiDisconnected(status.kind);

  const open = () => {
    const r = btnRef.current?.getBoundingClientRect();
    // メニューの右端をボタンの右端にそろえる (はみ出す分は ListContextMenu が反対側へ寄せる)
    setMenuAt(r ? { x: r.right - 260, y: r.bottom + 4 } : { x: 0, y: 0 });
  };

  const items: ContextMenuItem[] = [
    ...(design ? [
      { key: "review", label: `この設計のレビュー (承認・コメント)${reviewOpenCount > 0 ? ` — 未解決 ${reviewOpenCount} 件` : ""}`, icon: "bi-chat-square-text", onClick: () => requestHeaderPanel("review") },
      { key: "history", label: "この設計のあゆみ (変更の記録・版の比較)", icon: "bi-clock-history", onClick: () => requestHeaderPanel("history") },
      { key: "sep-design", separator: true },
    ] : []),
    { key: "shortcuts", label: "キーボードショートカット一覧", icon: "bi-keyboard", shortcut: "?", onClick: () => requestHeaderPanel("shortcuts") },
    { key: "theme", label: `配色: ${THEME_LABEL[pref]} (押すと「${THEME_LABEL[THEME_NEXT[pref]]}」)`, icon: THEME_ICON[pref], onClick: () => setAppThemePref(THEME_NEXT[pref]) },
    { key: "display", label: "表示の設定 (文字サイズ・密度・コントラスト)…", icon: "bi-type", onClick: () => requestHeaderPanel("display") },
    { key: "sep-ai", separator: true },
    { key: "ai", label: `AI の接続: ${AI_LABEL[status.kind]}${aiDown ? " (切れています)" : ""} — AI 設定を開く`, icon: "bi-robot", danger: aiDown, onClick: () => navigate("/ai-settings") },
  ];

  const name = `その他${aiDown ? " (AI の接続が切れています)" : ""}${reviewOpenCount > 0 ? ` (未解決のコメント ${reviewOpenCount} 件)` : ""}`;
  return (
    <>
      <button ref={btnRef} type="button" className={`common-header-more-btn${aiDown ? " is-alert" : ""}`} data-testid="header-more-open"
        title={`${name} — ショートカット一覧・配色・表示の設定・AI の接続${design ? "・この設計のレビューとあゆみ" : ""}`}
        aria-label={name} aria-haspopup="menu" aria-expanded={!!menuAt}
        onMouseDown={() => { skipClickRef.current = !!menuAt; }}
        onClick={() => { if (skipClickRef.current) { skipClickRef.current = false; return; } if (menuAt) close(); else open(); }}
        onKeyDown={(e) => { if (e.key === "ArrowDown" && !menuAt) { e.preventDefault(); open(); } }}>
        <i className="bi bi-three-dots" />
        <span className="common-header-more-label">その他</span>
        {aiDown && <span className="common-header-more-dot" aria-hidden="true" data-testid="header-more-ai-alert" />}
        {reviewOpenCount > 0 && <span className="common-header-more-count" aria-hidden="true" data-testid="review-badge">{reviewOpenCount}</span>}
      </button>
      {menuAt && <ListContextMenu items={items} x={menuAt.x} y={menuAt.y} onClose={close} />}
    </>
  );
}
