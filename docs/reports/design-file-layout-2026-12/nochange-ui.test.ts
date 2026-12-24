// 画面フローを「画面から」同じ中身で保存したとき、harmony.json と画面フローの配置のファイルが変わるかを確かめる
//
// 画面の保存の道 (frontend/src/store/flowStore.ts の saveProject → persistFlowProject) と同じく、
// 読む → 組み立て直す (更新日時は今) → 一覧を書く (saveProject) → 配置を書く (saveScreenFlowPositions) を 2 回行い、
// 1 回目 (元 → 画面の保存) と 2 回目 (同じ中身) の差分を出す。作業は OS の一時フォルダの写しで行い、同梱のサンプルは変えない。
// 画面の部品を読むので vitest で流す (この場所は単体試験の範囲の外。npm run check では流れない):
//
//   npx vitest run --root . docs/reports/design-file-layout-2026-12/nochange-ui.test.ts --reporter=verbose --silent=false

import { it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { composeFlowProject, decomposeFlowProject } from "../../../frontend/src/store/flowStore";
import { writeProject, readProject, readScreenFlowPositions, writeScreenFlowPositions } from "../../../backend/src/projectStorage";
import { repairRegistry } from "../../../backend/src/workspaceHealth";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const WS = path.join(os.tmpdir(), `design-nochange-ui-${process.pid}-${Date.now()}`);
const FILES = ["harmony.json", "harmony/screen-flow-positions.json"];
type Any = Record<string, unknown>;

async function snap(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const f of FILES) out.set(f, await fs.readFile(path.join(WS, f), "utf-8"));
  return out;
}

/** 画面の保存と同じ手順 */
async function uiSave(): Promise<void> {
  const raw = await readProject(WS) as Any;
  const pos = await readScreenFlowPositions(WS) as Any;
  const fp = (composeFlowProject as (a: unknown, b: unknown) => Any)(raw, pos);
  fp.updatedAt = new Date().toISOString(); // saveProject が保存の前に今にする
  const { project, layout } = (decomposeFlowProject as (a: unknown, b: unknown, c: unknown) => { project: unknown; layout: unknown })(fp, pos, raw);
  await writeProject(project, WS);
  await writeScreenFlowPositions(layout, WS);
}

/** 2 つの JSON で違う欄の道 */
function diffPaths(a: unknown, b: unknown, at = "$", out: string[] = []): string[] {
  if (JSON.stringify(a) === JSON.stringify(b)) return out;
  if (a && b && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b)) {
    for (const k of new Set([...Object.keys(a as Any), ...Object.keys(b as Any)])) diffPaths((a as Any)[k], (b as Any)[k], `${at}.${k}`, out);
  } else out.push(at);
  return out;
}

it("画面フローを画面から、同じ中身で 2 回保存する", async () => {
  await fs.mkdir(WS, { recursive: true });
  await fs.copyFile(path.join(REPO, "examples/retail/harmony.json"), path.join(WS, "harmony.json"));
  await fs.cp(path.join(REPO, "examples/retail/harmony"), path.join(WS, "harmony"), { recursive: true });
  await repairRegistry(WS, true);
  await writeProject(await readProject(WS), WS);
  const s0 = await snap();
  await uiSave();
  const s1 = await snap();
  await new Promise((r) => setTimeout(r, 20));
  await uiSave();
  const s2 = await snap();
  console.log("| 保存 | ファイル | 変わった欄 |\n|---|---|---|");
  for (const [label, a, b] of [["1 回目 (元 → 画面の保存)", s0, s1], ["2 回目 (同じ中身)", s1, s2]] as const) {
    for (const f of FILES) {
      const d = diffPaths(JSON.parse(a.get(f)!), JSON.parse(b.get(f)!));
      console.log(`| ${label} | ${f} | ${d.length ? `${d.slice(0, 30).join(", ")}${d.length > 30 ? ` ほか ${d.length - 30}` : ""}` : "なし"} |`);
    }
  }
  await fs.rm(WS, { recursive: true, force: true });
});
