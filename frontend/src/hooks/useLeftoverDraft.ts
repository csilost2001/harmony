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
import { adoptOtherTabDraft, clearOtherTabDraft, clearTabDraft, listOtherTabDrafts, loadTabDraft, type OtherTabDraftSource } from "../utils/draftStorage";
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
  /**
   * 下書き (サーバ・このブラウザ) を、原本と同じ形にそろえてから比べる (読み込みのときに足す既定値など)。
   * 渡さなければ、そのまま比べる。処理フローは、読み込みのときの移行 (`migrateProcessFlow`) を渡す
   */
  normalize?: (draft: unknown) => unknown;
  /**
   * 続きの判断から外すセッション (true を返したものだけを見る)。画面の設計は、直す前の版のセッション (別のページの印) を
   * ここでは見ず、前の版の続きの引き継ぎ (useLegacyScreenDrafts) に任せる (#1768 仕様 4.4)
   */
  filterSessions?: (s: LeftoverSession) => boolean;
  /** 読み込んだ原本 (読めていなければ null)。判断のときに読む */
  getOriginal: () => unknown | null;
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
  /** 最後の判断で見た、別のタブの下書きの場所 (judgement.adoptIndex で引く) */
  const othersRef = useRef<OtherTabDraftSource[]>([]);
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
          const me = mcpBridge.getSessionId();
          const sessions = (res?.sessions ?? []).filter((x) => !o.filterSessions || o.filterSessions(x));
          // 原本と同じ形にそろえる (そろえられなければ、そのまま比べる: 違うとみなされる側)
          const norm = (d: unknown): unknown => {
            if (d == null || !o.normalize) return d;
            try { return o.normalize(structuredClone(d)); } catch { return d; }
          };
          const others = draftId ? otherTabDraftsWithState(draftKind, draftId, me, sessions) : [];
          othersRef.current = others.map((x) => x.source);
          const judgement = judgeLeftover({
            sessions: sessions.map((x) => (x.payload == null ? x : { ...x, payload: norm(x.payload) })),
            mySessionId: me,
            origin,
            original: o.getOriginal(),
            localDraft: draftId ? norm(loadTabDraft(draftKind, draftId, me)) : null,
            otherDrafts: others.map((x) => ({ content: norm(x.content), owner: x.owner })),
            liveSessionIds: liveEditingSessionIds(),
          });
          // 閉じたタブの下書きのうち、中身が原本と同じものは片づける (中身が無いので、知らせない)
          if (draftId && judgement.kind !== "none") {
            for (const i of judgement.sameOtherIndexes ?? []) {
              const src = othersRef.current[i];
              if (src) clearOtherTabDraft(draftKind, draftId, src);
            }
          }
          if (judgement.kind === "different") { setLeftover(judgement); return; }
          setLeftover(null);
          if (judgement.kind === "same") {
            // 中身が原本と同じ続き: 何も出さずに片づける (失敗しても、続きの判断は変わらない)
            for (const id of judgement.discardIds) {
              if (cancelled) return;
              await discardOne(id).catch((e) => console.warn("[useLeftoverDraft] 中身が同じセッションを閉じられませんでした", e));
            }
            if (judgement.localDraftSame && !cancelled && draftId) {
              // 中身が原本と同じ下書きを捨てる (閉じた別のタブが書いた共有の欄なら、その欄。ほかはこのタブの下書きだけ)
              const src = judgement.adoptShared && judgement.adoptIndex !== undefined ? othersRef.current[judgement.adoptIndex] : undefined;
              if (src) clearOtherTabDraft(draftKind, draftId, src);
              else clearTabDraft(draftKind, draftId, me);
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
    if (cur?.continueWith === "server" && cur.resumeSessionId) {
      // サーバの下書きのセッションに入り直して、その中身で続ける
      await o.attach(cur.resumeSessionId);
      // このブラウザの下書き (原本と同じ中身) もあった: 黙って片方を選ばず、知らせる (#1764 の条件)
      if (cur.otherDraft === "local") {
        showToast("サーバの下書き (前の編集) で続けます。このブラウザの下書きは原本と同じ中身でした (原本はそのまま残っています)", "info");
      }
      return;
    }
    // 閉じた別のタブが書いた共有の下書きで続ける: その欄を、このタブが引き継ぐ (編集を始めると読み込む)
    const src = cur?.adoptShared && cur.adoptIndex !== undefined ? othersRef.current[cur.adoptIndex] : undefined;
    if (src && draftId) adoptOtherTabDraft(draftKind, draftId, mcpBridge.getSessionId(), src);
    await o.startEditing();
    // このブラウザの下書きとサーバの下書きの中身が違う: 黙って片方を選ばない。使った方と、残した方を知らせる
    // (サーバの下書きのセッションは閉じない。#1764 の条件)
    if (cur?.otherDraft === "server") {
      showToast("このブラウザの下書きで続けます。中身の違うサーバの下書き (前の編集) は、消さずに残しています (編集セッションの一覧にあります)", "info");
    }
  }, [leftover, draftKind, draftId]);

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
    // 別のタブで編集中の下書きかもしれないときは、このブラウザの下書きを消さない (自分のセッションだけを閉じる #1764 の指摘)
    if (cur?.keepLocalDraft || !draftId) return;
    const src = cur?.adoptShared && cur.adoptIndex !== undefined ? othersRef.current[cur.adoptIndex] : undefined;
    if (src) clearOtherTabDraft(draftKind, draftId, src); // 閉じた別のタブの続き (利用者が捨てると選んだ)
    else clearTabDraft(draftKind, draftId, mcpBridge.getSessionId()); // このタブの下書きだけ (別のタブの編集中の欄は消さない)
    await o.reset();
  }, [leftover, draftKind, draftId]);

  const dismiss = useCallback(() => setLeftover(null), []);

  // 閲覧中でないとき (編集を始めた など) は帯を出さない
  return { leftover: enabled ? leftover : null, onContinue, onDiscard, dismiss };
}

/**
 * 別のタブが書いた下書き (共有の欄・タブごとの欄) と、書いたタブが今どうしているか (#1764)。
 * 書いたタブ (参加者) が、この設計の Active なセッションに入っていて、つながっていれば editing (編集中かもしれない)。
 * つながっているかが一覧に無ければ unknown。入っていない・切れていれば closed (前回の続きとして扱ってよい)
 */
export function otherTabDraftsWithState(kind: string, id: string, me: string, sessions: ReadonlyArray<LeftoverSession>): Array<{ source: OtherTabDraftSource; content: unknown; owner: "editing" | "closed" | "unknown" }> {
  return listOtherTabDrafts(kind, id, me).map((d) => ({ ...d, owner: tabState(d.source.tab, sessions) }));
}

function tabState(tab: string, sessions: ReadonlyArray<LeftoverSession>): "editing" | "closed" | "unknown" {
  let state: "editing" | "closed" | "unknown" = "closed";
  for (const s of sessions) {
    if (s.state !== "Active") continue;
    const p = s.participants?.[tab] as { connected?: boolean } | undefined;
    if (!p) continue;
    if (p.connected === true) return "editing";
    if (p.connected === undefined) state = "unknown";
  }
  return state;
}
