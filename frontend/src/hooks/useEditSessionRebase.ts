/**
 * 編集中に原本を読み直すときの、編集セッションの「元の版」の覚え直し (#1775)。
 * 仕様: docs/spec/edit-session-protocol.md 9.3.1
 *
 * - `rebaseBeforeRead()`: 原本を読む**前**に呼び、応答を待ってから読む。サーバは今の版を元として覚えるので、
 *   知らせてから読むまでの間に書かれた変更 (AI など) は、読んだことにならず、保存の前の上書き確認になる。
 *   編集中でなければ何もしない。失敗しても投げない (元が古いままなので、確認が 1 回多く出うるだけ)
 * 編集を始めたときは、セッションを作ったあとに読み直せば、元 (作ったときの版) が読んだ中身より前になる
 * - `readRebased(load, dirtyRef)`: 知らせてから読む。読んでいる間に打った (読み始めは変更なし・読み終わりは変更あり) ときは、
 *   打った中身を残すため null を返す。そのとき、読んだ中身が前に読んだものと違えば、打った中身は前の版から作ったものなので、
 *   元を忘れてもらう (`forget`。次の保存を上書き確認にする)。同じなら何もしない (余計な確認を出さない)
 */
import { useCallback, useEffect, useRef } from "react";
import { mcpBridge } from "../mcp/mcpBridge";

export function useEditSessionRebase(sessionId: string | null | undefined, editing: boolean) {
  const targetRef = useRef<string | null>(null);
  useEffect(() => { targetRef.current = editing && sessionId ? sessionId : null; }, [editing, sessionId]);
  const rebaseBeforeRead = useCallback(async (opts?: { forget?: boolean }): Promise<boolean> => {
    const editSessionId = targetRef.current;
    if (!editSessionId) return false;
    try {
      await mcpBridge.request("editSession.rebase", { editSessionId, ...(opts?.forget ? { forget: true } : {}) });
      return true;
    } catch (e) {
      console.warn("[useEditSessionRebase] 読み直しの知らせに失敗", e);
      return false;
    }
  }, []);
  const lastReadRef = useRef<string | null>(null);
  const readRebased = useCallback(async <T,>(load: () => Promise<T>, dirtyRef: { current: boolean }): Promise<T | null> => {
    const wasDirty = dirtyRef.current;
    await rebaseBeforeRead();
    const loaded = await load();
    const json = JSON.stringify(loaded);
    if (!wasDirty && dirtyRef.current) {
      if (json !== lastReadRef.current) await rebaseBeforeRead({ forget: true });
      return null;
    }
    lastReadRef.current = json;
    return loaded;
  }, [rebaseBeforeRead]);
  return { rebaseBeforeRead, readRebased, targetRef };
}
