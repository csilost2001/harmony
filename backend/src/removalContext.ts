/**
 * 消す直前の控え (#1798)。設計のファイルを消す直前に、fileBackup が版と一緒に残す。
 *
 * 版 (ファイルの中身) だけでは、消した設計を元どおりに戻せない。一覧 (harmony.json の entities.<種類>) の登録と並び・
 * 画面なら遷移 (entities.screenTransitions) とフロー図の位置 (screen-flow-positions.json) が、ファイルの外にあるため。
 * 消す直前にそれを写して `<版>.removed` に残し、designer__restore_version がそれを読んで戻す (fileVersions.ts)。
 *
 * 画面 (ブラウザ) から消す道も、MCP から消す道も、改名・取り込みで古いファイルを消す道も、ファイルを消す所 (unlinkLocked) を通るので、同じに残る。
 * 循環 import を避けるため、storageCore・projectStorage を import しない (harmony.json を直に読む)。projectStorage.ts が読み込んで登録する。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { setRemoveContextProvider } from "./fileBackup.js";

type Rec = Record<string, unknown>;
const isRecord = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);

/** データフォルダの中の置き場所 → 一覧の欄 (harmony.json の entities.<欄>) */
export const REGISTRY_KEY_BY_DIR: Record<string, string> = {
  "screens": "screens",
  "tables": "tables",
  "process-flows": "processFlows",
  "actions": "processFlows",
  "views": "views",
  "view-definitions": "viewDefinitions",
  "sequences": "sequences",
  "page-layouts": "pageLayouts",
};

/** 一覧の登録の控え */
export interface RegistrySnapshot {
  /** harmony.json の entities の欄 (screens / tables など) */
  key: string;
  /** 並びの位置 (0 始まり) */
  index: number;
  /** 直前の項目の id (戻すときに、その後ろへ入れる。無ければ先頭) */
  afterId: string | null;
  entry: Rec;
}

/** 画面の遷移と位置の控え */
export interface ScreenFlowSnapshot {
  transitions: Rec[];
  position?: unknown;
  transitionPositions?: Record<string, unknown>;
}

async function readJson(file: string): Promise<unknown> {
  try { return JSON.parse(await fs.readFile(file, "utf-8")) as unknown; } catch { return null; }
}

/** wsRoot からの相対パス (例: harmony/tables/orders.json) から、一覧の欄と id */
export function registryTargetOf(dataDir: string, relPath: string): { key: string; id: string; dir: string } | null {
  const prefix = `${dataDir.replace(/\\/g, "/").replace(/\/+$/, "")}/`;
  if (!relPath.startsWith(prefix)) return null;
  const segs = relPath.slice(prefix.length).split("/");
  if (segs.length !== 2) return null;
  const [dir, file] = segs;
  const key = REGISTRY_KEY_BY_DIR[dir];
  if (!key || !file.endsWith(".json") || file.endsWith(".design.json")) return null;
  return { key, id: file.slice(0, -5), dir };
}

/** harmony.json の内容から、id の一覧の登録の控え */
export function registrySnapshotOf(project: unknown, key: string, id: string): RegistrySnapshot | null {
  if (!isRecord(project) || !isRecord(project.entities) || !Array.isArray(project.entities[key])) return null;
  const list = project.entities[key] as unknown[];
  const index = list.findIndex((e) => isRecord(e) && e.id === id);
  if (index < 0) return null;
  const prev = index > 0 ? list[index - 1] : null;
  return { key, index, afterId: isRecord(prev) && typeof prev.id === "string" ? prev.id : null, entry: structuredClone(list[index] as Rec) };
}

/** harmony.json の内容と位置のファイルから、画面の遷移と位置の控え */
export function screenFlowSnapshotOf(project: unknown, positions: unknown, screenId: string): ScreenFlowSnapshot {
  const entities = isRecord(project) && isRecord(project.entities) ? project.entities : {};
  const transitions = (Array.isArray(entities.screenTransitions) ? entities.screenTransitions : [])
    .filter((e): e is Rec => isRecord(e) && (e.sourceScreenId === screenId || e.targetScreenId === screenId))
    .map((e) => structuredClone(e));
  const out: ScreenFlowSnapshot = { transitions };
  if (isRecord(positions)) {
    if (isRecord(positions.positions) && screenId in positions.positions) out.position = structuredClone(positions.positions[screenId]);
    if (isRecord(positions.transitions)) {
      const tp: Record<string, unknown> = {};
      for (const t of transitions) if (typeof t.id === "string" && t.id in positions.transitions) tp[t.id] = structuredClone(positions.transitions[t.id]);
      if (Object.keys(tp).length) out.transitionPositions = tp;
    }
  }
  return out;
}

/** 消す直前の控えを作る (fileBackup.backupBeforeRemove から呼ばれる) */
export async function captureRemovalContext(wsRoot: string, relPath: string): Promise<Rec | null> {
  const project = await readJson(path.join(wsRoot, "harmony.json"));
  if (!isRecord(project) || typeof project.dataDir !== "string" || !project.dataDir) return null;
  const target = registryTargetOf(project.dataDir, relPath);
  if (!target) return null;
  const registry = registrySnapshotOf(project, target.key, target.id);
  const out: Rec = {};
  if (registry) out.registry = registry;
  if (target.key === "screens") {
    const positions = await readJson(path.join(wsRoot, project.dataDir, "screen-flow-positions.json"));
    const sf = screenFlowSnapshotOf(project, positions, target.id);
    if (sf.transitions.length || sf.position !== undefined) out.screenFlow = sf;
  }
  return Object.keys(out).length ? out : null;
}

setRemoveContextProvider(captureRemovalContext);
