/**
 * 画面の設計を 1 つの編集にまとめたあと (#1768 仕様 4.2・4.7・2.7.1) の、前の版の画面との保存のぶつかり。
 *
 * 前の版の画面 (項目定義・画面デザイナ) を開いたままの人 (別のブラウザのタブ・ほかの人) が保存したあと、新しい画面の保存は
 * 必ず上書きの確認になる。逆の順 (新しい画面が先に保存) も同じ。サーバは、どのページの編集かを知らない (作ったページの印は
 * 画面のタブだけが覚えている) ので、ページによらず、セッションどうしの決まりで確認になることを確かめる。
 * 同じタブの前の版の組の緩め (sameBrowserScreenPair) も、そのセッションが自分の編集の元より後に保存したら、確認になる。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { EditSessionService } from "./editSessionService.js";
import { workspaceContextManager, _resetForTest as resetWorkspaceStateForTest } from "../workspaceState.js";
import { writeScreenItems } from "../projectStorage.js";

let tmpDir: string;
let service: EditSessionService;

/** 新しい画面 (1 つの編集) で編集する人 */
const NEW = "client-new";
/** 前の版の画面を開いたままの人 (別のブラウザのタブ・ほかの人) */
const OLD = "client-old";

beforeEach(async () => {
  resetWorkspaceStateForTest();
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "screen-unified-"));
  await fs.writeFile(path.join(tmpDir, "harmony.json"), JSON.stringify({
    schemaVersion: "v3", dataDir: "data",
    entities: { screens: [{ id: "s1", no: 1, name: "画面1", kind: "list", path: "/s1", hasDesign: false }] },
  }, null, 2), "utf-8");
  for (const c of [NEW, OLD]) { workspaceContextManager.connect(c); workspaceContextManager.setActivePath(c, tmpDir); }
  service = new EditSessionService(() => undefined);
  await writeScreenItems("s1", doc("元の内容"), tmpDir);
});

afterEach(async () => {
  resetWorkspaceStateForTest();
  await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

/** 画面の文書 (どの版の画面も、items と layout を 1 つの中身で送る) */
function doc(label: string, layoutLabel = "見出し"): Record<string, unknown> {
  return {
    screenId: "s1", updatedAt: "2026-12-01T00:00:00.000Z",
    items: [{ id: "name", label, type: "string" }],
    layout: { version: 1, nodes: [{ id: "h", type: "heading", props: { text: layoutLabel } }, { id: "name", type: "field", itemRef: "name" }] },
  };
}

const idOf = (r: { editSession: unknown }) => (r.editSession as { id: string }).id;

async function begin(who: string, payload: Record<string, unknown>): Promise<string> {
  const id = idOf(service.create(who, "screen-item", "s1", who));
  await service.rebase(who, id);
  service.update(who, id, payload);
  return id;
}

const fileText = () => fs.readFile(path.join(tmpDir, "data", "screens", "s1.json"), "utf-8");

describe("前の版の画面と新しい画面の保存は、どちらの順でも上書きの確認になる", () => {
  for (const page of [
    { name: "前の版の項目定義", payload: () => doc("項目定義で直した名前") },
    { name: "前の版の画面デザイナ", payload: () => doc("元の内容", "デザイナで直した見出し") },
  ]) {
    it(`${page.name}で編集中の人が先に保存 → 新しい画面の保存は確認になる。キャンセルなら原本は前の版の保存のまま`, async () => {
      const mine = await begin(NEW, doc("新しい画面で直した名前"));
      const old = await begin(OLD, page.payload());
      expect(await service.save(OLD, old)).toMatchObject({ ok: true });
      const res = await service.save(NEW, mine);
      expect(res).toMatchObject({ ok: false, conflict: { other: { editSessionId: old, kind: "session" } } });
      expect(await fileText()).not.toContain("新しい画面で直した名前");
      // 上書きを選べば、新しい画面の内容で書ける
      expect(await service.save(NEW, mine, { force: true })).toMatchObject({ ok: true });
      expect(await fileText()).toContain("新しい画面で直した名前");
    });

    it(`新しい画面が先に保存 → ${page.name}の保存は確認になる`, async () => {
      const old = await begin(OLD, page.payload());
      const mine = await begin(NEW, doc("新しい画面で直した名前"));
      expect(await service.save(NEW, mine)).toMatchObject({ ok: true });
      const res = await service.save(OLD, old);
      expect(res).toMatchObject({ ok: false, conflict: { other: { editSessionId: mine, kind: "session" } } });
      expect(await fileText()).toContain("新しい画面で直した名前");
    });

    it(`${page.name}の人が保存して編集を終えたあとでも、新しい画面の保存は確認になる (終わったセッションの保存は外の書き込みとみなす)`, async () => {
      const mine = await begin(NEW, doc("新しい画面で直した名前"));
      const old = await begin(OLD, page.payload());
      expect(await service.save(OLD, old)).toMatchObject({ ok: true });
      await service.discard(OLD, old);
      expect(await service.save(NEW, mine)).toMatchObject({ ok: false, conflict: { other: { kind: "external" } } });
    });
  }

  it("同じタブに残った前の版のセッションでも、新しい画面の編集を始めたあとに保存したなら、確認になる (組の緩めは使わない)", async () => {
    const old = await begin(NEW, doc("前の版で直した名前"));
    // 少し時間をおいて、新しい画面の編集を始める (前の版のセッションの保存は、そのあと)
    await new Promise((r) => setTimeout(r, 5));
    const mine = await begin(NEW, doc("新しい画面で直した名前"));
    await new Promise((r) => setTimeout(r, 5));
    expect(await service.save(NEW, old)).toMatchObject({ ok: true });
    const res = await service.save(NEW, mine);
    expect(res).toMatchObject({ ok: false });
  });
});

describe("一覧の要約 (harmony.json) が古いままの画面を、一覧の食い違いを直すで直せる (#1768 仕様 4.3・U-8 の続き)", () => {
  it("画面のファイルの名前・デザインありに合わせて、一覧の要約を直す (予行では書かない)", async () => {
    const { repairRegistry } = await import("../workspaceHealth.js");
    // 画面のファイルは書けた (名前が変わり、部品がある) が、一覧の要約だけが古いまま
    const file = path.join(tmpDir, "data", "screens", "s1.json");
    const cur = JSON.parse(await fs.readFile(file, "utf-8")) as Record<string, unknown>;
    await fs.writeFile(file, JSON.stringify({ ...cur, name: "新しい名前" }, null, 2), "utf-8");
    const before = JSON.parse(await fs.readFile(path.join(tmpDir, "harmony.json"), "utf-8")) as { entities: { screens: Array<Record<string, unknown>> } };
    before.entities.screens[0].hasDesign = false;
    await fs.writeFile(path.join(tmpDir, "harmony.json"), JSON.stringify(before, null, 2), "utf-8");
    const dry = await repairRegistry(tmpDir, false);
    expect(dry.refresh).toEqual([{ kind: "screen", id: "s1", fields: ["name", "hasDesign"] }]);
    expect(dry.applied).toBe(false);
    const res = await repairRegistry(tmpDir, true);
    expect(res.applied).toBe(true);
    const after = JSON.parse(await fs.readFile(path.join(tmpDir, "harmony.json"), "utf-8")) as { entities: { screens: Array<Record<string, unknown>> } };
    expect(after.entities.screens[0]).toMatchObject({ id: "s1", name: "新しい名前", hasDesign: true });
    expect((await repairRegistry(tmpDir, false)).refresh).toEqual([]);
  });
});
