/**
 * 開いたページの「前回の編集の続き」を、中身で判断する (#1764)。
 *
 * - 自分の (見ているだけでない) Active なセッションの中身と、このブラウザの下書きを、読み込んだ原本と比べる (utils/editSessionHints.ts の judgeLeftover)
 * - すべて原本と同じ (保存して、編集を終えずに閉じた など) なら、何も出さず、そのセッションを閉じ、同じ下書きを捨てる
 *   (閉じないと、次の回の保存で「上書き確認」(相手は自分) が出ていた)
 * - 違う (比べられないときも違うとみなす) なら、窓でなく帯で、変更の件数と [続ける] [捨てる] を出す (ResumeDraftBanner)
 * - 見ているだけ (View) で入っているセッションは、ほかの人の編集なので、見ない・閉じない
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { mcpBridge } from "../mcp/mcpBridge";
import { clearDraft } from "../utils/draftStorage";
import { judgeLeftover, liveEditingSessionIds, type LeftoverJudgement, type LeftoverSession } from "../utils/editSessionHints";
import { showToast } from "../utils/toast";
import { reportFailure } from "../utils/failureToast";
import { discardOne } from "./useEditSession";
import type { DraftResourceType } from "../types/draft";

export type LeftoverDifferent = Extract<LeftoverJudgement, { kind: "different" }>;

export interface UseLeftoverDraftOptions {
  resourceType: DraftResourceType;
  resourceId: string | undefined;
  /** 同じ資源を 2 つのページで別々に編集するときの、このページの名前 (画面デザイン / 画面項目) */
  origin?: string;
  /** 閲覧中で、原本の読み込みが済んでいるとき true。false になると帯を消す */
  enabled: boolean;
  /** 判断の前に読み、true なら判断しない (作った直後に、自動で編集を始めたところ など) */
  skip?: () => boolean;
  /** ブラウザの下書きの種別 */
  draftKind: string;
  /** ブラウザの下書きの ID (省略時は resourceId。規約は編集セッションの ID と違う) */
  draftId?: string;
  /** 読み込んだ原本 (読めていなければ null)。判断のときに読む */
  getOriginal: () => unknown | null;
  /** このブラウザの下書き (無ければ null)。判断のときに読む */
  getLocalDraft: () => unknown | null;
  /** 編集を始める (新しいセッション) */
  startEditing: () => Promise<void>;
  /** 既存のセッションに入り直す (サーバの下書きの中身を読む) */
  attach: (editSessionId: string) => Promise<void>;
  /** 下書きを捨てて、原本を読み直す */
  reset: () => Promise<void>;
}

export interface UseLeftoverDraftResult {
  /** 帯に出す続き (無ければ null) */
  leftover: LeftoverDifferent | null;
  /** 続ける: このブラウザの下書きがあればそれで、無ければサーバの下書きのセッションに入り直して、編集を始める */
  onContinue: () => Promise<void>;
  /** 捨てる (確認のあと): 自分のセッションを閉じ、このブラウザの下書きを捨てて、原本を読み直す */
  onDiscard: () => Promise<void>;
  /** あとで決める (帯・窓を閉じるだけ。下書きは残す) */
  dismiss: () => void;
}

export function useLeftoverDraft(opts: UseLeftoverDraftOptions): UseLeftoverDraftResult {
  const { resourceType, resourceId, origin, enabled, draftKind } = opts;
  const draftId = opts.draftId ?? resourceId;
  const [leftover, setLeftover] = useState<LeftoverDifferent | null>(null);
  const optsRef = useRef(opts);
  useEffect(() => { optsRef.current = opts; });

  useEffect(() => {
    if (!resourceId || !enabled) return;
    if (optsRef.current.skip?.() === true) return;
    let cancelled = false;
    (async () => {
      // 前の判断の帯は、判断し直すまで出さない (編集を終えて閲覧に戻ったときなど)
      setLeftover(null);
      // ワークスペースの準備前は失敗することがあるため、少し待って数回試す (200ms × 25 = 5 秒)
      for (let attempt = 0; attempt < 25 && !cancelled; attempt++) {
        try {
          const res = await mcpBridge.request("editSession.list", { resourceType, resourceId }) as { sessions?: LeftoverSession[] } | null;
          if (cancelled) return;
          const o = optsRef.current;
          const judgement = judgeLeftover({
            sessions: res?.sessions ?? [],
            mySessionId: mcpBridge.getSessionId(),
            origin,
            original: o.getOriginal(),
            localDraft: o.getLocalDraft(),
            liveSessionIds: liveEditingSessionIds(),
          });
          if (judgement.kind === "different") { setLeftover(judgement); return; }
          setLeftover(null);
          if (judgement.kind === "same") {
            // 中身が原本と同じ続き: 何も出さずに片づける (失敗しても、続きの判断は変わらない)
            for (const id of judgement.discardIds) {
              if (cancelled) return;
              await discardOne(id).catch((e) => console.warn("[useLeftoverDraft] 中身が同じセッションを閉じられませんでした", e));
            }
            if (judgement.localDraftSame && !cancelled) {
              if (draftId) clearDraft(draftKind, draftId);
              await o.reset();
            }
          }
          return;
        } catch (err) {
          if (cancelled) return;
          const msg = String((err as Error)?.message ?? err);
          if (!msg.includes("WorkspaceUnset") && !msg.includes("workspace not")) {
            reportFailure(err, "編集中の続きの確認");
            return;
          }
          await new Promise((r) => setTimeout(r, 200));
        }
      }
    })();
    return () => { cancelled = true; };
  }, [resourceType, resourceId, origin, enabled, draftKind, draftId]);

  const onContinue = useCallback(async () => {
    const cur = leftover;
    setLeftover(null);
    const o = optsRef.current;
    if (cur?.resumeSessionId && o.getLocalDraft() == null) { await o.attach(cur.resumeSessionId); return; }
    await o.startEditing();
    // このブラウザの下書きとサーバの下書きが両方あり、中身が違う: 黙って片方を選ばない。使った方と、残した方を知らせる
    // (サーバの下書きのセッションは閉じない。#1764 の条件)
    if (cur?.otherDraftSessionId) {
      showToast("このブラウザの下書きで続けます。中身の違うサーバの下書き (前の編集) は、消さずに残しています (編集セッションの一覧にあります)", "info");
    }
  }, [leftover]);

  const onDiscard = useCallback(async () => {
    const cur = leftover;
    setLeftover(null);
    const o = optsRef.current;
    try {
      for (const id of cur?.sessionIds ?? []) await discardOne(id);
    } catch (e) {
      reportFailure(e, "編集の破棄");
      return;
    }
    if (draftId) clearDraft(draftKind, draftId);
    await o.reset();
  }, [leftover, draftKind, draftId]);

  const dismiss = useCallback(() => setLeftover(null), []);

  // 閲覧中でないとき (編集を始めた など) は帯を出さない
  return { leftover: enabled ? leftover : null, onContinue, onDiscard, dismiss };
}
