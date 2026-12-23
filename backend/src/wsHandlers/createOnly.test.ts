/**
 * 作るときだけの保存 (createOnly。#1763)。2 人が同じ仮の ID (screen-001 など) で同時に作っても、
 * 後の人が先の人の設計を上書きしない。サーバが断り、断られた側は次の番号で作り直せる。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { nextTemporaryId } from "@harmony/shared";
import { projectHandlers } from "./project.js";
import { tableHandlers } from "./table.js";
import { processFlowHandlers } from "./processFlow.js";
import { listExistingEntityIds } from "../projectStorage.js";
import type { RpcContext, RpcHandlerMap } from "./types.js";

const ts = "2026-01-01T00:00:00.000Z";
let ROOT = "";

beforeEach(async () => {
  ROOT = path.join(os.tmpdir(), `create-only-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  await fs.mkdir(path.join(ROOT, "design"), { recursive: true });
  await fs.writeFile(path.join(ROOT, "harmony.json"), JSON.stringify({
    schemaVersion: "v3", dataDir: "design",
    meta: { id: "create-only-test", uuid: "00000000-0000-4000-8000-0000000000c1", name: "作成の試験", createdAt: ts, updatedAt: ts },
    entities: {},
  }, null, 2));
});
afterEach(async () => { await fs.rm(ROOT, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

/** 1 人ぶんの要求 (clientId ごと)。失敗は投げたまま返す (wsBridge が応答の error にする) */
function call(handlers: RpcHandlerMap, method: string, params: Record<string, unknown>, clientId: string): Promise<unknown> {
  let response: unknown;
  const ctx = {
    params, clientId, root: () => ROOT, wsId: () => null,
    respond: (r: unknown) => { response = r; },
    respondError: (m: string) => { throw new Error(m); },
    bridge: { broadcast: () => {} } as unknown as RpcContext["bridge"],
  } as unknown as RpcContext;
  return Promise.resolve(handlers[method]!(ctx)).then(() => response);
}

const KINDS = [
  {
    kind: "screen" as const, entity: "screen" as const, handlers: () => projectHandlers, method: "saveScreenEntity", idKey: "screenId",
    data: (id: string, by: string) => ({ id, name: `作った人 ${by}`, kind: "other", items: [], createdAt: ts, updatedAt: ts }),
    file: (id: string) => path.join(ROOT, "design", "screens", `${id}.json`), nameOf: (j: Record<string, unknown>) => j.name,
  },
  {
    kind: "table" as const, entity: "table" as const, handlers: () => tableHandlers, method: "saveTable", idKey: "tableId",
    data: (id: string, by: string) => ({ id, name: `作った人 ${by}`, physicalName: id.replace(/-/g, "_"), columns: [], createdAt: ts, updatedAt: ts }),
    file: (id: string) => path.join(ROOT, "design", "tables", `${id}.json`), nameOf: (j: Record<string, unknown>) => j.name,
  },
  // ほかの種類の作成の窓 (「仮の ID を付ける」の番号も、同じ決まりで重なりうる)
  ...([
    ["sequence", "saveSequence", "sequenceId", "sequences"],
    ["view", "saveView", "viewId", "views"],
    ["viewDefinition", "saveViewDefinition", "viewDefinitionId", "view-definitions"],
    ["pageLayout", "savePageLayout", "pageLayoutId", "page-layouts"],
  ] as const).map(([kind, method, idKey, dir]) => ({
    kind, entity: kind, handlers: () => processFlowHandlers, method, idKey,
    data: (id: string, by: string) => ({ id, name: `作った人 ${by}`, createdAt: ts, updatedAt: ts }),
    file: (id: string) => path.join(ROOT, "design", dir, `${id}.json`), nameOf: (j: Record<string, unknown>) => j.name,
  })),
  {
    kind: "processFlow" as const, entity: "processFlow" as const, handlers: () => processFlowHandlers, method: "saveProcessFlow", idKey: "processFlowId",
    data: (id: string, by: string) => ({ meta: { id, name: `作った人 ${by}`, flowType: "screen", createdAt: ts, updatedAt: ts }, actions: [] }),
    file: (id: string) => path.join(ROOT, "design", "process-flows", `${id}.json`), nameOf: (j: Record<string, unknown>) => (j.meta as Record<string, unknown>).name,
  },
];

describe("作るときだけの保存 (createOnly): 同じ仮の ID の同時の作成", () => {
  for (const k of KINDS) {
    it(`${k.kind}: 2 人が同時に同じ仮の ID で作ると、後の人は断られ、先の人の設計は残る。後の人は次の番号で作り直せる`, async () => {
      const id = nextTemporaryId(k.kind, []);
      const save = (by: string, at: string) => call(k.handlers(), k.method, { [k.idKey]: at, data: k.data(at, by), createOnly: true }, `client-${by}`);
      const [a, b] = await Promise.allSettled([save("A", id), save("B", id)]);
      expect(a.status).toBe("fulfilled");
      expect(b.status).toBe("rejected");
      expect(String((b as PromiseRejectedResult).reason)).toContain("[entity-exists]");
      // 先の人 (A) の設計が残っている (B に上書きされていない)
      expect(k.nameOf(JSON.parse(await fs.readFile(k.file(id), "utf-8")))).toBe("作った人 A");

      // 断られた B は、サーバにある ID から次の仮の ID を決めて作り直す
      const retryId = nextTemporaryId(k.kind, await listExistingEntityIds(k.entity, ROOT));
      expect(retryId).not.toBe(id);
      await expect(save("B", retryId)).resolves.toEqual({ success: true });
      expect(k.nameOf(JSON.parse(await fs.readFile(k.file(retryId), "utf-8")))).toBe("作った人 B");
      expect(k.nameOf(JSON.parse(await fs.readFile(k.file(id), "utf-8")))).toBe("作った人 A");
    });

    it(`${k.kind}: 先に作り終わったあとに同じ ID で作っても断る。createOnly の無い保存 (編集の保存) は、これまでどおり上書きできる`, async () => {
      const id = nextTemporaryId(k.kind, []);
      await call(k.handlers(), k.method, { [k.idKey]: id, data: k.data(id, "A"), createOnly: true }, "client-A");
      await expect(call(k.handlers(), k.method, { [k.idKey]: id, data: k.data(id, "B"), createOnly: true }, "client-B")).rejects.toThrow("[entity-exists]");
      expect(k.nameOf(JSON.parse(await fs.readFile(k.file(id), "utf-8")))).toBe("作った人 A");
      // 編集の保存は、読んだ設計 (uuid つき) に変更を入れて送る
      const saved = JSON.parse(await fs.readFile(k.file(id), "utf-8")) as Record<string, unknown>;
      const edited = k.data(id, "A2") as Record<string, unknown>;
      if (k.kind === "processFlow") (edited.meta as Record<string, unknown>).uuid = (saved.meta as Record<string, unknown>).uuid;
      else edited.uuid = saved.uuid;
      await call(k.handlers(), k.method, { [k.idKey]: id, data: edited }, "client-A");
      expect(k.nameOf(JSON.parse(await fs.readFile(k.file(id), "utf-8")))).toBe("作った人 A2");
    });
  }
});
