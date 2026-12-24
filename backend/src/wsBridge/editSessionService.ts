/**
 * EditSession service (#906 / #1144 Phase-2)
 *
 * wsBridge.ts から EditSession の公開 API (#906: MCP tool + WS handler 共有契約) を分離。
 * spec docs/spec/edit-session-protocol.md §5 / §7 / §8 / §13 / §15.1 準拠。
 *
 * 本 service は以下を担当する:
 * - workspace 単位の EditSessionStore / DraftHistoryStore lazy 生成
 * - create / attachAsView / detach / setRole / transferEdit
 * - update / save / discard / list / fetchPayload
 * - listHistory / restoreFromHistory
 * - 各操作後の WS broadcast
 *
 * wsBridge / MCP handler は本 service の publicAPI 経由で呼び出す。
 * broadcast は wsBridge.broadcast への function reference として inject される。
 *
 * sessionId は workspace 解決 + actor (participant.sessionId) として使われる。
 * WS 経由は WebSocket clientId、MCP 経由は MCP sessionId をそのまま渡す
 * (workspaceContextManager は両 namespace を統一管理する、#700 R-2)。
 */
import { workspaceContextManager } from "../workspaceState.js";
import {
  EditSessionStore,
  EditSessionNotFoundError,
  EditSessionStateError,
  hasUnsavedChangesInSession,
  type DraftResourceType as EditSessionResourceType,
  type EditSession,
  type EditSessionMigrationResult,
  type ParticipantInfo as EditSessionParticipantInfo,
  type SaveEvent as EditSessionSaveEvent,
} from "../editSessionStore.js";
import { DraftHistoryStore } from "../draftHistoryStore.js";
import fs from "node:fs/promises";
import { locateEntityFile, syncRegistryEntry } from "../fileVersions.js";
import { logWarn } from "../serverLog.js";
import {
  writeTable,
  writeProcessFlow,
  writeView,
  writeViewDefinition,
  writePageLayout,
  writeScreenItems,
  writeSequence,
  writeBusinessFlow,
  writeReport,
  assertBusinessFlowShape,
  assertReportShape,
  writeGenericDefinition,
  resolveRoot,
} from "../projectStorage.js";
import { assertKind, assertSafeName } from "../security/idValidator.js";
import {
  flowProjectionVersion, isFrontendWrittenResourceType, isVersionedResourceType, readFlowProjection, readResourceFileVersion,
} from "./resourceFileVersion.js";
import { projectionFromFlowPayload, undoneExternalChanges } from "./flowProjection.js";
import {
  EDIT_SESSION_TTL_DAYS,
  EDIT_SESSION_DISCARDED_RETENTION_DAYS,
  DRAFT_HISTORY_RETENTION_DAYS,
} from "@harmony/shared";

/**
 * broadcast callback (wsBridge.broadcast を inject)。
 * wsId: null は cross-workspace、null 以外は同 path active session のみ。
 */
type BroadcastFn = (opts: { wsId: string | null; event: string; data: unknown; excludeClientId?: string }) => void;

/** 保存の衝突の相手。kind が "external" のときは、編集セッションを通らない書き込み (AI の MCP など。#1775) */
export interface SaveConflictOther {
  editSessionId: string;
  savedBy: string;
  savedAt: string;
  displayLabel: string;
  kind?: "session" | "external";
}

export type EditSessionSaveResult =
  | { ok: true; saveEvent?: EditSessionSaveEvent; warnings?: string[] }
  | { ok: false; conflict: { other: SaveConflictOther } };

export class EditSessionService {
  /**
   * EditSessionStore を workspace 単位で管理 (spec §15.1, Phase 2)。
   * key = wsId (workspace root path)。
   */
  private editSessionStores = new Map<string, EditSessionStore>();
  /**
   * DraftHistoryStore を workspace 単位で管理 (#893)。
   * key = wsId (workspace root path)。
   */
  private draftHistoryStores = new Map<string, DraftHistoryStore>();
  /** spec §12.4 / §18.3: 1h 周期の EditSession cleanupExpired タイマー */
  private cleanupTimer: NodeJS.Timeout | null = null;
  /**
   * 編集セッションの保存が最後に書いた原本の版と、書いたセッション (#1775)。key = `${wsId}\0${種類}\0${id}`。
   * 書いたセッションが**まだ Active** なら、その保存はセッションどうしの衝突の判定 (saveHistory) が受け持つので、
   * 「編集セッションを通らない書き込み」とはみなさない。書いたセッションが終わっている (破棄・期限切れ・AI が
   * create → save → discard した・汎用定義の画面が保存のたびに作り直した) ときは、セッションどうしの判定にかからないので、
   * 外の書き込みと同じく上書き確認にする (黙って上書きしない)
   */
  private sessionWrittenVersions = new Map<string, { version: string | null; editSessionId: string }>();
  /** 作ったセッションの、原本の版を覚える処理 (保存の前に終わりを待つ)。key = editSessionId */
  private baseCaptures = new Map<string, Promise<void>>();
  /**
   * 同じセッションの保存と破棄を、届いた順に 1 つずつ行う (#1775)。保存は記録の前に原本の版を読む (待ちがある) ので、
   * 続けて届いた破棄が先に終わって、保存が「Active ではありません」で断られないようにする。key = editSessionId
   */
  private sessionOps = new Map<string, Promise<unknown>>();

  private _serial<T>(editSessionId: string, run: () => Promise<T>): Promise<T> {
    const prev = this.sessionOps.get(editSessionId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(run);
    this.sessionOps.set(editSessionId, next);
    next.finally(() => { if (this.sessionOps.get(editSessionId) === next) this.sessionOps.delete(editSessionId); }).catch(() => undefined);
    return next;
  }

  constructor(private readonly broadcast: BroadcastFn) {}

  /**
   * wsId に対応する DraftHistoryStore を lazy 生成して返す (#893)。
   */
  getOrCreateDraftHistoryStore(wsId: string): DraftHistoryStore {
    let store = this.draftHistoryStores.get(wsId);
    if (!store) {
      store = new DraftHistoryStore(wsId);
      this.draftHistoryStores.set(wsId, store);
    }
    return store;
  }

  /**
   * wsId (workspace root path) に対応する EditSessionStore を lazy 生成して返す (Phase 2, spec §15.1)。
   * #893: DraftHistoryStore を DI して discard / transferEdit / save 時の snapshot 記録を有効化。
   */
  getOrCreateEditSessionStore(wsId: string): EditSessionStore {
    let store = this.editSessionStores.get(wsId);
    if (!store) {
      const historyStore = this.getOrCreateDraftHistoryStore(wsId);
      store = new EditSessionStore(wsId, historyStore);
      this.editSessionStores.set(wsId, store);
    }
    return store;
  }

  /**
   * workspace close 時に当該 wsId の EditSessionStore を破棄する (#899 Phase 2)。
   * 存在しない場合は no-op。
   */
  deleteStoreForWorkspace(wsId: string): void {
    this.editSessionStores.delete(wsId);
  }

  /**
   * 指定 resource の EditSession を返す (#1298 I-6 refactor 用 lock check)。
   * wsId に対応する store が存在しない (= 全 session 未生成) なら空配列。
   *
   * lazy 生成すると一時的な store 副作用が出るため、明示的に has check で skip する
   * (renameEntity の lock check では何も session が無い workspace を「lock なし」と扱いたい)。
   */
  listByResourceRaw(
    wsId: string,
    resourceType: EditSessionResourceType,
    resourceId: string,
  ): Array<{
    state: "Active" | "Discarded";
    participants: Map<string, { sessionId: string; role: "Edit" | "View" }>;
  }> {
    const store = this.editSessionStores.get(wsId);
    if (!store) return [];
    return store.listByResource(resourceType, resourceId).map((es) => ({
      state: es.state,
      participants: es.participants,
    }));
  }

  /**
   * Phase J Must-fix C (#1298 round 5 Codex M-3): rename module 用 live + persisted
   * resource identity 移行。
   *
   * 該当 wsId の store が未生成 (= 全 session 未起動) なら no-op。
   * lazy 生成しない (rename 経路の副作用を最小化)。
   *
   * 戻り値: 実際に更新した session の id 配列 (undo / audit 用)。
   */
  async migrateResourceIdRaw(
    wsId: string,
    oldResourceType: EditSessionResourceType,
    oldResourceId: string,
    newResourceType: EditSessionResourceType,
    newResourceId: string,
    targetEditSessionIds?: readonly string[],
  ): Promise<EditSessionMigrationResult> {
    const store = this.editSessionStores.get(wsId);
    if (!store) return { migrated: [], warnings: [] };
    return store.migrateResourceId(
      oldResourceType, oldResourceId, newResourceType, newResourceId, targetEditSessionIds,
    );
  }

  /**
   * sessionId から active workspace path (wsId) を解決する。未選択時は WorkspaceUnsetError を throw。
   * #917 review M-1: plain Error だと index.ts の catch ブロックで McpError(InvalidParams) に
   * 変換されず汎用 isError に落ちるため、他 workspace 依存 MCP tool と同じ requireActivePath を使う。
   */
  private _resolveActiveWsId(sessionId: string): string {
    return workspaceContextManager.requireActivePath(sessionId);
  }

  /** spec §5 step 1: 新規 EditSession を作成し initial Edit participant として登録 + broadcast */
  create(
    sessionId: string,
    resourceType: EditSessionResourceType,
    resourceId: string,
    displayLabel?: string,
    parentHumanSessionId?: string,
  ): { editSession: unknown } {
    const wsId = this._resolveActiveWsId(sessionId);
    const store = this.getOrCreateEditSessionStore(wsId);
    const session = store.create(
      sessionId,
      resourceType,
      resourceId,
      displayLabel ?? sessionId,
      parentHumanSessionId !== undefined ? { parentHumanSessionId } : undefined,
    );
    this._captureBase(wsId, sessionId, session.id);
    const serialized = serializeEditSession(session);
    this.broadcast({ wsId, event: "editSession.created", data: { editSession: serialized } });
    return { editSession: serialized };
  }

  /** 原本の版を覚える (#1775)。作った直後・読み直した後に呼ぶ。終わりは保存の前に待つ */
  private _captureBase(wsId: string, sessionId: string, editSessionId: string): Promise<void> {
    const store = this.getOrCreateEditSessionStore(wsId);
    const session = store.getById(editSessionId);
    if (!session) return Promise.resolve();
    const prev = this.baseCaptures.get(editSessionId) ?? Promise.resolve();
    const p = prev.then(async () => {
      let root: string;
      try { root = resolveRoot(sessionId); } catch { return; }
      await this._rememberVersion(store, root, editSessionId, session.resourceType, session.resourceId);
    }).catch((e: unknown) => {
      logWarn("edit-session", "原本の版を覚えられませんでした", { editSessionId, error: e instanceof Error ? e.message : String(e) });
    });
    this.baseCaptures.set(editSessionId, p);
    p.finally(() => { if (this.baseCaptures.get(editSessionId) === p) this.baseCaptures.delete(editSessionId); }).catch(() => undefined);
    return p;
  }

  /** 今の原本の版 (画面フローは書き戻す部分の写しも) を、このセッションの元として覚える。覚えた版を返す */
  private async _rememberVersion(store: EditSessionStore, root: string, editSessionId: string, type: string, id: string): Promise<string | null | undefined> {
    if (type === "flow") {
      const p = await readFlowProjection(root);
      const v = p ? flowProjectionVersion(p) : undefined;
      await store.setBaseFileVersion(editSessionId, v, p);
      return v;
    }
    const v = await readResourceFileVersion(root, type, id);
    await store.setBaseFileVersion(editSessionId, v);
    return v;
  }

  /**
   * 画面が原本を読み直すことを知らせる (#1775)。そのときの原本の版を、このセッションの元として覚え直す。
   * 画面は、この応答を待ってから原本を読む (読む前の版を元にするので、知らせてから読むまでの間に書かれた変更は、
   * 読んだことにならず、保存の前の上書き確認になる)。以後の保存では、元より後の、編集セッションを通らない書き込みを確かめる
   */
  async rebase(sessionId: string, editSessionId: string, opts?: { forget?: boolean }): Promise<{ ok: true }> {
    const wsId = this._resolveActiveWsId(sessionId);
    const store = this.getOrCreateEditSessionStore(wsId);
    const session = store.getById(editSessionId);
    if (!session) throw new EditSessionNotFoundError(editSessionId);
    if (!session.participants.has(sessionId)) {
      throw new EditSessionStateError(`EditSession ${editSessionId} に参加していないため、読み直しを知らせられません`);
    }
    if (opts?.forget) {
      // 画面の中身が、どの版から作ったか分からない (ブラウザの下書きを、原本が変わったあとに続けた など):
      // 元の版を忘れ、次の保存を上書き確認にする (確認を出す側に倒す)
      await this.baseCaptures.get(editSessionId);
      await store.setBaseFileVersion(editSessionId, undefined);
      return { ok: true };
    }
    await this._captureBase(wsId, sessionId, editSessionId);
    return { ok: true };
  }

  /** spec §5 step 2: View role で attach + initial payload fetch + broadcast */
  attachAsView(
    sessionId: string,
    editSessionId: string,
    displayLabel?: string,
    parentHumanSessionId?: string,
  ): { participant: EditSessionParticipantInfo; payload: unknown; sequence: number } {
    const wsId = this._resolveActiveWsId(sessionId);
    const store = this.getOrCreateEditSessionStore(wsId);
    const participant = store.attachAsView(
      editSessionId,
      sessionId,
      displayLabel ?? sessionId,
      parentHumanSessionId,
    );
    const fetchResult = store.fetchCurrentPayload(editSessionId);
    this.broadcast({
      wsId,
      event: "editSession.attached",
      data: { editSessionId, participant },
    });
    return {
      participant,
      payload: fetchResult?.payload ?? null,
      sequence: fetchResult?.sequence ?? 0,
    };
  }

  /** participant detach + broadcast (Edit role は事前に View 降格必要) */
  detach(sessionId: string, editSessionId: string): { detached: true } {
    const wsId = this._resolveActiveWsId(sessionId);
    const store = this.getOrCreateEditSessionStore(wsId);
    store.detach(editSessionId, sessionId);
    this.broadcast({
      wsId,
      event: "editSession.detached",
      data: { editSessionId, sessionId },
    });
    return { detached: true };
  }

  /** participant role 変更 + broadcast (通常は transferEdit を使う) */
  setRole(
    sessionId: string,
    editSessionId: string,
    newRole: "Edit" | "View",
  ): { participant: EditSessionParticipantInfo } {
    const wsId = this._resolveActiveWsId(sessionId);
    const store = this.getOrCreateEditSessionStore(wsId);
    const session = store.get(editSessionId);
    const oldRole = session?.participants.get(sessionId)?.role ?? null;
    const updatedParticipant = store.setRole(editSessionId, sessionId, newRole);
    this.broadcast({
      wsId,
      event: "editSession.roleChanged",
      data: { editSessionId, sessionId, oldRole, newRole },
    });
    return { participant: updatedParticipant };
  }

  /** spec §7: take-over (caller = new Edit holder)。fromSessionId は participants から自動検索 */
  transferEdit(
    sessionId: string,
    editSessionId: string,
  ): { from: EditSessionParticipantInfo; to: EditSessionParticipantInfo } {
    const wsId = this._resolveActiveWsId(sessionId);
    const store = this.getOrCreateEditSessionStore(wsId);
    const targetSession = store.getById(editSessionId);
    if (!targetSession) {
      throw new EditSessionNotFoundError(editSessionId);
    }
    // #917 review S-2: editor 不在時に caller fallback すると "from は Edit role ではない" と
    // 不明瞭なエラーが返るため、editor 不在を明示的に検出してより正確なエラーを throw する。
    const editor = Array.from(targetSession.participants.values()).find((p) => p.role === "Edit");
    if (!editor) {
      throw new EditSessionStateError(
        `EditSession ${editSessionId} に Edit role の participant が存在しないため take-over できません`,
      );
    }
    const result = store.transferEdit(editor.sessionId, sessionId, editSessionId);
    this.broadcast({
      wsId,
      event: "editSession.roleChanged",
      data: {
        editSessionId,
        sessionId,
        oldRole: "View" as const,
        newRole: "Edit" as const,
        op: "transferred",
        transferTo: sessionId,
      },
    });
    return result;
  }

  /** spec §13.2 update: payload を更新 + broadcast (FS write なし、Forward-Compat 原則 ④) */
  update(
    sessionId: string,
    editSessionId: string,
    payload: unknown,
  ): { sequence: number } {
    const wsId = this._resolveActiveWsId(sessionId);
    const store = this.getOrCreateEditSessionStore(wsId);
    const { sequence } = store.update(editSessionId, payload, sessionId);
    this.broadcast({
      wsId,
      event: "editSession.update",
      data: { editSessionId, sequence, payload, senderSessionId: sessionId },
    });
    return { sequence };
  }

  /**
   * spec §5 step 5 / §8: 確定保存。stage パラメータで 2 段階保存をサポート (#912)。
   *   - stage 未指定: conflict check + saveHistory + 本体書き込み + broadcast
   *   - stage: "checkOnly": conflict check のみ
   *   - stage: "commit": conflict check skip、saveHistory + 本体書き込み + broadcast
   * 衝突時は { ok: false, conflict } を return value で signal (throw しない)。
   */
  /** 編集セッションの対象 (「種類 id」)。監査ログ用。見つからなければ undefined */
  describeSession(sessionId: string, editSessionId: string): string | undefined {
    try {
      const s = this.getOrCreateEditSessionStore(this._resolveActiveWsId(sessionId)).getById(editSessionId);
      return s ? `${s.resourceType} ${s.resourceId}` : undefined;
    } catch { return undefined; }
  }

  save(
    sessionId: string,
    editSessionId: string,
    opts?: { force?: boolean; stage?: "checkOnly" | "commit" },
  ): Promise<EditSessionSaveResult> {
    // 届いた時点で、ワークスペースが解決できるかを確かめる (同期のまま投げる)
    this._resolveActiveWsId(sessionId);
    return this._serial(editSessionId, () => this._save(sessionId, editSessionId, opts));
  }

  private async _save(
    sessionId: string,
    editSessionId: string,
    opts?: { force?: boolean; stage?: "checkOnly" | "commit" },
  ): Promise<EditSessionSaveResult> {
    const wsId = this._resolveActiveWsId(sessionId);
    const store = this.getOrCreateEditSessionStore(wsId);
    const force = opts?.force === true;
    const stage = opts?.stage;

    // (#1775: 衝突の判定 (原本の版を読む) より前に確かめる)
    // #1368 Codex Round 1 Must-fix: commit 前に resource-specific resourceId 整合性を
    // 検証する。`store.save()` を呼ぶと saveHistory に記録され冪等に戻せないため、
    // 「保存成功扱いだが本体 file 未書込」になるケースを最終 reject 点として防ぐ。
    //
    // Round 3 以降 WS handler (`wsHandlers/editSession.ts:assertResourceId`) と MCP
    // handler (`handlers/editSession.ts:assertResourceIdForType`) が generic-definition の
    // composite `${kind}__${name}` を decode して個別検証するようになったため、通常経路で
    // ここに無効な値は届かない。本 service 直呼びテスト / 将来の経路追加に対する
    // defense-in-depth として `assertKind` / `assertSafeName` を二重適用する。
    const sessionPreValidate = store.getById(editSessionId);
    if (sessionPreValidate && sessionPreValidate.resourceType === "generic-definition") {
      const resId = sessionPreValidate.resourceId;
      const sep = resId.indexOf("__");
      if (sep < 0) {
        throw new Error(
          `Invalid generic-definition resourceId: '__' separator not found (got: ${JSON.stringify(resId)})`,
        );
      }
      assertKind(resId.slice(0, sep), "decoded generic-definition kind");
      assertSafeName(resId.slice(sep + 2), "decoded generic-definition name");
    }

    // spec §9.3 last-save-wins 衝突検出
    if (!force && stage !== "commit") {
      const targetSession = store.getById(editSessionId);
      const allSessions = store.listByResource(
        targetSession?.resourceType ?? "process-flow",
        targetSession?.resourceId ?? "",
      );
      // 衝突 = 保存の記録がある、別の Active なセッションがある (従来どおり。last-save-wins の警告)。
      // ただし、次の場合だけは、「自分の編集の元になった内容より後に、別のセッションが保存した」ときだけを衝突とする (ISSUE #1528):
      //   同じ画面 (`screen-item`) の、画面デザインと項目定義を、**同じブラウザ (同じ利用者)** で行き来するとき。
      //   どちらのページも、変更の通知で、変更が無いとき (clean) は最新の原本を読み直すので、保存した内容を取り込み済みとみなせる。
      //   (以前は、保存のたびに「別の編集セッションで更新されています」(相手は自分) が出て、上書きしても、次の保存でまた出た)
      // 他の資源・別の利用者・別のブラウザには、この緩和を使わない (画面が古い内容のまま保存して、他の人の保存を気づかず上書きするのを防ぐ)。
      const lastSavedMs = (es: { saveHistory: Array<{ savedAt: string }> }): number => {
        const last = es.saveHistory[es.saveHistory.length - 1];
        const t = last ? Date.parse(last.savedAt) : NaN;
        return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
      };
      const ms = (iso: string | undefined): number => { const t = iso ? Date.parse(iso) : NaN; return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t; };
      // 同じ時刻 (ミリ秒) のときは、衝突とする (安全側)。ただし、元を進めた (baseAt) 時刻と同じ保存は、取り込み済みなので衝突ではない
      const myLooseBaseMs = targetSession ? Math.max(ms(targetSession.createdAt), lastSavedMs(targetSession)) : Number.NEGATIVE_INFINITY;
      const myRebasedMs = targetSession ? ms(targetSession.baseAt) : Number.NEGATIVE_INFINITY;
      const savedAfterMyBase = (other: EditSession): boolean => lastSavedMs(other) >= myLooseBaseMs && lastSavedMs(other) > myRebasedMs;
      // 画面の設計を 1 つにまとめた (#1768) ので、新しい画面ではこの緩めは使われない。前の版のセッションが残る間のために残し、
      // #1768 が入った版の次の版で外す (外す条件・消すもの・通る試験は #1817。外しても、前の版のセッションが残るときに、保存で上書き確認が 1 回出るだけで内容は失わない。
      // 前の版の下書きの引き継ぎは外さない。docs/spec/screen-unified-editor.md 4.8)
      const sameBrowserScreenPair = (other: EditSession): boolean =>
        targetSession?.resourceType === "screen-item" && other.participants.has(sessionId);
      // 自分 (同じタブ) の前の回 (#1764): 保存して、編集を終えずにタブを閉じた・読み込み直した、などで Active のまま残った、
      // 自分が編集者のセッション。その後に保存していない変更が無く、しかも今の原本が、この回が読んだ版 (元の版) と同じなら、
      // その保存はもう読み込んである (取り込み済み) ので、衝突ではない。「同じ人」は名前でなく、参加者 (タブごとの ID) で見分ける。
      // 処理フロー・汎用定義・ER 図などは、今の確認を残す (ownPreviousRoundTypes の外)
      let currentVersionCache: Promise<string | null | undefined> | null = null;
      const currentVersion = (): Promise<string | null | undefined> => {
        if (!currentVersionCache) currentVersionCache = this._currentVersion(sessionId, targetSession);
        return currentVersionCache;
      };
      const ownPreviousRoundIncluded = async (other: EditSession): Promise<boolean> => {
        if (!targetSession || !OWN_PREVIOUS_ROUND_TYPES.has(targetSession.resourceType)) return false;
        if (other.participants.get(sessionId)?.role !== "Edit") return false;
        if (hasUnsavedChangesInSession(other)) return false;
        await this.baseCaptures.get(targetSession.id);
        const base = targetSession.baseFileVersion;
        if (base === undefined) return false;
        const cur = await currentVersion();
        return cur !== undefined && cur === base;
      };
      let conflicting: EditSession | undefined;
      for (const s of allSessions) {
        if (s.id === editSessionId || s.state !== "Active" || s.saveHistory.length === 0) continue;
        if (sameBrowserScreenPair(s) && !savedAfterMyBase(s)) continue;
        if (await ownPreviousRoundIncluded(s)) continue;
        conflicting = s;
        break;
      }
      if (conflicting) {
        const lastSave = conflicting.saveHistory[conflicting.saveHistory.length - 1];
        const otherParticipants = Array.from(conflicting.participants.values());
        const editor = otherParticipants.find((p) => p.role === "Edit") ?? otherParticipants[0];
        return {
          ok: false,
          conflict: {
            other: {
              editSessionId: conflicting.id,
              savedBy: lastSave.savedBy,
              savedAt: lastSave.savedAt,
              displayLabel: editor?.displayLabel ?? lastSave.savedBy,
              kind: "session",
            },
          },
        };
      }

      // 編集セッションを通らない書き込み (AI の MCP など) の検出 (#1775, spec §9.3.1)。
      // 編集を始めたとき (または最後に読み直したとき・この編集で保存したとき) の原本の版と、今の版を比べる。
      // 違っていて、編集セッションの保存が最後に書いた版でもなければ、上書き確認にする (黙って上書きしない)
      if (targetSession) {
        const external = await this._detectExternalWrite(wsId, sessionId, targetSession);
        if (external) return { ok: false, conflict: { other: external } };
      }
    }

    // stage: "checkOnly" は conflict check のみで終了
    if (stage === "checkOnly") {
      return { ok: true };
    }


    // 業務フロー・帳票は、保存が失敗したのに成功扱いになると、利用者が気づかないまま下書きを失う。
    // 履歴を記録する前に、書ける形かを確認して失敗を知らせる (形が違う payload は保存しない)
    const preSession = store.getById(editSessionId);
    if (preSession?.resourceType === "business-flow" && preSession.payload != null) assertBusinessFlowShape(preSession.payload);
    if (preSession?.resourceType === "report" && preSession.payload != null) assertReportShape(preSession.payload);

    // 原本への書き込みは、保存の記録を付ける前に行う (#1775)。書けなかったら、どの種類でも保存の失敗として返し、
    // 保存の記録・保存のときの控え・ほかの人への「保存された」の知らせを残さない (画面は下書きと変更ありの印を残す)
    const session0 = store.getById(editSessionId);
    const type = session0?.resourceType;
    const resId = session0?.resourceId ?? "";
    // 書き込みの結果 (書き込みは store.save の中から呼ぶので、関数の外へ返す入れ物に入れる)
    const written: { change: { event: string; data: Record<string, string> } | null; root: string | null } = { change: null, root: null };
    const warnings: string[] = [];
    const saveEvent = await store.save(editSessionId, sessionId, {
      commit: async (payload) => {
        if (!type || payload === null || payload === undefined) return;
        const root = resolveRoot(sessionId);
        written.root = root;
        try {
          written.change = await writeResourcePayload(type, resId, payload, root, warnings);
        } catch (writeErr) {
          console.error(`[editSession.save] resource file 書き込み失敗 (type=${type}, id=${resId}):`, writeErr);
          const reason = writeErr instanceof Error ? writeErr.message : String(writeErr);
          throw new Error(`保存できませんでした (ファイルに書けません: ${reason})。変更は残っています`, { cause: writeErr });
        }
      },
    });

    const session = store.getById(editSessionId);
    // 同じ画面 (`screen-item`) の、同じブラウザの、保存していない変更が無い別の Active セッション (画面デザインと項目定義の片方) は、
    // この保存の内容を取り込んだものとして、元を進める (画面側は、変更の通知で、変更が無いときは読み直す)。
    // 保存していない変更があるセッションは、そのまま (あとで保存すれば衝突になる)。他の資源・別のブラウザには使わない (ISSUE #1528)
    if (session && session.resourceType === "screen-item") {
      for (const other of store.listByResource(session.resourceType, session.resourceId)) {
        if (other.id !== editSessionId && other.state === "Active" && other.participants.has(sessionId) && !hasUnsavedChangesInSession(other)) other.baseAt = saveEvent.savedAt;
      }
    }
    const resourceChange = written.change;
    const root = written.root ?? (type && isFrontendWrittenResourceType(type) ? safeRoot(sessionId) : null);
    // この保存が書いた版を、このセッションの元として覚え、編集セッションの書き込みとして控える (#1775)。
    // 画面の側が本体を書く種類 (画面フロー・規約・拡張) は、画面が書いたあとの保存の記録 (commit) のときの版
    if (root && type && (resourceChange || isFrontendWrittenResourceType(type))) {
      const version = await this._rememberVersion(store, root, editSessionId, type, resId);
      if (version !== undefined) this.sessionWrittenVersions.set(versionKey(wsId, type, resId), { version, editSessionId });
    }
    if (resourceChange && root && type) {
      // 一覧 (harmony.json の entities.<種類>) の要約 (名前・列数・更新日時など) を、保存した内容に合わせる。
      // 一覧画面は harmony.json の要約を表示するので、合わせないと、編集画面で変えた名前が一覧に出ない (#1627)。
      // 変更の通知 (下の resourceChange) より前に書き、通知を受けて読み直す一覧が、新しい要約を読むようにする。
      // 書けなかったときは、設計の内容は保存できているので、保存は成功のまま、理由を返して知らせる (次の保存で直る #1775)
      try {
        await syncRegistryEntry(root, type, resId);
      } catch (e) {
        const reason = e instanceof Error ? e.message : String(e);
        logWarn("edit-session", "一覧の要約の更新に失敗", { type, id: resId, error: reason });
        warnings.push(reason);
      }
    }

    // Canonical save must invalidate all editors that consume this resource.
    // editSession.saved only updates session metadata; it does not refresh table/view/etc caches.
    if (resourceChange) {
      this.broadcast({ wsId, event: resourceChange.event, data: resourceChange.data });
    }

    this.broadcast({
      wsId,
      event: "editSession.saved",
      data: {
        editSessionId,
        savedBy: saveEvent.savedBy,
        savedAt: saveEvent.savedAt,
        sequence: saveEvent.sequence,
      },
    });
    return warnings.length > 0 ? { ok: true, saveEvent, warnings: [REGISTRY_WARNING, ...warnings] } : { ok: true, saveEvent };
  }

  /** 今の原本の版 (画面フローは書き戻す部分の写しの版)。読めなければ undefined */
  private async _currentVersion(sessionId: string, session: EditSession | null | undefined): Promise<string | null | undefined> {
    if (!session || !isVersionedResourceType(session.resourceType)) return undefined;
    let root: string;
    try { root = resolveRoot(sessionId); } catch { return undefined; }
    try {
      if (session.resourceType === "flow") {
        const p = await readFlowProjection(root);
        return p ? flowProjectionVersion(p) : undefined;
      }
      return await readResourceFileVersion(root, session.resourceType, session.resourceId);
    } catch {
      return undefined;
    }
  }

  /**
   * 編集セッションを通らない書き込みがあったか (#1775)。あれば衝突の相手 (kind: "external") を返す。
   * 版が分からない (古いセッション・調べない種類) ときは調べない (null)
   */
  private async _detectExternalWrite(wsId: string, sessionId: string, session: EditSession): Promise<SaveConflictOther | null> {
    if (!isVersionedResourceType(session.resourceType)) return null;
    await this.baseCaptures.get(session.id);
    let root: string;
    try { root = resolveRoot(sessionId); } catch { return null; }
    const external = async (displayLabel: string): Promise<SaveConflictOther> => ({
      editSessionId: "",
      savedBy: "",
      savedAt: await fileMtimeIso(root, session.resourceType, session.resourceId),
      displayLabel,
      kind: "external",
    });
    const base = session.baseFileVersion;
    // 元の版を覚えていない (この決まりの前に作ったセッション・改名で付け替えた・覚えられなかった) ときは、
    // 外の書き込みがあったかを確かめられないので、確認を出す側に倒す
    if (base === undefined) return external("編集セッションの外 (AI など。編集を始めたときの版が分からないため、確かめてください)");
    const current = await readResourceFileVersion(root, session.resourceType, session.resourceId);
    if (current === base) return null;
    if (current === undefined) return external("編集セッションの外 (AI など。今の原本を読めないため、確かめてください)");
    const key = versionKey(wsId, session.resourceType, session.resourceId);
    const written = this.sessionWrittenVersions.get(key);
    if (written && written.version === current && written.editSessionId !== session.id) {
      // 今の原本は、別の編集セッションの保存が書いたもの。そのセッションがまだ Active なら、セッションどうしの判定に任せる
      // (そこで衝突でないとされたのは、同じブラウザの画面デザインと項目定義の組で、取り込み済みのとき)。
      // 終わっていれば、どちらの判定にもかからないので、下へ進んで確認を出す
      if (this.getOrCreateEditSessionStore(wsId).getById(written.editSessionId)?.state === "Active") return null;
      return external("終わった編集セッション (AI など。もう閉じられたセッションの保存)");
    }
    if (session.resourceType === "flow" && session.baseFlowProjection) {
      // 画面フロー: 元から変わった所のうち、これから書く中身で元に戻してしまう所があるときだけ確認にする
      const cur = await readFlowProjection(root);
      if (cur && undoneExternalChanges(session.baseFlowProjection, cur, projectionFromFlowPayload(session.payload)).length === 0) return null;
    }
    return external("編集セッションの外 (AI など)");
  }

  /** spec §5 step 6a: Active → Discarded + broadcast */
  async discard(sessionId: string, editSessionId: string): Promise<{ discarded: true }> {
    this._resolveActiveWsId(sessionId);
    return this._serial(editSessionId, () => this._discard(sessionId, editSessionId));
  }

  private async _discard(sessionId: string, editSessionId: string): Promise<{ discarded: true }> {
    const wsId = this._resolveActiveWsId(sessionId);
    const store = this.getOrCreateEditSessionStore(wsId);
    await store.discard(editSessionId, "manual");
    this.broadcast({
      wsId,
      event: "editSession.discarded",
      data: { editSessionId, reason: "manual" as const },
    });
    return { discarded: true };
  }

  /** EditSession 一覧を返す (filter なしで全件、resourceType+resourceId 指定で絞り込み) */
  list(
    sessionId: string,
    filter?: { resourceType?: EditSessionResourceType; resourceId?: string },
  ): { sessions: unknown[] } {
    const wsId = this._resolveActiveWsId(sessionId);
    const store = this.getOrCreateEditSessionStore(wsId);
    const sessions = filter?.resourceType && filter?.resourceId
      ? store.listByResource(filter.resourceType, filter.resourceId)
      : store.listAll();
    // 参加者が今つながっているか (#1764)。画面は、同じブラウザの別のタブがその設計を編集中かを見分けるのに使う
    // (ブラウザの下書きの欄はタブで共有なので、その間は下書きを自分の続きとして出さず、捨てない)
    const connected = new Set(workspaceContextManager.listClientIds());
    return {
      sessions: sessions.map((s) => {
        const out = serializeEditSession(s) as { participants: Record<string, object> };
        for (const [id, p] of Object.entries(out.participants)) out.participants[id] = { ...p, connected: connected.has(id) };
        return out;
      }),
    };
  }

  /** spec §13.3: 現在の payload + sequence を取得 (broadcast 待ちなし) */
  async fetchPayload(
    sessionId: string,
    editSessionId: string,
  ): Promise<{ payload: unknown; sequence: number }> {
    const wsId = this._resolveActiveWsId(sessionId);
    const store = this.getOrCreateEditSessionStore(wsId);
    const result = await store.fetchCurrentPayloadFromFs(editSessionId);
    if (!result) {
      throw new EditSessionNotFoundError(editSessionId);
    }
    return result;
  }

  /** #893: DraftHistory 一覧を返す */
  async listHistory(
    sessionId: string,
    resourceType: string,
    resourceId: string,
  ): Promise<{ history: unknown[] }> {
    const wsId = this._resolveActiveWsId(sessionId);
    const historyStore = this.getOrCreateDraftHistoryStore(wsId);
    const history = await historyStore.listHistory({ resourceType, resourceId });
    return { history };
  }

  /**
   * #893: 履歴から新規 EditSession を作成して返す。
   * DraftHistoryStore からスナップショットを読み込み、新規 EditSession を作成して
   * スナップショットを初期 payload として設定する。
   */
  async restoreFromHistory(
    sessionId: string,
    historyId: string,
    displayLabel?: string,
  ): Promise<{ editSession: unknown }> {
    const wsId = this._resolveActiveWsId(sessionId);
    const historyStore = this.getOrCreateDraftHistoryStore(wsId);
    const entry = await historyStore.restoreFromHistory({ historyId });
    if (!entry) {
      throw new Error(`historyId ${historyId} が見つかりません`);
    }

    // 新規 EditSession を作成して snapshot を初期 payload として設定
    const store = this.getOrCreateEditSessionStore(wsId);
    const session = store.create(
      sessionId,
      entry.resourceType as EditSessionResourceType,
      entry.resourceId,
      displayLabel ?? sessionId,
    );

    // snapshot を初期 payload として update (sequence = 1)
    if (entry.snapshot !== null && entry.snapshot !== undefined) {
      store.update(session.id, entry.snapshot, sessionId);
    }

    this._captureBase(wsId, sessionId, session.id);
    const serialized = serializeEditSession(store.get(session.id)!);
    this.broadcast({
      wsId,
      event: "editSession.created",
      data: { editSession: serialized, restoredFromHistoryId: historyId },
    });
    return { editSession: serialized };
  }

  /**
   * spec §12.4 / §18.3 準拠: 1 時間に 1 回 全 EditSessionStore に cleanupExpired を実行する。
   * Active + 全員 View + 無活動 → Discarded 遷移 / Discarded + retention 経過 → 完全削除。
   */
  startCleanupInterval(intervalMs = 60 * 60 * 1000): void {
    if (this.cleanupTimer !== null) return; // 二重起動防止
    this.cleanupTimer = setInterval(async () => {
      const now = new Date();
      for (const [wsId, store] of this.editSessionStores.entries()) {
        try {
          const results = await store.cleanupExpired(
            now,
            EDIT_SESSION_TTL_DAYS,
            EDIT_SESSION_DISCARDED_RETENTION_DAYS,
          );
          for (const { editSession, action } of results) {
            // #917 review S-1: spec §12.4 / §14.1 準拠の broadcast event 名に修正
            //   - "discarded" (TTL 経過 Active → Discarded): editSession.discarded (reason: "ttl")
            //   - "deleted" (retention 経過 Discarded → 完全削除): editSession.expired
            if (action === "discarded") {
              this.broadcast({
                wsId,
                event: "editSession.discarded",
                data: { editSessionId: editSession.id, reason: "ttl" as const },
              });
            } else if (action === "deleted") {
              this.broadcast({
                wsId,
                event: "editSession.expired",
                data: { editSessionId: editSession.id },
              });
            }
          }
        } catch (e) {
          console.error(`[WsBridge] EditSession cleanupExpired error (wsId=${wsId}):`, e);
        }
      }

      // #893: DraftHistory の TTL cleanup を EditSession cleanup と同周期で実行
      for (const [wsId, historyStore] of this.draftHistoryStores.entries()) {
        try {
          const deleted = await historyStore.cleanupExpired({ olderThanDays: DRAFT_HISTORY_RETENTION_DAYS });
          if (deleted.length > 0) {
            console.info(`[WsBridge] DraftHistory cleanup (wsId=${wsId}): ${deleted.length} entries deleted`);
          }
        } catch (e) {
          console.error(`[WsBridge] DraftHistory cleanupExpired error (wsId=${wsId}):`, e);
        }
      }
    }, intervalMs);
  }

  /** spec §12.4: cleanupExpired タイマーを停止する。shutdown / テスト用。 */
  stopCleanupInterval(): void {
    if (this.cleanupTimer !== null) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }
}

/**
 * EditSession の Map<string, ParticipantInfo> を JSON シリアライズ可能な
 * Record<string, ParticipantInfo> に変換して返す。
 * spec §14.3 broadcast の wsId scoping と同様の理由で、
 * participants の Map は Object.fromEntries で変換する (editSessionStore.ts の FS write と同じ手法)。
 */
function serializeEditSession(session: EditSession): unknown {
  return {
    ...session,
    participants: Object.fromEntries(session.participants.entries()),
  };
}

/** 一覧の要約が書けなかったときの、保存の結果に添える知らせ (#1775) */
export const REGISTRY_WARNING = "一覧の要約を更新できませんでした (設計の内容は保存しました。次の保存で直します)";

/**
 * 自分 (同じタブ) の前の回の保存を、取り込み済みとみなしてよい種類 (#1764, spec edit-session-protocol §9.3)。
 * 画面が変更のたびにサーバの下書きへ送り、保存していない変更の有無をサーバの番号で正しく見られるもの。
 * 処理フロー (右の欄の変更が保存の直前まで届かない)・汎用定義 (同じ)・ER 図 (変更の通知を購読しない)・
 * 拡張 (画面が変更の有無を持たない) は、今の確認を残す
 */
export const OWN_PREVIOUS_ROUND_TYPES: ReadonlySet<EditSessionResourceType> = new Set<EditSessionResourceType>([
  "table", "view", "view-definition", "sequence", "page-layout", "screen-item", "business-flow", "report", "convention", "flow",
]);

function versionKey(wsId: string, resourceType: string, resourceId: string): string {
  return `${wsId}\0${resourceType}\0${resourceId}`;
}

/** 原本のファイルの更新日時 (ISO)。分からなければ今の時刻 */
async function fileMtimeIso(root: string, resourceType: string, resourceId: string): Promise<string> {
  try {
    const { absPath } = await locateEntityFile(root, resourceType, resourceId);
    const st = await fs.stat(absPath);
    return new Date(st.mtimeMs).toISOString();
  } catch {
    return new Date().toISOString();
  }
}

/**
 * 編集セッションの中身を、種類ごとの原本へ書く。書いたら、ほかの画面へ知らせる変更の通知を返す
 * (書かない種類は null)。書けなければ例外を投げる。一覧の印だけが書けなかったときは warnings に足す
 */
async function writeResourcePayload(
  type: EditSessionResourceType,
  resId: string,
  payload: unknown,
  root: string,
  warnings: string[],
): Promise<{ event: string; data: Record<string, string> } | null> {
  switch (type) {
    case "table":
      await writeTable(resId, payload, root);
      return { event: "tableChanged", data: { tableId: resId } };
    case "process-flow":
      await writeProcessFlow(resId, payload, root);
      return { event: "processFlowChanged", data: { processFlowId: resId } };
    case "view":
      await writeView(resId, payload, root);
      return { event: "viewChanged", data: { viewId: resId } };
    case "view-definition":
      await writeViewDefinition(resId, payload, root);
      return { event: "viewDefinitionChanged", data: { viewDefinitionId: resId } };
    case "page-layout":
      await writePageLayout(resId, payload, root);
      return { event: "pageLayoutChanged", data: { pageLayoutId: resId } };
    case "screen-item": {
      const siPayload = payload as { screenId?: string } | null;
      const siScreenId = siPayload && typeof siPayload.screenId === "string" && siPayload.screenId
        ? siPayload.screenId
        : resId;
      const r = await writeScreenItems(siScreenId, payload, root);
      warnings.push(...r.warnings);
      return { event: "screenItemsChanged", data: { screenId: siScreenId } };
    }
    case "business-flow":
      await writeBusinessFlow(resId, payload, root);
      return { event: "businessFlowChanged", data: { flowId: resId } };
    case "report":
      await writeReport(resId, payload, root);
      return { event: "reportChanged", data: { reportId: resId } };
    case "sequence":
      await writeSequence(resId, payload, root);
      return { event: "sequenceChanged", data: { sequenceId: resId } };
    case "generic-definition": {
      // #1368: GenericDefinition の resourceId は frontend で `${kind}/${name}` の `/` を
      // `__` に置換して `${kind}__${name}` 形式で渡される。pre-validation (save method
      // 冒頭) で sep>=0 / kind format / name format は確認済のため、ここでは re-parse
      // のみで安全に decode できる。
      const sep = resId.indexOf("__");
      const gdKind = resId.slice(0, sep);
      const gdName = resId.slice(sep + 2);
      await writeGenericDefinition(gdName, gdKind, payload, root);
      return { event: "genericDefinitionChanged", data: { kind: gdKind, name: gdName } };
    }
    case "flow":
    case "er-layout":
    case "extension":
    case "convention":
      // flow / er-layout は frontend 側が canonical 書き込みを担う。
      // extension/convention は専用 MCP tool 経由のため skip。
      return null;
    default:
      return null;
  }
}

function safeRoot(sessionId: string): string | null {
  try { return resolveRoot(sessionId); } catch { return null; }
}
