/**
 * 工程・項目・カラム・部品・マーカーへ直接飛べる URL (UI 改善提案 第 5 弾 #95)。
 * - 開いた URL の `#step=s3` などの要素を、画面が読み込まれたら探して、スクロール・フォーカス・強調する (最大 8 秒、要素が出るのを待つ)
 * - 要確認の「直す」(#1767): 開いた編集画面に、その項目・列・工程を選んでもらい (`useJumpSelect`)、欄 (`#item=phone/maxLength` の `/` の後) に印を付ける。
 *   欄が出ていなければ要素を選ぶまでにして、「直す」から渡された理由を知らせる。選ぶだけで、編集は始めない
 * - Ctrl+Alt+L: フォーカス / 選択のある要素へのリンクをコピーする (レビューや AI への指示に貼れる)
 */
import { matchesBinding } from "../../utils/shortcutBindings";
import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { DEEP_LINK_LABELS, buildDeepLinkUrl, findDeepLinkElement, linkFromKey, parseDeepLink, type DeepLink } from "../../utils/deepLink";
import { focusIssue } from "../../utils/pageIssues";
import { showToast } from "../../utils/toast";
import { writeClipboardText } from "../../utils/tableExport";
import { getActiveTabId, setActiveTab } from "../../store/tabStore";
import { nextEditSpot, recordEdit } from "../../store/lastEdit";
import { clearPendingJump, getPendingJump, locateJumpField, markJumpField, revealJumpField, runJumpSelectors, setPendingJump } from "../../utils/issueJump";

/** 起動時の URL の末尾 (画面の切り替えで URL が書き換わっても残す) */
const initial: DeepLink | null = typeof window !== "undefined" ? parseDeepLink(window.location.hash) : null;
if (initial) setPendingJump(initial);

/** 欄が出るのを待つ回数 (要素が出たあと。続きの行を開く・右の詳細が出るのを待つ) */
const FIELD_WAITS = 6;

/** コピーするリンクの元になる要素: フォーカスのある要素 → 選択中の要素 */
function currentTarget(): HTMLElement | null {
  const active = document.activeElement as HTMLElement | null;
  const near = active?.closest<HTMLElement>("[data-deeplink]");
  if (near) return near;
  return document.querySelector<HTMLElement>("#app-main [data-deeplink].selected, #app-main [data-deeplink].is-selected, #app-main [data-deeplink][aria-selected='true'], #app-main .step-card.selected [data-deeplink]") ?? document.querySelector<HTMLElement>("#app-main .selected [data-deeplink]");
}

export function DeepLinkControl() {
  const location = useLocation();

  // 入力した場所を覚える (最後に編集した場所へ戻るため。続編 第 8 弾 #158)。Ctrl+Alt+Backspace で戻る
  useEffect(() => {
    const onEdit = (e: Event) => {
      const t = e.target as HTMLElement | null;
      if (!t?.closest || !t.closest("#app-main")) return;
      const key = t.closest<HTMLElement>("[data-deeplink]")?.getAttribute("data-deeplink");
      if (key && linkFromKey(key)) recordEdit(getActiveTabId(), key);
    };
    const onKey = (e: KeyboardEvent) => {
      if (!matchesBinding(e, "lastEdit")) return;
      e.preventDefault();
      const spot = nextEditSpot();
      const link = spot ? linkFromKey(spot.key) : null;
      if (!spot || !link) { showToast("まだ、編集した場所がありません (入力すると、その場所を覚えます)", "info"); return; }
      if (spot.tabId !== getActiveTabId()) {
        setPendingJump(link); // 切り替え後の画面で探す
        setActiveTab(spot.tabId);
        return;
      }
      const root = document.getElementById("app-main");
      const el = root ? findDeepLinkElement(root, link) : null;
      if (el) focusIssue(el);
      else showToast(`${DEEP_LINK_LABELS[link.kind]}「${link.id}」は、見つかりませんでした (削除された・畳まれている可能性があります)`, "info");
    };
    document.addEventListener("input", onEdit, true);
    document.addEventListener("change", onEdit, true);
    window.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("input", onEdit, true); document.removeEventListener("change", onEdit, true); window.removeEventListener("keydown", onKey); };
  }, []);

  // 開いたときと、画面の中でリンクの末尾が変わったとき (「直す」は、理由つきで先に置いてから URL を変える)
  useEffect(() => {
    const fromHash = parseDeepLink(location.hash);
    const cur = getPendingJump()?.link;
    if (fromHash && !(cur && cur.kind === fromHash.kind && cur.id === fromHash.id && cur.field === fromHash.field && cur.within === fromHash.within)) setPendingJump(fromHash);
  }, [location.hash]);

  useEffect(() => {
    if (!getPendingJump()) return;
    let tries = 0;
    const timer = setInterval(() => {
      tries++;
      const p = getPendingJump();
      if (!p) { clearInterval(timer); return; }
      const link = p.link;
      // 開いている編集画面に選んでもらう (表示の状態だけを変える)。選び終えるまで要素を探さない
      const selected = runJumpSelectors(p, window.location.pathname);
      const root = document.getElementById("app-main");
      const el = selected && root ? findDeepLinkElement(root, link) : null;
      if (el) {
        const fieldEl = link.field && root ? locateJumpField(root, el, link) : null;
        if (link.field && !fieldEl && p.fieldWaits < FIELD_WAITS) {
          // 閉じている工程のカードは、最初の 1 回だけ開く (表示だけ)。見出しを押すと選択が外れるので、次の回で選び直してもらう
          if (p.fieldWaits === 0 && revealJumpField(el, link)) p.done.clear();
          p.fieldWaits++;
          return;
        }
        clearPendingJump(); clearInterval(timer);
        if (fieldEl) { el.classList.add("page-issue-flash"); setTimeout(() => el.classList.remove("page-issue-flash"), 1200); markJumpField(fieldEl); }
        else focusIssue(el);
        if (p.note && !fieldEl) showToast(p.note, "info");
      } else if (tries >= 32) { // 8 秒待っても出なければ、あきらめる
        clearPendingJump(); clearInterval(timer);
        if (p.note) showToast(`${DEEP_LINK_LABELS[link.kind]}が見つかりませんでした (削除された・畳まれている・今の表示に出ていない可能性があります)`, "info");
      }
    }, 250);
    return () => clearInterval(timer);
  }, [location.pathname, location.hash]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!matchesBinding(e, "copyLink")) return;
      e.preventDefault();
      const el = currentTarget();
      const link = el ? linkFromKey(el.getAttribute("data-deeplink") ?? "") : null;
      if (!link) { showToast("リンクにしたい工程・項目・カラム・部品・マーカーを、先に選んでください (フォーカスを置く)", "info"); return; }
      const url = buildDeepLinkUrl({ origin: window.location.origin, pathname: window.location.pathname, search: window.location.search }, link);
      void writeClipboardText(url).then((ok) => showToast(ok ? `${DEEP_LINK_LABELS[link.kind]}「${link.id}」へのリンクをコピーしました` : "コピーできませんでした (ブラウザがクリップボードを許可していません)", ok ? "info" : "error"));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return null;
}
