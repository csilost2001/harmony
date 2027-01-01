/**
 * 承認の控え (#1856): 承認のときの写し・控えの無い古い承認・保存前の版から印の合うものを探す・承認後に変更からの承認し直し。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { summarizeApprovalChanges } from "@harmony/shared";
import { writeTable } from "../projectStorage.js";
import { contentHash } from "./entityHash.js";
import { installApprovalGuard } from "./policy.js";
import { approvalsStore } from "./stores.js";
import { approvalDiff, listApprovals, requestApprovalByAi, transitionApproval } from "./service.js";

let ROOT = "";
const ts = "2026-01-01T00:00:00.000Z";
const table = (extra: Record<string, unknown> = {}) => ({
  id: "orders", uuid: "44444444-4444-4444-8444-444444444441", physicalName: "orders", name: "注文", createdAt: ts, updatedAt: ts,
  columns: [
    { id: "id", no: 1, physicalName: "id", name: "ID", dataType: "BIGINT", primaryKey: true, notNull: true },
    { id: "memo", no: 2, physicalName: "memo", name: "備考", dataType: "VARCHAR", length: 200 },
  ], ...extra,
});
beforeEach(async () => {
  ROOT = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "apsnap-")));
  await fs.mkdir(path.join(ROOT, "harmony", "tables"), { recursive: true });
  await fs.writeFile(path.join(ROOT, "harmony.json"), JSON.stringify({ schemaVersion: "v3", dataDir: "harmony", meta: { id: "00000000-0000-4000-8000-00000000000c", name: "試験", createdAt: ts, updatedAt: ts }, entities: { tables: [{ id: "orders", no: 1, name: "注文", physicalName: "orders", maturity: "draft", updatedAt: ts }] } }));
  await writeTable("orders", table(), ROOT);
  installApprovalGuard();
});
afterEach(async () => { await fs.rm(ROOT, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

const approve = async () => {
  await transitionApproval(ROOT, "花子", { kind: "table", id: "orders", to: "review" });
  await transitionApproval(ROOT, "太郎", { kind: "table", id: "orders", to: "approved" });
};
const changeTable = () => writeTable("orders", table({ columns: [
  { id: "id", no: 1, physicalName: "id", name: "ID", dataType: "BIGINT", primaryKey: true, notNull: true },
  { id: "memo", no: 2, physicalName: "memo", name: "備考", dataType: "VARCHAR", length: 500 },
  { id: "gift", no: 3, physicalName: "is_gift", name: "ギフト", dataType: "BOOLEAN" },
] }), ROOT);

describe("承認の控え", () => {
  it("承認すると写しが残り、あとで変わると、前の版との差が出る (変わった所はカラムごと)", async () => {
    await approve();
    const same = await approvalDiff(ROOT, "table", "orders");
    expect(same.status).toBe("approved");
    expect(same.basis).toBe("snapshot");
    expect(summarizeApprovalChanges("table", same.before, same.after).changes).toEqual([]);

    await changeTable();
    const d = await approvalDiff(ROOT, "table", "orders");
    expect(d.status).toBe("stale");
    expect(d.basis).toBe("snapshot");
    expect(d.approved?.by).toBe("太郎");
    const { changes } = summarizeApprovalChanges("table", d.before, d.after);
    expect(changes.map((c) => [c.no, c.title])).toEqual([[1, "カラム「備考」の桁を変えた"], [2, "カラム「ギフト」を足した"]]);
    expect(changes[0].lines[0]).toMatchObject({ label: "桁", before: "200", after: "500" });
    expect(changes.map((c) => c.targets)).toEqual([["memo"], ["gift"]]);
  });

  it("承認後に変更から、差を見て、その場で承認し直せる (下書きに戻さなくてよい)。差し戻しもできる", async () => {
    await approve();
    await changeTable();
    const row = (await listApprovals(ROOT)).rows[0];
    expect(row.status).toBe("stale");
    expect(row.nextStates.map((n) => n.to)).toEqual(["approved", "rejected", "draft"]);
    await transitionApproval(ROOT, "太郎", { kind: "table", id: "orders", to: "approved" });
    const d = await approvalDiff(ROOT, "table", "orders");
    expect(d.status).toBe("approved");
    expect(summarizeApprovalChanges("table", d.before, d.after).changes).toEqual([]);
    // 承認済みで変わっていないものは、承認し直せない
    await expect(transitionApproval(ROOT, "太郎", { kind: "table", id: "orders", to: "approved" })).rejects.toThrow(/変えられません/);
  });

  it("控えの無い古い承認: この直しの版上げだけでは「変わった」にならず、開くと「前の版は控えがありません」", async () => {
    // 控えを残す前の承認の記録 (履歴に印が無く、写しのファイルも無い)
    const raw = JSON.parse(await fs.readFile(path.join(ROOT, "harmony", "tables", "orders.json"), "utf-8"));
    await approvalsStore.update(ROOT, (f) => { f.items = [{ kind: "table", id: "orders", state: "approved", hash: contentHash(raw), history: [{ state: "approved", by: "昔の人", at: ts }] }]; return f; });
    const row = (await listApprovals(ROOT)).rows[0];
    expect(row.status).toBe("approved");
    const d = await approvalDiff(ROOT, "table", "orders");
    expect(d.status).toBe("approved");
    // 変わっていないので、いまの版が前の版と同じ (保存前の版が無くても、いまの内容の印が合う)
    expect(d.basis === "none" || d.basis === "backup").toBe(true);
    // 内容が変わり、保存前の版も消えた (20 世代より古い) とき
    await changeTable();
    await fs.rm(path.join(ROOT, ".harmony-backups"), { recursive: true, force: true });
    const gone = await approvalDiff(ROOT, "table", "orders");
    expect(gone.status).toBe("stale");
    expect(gone.basis).toBe("none");
    expect(gone.before).toBeNull();
    expect(gone.message).toBe("前の版は控えがありません");
    expect(gone.after).toMatchObject({ id: "orders" });
    expect(gone.nextStates.map((n) => n.to)).toContain("approved");
  });

  it("控えの無い古い承認: 保存前の版から印の合うものを探して、差を出す", async () => {
    const raw = JSON.parse(await fs.readFile(path.join(ROOT, "harmony", "tables", "orders.json"), "utf-8"));
    await approvalsStore.update(ROOT, (f) => { f.items = [{ kind: "table", id: "orders", state: "approved", hash: contentHash(raw), history: [{ state: "approved", by: "昔の人", at: ts }] }]; return f; });
    await changeTable(); // 上書きの前の版が .harmony-backups に残る
    await writeTable("orders", table({ comment: "さらに変えた" }), ROOT); // 世代が重なっても、印の合う版を探す
    const d = await approvalDiff(ROOT, "table", "orders");
    expect(d.status).toBe("stale");
    expect(d.basis).toBe("backup");
    const { changes } = summarizeApprovalChanges("table", d.before, d.after);
    expect(changes.map((c) => c.title)).toEqual(["注記を足した"]);
  });

  it("控えの無い古い承認: 承認済みから離れても (AI の依頼・下書きに戻す・差し戻し)、保存前の版から前の版を探せる", async () => {
    const oldApproval = async () => {
      const raw = JSON.parse(await fs.readFile(path.join(ROOT, "harmony", "tables", "orders.json"), "utf-8"));
      await approvalsStore.update(ROOT, (f) => { f.items = [{ kind: "table", id: "orders", state: "approved", hash: contentHash(raw), history: [{ state: "approved", by: "昔の人", at: ts }] }]; return f; });
    };
    // AI が直して頼む (承認後に変更 → 下書き → 承認待ち)
    await oldApproval();
    await changeTable();
    await requestApprovalByAi(ROOT, { kind: "table", id: "orders", reason: "備考の桁を広げました" });
    const d = await approvalDiff(ROOT, "table", "orders");
    expect(d.status).toBe("review");
    expect(d.basis).toBe("backup");
    expect(summarizeApprovalChanges("table", d.before, d.after).changes).toHaveLength(2);
    // 人が差し戻しても、前の版を探せる
    await transitionApproval(ROOT, "太郎", { kind: "table", id: "orders", to: "rejected", note: "桁は 200 のままに" });
    expect((await approvalDiff(ROOT, "table", "orders")).basis).toBe("backup");

    // 人が下書きに戻してから頼み直す
    await writeTable("orders", table(), ROOT);
    await oldApproval();
    await changeTable();
    await transitionApproval(ROOT, "花子", { kind: "table", id: "orders", to: "draft" });
    await transitionApproval(ROOT, "花子", { kind: "table", id: "orders", to: "review" });
    const d2 = await approvalDiff(ROOT, "table", "orders");
    expect(d2.basis).toBe("backup");
    expect(summarizeApprovalChanges("table", d2.before, d2.after).changes).toHaveLength(2);
  });

  it("見た版と承認する版が違えば、承認・差し戻しを断る (見ている間に変わったとき)", async () => {
    await approve();
    await changeTable();
    const seen = await approvalDiff(ROOT, "table", "orders");
    await writeTable("orders", table({ comment: "見ている間の変更" }), ROOT);
    await expect(transitionApproval(ROOT, "太郎", { kind: "table", id: "orders", to: "approved", expectHash: seen.currentHash })).rejects.toThrow(/見ている間に/);
    await expect(transitionApproval(ROOT, "太郎", { kind: "table", id: "orders", to: "rejected", note: "x", expectHash: seen.currentHash })).rejects.toThrow(/見ている間に/);
    expect((await approvalDiff(ROOT, "table", "orders")).status).toBe("stale"); // 記録は変わっていない
    // 読み直した版なら通る
    const again = await approvalDiff(ROOT, "table", "orders");
    const r = await transitionApproval(ROOT, "太郎", { kind: "table", id: "orders", to: "approved", expectHash: again.currentHash });
    expect(r.status).toBe("approved");
  });

  it("承認の控えに、マーカーは入れない", async () => {
    await writeTable("orders", table({ authoring: { markers: [{ id: "m1", kind: "todo", body: "あとで", author: "human", createdAt: ts }] } }), ROOT);
    await approve();
    const dir = path.join(ROOT, ".harmony-ops", "approval-snapshots");
    const [f] = await fs.readdir(dir);
    const snap = JSON.parse(await fs.readFile(path.join(dir, f), "utf-8"));
    expect(snap.authoring?.markers).toBeUndefined();
    expect(snap.columns).toHaveLength(2);
  });

  it("まだ承認されていない設計は、比べる前の版が無い", async () => {
    const d = await approvalDiff(ROOT, "table", "orders");
    expect(d.status).toBe("none");
    expect(d.basis).toBe("none");
    expect(d.message).toMatch(/まだ承認されていません/);
  });
});

describe("AI からの承認の依頼 (#1857)", () => {
  it("理由をつけて頼むと承認待ちになり、理由が残る。承認後に変更からも頼める", async () => {
    const r = await requestApprovalByAi(ROOT, { kind: "table", id: "orders", reason: "ギフトの列を足しました" });
    expect(r.status).toBe("review");
    const d = await approvalDiff(ROOT, "table", "orders");
    expect(d.request).toMatchObject({ by: "AI", note: "ギフトの列を足しました", ai: true });
    await expect(requestApprovalByAi(ROOT, { kind: "table", id: "orders", reason: "もう一度" })).rejects.toThrow(/すでに承認待ち/);
    await transitionApproval(ROOT, "太郎", { kind: "table", id: "orders", to: "approved" });
    await expect(requestApprovalByAi(ROOT, { kind: "table", id: "orders", reason: "x" })).rejects.toThrow(/変わっていません/);
    await changeTable();
    const again = await requestApprovalByAi(ROOT, { kind: "table", id: "orders", reason: "備考の桁を広げました" });
    expect(again.status).toBe("review");
    // 前の承認の控えと比べられる (承認待ちでも、前に承認した版が基準)
    const d2 = await approvalDiff(ROOT, "table", "orders");
    expect(d2.basis).toBe("snapshot");
    expect(summarizeApprovalChanges("table", d2.before, d2.after).changes).toHaveLength(2);
  });
  it("理由が無い依頼は断る", async () => {
    await expect(requestApprovalByAi(ROOT, { kind: "table", id: "orders", reason: " " })).rejects.toThrow(/reason/);
  });
});
