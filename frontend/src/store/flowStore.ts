/**
 * flowStore.ts (v3 Phase 3-β、#561)
 * フロープロジェクトの永続化ストア。
 *
 * 永続化境界 (v3):
 * - 業務情報: data/harmony.json (FlowProject の v1 inline shape は維持、Phase 4 で entities ネスト化)
 * - UI 座標: data/screen-flow-positions.json (Phase 3-β で新設、screenFlowPositionsStore 経由)
 *
 * UI 側は ScreenNode / ScreenEdge / ScreenGroup (types/flow) で合成型を扱う。
 * load 時に両方を merge、save 時に書き分ける。
 *
 * 永続化は wsBridge backend 経由のサーバー側ファイル書き込みに一本化されている (#923 シリーズで
 * localStorage fallback は廃止)。`_backend` 未設定で load/save を呼ぶと throw する。ただし
 * 既存ユーザーの旧 localStorage データを backend 接続時に 1 度きり救済する migration は維持。
 */
import { shareInflight } from "../utils/sharedInflight";
import type {
  FlowProject,
  ScreenNode,
  ScreenEdge,
  ScreenGroup,
  ProcessFlowMeta,
} from "../types/flow";
import type {
  ScreenId,
  ScreenGroupId,
  ScreenKind,
  ScreenFlowPositions,
  Position,
  Timestamp,
  ScreenTransitionEntry,
  Harmony,
  PageLayoutId,
  ProjectId,
  LocalId,
  ProcessFlowId,
  Uuid,
} from "../types/v3";
import { SCREEN_KIND_LABELS, TRIGGER_LABELS } from "../types/flow";
import { generateUUID } from "../utils/uuid";
import { generateFallbackEntityId } from "../utils/entityIdSuggestion";
import { uiInfo } from "../utils/uiLog";
import { saveDraft, clearDraft, loadDraft } from "../utils/draftStorage";
import { renumber, nextNo } from "../utils/listOrder";
import {
  loadScreenFlowPositions,
  loadScreenFlowPositionsWithBase,
  saveScreenFlowPositions,
  removePosition as layoutRemovePosition,
  removeTransitionLayout as layoutRemoveTransition,
} from "./screenFlowPositionsStore";
import { assertValidHarmony } from "../utils/validateHarmony";
import { attachEntityListsBase, newScreenTransitionId, snapshotEntityLists, ENTITY_LISTS_BASE } from "@harmony/shared";

// ─── ストレージバックエンド ──────────────────────────────────────────────

export interface FlowStorageBackend {
  loadProject(): Promise<unknown>;
  saveProject(project: unknown): Promise<void>;
  deleteScreenData(screenId: string): Promise<void>;
}

let _backend: FlowStorageBackend | null = null;

export function setFlowStorageBackend(b: FlowStorageBackend | null): void {
  _backend = b;
}

function requireBackend(): FlowStorageBackend {
  if (!_backend) {
    throw new Error("flowStore: backend が初期化されていません (wsBridge 未接続)");
  }
  return _backend;
}

// ─── ドラフトモード ──────────────────────────────────────────────────────

const FLOW_DRAFT_KIND = "flow";
const FLOW_DRAFT_ID = "project";
let _draftMode = false;
const _draftSaveListeners: Set<() => void> = new Set();

export function setFlowDraftMode(enabled: boolean): void {
  _draftMode = enabled;
}
export function isFlowDraftMode(): boolean {
  return _draftMode;
}
export function loadFlowDraft(): FlowProject | null {
  return loadDraft<FlowProject>(FLOW_DRAFT_KIND, FLOW_DRAFT_ID);
}
export function clearFlowDraft(): void {
  clearDraft(FLOW_DRAFT_KIND, FLOW_DRAFT_ID);
}
export function subscribeToFlowDraftSaves(cb: () => void): () => void {
  _draftSaveListeners.add(cb);
  return () => _draftSaveListeners.delete(cb);
}

// ─── localStorage 1 度きり migration キー (#923 シリーズで本体 fallback は廃止) ──

const FLOW_PROJECT_KEY = "v3-project";
const LEGACY_FLOW_PROJECT_KEY = "flow-project";
const SCREEN_DATA_PREFIX = "gjs-screen-";
const LEGACY_KEY = "gjs-designer-project";
const PROJECT_SCHEMA_REF = "../schemas/v3/harmony.v3.schema.json";

export const DEFAULT_NODE_SIZE = { width: 200, height: 100 };

function nowTs(): Timestamp {
  return new Date().toISOString() as Timestamp;
}

// ─── 業務情報のみの永続化 shape (harmony.json 用) ──────────────────────
//
// Phase 3-β: 業務情報のみで永続化する。座標 (position/size/thumbnail) は
// screen-flow-positions.json に分離する。Phase 4 で v3 Harmony (entities ネスト) に
// 完全移行する際に、本 shape は ScreenEntry / ScreenGroupEntry / ScreenTransitionEntry の
// project.entities ネスト構造へ再編する。

interface PersistedScreen {
  id: ScreenId;
  no: number;
  name: string;
  kind: ScreenKind;
  description: string;
  path: string;
  hasDesign: boolean;
  groupId?: ScreenGroupId;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

interface PersistedGroup {
  id: ScreenGroupId;
  name: string;
  color?: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

interface PersistedEdge {
  id: string;
  source: string;
  target: string;
  label: string;
  trigger: ScreenTransitionEntry["trigger"];
}

export interface LegacyFlowProject {
  version: 1;
  name: string;
  screens: PersistedScreen[];
  groups: PersistedGroup[];
  edges: PersistedEdge[];
  tables?: FlowProject["tables"];
  processFlows?: ProcessFlowMeta[];
  sequences?: FlowProject["sequences"];
  views?: FlowProject["views"];
  updatedAt: Timestamp;
}

type PersistedFlowProject = Harmony;

// ─── 合成・分解 ─────────────────────────────────────────────────────────

function defaultPositionFor(index: number): Position {
  return {
    x: 100 + index * 250,
    y: 150,
    width: DEFAULT_NODE_SIZE.width,
    height: DEFAULT_NODE_SIZE.height,
  };
}

function defaultGroupPosition(): Position {
  return { x: 0, y: 0, width: 360, height: 280 };
}

/** Persisted harmony.json + screen-flow-positions.json を UI 合成型 FlowProject に。 */
export function composeFlowProject(
  persisted: Harmony,
  layout: ScreenFlowPositions,
): FlowProject {
  const entities = persisted.entities ?? {};
  const screens: ScreenNode[] = (entities.screens ?? []).map((s, i) => {
    const pos = layout.positions[s.id] ?? defaultPositionFor(i);
    return {
      id: s.id,
      no: s.no,
      name: s.name,
      kind: (s.kind ?? "other") as ScreenKind,
      purpose: (s as { purpose?: "page" | "gadget" }).purpose,
      description: "",
      path: s.path ?? "",
      pageLayoutId: (s as { pageLayoutId?: string }).pageLayoutId as (PageLayoutId | undefined),
      maturity: (s as { maturity?: string }).maturity as (import('../types/v3').Maturity | undefined),
      position: { x: pos.x, y: pos.y },
      size: {
        width: pos.width ?? DEFAULT_NODE_SIZE.width,
        height: pos.height ?? DEFAULT_NODE_SIZE.height,
      },
      hasDesign: s.hasDesign ?? false,
      groupId: s.groupId,
      // 読めない設計のファイル (一覧を持たない形。#1829): 一覧に印を出す。保存では使わない
      ...(s.unreadable ? { unreadable: true } : {}),
      thumbnail: pos.thumbnail,
      createdAt: s.updatedAt,
      updatedAt: s.updatedAt,
    };
  });
  const groups: ScreenGroup[] = (entities.screenGroups ?? []).map((g) => {
    const pos = layout.positions[g.id] ?? defaultGroupPosition();
    return {
      id: g.id,
      name: g.name,
      color: g.color ?? pos.color,
      position: { x: pos.x, y: pos.y },
      size: {
        width: pos.width ?? 360,
        height: pos.height ?? 280,
      },
      createdAt: persisted.meta.createdAt,
      updatedAt: persisted.meta.updatedAt,
    };
  });
  const edges: ScreenEdge[] = (entities.screenTransitions ?? []).map((e) => {
    const tl = layout.transitions?.[e.id];
    return {
      id: e.id,
      source: e.sourceScreenId,
      target: e.targetScreenId,
      sourceHandle: tl?.sourceHandle,
      targetHandle: tl?.targetHandle,
      label: e.label ?? "",
      trigger: e.trigger,
    };
  });
  return {
    version: 1,
    name: persisted.meta.name,
    screens,
    groups,
    edges,
    tables: entities.tables,
    processFlows: entities.processFlows?.map((f) => ({
      ...f,
      type: (f.flowType ?? "other"),
    })),
    sequences: entities.sequences,
    views: entities.views,
    viewDefinitions: entities.viewDefinitions,
    updatedAt: persisted.meta.updatedAt,
  };
}

/**
 * UI 合成型 FlowProject を Persisted (harmony.json) と ScreenFlowPositions に分解。
 *
 * existingRaw を渡すことで、FlowProject に含まれないフィールド
 * (techStack / extensionsApplied / authoring / entities.pageLayouts / meta.id / meta.description 等) を保持する。
 * 欄を 1 つずつ書き写さず、今の内容を土台にして、画面フローが持つ欄だけを上書きする (書き写しだと、あとから増えた欄が黙って落ちる)。
 */
export function decomposeFlowProject(
  project: FlowProject,
  baseLayout: ScreenFlowPositions,
  existingRaw?: Harmony,
): { project: Harmony; layout: ScreenFlowPositions } {
  const ts = project.updatedAt || nowTs();
  const persisted: Harmony = {
    ...existingRaw,
    $schema: PROJECT_SCHEMA_REF,
    schemaVersion: "v3",
    // dataDir を既存から保持。存在しない場合は推奨デフォルト "harmony"
    dataDir: existingRaw?.dataDir ?? "harmony",
    meta: {
      ...existingRaw?.meta,
      // RFC #1284: id は kebab-case EntityId (existingRaw から保持、なければ default)
      id: (existingRaw?.meta?.id ?? "new-project") as ProjectId,
      // RFC #1284: uuid は不変識別子 (UUID v4)、existingRaw から保持、なければ generate
      uuid: (existingRaw?.meta?.uuid ?? generateUUID()) as Uuid,
      name: project.name,
      // existingRaw.meta.createdAt を保持。なければ現在時刻
      createdAt: existingRaw?.meta?.createdAt ?? ts,
      // ワークスペースの更新日時は、ワークスペースそのもの (ここでは名前) を直したときだけ進める。
      // 画面・遷移・配置の直しでは前の値のまま (別々の画面を直した 2 つの枝が、この 1 行でぶつからないように。#1827。backend の書き込みも同じ決まり)
      updatedAt: existingRaw?.meta?.updatedAt && existingRaw.meta.name === project.name ? existingRaw.meta.updatedAt : ts,
      mode: existingRaw?.meta?.mode ?? "upstream",
      maturity: existingRaw?.meta?.maturity ?? "draft",
    },
    // 今のファイルに無い欄を、空の値で足さない (変えていない保存で差分を出さない)。新しく作るときだけ空の一覧を入れる
    ...(existingRaw ? {} : { extensionsApplied: [] }),
    entities: {
      ...existingRaw?.entities,
      screens: project.screens.map((s) => {
        // existing 同 id 画面があれば、既存の不明フィールド (html 等) を保持してマージ
        const existingScreen = existingRaw?.entities?.screens?.find((es) => es.id === s.id);
        const purposeField = s.purpose !== undefined ? { purpose: s.purpose } : {};
        const pageLayoutIdField = s.pageLayoutId !== undefined ? { pageLayoutId: s.pageLayoutId } : {};
        if (existingScreen) {
          return {
            ...existingScreen,
            id: s.id,
            no: s.no,
            name: s.name,
            kind: s.kind,
            ...purposeField,
            ...(s.path || existingScreen.path !== undefined ? { path: s.path } : {}),
            ...pageLayoutIdField,
            hasDesign: s.hasDesign,
            groupId: s.groupId,
            updatedAt: s.updatedAt,
          };
        }
        return {
          id: s.id,
          no: s.no,
          name: s.name,
          kind: s.kind,
          ...purposeField,
          path: s.path,
          ...pageLayoutIdField,
          hasDesign: s.hasDesign,
          groupId: s.groupId,
          updatedAt: s.updatedAt,
        };
      }),
      screenGroups: project.groups.map((g) => ({
        ...existingRaw?.entities?.screenGroups?.find((x) => x.id === g.id),
        id: g.id,
        name: g.name,
        color: g.color,
      })),
      screenTransitions: project.edges.map((e) => {
        // 画面フローが持たない欄 (kind 等) は残す。label は画面で消せるので、今の値を土台にしない
        const { label: _label, ...rest } = existingRaw?.entities?.screenTransitions?.find((x) => x.id === e.id) ?? {} as Partial<ScreenTransitionEntry>;
        void _label;
        return {
          ...rest,
          id: e.id,
          sourceScreenId: e.source,
          targetScreenId: e.target,
          ...(e.label ? { label: e.label } : {}),
          trigger: e.trigger,
        };
      }),
      tables: project.tables,
      processFlows: project.processFlows?.map((entry) => {
        // composeFlowProject で UI 用に追加した type フィールドを除去 (unevaluatedProperties: false 対策)
        const { type: _t, ...rest } = entry as ProcessFlowMeta & { type?: unknown };
        void _t;
        return {
          ...rest,
          id: rest.id as ProcessFlowId,
          screenId: rest.screenId as ScreenId | undefined,
        };
      }),
      sequences: project.sequences,
      views: project.views,
      // viewDefinitions・pageLayouts は saveProject パスでは書き戻さない (上の ...existingRaw?.entities で、今の一覧のまま残る)
    },
  };
  for (const k of ["screenGroups", "screenTransitions"] as const) {
    if (existingRaw?.entities && existingRaw.entities[k] === undefined && !persisted.entities![k]?.length) delete persisted.entities![k];
  }

  const positions: ScreenFlowPositions["positions"] = {};
  for (const s of project.screens) {
    positions[s.id] = {
      x: s.position.x,
      y: s.position.y,
      width: s.size.width,
      height: s.size.height,
      thumbnail: s.thumbnail,
    };
  }
  for (const g of project.groups) {
    positions[g.id] = {
      x: g.position.x,
      y: g.position.y,
      width: g.size.width,
      height: g.size.height,
      color: g.color,
    };
  }

  const transitions: ScreenFlowPositions["transitions"] = {};
  for (const e of project.edges) {
    if (e.sourceHandle || e.targetHandle) {
      transitions[e.id] = {
        sourceHandle: e.sourceHandle,
        targetHandle: e.targetHandle,
      };
    }
  }

  return {
    project: persisted,
    layout: {
      ...baseLayout,
      positions,
      transitions,
      // 配置のファイルの更新日時は、作ったときの値のまま進めない (別々の箱を動かした 2 つの枝が、この 1 行でぶつからないように。#1827)
      updatedAt: baseLayout.updatedAt || nowTs(),
    },
  };
}

// ─── ローカルユーティリティ ─────────────────────────────────────────────

function createEmptyProject(): FlowProject {
  return {
    version: 1,
    name: "新規プロジェクト",
    screens: [],
    groups: [],
    edges: [],
    updatedAt: nowTs(),
  };
}

/** v1 → 内部 PersistedFlowProject へ最低限の field 補完。
 *
 * I-7 Round 2 F-4 (#1299 Codex review M-3): legacy v1 データ migration では
 * `screen.id` / `group.id` が欠落していた場合に kebab-case の fallback id を
 * 生成する (RFC #1284 / `assertEntityId` strict 化追従)。UUID 採番のままだと
 * Phase A 後の handler 経路で reject される。
 *
 * edge.id は LocalId 形式 (UUID も valid な permissive pattern) のため UUID
 * 採番を維持。
 */
function normalizeLegacyPersisted(raw: unknown): LegacyFlowProject {
  const obj = (raw ?? {}) as Record<string, unknown>;
  const screensRaw = (obj.screens as Array<Record<string, unknown>> | undefined) ?? [];
  const groupsRaw = (obj.groups as Array<Record<string, unknown>> | undefined) ?? [];
  const edgesRaw = (obj.edges as Array<Record<string, unknown>> | undefined) ?? [];

  // v1 互換: type → kind rename (まだ harmony.json に type が残っていた場合の救済)
  const screens: PersistedScreen[] = screensRaw.map((s, i) => ({
    // I-7 Round 2 F-4: 欠落時の id 補完は kebab-case `scr-<8桁>` (RFC #1284 strict 化追従)
    id: (s.id as ScreenId) ?? (generateFallbackEntityId("scr") as ScreenId),
    no: typeof s.no === "number" ? s.no : i + 1,
    name: String(s.name ?? ""),
    kind: ((s.kind as ScreenKind) ?? (s.type as ScreenKind) ?? "other") as ScreenKind,
    description: String(s.description ?? ""),
    path: String(s.path ?? ""),
    hasDesign: !!s.hasDesign,
    groupId: (s.groupId as ScreenGroupId | undefined) ?? undefined,
    createdAt: (s.createdAt as Timestamp) ?? nowTs(),
    updatedAt: (s.updatedAt as Timestamp) ?? nowTs(),
  }));
  const groups: PersistedGroup[] = groupsRaw.map((g) => ({
    // I-7 Round 2 F-4: 欠落時の id 補完は kebab-case `grp-<8桁>` (ScreenGroupId は EntityId)
    id: (g.id as ScreenGroupId) ?? (generateFallbackEntityId("grp") as ScreenGroupId),
    name: String(g.name ?? ""),
    color: (g.color as string | undefined) ?? undefined,
    createdAt: (g.createdAt as Timestamp) ?? nowTs(),
    updatedAt: (g.updatedAt as Timestamp) ?? nowTs(),
  }));
  const edges: PersistedEdge[] = edgesRaw.map((e) => ({
    // edge.id は LocalId 形式。RFC #1284 strict 化方針に沿って kebab-case fallback (`edg-<8桁>`)
    // で採番する (#1299 I-7 Round 3 G-8 / Opus fresh S2-N2)。UUID 採番のままでも LocalId pattern
    // (permissive) には合致するが、新規発番経路の表記揺れ撲滅のため統一する。
    id: String(e.id ?? generateFallbackEntityId("edg")),
    source: String(e.source ?? ""),
    target: String(e.target ?? ""),
    label: String(e.label ?? ""),
    trigger: (e.trigger as ScreenTransitionEntry["trigger"]) ?? "click",
  }));

  return {
    version: 1,
    name: String(obj.name ?? "新規プロジェクト"),
    screens,
    groups,
    edges,
    tables: obj.tables as LegacyFlowProject["tables"],
    processFlows: obj.processFlows as ProcessFlowMeta[] | undefined,
    sequences: obj.sequences as LegacyFlowProject["sequences"],
    views: obj.views as LegacyFlowProject["views"],
    updatedAt: (obj.updatedAt as Timestamp) ?? nowTs(),
  };
}

export function legacyToProject(legacy: LegacyFlowProject): Harmony {
  return {
    $schema: PROJECT_SCHEMA_REF,
    schemaVersion: "v3",
    dataDir: "harmony",
    meta: {
      // RFC #1284: id は kebab-case default、uuid を別途 UUID v4 として生成
      id: "legacy-project" as ProjectId,
      uuid: generateUUID() as Uuid,
      name: legacy.name,
      createdAt: legacy.updatedAt,
      updatedAt: legacy.updatedAt,
      mode: "upstream",
      maturity: "draft",
    },
    extensionsApplied: [],
    entities: {
      screens: legacy.screens.map((s) => ({
        id: s.id,
        no: s.no,
        name: s.name,
        kind: s.kind,
        path: s.path,
        groupId: s.groupId,
        hasDesign: s.hasDesign,
        updatedAt: s.updatedAt,
      })),
      screenGroups: legacy.groups.map((g) => ({
        id: g.id,
        name: g.name,
        color: g.color,
      })),
      screenTransitions: legacy.edges.map((e) => ({
        id: e.id as LocalId,
        sourceScreenId: e.source as ScreenId,
        targetScreenId: e.target as ScreenId,
        ...(e.label ? { label: e.label } : {}),
        trigger: e.trigger,
      })),
      tables: legacy.tables,
      processFlows: legacy.processFlows?.map((entry) => ({
        ...entry,
        id: entry.id as ProcessFlowId,
        screenId: entry.screenId as ScreenId | undefined,
      })),
      sequences: legacy.sequences,
      views: legacy.views,
    },
  };
}

/** v1/v3 persisted shape を v3 Harmony root に正規化する。 */
function normalizePersisted(raw: unknown): PersistedFlowProject {
  const obj = (raw ?? {}) as Record<string, unknown>;
  if (obj.schemaVersion === "v3" && obj.meta && typeof obj.meta === "object") {
    const project = obj as unknown as Harmony;
    return {
      ...project,
      $schema: project.$schema ?? PROJECT_SCHEMA_REF,
      entities: {
        ...project.entities,
        screens: project.entities?.screens ?? [],
        screenGroups: project.entities?.screenGroups ?? [],
        screenTransitions: project.entities?.screenTransitions ?? [],
      },
    };
  }
  return legacyToProject(normalizeLegacyPersisted(raw));
}

/** 旧 v1 (gjs-designer-project) → 新構造へマイグレーション。
 *
 * I-7 Round 2 F-4 (#1299 Codex review M-3): legacy localStorage migration の
 * screen.id を kebab-case の fallback id に変更 (RFC #1284 / `assertEntityId`
 * strict 化追従)。`SCREEN_DATA_PREFIX` 配下の design data key も新 id で書き直す。
 *
 * #1333 (2026-05-27): 既存 UUID 形式 id を含む legacy data の compat 経路は
 * **追加しない** ことを確定 (pre-release 方針、後方互換性不要)。UUID 形式 id を
 * 含む harmony.json / localStorage data は AJV (`assertValidHarmony`) で reject
 * される。手元 dev 環境に UUID-id data が残っている場合は手動で kebab-case 化
 * (`<prefix>-<short hash>` 等) して再保存する。
 */
function migrateLegacyLocalStorage(): PersistedFlowProject | null {
  const raw = localStorage.getItem(LEGACY_KEY);
  if (!raw) return null;
  // I-7 Round 2 F-4: kebab-case fallback id (`scr-<8桁>`) 採番
  const screenId = generateFallbackEntityId("scr") as ScreenId;
  const screen: PersistedScreen = {
    id: screenId,
    no: 1,
    name: "メイン画面",
    kind: "other",
    description: "既存デザインから移行",
    path: "/",
    hasDesign: true,
    createdAt: nowTs(),
    updatedAt: nowTs(),
  };
  localStorage.setItem(`${SCREEN_DATA_PREFIX}${screenId}`, raw);
  const project: LegacyFlowProject = {
    version: 1,
    name: "マイプロジェクト",
    screens: [screen],
    groups: [],
    edges: [],
    updatedAt: nowTs(),
  };
  const migrated = legacyToProject(project);
  localStorage.setItem(FLOW_PROJECT_KEY, JSON.stringify(migrated));
  return migrated;
}

function loadPersistedFromLocalStorage(): PersistedFlowProject | null {
  const raw = localStorage.getItem(FLOW_PROJECT_KEY);
  if (raw) {
    try {
      return normalizePersisted(JSON.parse(raw));
    } catch { /* 破損時は無視 */ }
  }
  const legacyRaw = localStorage.getItem(LEGACY_FLOW_PROJECT_KEY);
  if (legacyRaw) {
    try {
      const migrated = normalizePersisted(JSON.parse(legacyRaw));
      localStorage.setItem(FLOW_PROJECT_KEY, JSON.stringify(migrated));
      localStorage.removeItem(LEGACY_FLOW_PROJECT_KEY);
      return migrated;
    } catch { /* ignore */ }
  }
  return migrateLegacyLocalStorage();
}

// ─── 公開 API ────────────────────────────────────────────────────────────

function ensureProjectDefaults(project: FlowProject): FlowProject {
  if (!project.groups) project.groups = [];
  for (const s of project.screens) {
    if (s.groupId === undefined) s.groupId = undefined;
  }
  project.screens = renumber(project.screens);
  if (project.tables) project.tables = renumber(project.tables);
  if (project.processFlows) project.processFlows = renumber(project.processFlows);
  return project;
}

function hasPersistedData(project: Harmony | null | undefined): boolean {
  const entities = project?.entities;
  return !!entities &&
    ((entities.screens?.length ?? 0) > 0 ||
      (entities.tables?.length ?? 0) > 0 ||
      (entities.processFlows?.length ?? 0) > 0);
}

/**
 * プロジェクトを読み込み (harmony.json + screen-flow-positions.json 合成)。
 *
 * !!! データ消失バグ修正 (2026-04-22) !!!
 * 以前は backend.loadProject() が null を返した場合、createEmptyProject() を
 * 即座に backend に書き戻していた。これが race condition でデータ消失を引き起こしていたため
 * 今後は null を受け取っても backend への書き戻しは行わない。
 */
/** 同時に出た loadProject の backend への問い合わせを 1 回にまとめる (utils/sharedInflight.ts) */
const readProjectShared = shareInflight(() => requireBackend().loadProject());

export async function loadProject(): Promise<FlowProject> {
  const backend = requireBackend();
  // harmony.json と画面フローの位置は互いに依らないので、同時に問い合わせる (#1698)。
  // 順に待つと、一覧を開くたびに backend への往復が 2 回直列に並び、負荷の高いときに表示が遅れる。
  // 位置を使わない枝 (harmony.json も救済するデータも無い) では待たないので、失敗は使う枝で受ける
  const layoutPending = loadScreenFlowPositionsWithBase();
  layoutPending.catch(() => undefined);
  const data = await readProjectShared();
  if (data) {
    const persisted = normalizePersisted(data);
    if (!((data as Record<string, unknown>).schemaVersion === "v3")) {
      // AJV validation: schema 違反があれば migration 書き戻しを中断し例外を投げる (#836)
      assertValidHarmony(persisted);
      await backend.saveProject(persisted);
    }
    const { layout, base: positionsBase } = await layoutPending;
    // 読んだときの一覧の写し (保存のとき backend へ添える。読んだときから変えた所だけが設計のファイルへ書かれる #1829)。
    // 画面フローの配置も、読んだときの全体を添える (読んだときから動かした箱・線だけが書かれる #1831)
    return { ...ensureProjectDefaults(composeFlowProject(persisted, layout)), registryBase: snapshotEntityLists(data), ...(positionsBase ? { positionsBase } : {}) };
  }
  // backend が空応答の場合のみ、旧 localStorage データを 1 度きり救済して backend に書き戻す
  const local = loadPersistedFromLocalStorage();
  if (local && hasPersistedData(local)) {
    // localStorage 側に保存されている screen-flow-positions も合わせて backend に migrate する。
    // 業務情報のみを backend に書き写し、座標を localStorage に置いたままにすると
    // 次回ロード時に backend layout (空) で localStorage layout を上書きしてしまうため。
    const { layout } = await layoutPending;
    try {
      // AJV validation: schema 違反があれば localStorage→backend migration 書き戻しを中断し例外を投げる (#836)
      assertValidHarmony(local);
      await backend.saveProject(local);
      if (Object.keys(layout.positions).length > 0 || Object.keys(layout.transitions ?? {}).length > 0) {
        await saveScreenFlowPositions(layout);
      }
      uiInfo("load", "flowStore: Migrated project (and screen-flow-positions) from localStorage to file");
    } catch (e) {
      console.warn("[flowStore] migration save failed, returning local without persist", e);
    }
    return ensureProjectDefaults(composeFlowProject(local, layout));
  }
  return createEmptyProject();
}

/**
 * プロジェクトの生 Harmony 定義を読み込む (techStack.designer.cssFramework 等の参照用)。
 * FlowProject へ合成する loadProject() とは異なり、harmony.json の raw shape を返す。
 * techStack field は FlowProject には含まれないため、本関数で取得する (#793 子 5 / #826)。
 */
export async function loadRawProject(): Promise<Harmony> {
  const data = await readProjectShared();
  // 読んだときの一覧の写しを付ける (saveRawProject へ渡すと backend へ添えて送る。#1829)
  if (data) return attachEntityListsBase(normalizePersisted(data), snapshotEntityLists(data));
  // backend が空応答の場合のみ、旧 localStorage データを 1 度きり救済として読み出す
  const local = loadPersistedFromLocalStorage();
  if (local) return local;
  return normalizePersisted({});
}

/**
 * raw Harmony を直接永続化する。
 * FlowProject には含まれないフィールド (entities.viewDefinitions 等) を保存する専用関数。
 * AJV validation は行わない (draft-state policy により schema 違反でも保存可能)。
 */
export async function saveRawProject(raw: Harmony): Promise<void> {
  await requireBackend().saveProject(raw);
}

/**
 * project.techStack を更新して永続化する (#826)。
 * FlowProject には techStack フィールドがないため、raw Harmony を直接 patch する専用関数。
 */
export async function saveTechStack(techStack: Harmony["techStack"]): Promise<void> {
  const raw = await loadRawProject();
  const patched: Harmony = { ...raw, techStack };
  // AJV validation: schema 違反があれば保存を中断し例外を投げる (#835)
  assertValidHarmony(patched);
  await requireBackend().saveProject(patched);
}

async function persistFlowProject(project: FlowProject): Promise<void> {
  const baseLayout = await loadScreenFlowPositions();
  // 既存 raw を読み込んで round-trip preservation に使う (#835)
  // 読めないときは保存を止める (土台が無いまま書くと、技術スタックやページレイアウトの一覧などを消してしまう)
  const existingRaw = await loadRawProject();
  const { project: persisted, layout } = decomposeFlowProject(project, baseLayout, existingRaw);
  // 読んだときの写しは、この画面フローを読んだときのもの (いま読み直した existingRaw のものではない)。無ければ添えない (backend はファイルの値を正とする)
  delete (persisted as unknown as Record<symbol, unknown>)[ENTITY_LISTS_BASE];
  attachEntityListsBase(persisted, project.registryBase);
  // AJV validation: schema 違反があれば保存を中断し例外を投げる (#835)
  assertValidHarmony(persisted);
  await requireBackend().saveProject(persisted);
  // 保存した一覧を、次の保存の「読んだときの値」にする
  project.registryBase = snapshotEntityLists(persisted);
  // 配置は、読んだときの全体から変えた所だけを書く (#1831)。保存した全体を、次の保存の「読んだときの値」にする
  await saveScreenFlowPositions(layout, project.positionsBase);
  project.positionsBase = structuredClone(layout);
}

/**
 * プロジェクトを保存 (draftMode 有効時は localStorage の draft に書き込む)。
 *
 * !!! データ消失防止ガード (2026-04-22) !!!
 */
export async function saveProject(project: FlowProject): Promise<void> {
  readProjectShared.invalidate(); // 進行中の読み出しは、保存前の内容なので、保存のあとの呼び出しでは使わない
  project.updatedAt = nowTs();
  if (_draftMode) {
    saveDraft(FLOW_DRAFT_KIND, FLOW_DRAFT_ID, project);
    _draftSaveListeners.forEach((cb) => cb());
    return;
  }
  const backend = requireBackend();
  const isProjectEmpty =
    (project.screens?.length ?? 0) === 0 &&
    (project.tables?.length ?? 0) === 0 &&
    (project.processFlows?.length ?? 0) === 0;
  if (isProjectEmpty) {
    try {
      const currentRaw = await backend.loadProject();
      const current = currentRaw ? normalizePersisted(currentRaw) : null;
      const hasExistingData = hasPersistedData(current);
      if (hasExistingData) {
        console.warn(
          "[flowStore] saveProject canceled: refusing to overwrite non-empty file with empty project (data-loss guard)",
        );
        return;
      }
    } catch {
      /* read 失敗は書き込みを続行 */
    }
  }
  await persistFlowProject(project);
}

/**
 * ドラフトを介さず必ず永続化する (明示的保存ボタン用)。
 * opts.overwrite (上書き確認で「上書きする」を選んだとき): 画面の遷移と配置は、読んだときの値を添えずに、渡した全体で置き換える (#1831。規約・ER 図の上書きと同じ)
 */
export async function persistProject(project: FlowProject, opts: { overwrite?: boolean } = {}): Promise<void> {
  if (opts.overwrite) {
    project.positionsBase = undefined;
    if (project.registryBase) {
      const { screenTransitions: _drop, ...rest } = project.registryBase;
      void _drop;
      project.registryBase = rest;
    }
  }
  project.updatedAt = nowTs();
  const backend = requireBackend();
  const isProjectEmpty =
    (project.screens?.length ?? 0) === 0 &&
    (project.tables?.length ?? 0) === 0 &&
    (project.processFlows?.length ?? 0) === 0;
  if (isProjectEmpty) {
    try {
      const currentRaw = await backend.loadProject();
      const current = currentRaw ? normalizePersisted(currentRaw) : null;
      const hasExistingData = hasPersistedData(current);
      if (hasExistingData) {
        console.warn(
          "[flowStore] persistProject canceled: refusing to overwrite non-empty file with empty project (data-loss guard)",
        );
        return;
      }
    } catch {
      /* read 失敗は書き込みを続行 */
    }
  }
  await persistFlowProject(project);
  clearDraft(FLOW_DRAFT_KIND, FLOW_DRAFT_ID);
}

/** 画面を追加するときの省略可能オプション。 */
export interface AddScreenOptions {
  path?: string;
  position?: { x: number; y: number };
  /** Screen 用途種別 (RFC #1021)。省略時は 'page' 相当。 */
  purpose?: "page" | "gadget";
  /**
   * RFC #1284 / #1297 I-5: kebab-case Screen id を明示指定する (UI 創成ダイアログ / Codex 経由 MCP / duplicate)。
   * 省略時は `scr-<8桁>` の fallback id を採番する。
   */
  id?: string;
}

/** 画面を追加。 */
export async function addScreen(
  project: FlowProject,
  name: string,
  kind: ScreenKind,
  opts?: AddScreenOptions,
): Promise<ScreenNode> {
  // RFC #1284 / #1297 I-5: UI 創成ダイアログ / mcpBridge / duplicate path から
  // kebab-case id が opts.id 経由で渡される。渡されない programmatic path は fallback。
  // 空文字 / whitespace-only も fallback に流す (S-1 defense-in-depth)。
  const id = ((opts?.id && opts.id.trim()) || generateFallbackEntityId("scr")) as ScreenId;
  const screen: ScreenNode = {
    id,
    no: nextNo(project.screens),
    name,
    kind,
    purpose: opts?.purpose,
    description: "",
    path: opts?.path ?? "",
    position: opts?.position ?? { x: 100 + project.screens.length * 250, y: 150 },
    size: { ...DEFAULT_NODE_SIZE },
    hasDesign: false,
    createdAt: nowTs(),
    updatedAt: nowTs(),
  };
  project.screens.push(screen);
  project.screens = renumber(project.screens);
  await saveProject(project);
  return screen;
}

/** 画面メタを更新。 */
export async function updateScreen(
  project: FlowProject,
  screenId: string,
  patch: Partial<Pick<ScreenNode, "name" | "kind" | "description" | "path" | "position" | "size" | "pageLayoutId" | "purpose">>,
): Promise<ScreenNode | null> {
  const screen = project.screens.find((s) => s.id === screenId);
  if (!screen) return null;
  // RFC #1021 pl-6:
  //   - Sonnet review Should-fix: undefined を patch に持つ keys は Object.assign で
  //     「明示的に undefined を書く」動作になり、既存値 (例: purpose='gadget') を消す。undefined は除外する。
  //   - Codex 2nd review Should-fix: null は **明示的な解除 marker** として扱い、
  //     対象 field を screen から delete する (pageLayoutId 解除等)。
  const cleanedPatch: Record<string, unknown> = {};
  const fieldsToDelete: string[] = [];
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (v === null) {
      fieldsToDelete.push(k);
      continue;
    }
    cleanedPatch[k] = v;
  }
  Object.assign(screen, cleanedPatch, { updatedAt: nowTs() });
  for (const k of fieldsToDelete) {
    delete (screen as unknown as Record<string, unknown>)[k];
  }
  await saveProject(project);
  return screen;
}

/** 画面を削除 (関連エッジ + デザインデータ + screen-flow-positions.positions も削除)。 */
export async function removeScreen(project: FlowProject, screenId: string): Promise<boolean> {
  const idx = project.screens.findIndex((s) => s.id === screenId);
  if (idx === -1) return false;
  project.screens.splice(idx, 1);
  project.screens = renumber(project.screens);
  project.edges = project.edges.filter((e) => e.source !== screenId && e.target !== screenId);
  await requireBackend().deleteScreenData(screenId);
  await saveProject(project);
  // 念のため screen-flow-positions 側からも明示削除 (project.screens にもう存在しないので
  // decomposeFlowProject で positions[id] は再構築されないが、過去 layout の残骸を確実に消す)
  // いま読んだ全体を base に添える (消した 1 つだけが書かれる。#1831)
  const { layout: baseLayout, base: readBase } = await loadScreenFlowPositionsWithBase();
  const cleared = layoutRemovePosition(baseLayout, screenId);
  if (cleared !== baseLayout) {
    await saveScreenFlowPositions(cleared, readBase);
  }
  return true;
}

/** エッジを追加。
 * RFC #1284 / #1332: ScreenTransitionEntry.id は schema (harmony.v3) で LocalId 規範。
 * 新しい id は `<遷移元>--<遷移先>` (同じ組の 2 つ目から `--2` …)。今ある id (サンプルの 'tr-search-to-cart' など) は変えない。 */
export async function addEdge(
  project: FlowProject,
  source: string,
  target: string,
  label: string,
  trigger: ScreenTransitionEntry["trigger"] = "click",
  sourceHandle?: string,
  targetHandle?: string,
): Promise<ScreenEdge> {
  // id は遷移元と遷移先から作る (LocalId。2 つの枝で足しても同じ id にならない。#1827。backend の add_edge と同じ)
  const newEdgeId = newScreenTransitionId(source, target, project.edges.map((e) => String(e.id))) as LocalId;
  const edge: ScreenEdge = {
    id: newEdgeId,
    source: source as ScreenId,
    target: target as ScreenId,
    sourceHandle,
    targetHandle,
    label,
    trigger,
  };
  project.edges.push(edge);
  await saveProject(project);
  return edge;
}

/** エッジを更新。 */
export async function updateEdge(
  project: FlowProject,
  edgeId: string,
  patch: Partial<Pick<ScreenEdge, "label" | "trigger" | "sourceHandle" | "targetHandle">>,
): Promise<ScreenEdge | null> {
  const edge = project.edges.find((e) => e.id === edgeId);
  if (!edge) return null;
  Object.assign(edge, patch);
  await saveProject(project);
  return edge;
}

/** エッジを削除。 */
export async function removeEdge(project: FlowProject, edgeId: string): Promise<boolean> {
  const idx = project.edges.findIndex((e) => e.id === edgeId);
  if (idx === -1) return false;
  project.edges.splice(idx, 1);
  await saveProject(project);
  // いま読んだ全体を base に添える (消した 1 つだけが書かれる。#1831)
  const { layout: baseLayout, base: readBase } = await loadScreenFlowPositionsWithBase();
  const cleared = layoutRemoveTransition(baseLayout, edgeId);
  if (cleared !== baseLayout) {
    await saveScreenFlowPositions(cleared, readBase);
  }
  return true;
}

/** 画面のサムネイルを更新 (ScreenFlowPositions.positions[id].thumbnail に格納)。 */
export async function updateScreenThumbnail(
  project: FlowProject,
  screenId: string,
  thumbnail: string,
): Promise<void> {
  const screen = project.screens.find((s) => s.id === screenId);
  if (!screen) return;
  screen.thumbnail = thumbnail;
  screen.updatedAt = nowTs();
  await saveProject(project);
}

/** 画面のデザインデータ有無を更新。 */
export async function markScreenHasDesign(
  project: FlowProject,
  screenId: string,
  has: boolean,
): Promise<void> {
  const screen = project.screens.find((s) => s.id === screenId);
  if (screen && screen.hasDesign !== has) {
    screen.hasDesign = has;
    await saveProject(project);
  }
}

/** 画面が存在するか。 */
export function screenExists(project: FlowProject, screenId: string): boolean {
  return project.screens.some((s) => s.id === screenId);
}

// ─── グループ操作 ──────────────────────────────────────────────────────

/** グループを追加。
 *
 * I-7 Round 2 F-4 (#1299 Codex review M-3): ScreenGroupEntry.id schema は EntityId
 * (kebab-case) のため、UUID 採番から `grp-<8桁>` の fallback 採番に変更。
 */
export async function addGroup(
  project: FlowProject,
  name: string,
  position: { x: number; y: number },
): Promise<ScreenGroup> {
  const group: ScreenGroup = {
    id: generateFallbackEntityId("grp") as ScreenGroupId,
    name,
    position,
    size: { width: 360, height: 280 },
    createdAt: nowTs(),
    updatedAt: nowTs(),
  };
  project.groups.push(group);
  await saveProject(project);
  return group;
}

/** グループを更新。 */
export async function updateGroup(
  project: FlowProject,
  groupId: string,
  patch: Partial<Pick<ScreenGroup, "name" | "position" | "size" | "color">>,
): Promise<ScreenGroup | null> {
  const group = project.groups.find((g) => g.id === groupId);
  if (!group) return null;
  Object.assign(group, patch, { updatedAt: nowTs() });
  await saveProject(project);
  return group;
}

/** グループを削除 (所属画面は ungrouped に戻す)。 */
export async function removeGroup(project: FlowProject, groupId: string): Promise<boolean> {
  const idx = project.groups.findIndex((g) => g.id === groupId);
  if (idx === -1) return false;
  project.groups.splice(idx, 1);
  for (const s of project.screens) {
    if ((s.groupId as string | undefined) === groupId) {
      s.groupId = undefined;
    }
  }
  await saveProject(project);
  // いま読んだ全体を base に添える (消した 1 つだけが書かれる。#1831)
  const { layout: baseLayout, base: readBase } = await loadScreenFlowPositionsWithBase();
  const cleared = layoutRemovePosition(baseLayout, groupId);
  if (cleared !== baseLayout) {
    await saveScreenFlowPositions(cleared, readBase);
  }
  return true;
}

/** 画面をグループに割り当て (undefined でグループ解除)。 */
export async function assignScreenGroup(
  project: FlowProject,
  screenId: string,
  groupId: ScreenGroupId | undefined,
): Promise<void> {
  const screen = project.screens.find((s) => s.id === screenId);
  if (!screen) return;
  screen.groupId = groupId;
  screen.updatedAt = nowTs();
  await saveProject(project);
}

// ─── エクスポート / インポート ──────────────────────────────────────────

export function exportProjectJSON(project: FlowProject): string {
  return JSON.stringify(project, null, 2);
}

export async function importProjectJSON(json: string): Promise<FlowProject> {
  const parsed = JSON.parse(json) as FlowProject;
  if (parsed.version !== 1 || !Array.isArray(parsed.screens) || !Array.isArray(parsed.edges)) {
    throw new Error("不正なプロジェクトファイルです");
  }
  const current = await loadProject();
  const backend = requireBackend();
  for (const s of current.screens) {
    await backend.deleteScreenData(s.id);
  }
  await saveProject(parsed);
  return parsed;
}

// ─── Mermaid 生成 ───────────────────────────────────────────────────────

function mermaidEscape(text: string): string {
  return text.replace(/"/g, "#quot;").replace(/[[\](){}]/g, "");
}

export function generateMermaid(project: FlowProject): string {
  if (project.screens.length === 0) return "flowchart TD\n  empty[画面なし]";

  const lines: string[] = ["flowchart TD"];
  const idMap = new Map<string, string>();
  project.screens.forEach((s, i) => idMap.set(s.id, `S${i}`));

  for (const s of project.screens) {
    const sid = idMap.get(s.id)!;
    const label = mermaidEscape(s.name);
    const sub = s.path ? `<br/>${mermaidEscape(s.path)}` : "";
    const kindLabel = SCREEN_KIND_LABELS[s.kind] ?? s.kind;
    lines.push(`    ${sid}["${label}${sub}<br/><small>${kindLabel}</small>"]`);
  }
  for (const e of project.edges) {
    const src = idMap.get(e.source);
    const tgt = idMap.get(e.target);
    if (!src || !tgt) continue;
    const edgeLabel = e.label ? mermaidEscape(e.label) : (TRIGGER_LABELS[e.trigger] ?? "");
    if (edgeLabel) {
      lines.push(`    ${src} -->|${edgeLabel}| ${tgt}`);
    } else {
      lines.push(`    ${src} --> ${tgt}`);
    }
  }
  return lines.join("\n");
}

export function generateFlowMarkdown(project: FlowProject): string {
  const mermaid = generateMermaid(project);
  const screenRows = project.screens.map((s) => {
    const kind = SCREEN_KIND_LABELS[s.kind] ?? s.kind;
    const desc = s.description.replace(/\|/g, "\\|").replace(/\n/g, " ");
    return `| ${s.name} | ${kind} | ${s.path || "—"} | ${desc || "—"} | ${s.hasDesign ? "✓" : "—"} |`;
  });
  const edgeRows = project.edges.map((e) => {
    const src = project.screens.find((s) => s.id === e.source)?.name ?? e.source;
    const tgt = project.screens.find((s) => s.id === e.target)?.name ?? e.target;
    const trigger = TRIGGER_LABELS[e.trigger] ?? e.trigger;
    return `| ${src} | → | ${tgt} | ${e.label || "—"} | ${trigger} |`;
  });

  return [
    `# ${project.name} — 画面フロー図`,
    "",
    "```mermaid",
    mermaid,
    "```",
    "",
    "## 画面一覧",
    "",
    "| 画面名 | 種別 | URL | 説明 | デザイン |",
    "|--------|------|-----|------|----------|",
    ...screenRows,
    "",
    "## 遷移一覧",
    "",
    "| 遷移元 | | 遷移先 | ラベル | トリガー |",
    "|--------|---|--------|--------|----------|",
    ...edgeRows,
    "",
    `> 生成日時: ${new Date().toLocaleString("ja-JP")}`,
    "",
  ].join("\n");
}
