// #1186 Phase 2-C: types/action → types/v3 移行 (ProcessFlowType/StepType は v3 で ProcessFlowKind/StepKind に rename)
import { mcpBridge } from "../mcp/mcpBridge";
import type {
  ActionDefinition,
  ActionTrigger,
  ProcessFlow,
  ProcessFlowKind as ProcessFlowType,
  Step,
  StepKind as StepType,
} from "../types/v3";
import type { ProcessFlowId, ScreenId, SemVer, Timestamp, Uuid } from "../types/v3";
import type { ProcessFlowMeta as FlowProcessFlowMeta } from "../types/flow";
import { migrateProcessFlow, PROCESS_FLOW_V3_SCHEMA_REF } from "../utils/actionMigration";
import { generateUUID } from "../utils/uuid";
import { generateFallbackEntityId } from "../utils/entityIdSuggestion";
import { nextLocalId, collectAllProcessFlowLocalIds } from "../utils/localIdGenerator";
import { nextNo, renumber } from "../utils/listOrder";
import { loadProject, saveProject } from "./flowStore";

export interface ProcessFlowStorageBackend {
  loadProcessFlow(id: string): Promise<unknown>;
  /** createOnly: 新しく作るときだけ書く (同じ ID がサーバにあれば `[entity-exists]` で断られる。作成の窓が使う #1763) */
  saveProcessFlow(id: string, data: unknown, opts?: { createOnly?: boolean }): Promise<void>;
  deleteProcessFlow(id: string): Promise<void>;
  listProcessFlows(): Promise<unknown>;
}

let _backend: ProcessFlowStorageBackend | null = null;

export function setProcessFlowStorageBackend(b: ProcessFlowStorageBackend | null): void {
  _backend = b;
}

function requireBackend(): ProcessFlowStorageBackend {
  if (!_backend) {
    throw new Error("processFlowStore: backend が初期化されていません (wsBridge 未接続)");
  }
  return _backend;
}

function now(): Timestamp {
  return new Date().toISOString() as Timestamp;
}

export async function listProcessFlows(): Promise<FlowProcessFlowMeta[]> {
  const project = await loadProject();
  return (project.processFlows ?? []) as FlowProcessFlowMeta[];
}

export async function loadProcessFlow(id: string): Promise<ProcessFlow | null> {
  const data = await requireBackend().loadProcessFlow(id);
  if (!data) return null;
  const migrated = migrateProcessFlow(data);
  // uuid 補完は backend (readEntityAndEnsureUuid) 責務。frontend では補完しない。
  return migrated;
}

/** 全処理フローを、1 回の問い合わせでまとめて読む (一覧の検査用。1 件ずつ尋ねない)。id → 処理フロー */
export async function loadAllProcessFlows(): Promise<Map<string, ProcessFlow>> {
  const all = await mcpBridge.request("loadAllProcessFlows") as unknown[] | null;
  const out = new Map<string, ProcessFlow>();
  for (const raw of all ?? []) {
    if (!raw || typeof raw !== "object") continue;
    const flow = migrateProcessFlow(raw as ProcessFlow);
    const id = (flow as { meta?: { id?: string } }).meta?.id;
    if (id) out.set(id, flow);
  }
  return out;
}

export async function saveProcessFlow(group: ProcessFlow, opts?: { createOnly?: boolean }): Promise<void> {
  const v3 = migrateProcessFlow(group);
  v3.$schema = PROCESS_FLOW_V3_SCHEMA_REF;
  v3.meta.updatedAt = now();

  await requireBackend().saveProcessFlow(v3.meta.id, v3, opts);

  await syncProcessFlowMeta(v3);
}

export async function createProcessFlow(
  name: string,
  type: ProcessFlowType,
  screenId?: string,
  description?: string,
  opts?: { id?: string; createOnly?: boolean },
): Promise<ProcessFlow> {
  // RFC #1284 / #1297 I-5: UI 創成ダイアログから kebab-case id が渡される。
  // 渡されない programmatic path (mcpBridge legacy / test 等) は fallback。
  // 空文字 / whitespace-only も fallback に流す (S-1 defense-in-depth)。
  const id = ((opts?.id && opts.id.trim()) || generateFallbackEntityId("flow")) as ProcessFlowId;
  const ts = now();
  const group: ProcessFlow = {
    $schema: PROCESS_FLOW_V3_SCHEMA_REF,
    meta: {
      id,
      // RFC #1284: uuid は不変識別子 (UUID v4)、創成時に生成
      uuid: generateUUID() as Uuid,
      name,
      flowType: type,
      screenId: screenId as ScreenId | undefined,
      description: description ?? "",
      version: "1.0.0" as SemVer,
      maturity: "draft",
      mode: "upstream",
      createdAt: ts,
      updatedAt: ts,
    },
    actions: [],
  };
  await saveProcessFlow(group, opts?.createOnly ? { createOnly: true } : undefined);
  return group;
}

export async function deleteProcessFlow(id: string): Promise<void> {
  await requireBackend().deleteProcessFlow(id);

  const project = await loadProject();
  if (project.processFlows) {
    project.processFlows = renumber(project.processFlows.filter((a) => a.id !== id));
    await saveProject(project);
  }
}

export async function reorderProcessFlows(fromIndex: number, toIndex: number): Promise<void> {
  const project = await loadProject();
  if (!project.processFlows) return;
  if (fromIndex < 0 || toIndex < 0) return;
  if (fromIndex >= project.processFlows.length || toIndex >= project.processFlows.length) return;
  if (fromIndex === toIndex) return;
  const [moved] = project.processFlows.splice(fromIndex, 1);
  project.processFlows.splice(toIndex, 0, moved);
  project.processFlows = renumber(project.processFlows);
  await saveProject(project);
}

// #1332 Codex 10 巡目 M1: Action.id は LocalId (schema 規範 `act-NNN`, 3 桁 padding) 採番。
// 旧 UUID 採番は schema 違反 (Action.id: LocalId)。group context で既存 ID 集合を確保し、
// kebab-case `act-001` / `act-002` ... を採番する。backend `nextLocalId` と semantics 整合。
export function addAction(group: ProcessFlow, name: string, trigger: ActionTrigger): ActionDefinition {
  const existingIds = collectAllProcessFlowLocalIds(group);
  const action: ActionDefinition = {
    id: nextLocalId(existingIds, "act", 3) as never,
    name,
    trigger,
    steps: [],
  };
  group.actions.push(action);
  return action;
}

export function removeAction(group: ProcessFlow, actionId: string): void {
  const idx = group.actions.findIndex((a) => a.id === actionId);
  if (idx >= 0) group.actions.splice(idx, 1);
}

// #1145 Phase-3 N-4: 引数名を v3 統一規範 (`kind` discriminator) に合わせて
// legacy `type` から `kind` にリネーム。createDefaultStep / addSubStep も同様。
// #1332 Codex 10 巡目 M1: id 採番を LocalId (schema 規範 `step-NN`) に変更。
// 衝突回避のため group (ProcessFlow) を任意で受ける。未指定時は action ローカル衝突のみ回避。
export function addStep(
  action: ActionDefinition,
  kind: StepType,
  insertIndex?: number,
  group?: ProcessFlow,
): Step {
  const existingIds = group
    ? collectAllProcessFlowLocalIds(group)
    : collectStepIdsFromActionSubtree(action);
  const step = createDefaultStep(kind, existingIds);
  if (insertIndex !== undefined && insertIndex >= 0 && insertIndex <= action.steps.length) {
    action.steps.splice(insertIndex, 0, step);
  } else {
    action.steps.push(step);
  }
  return step;
}

export function removeStep(action: ActionDefinition, stepId: string): void {
  const idx = action.steps.findIndex((s) => s.id === stepId);
  if (idx >= 0) action.steps.splice(idx, 1);
}

export function moveStep(action: ActionDefinition, fromIndex: number, toIndex: number): void {
  if (fromIndex < 0 || fromIndex >= action.steps.length) return;
  if (toIndex < 0 || toIndex >= action.steps.length) return;
  const [step] = action.steps.splice(fromIndex, 1);
  action.steps.splice(toIndex, 0, step);
}

/**
 * 親の配下に工程を追加する。繰り返し・トランザクションは、本体 (`steps`) の末尾へ (従来どおり)。
 * それ以外の種類は `subSteps` へ (docs/spec/process-flow-substeps.md)。
 */
export function addSubStep(parentStep: Step, kind: StepType, group?: ProcessFlow): Step {
  const existingIds = group
    ? collectAllProcessFlowLocalIds(group)
    : collectStepIdsFromActionSubtree({ id: "_tmp" as never, name: "", trigger: "click", steps: [parentStep] });
  const step = createDefaultStep(kind, existingIds);
  if (parentStep.kind === "loop" || parentStep.kind === "transactionScope") {
    const body = parentStep as Step & { steps?: Step[] };
    if (!Array.isArray(body.steps)) body.steps = [];
    body.steps.push(step);
    return step;
  }
  if (!Array.isArray(parentStep.subSteps)) parentStep.subSteps = [];
  parentStep.subSteps.push(step);
  return step;
}

export function removeSubStep(parentStep: Step, subStepId: string): void {
  if (!parentStep.subSteps) return;
  const idx = parentStep.subSteps.findIndex((s) => s.id === subStepId);
  if (idx >= 0) parentStep.subSteps.splice(idx, 1);
  if (parentStep.subSteps.length === 0) delete parentStep.subSteps;
}

/**
 * Action subtree (steps[]) から既存 LocalId を再帰収集する。
 * group context が無い場合の fallback 用 (#1332 Codex 10 巡目 M1)。
 */
function collectStepIdsFromActionSubtree(action: ActionDefinition): Set<string> {
  return collectAllProcessFlowLocalIds({ actions: [action] });
}

// #1332 Codex 10 巡目 M1: createDefaultStep は内部 step.id / branch.id を schema 規範
// (Step.id / Branch.id: LocalId) で採番する。group 経由で全体衝突回避するため、
// 既存 ID 集合を `existingIds` に渡す (省略時は空集合 = 単発初期化用)。
export function createDefaultStep(kind: StepType, existingIds?: Set<string>): Step {
  const ids = existingIds ?? new Set<string>();
  const stepId = nextLocalId(ids, "step", 2);
  // 採番された step.id を ids に登録して branch.id 衝突回避 (連番)
  ids.add(stepId);
  const base = { id: stepId as never, kind, description: "" };
  let step: Step;
  switch (kind) {
    case "validation":
      // #1221: fieldErrorsVar は schema-level で必須 (旧 '@fieldErrors' 暗黙束縛廃止)。
      // 新規 step は慣習名 'fieldErrors' で生成し、複数 validation step が並ぶ場合は user が rename。
      step = { ...base, kind: "validation", conditions: "", fieldErrorsVar: "fieldErrors" as never, inlineBranch: { ok: [], ng: [] } }; break;
    case "dbAccess":
      step = { ...base, kind: "dbAccess", tableId: "" as never, operation: "SELECT" }; break;
    case "externalSystem":
      step = { ...base, kind: "externalSystem", systemRef: "" as never }; break;
    case "commonProcess":
      step = { ...base, kind: "commonProcess", refId: "" as never }; break;
    case "screenTransition":
      step = { ...base, kind: "screenTransition", targetScreenId: "" as never }; break;
    case "displayUpdate":
      step = { ...base, kind: "displayUpdate", target: "" }; break;
    case "branch": {
      // #1332 Codex 10 巡目 M1: Branch.id は schema 規範 (LocalId, `br-NN`) で採番。
      const brA = nextLocalId(ids, "br", 2);
      ids.add(brA);
      const brB = nextLocalId(ids, "br", 2);
      ids.add(brB);
      step = {
        ...base,
        kind: "branch",
        branches: [
          { id: brA as never, code: "A", condition: { kind: "expression", expression: "" }, steps: [] },
          { id: brB as never, code: "B", condition: { kind: "expression", expression: "" }, steps: [] },
        ],
      }; break;
    }
    case "loop":
      step = { ...base, kind: "loop", loopKind: "count", steps: [] }; break;
    case "loopBreak":
      step = { ...base, kind: "loopBreak" }; break;
    case "loopContinue":
      step = { ...base, kind: "loopContinue" }; break;
    case "jump":
      step = { ...base, kind: "jump", jumpTo: "" as never }; break;
    case "compute":
      step = { ...base, kind: "compute", expression: "" }; break;
    case "return":
      step = { ...base, kind: "return" }; break;
    case "log":
      step = { ...base, kind: "log", level: "info", message: "" }; break;
    case "audit":
      step = { ...base, kind: "audit", action: "" }; break;
    case "workflow":
      step = { ...base, kind: "workflow", pattern: "approval-sequential", approvers: [], quorum: { type: "any" } }; break;
    case "transactionScope":
      step = { ...base, kind: "transactionScope", isolationLevel: "READ_COMMITTED", propagation: "REQUIRED", steps: [] }; break;
    case "eventPublish":
      step = { ...base, kind: "eventPublish", topic: "" as never }; break;
    case "eventSubscribe":
      step = { ...base, kind: "eventSubscribe", topic: "" as never }; break;
    case "closing":
      step = { ...base, kind: "closing", period: "monthly" }; break;
    case "cdc":
      step = { ...base, kind: "cdc", tableIds: [], captureMode: "incremental", destination: { kind: "auditLog", auditAction: "" } }; break;
    case "extension":
      step = { ...base, kind: "legacy:OtherStep", config: {} } as Step; break;
    default:
      // extension steps with namespace:StepName kind (ExtensionStep)
      step = { ...base, config: {} } as Step; break;
  }
  return step;
}

function countGroupNotes(group: ProcessFlow): number {
  let count = group.authoring?.notes?.length ?? 0;
  const visit = (steps: Step[]) => {
    for (const s of steps) {
      count += s.notes?.length ?? 0;
      if (s.subSteps) visit(s.subSteps);
      if (s.kind === "branch") {
        const branch = s as Step & { branches: { steps: Step[] }[]; elseBranch?: { steps: Step[] } };
        for (const b of branch.branches) visit(b.steps);
        if (branch.elseBranch) visit(branch.elseBranch.steps);
      }
      if (s.kind === "loop") visit((s as Step & { steps: Step[] }).steps);
      if (s.kind === "transactionScope") {
        const tx = s as Step & { steps: Step[]; onCommit?: Step[]; onRollback?: Step[] };
        visit(tx.steps);
        if (tx.onCommit) visit(tx.onCommit);
        if (tx.onRollback) visit(tx.onRollback);
      }
    }
  };
  for (const a of group.actions) visit(a.steps);
  return count;
}

async function syncProcessFlowMeta(group: ProcessFlow): Promise<void> {
  const project = await loadProject();
  if (!project.processFlows) project.processFlows = [];

  const idx = project.processFlows.findIndex((a) => a.id === group.meta.id);
  const meta: FlowProcessFlowMeta = {
    id: group.meta.id as ProcessFlowId,
    no: idx >= 0 ? project.processFlows[idx].no : nextNo(project.processFlows),
    name: group.meta.name,
    flowType: group.meta.flowType,
    screenId: group.meta.screenId as ScreenId | undefined,
    actionCount: group.actions.length,
    updatedAt: group.meta.updatedAt as Timestamp,
    maturity: group.meta.maturity,
    notesCount: countGroupNotes(group),
  };

  if (idx >= 0) project.processFlows[idx] = meta;
  else project.processFlows.push(meta);
  project.processFlows = renumber(project.processFlows);
  await saveProject(project);
}
