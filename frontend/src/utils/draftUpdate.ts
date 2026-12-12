/**
 * 編集セッションの下書きの送信 (`editSession.update`) の共通の口 (#1701)。
 *
 * 各編集画面は、変更のたびに少し間をおいて (300ms ほど) 下書きを送る。その間に「編集を破棄」が
 * 押されると、破棄したあとに下書きの送信が走り、backend が「EditSession … は Active 状態では
 * ありません (current: Discarded)」で断って、失敗の通知が出ていた。
 *
 * 破棄を始めた (または破棄・期限切れの知らせを受けた) 編集セッションを、ここで「終わった」と覚え、
 * そのセッションへの下書きの送信は送らずに終える。終わった編集セッションの ID は二度と使われない
 * (再開は新しい ID になる) ため、覚えた ID を消す必要はない。
 */
import { mcpBridge } from "../mcp/mcpBridge";
import { uiDebug } from "./uiLog";

const ended = new Set<string>();

/** 編集セッションが終わった (破棄・期限切れ) ことを覚える。以後、そのセッションへの下書きは送らない */
export function markEditSessionEnded(editSessionId: string | null | undefined): void {
  if (editSessionId) ended.add(editSessionId);
}

/** 破棄が失敗した (セッションは Active のまま) ときに、覚えたことを取り消す */
export function unmarkEditSessionEnded(editSessionId: string | null | undefined): void {
  if (editSessionId) ended.delete(editSessionId);
}

/** 終わった編集セッションかどうか */
export function isEditSessionEnded(editSessionId: string | null | undefined): boolean {
  return !!editSessionId && ended.has(editSessionId);
}

/**
 * 下書きを送る。終わった編集セッションへは送らない (送っても backend が断るだけで、利用者に失敗の通知が出る)。
 * @returns 送ったら true、終わったセッションなので送らなかったら false
 */
export async function sendDraftUpdate(editSessionId: string, payload: unknown): Promise<boolean> {
  if (ended.has(editSessionId)) {
    // 開発時のコンソールに残す (E2E が「止めた」ことを確かめる印にも使う)
    uiDebug("guard", "破棄済みの編集セッションへの下書きは送りません", { editSessionId });
    return false;
  }
  await mcpBridge.request("editSession.update", { editSessionId, payload });
  return true;
}

/** テスト用: 覚えた ID を消す */
export function __resetEndedEditSessionsForTest(): void {
  ended.clear();
}
