/**
 * 保存の衝突の判定: 自分 (同じタブ) の前の回・別のタブ・別の人 (#1764)
 *
 * - 自分の前の回 (保存して、編集を終えずにタブを閉じた・読み込み直した) の保存は、新しい回が読み込んであれば衝突ではない
 * - 前の回に保存していない変更が残っている・新しい回が前の回の保存より前の版を読んでいる、なら衝突のまま
 * - 「同じ人」は名前でなく参加者 (タブごとの ID) で見分ける。同じ人の別のタブ・別の人は、自分が読んだあとに保存していれば必ず衝突
 * - ほかの人が保存して編集を終えたあとでも、自分が開いたあとの保存なら衝突 (#1764 のコメント 12/24)
 * - 処理フロー・汎用定義は、今の確認を残す (前の回でも衝突)
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { EditSessionService, OWN_PREVIOUS_ROUND_TYPES } from "./editSessionService.js";
import { workspaceContextManager, _resetForTest as resetWorkspaceStateForTest } from "../workspaceState.js";
import type { DraftResourceType } from "../editSessionStore.js";
import {
  writeTable, writeProcessFlow, writeView, writeViewDefinition, writePageLayout, writeScreenItems,
  writeSequence, writeBusinessFlow, writeReport, writeGenericDefinition,
} from "../projectStorage.js";

let tmpDir: string;
let service: EditSessionService;

/** 同じ人の、このタブ */
const TAB_A = "client-tab-a";
/** 同じ人の、別のタブ (参加者の ID はタブごと) */
const TAB_B = "client-tab-b";
/** 別の人 (別のブラウザ) */
const OTHER = "client-other-person";

beforeEach(async () => {
  resetWorkspaceStateForTest();
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "edit-session-own-round-"));
  await fs.writeFile(path.join(tmpDir, "harmony.json"), JSON.stringify({
    schemaVersion: "v3", dataDir: "data",
    entities: { screens: [{ id: "s1", no: 1, name: "画面1", kind: "list", path: "/s1", hasDesign: false }] },
  }, null, 2), "utf-8");
  for (const c of [TAB_A, TAB_B, OTHER]) { workspaceContextManager.connect(c); workspaceContextManager.setActivePath(c, tmpDir); }
  service = new EditSessionService(() => undefined);
});

afterEach(async () => {
  resetWorkspaceStateForTest();
  await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

interface Kind {
  type: DraftResourceType;
  id: string;
  file: string;
  payload: (name: string) => Record<string, unknown>;
  write: (root: string, name: string) => Promise<unknown>;
}

const KINDS: Kind[] = [
  { type: "table", id: "orders", file: "tables/orders.json",
    payload: (n) => ({ id: "orders", name: n, columns: [] }), write: (r, n) => writeTable("orders", { id: "orders", name: n, columns: [] }, r) },
  { type: "screen-item", id: "s1", file: "screens/s1.json",
    payload: (n) => ({ screenId: "s1", items: [{ id: "f1", label: n, type: "string" }] }),
    write: (r, n) => writeScreenItems("s1", { screenId: "s1", items: [{ id: "f1", label: n, type: "string" }] }, r) },
  { type: "view", id: "v1", file: "views/v1.json",
    payload: (n) => ({ id: "v1", name: n }), write: (r, n) => writeView("v1", { id: "v1", name: n }, r) },
  { type: "view-definition", id: "vd1", file: "view-definitions/vd1.json",
    payload: (n) => ({ id: "vd1", name: n }), write: (r, n) => writeViewDefinition("vd1", { id: "vd1", name: n }, r) },
  { type: "page-layout", id: "pl1", file: "page-layouts/pl1.json",
    payload: (n) => ({ id: "pl1", name: n }), write: (r, n) => writePageLayout("pl1", { id: "pl1", name: n }, r) },
  { type: "sequence", id: "sq1", file: "sequences/sq1.json",
    payload: (n) => ({ id: "sq1", name: n }), write: (r, n) => writeSequence("sq1", { id: "sq1", name: n }, r) },
  { type: "business-flow", id: "bf1", file: "business-flows/bf1.json",
    payload: (n) => ({ id: "bf1", name: n, lanes: [], steps: [] }), write: (r, n) => writeBusinessFlow("bf1", { id: "bf1", name: n, lanes: [], steps: [] }, r) },
  { type: "report", id: "rp1", file: "reports/rp1.json",
    payload: (n) => ({ id: "rp1", name: n, sections: [] }), write: (r, n) => writeReport("rp1", { id: "rp1", name: n, sections: [] }, r) },
  { type: "process-flow", id: "pf1", file: "process-flows/pf1.json",
    payload: (n) => ({ meta: { id: "pf1", name: n }, actions: [] }), write: (r, n) => writeProcessFlow("pf1", { meta: { id: "pf1", name: n }, actions: [] }, r) },
  { type: "generic-definition", id: "message__m1", file: "generic-definitions/message/m1.json",
    payload: (n) => ({ name: "m1", kind: "message", label: n }), write: (r, n) => writeGenericDefinition("m1", "message", { name: "m1", kind: "message", label: n }, r) },
];
const RELAXED = KINDS.filter((k) => OWN_PREVIOUS_ROUND_TYPES.has(k.type));
const KEPT = KINDS.filter((k) => !OWN_PREVIOUS_ROUND_TYPES.has(k.type));
/** 課題の 7・8 の 4 種 (画面・テーブル・処理フロー・汎用定義) */
const FOUR = ["screen-item", "table", "process-flow", "generic-definition"].map((t) => KINDS.find((k) => k.type === t)!);

const dataFile = (k: Kind) => path.join(tmpDir, "data", ...k.file.split("/"));
const idOf = (r: { editSession: unknown }) => (r.editSession as { id: string }).id;
const store = () => service.getOrCreateEditSessionStore(tmpDir);

/** 編集を始めて (原本を読んで)、中身を 1 回変える。画面は、編集を始めたら、元を覚えてから原本を読む */
async function startEditing(k: Kind, who: string, name: string): Promise<string> {
  const id = idOf(service.create(who, k.type, k.id, who));
  await service.rebase(who, id);
  service.update(who, id, k.payload(name));
  return id;
}

describe("自分 (同じタブ) の前の回とは衝突しない (#1764 の 3)", () => {
  for (const k of RELAXED) {
    it(`${k.type}: 保存して、編集を終えずに閉じた前の回のあと、開き直して保存しても確認は出ない`, async () => {
      await k.write(tmpDir, "元の内容");
      const first = await startEditing(k, TAB_A, "1 回目");
      expect(await service.save(TAB_A, first)).toMatchObject({ ok: true });
      // タブを閉じた (セッションは Active のまま残る)。開き直して、新しい回で編集を始める
      const second = await startEditing(k, TAB_A, "2 回目");
      expect(await service.save(TAB_A, second)).toMatchObject({ ok: true });
      expect(await fs.readFile(dataFile(k), "utf-8")).toContain("2 回目");
    });

    it(`${k.type}: 前の回を「編集を終える」で閉じたあとも、確認は出ない`, async () => {
      await k.write(tmpDir, "元の内容");
      const first = await startEditing(k, TAB_A, "1 回目");
      expect(await service.save(TAB_A, first)).toMatchObject({ ok: true });
      await service.discard(TAB_A, first);
      const second = await startEditing(k, TAB_A, "2 回目");
      expect(await service.save(TAB_A, second)).toMatchObject({ ok: true });
    });

    // screen-item は #1528 の決まり (デザインと項目定義の組: 自分が始まる前の保存なら衝突ではない) が先にかかるので、ここでは見ない
    if (k.type !== "screen-item") it(`${k.type}: 前の回に保存していない変更が残っていれば、確認になる (黙って上書きしない)`, async () => {
      await k.write(tmpDir, "元の内容");
      const first = await startEditing(k, TAB_A, "1 回目");
      expect(await service.save(TAB_A, first)).toMatchObject({ ok: true });
      service.update(TAB_A, first, k.payload("1 回目の保存していない変更"));
      const second = await startEditing(k, TAB_A, "2 回目");
      expect(await service.save(TAB_A, second)).toMatchObject({ ok: false, conflict: { other: { editSessionId: first, kind: "session" } } });
    });
  }

  it("前の回が保存する前の版を、新しい回が読んでいた (読み直していない) ときは、確認になる", async () => {
    const k = KINDS[0];
    await k.write(tmpDir, "元の内容");
    const first = idOf(service.create(TAB_A, k.type, k.id, TAB_A));
    await service.rebase(TAB_A, first);
    const second = await startEditing(k, TAB_A, "2 回目 (古い版から)");
    service.update(TAB_A, first, k.payload("1 回目"));
    expect(await service.save(TAB_A, first)).toMatchObject({ ok: true });
    expect(await service.save(TAB_A, second)).toMatchObject({ ok: false, conflict: { other: { editSessionId: first } } });
  });

  for (const k of KEPT) {
    it(`${k.type}: 今の確認を残す (前の回の保存が残っていれば、確認になる)`, async () => {
      await k.write(tmpDir, "元の内容");
      const first = await startEditing(k, TAB_A, "1 回目");
      expect(await service.save(TAB_A, first)).toMatchObject({ ok: true });
      const second = await startEditing(k, TAB_A, "2 回目");
      expect(await service.save(TAB_A, second)).toMatchObject({ ok: false, conflict: { other: { editSessionId: first } } });
    });
  }

  it("サーバを起動し直したあとも、前の回の判定は同じ (元の版はセッションのファイルに残る)", async () => {
    const k = KINDS[0];
    await k.write(tmpDir, "元の内容");
    const first = await startEditing(k, TAB_A, "1 回目");
    expect(await service.save(TAB_A, first)).toMatchObject({ ok: true });
    const second = await startEditing(k, TAB_A, "2 回目");
    await new Promise((r) => setTimeout(r, 50)); // セッションのファイルへの書き出しを待つ
    const restarted = new EditSessionService(() => undefined);
    await restarted.fetchPayload(TAB_A, first);
    await restarted.fetchPayload(TAB_A, second);
    expect(await restarted.save(TAB_A, second)).toMatchObject({ ok: true });
  });
});

describe("同じ人の別のタブ・別の人の保存とは、必ず衝突する (#1764 の 7・8)", () => {
  for (const k of FOUR) {
    it(`${k.type}: 別のタブで変えて先に保存 → こちらの保存は確認。キャンセルなら、こちらの変更は残る`, async () => {
      await k.write(tmpDir, "元の内容");
      const a = await startEditing(k, TAB_A, "タブ A の変更");
      const b = await startEditing(k, TAB_B, "タブ B の変更");
      expect(await service.save(TAB_A, a)).toMatchObject({ ok: true });
      expect(await service.save(TAB_B, b)).toMatchObject({ ok: false });
      // キャンセル (保存しない): B の変更は B のセッションに残り、原本は A のまま
      expect(store().getById(b)!.payload).toMatchObject(k.payload("タブ B の変更"));
      expect(await fs.readFile(dataFile(k), "utf-8")).toContain("タブ A の変更");
    });

    it(`${k.type}: 別の人が、自分が開いたあとに保存して編集を終えていても、自分の保存は確認になる (コメント 12/24)`, async () => {
      await k.write(tmpDir, "元の内容");
      const mine = await startEditing(k, TAB_A, "自分の変更");
      const other = await startEditing(k, OTHER, "ほかの人の変更");
      expect(await service.save(OTHER, other)).toMatchObject({ ok: true });
      await service.discard(OTHER, other);
      const res = await service.save(TAB_A, mine);
      expect(res).toMatchObject({ ok: false, conflict: { other: { kind: "external" } } });
      expect(await fs.readFile(dataFile(k), "utf-8")).toContain("ほかの人の変更");
      expect(store().getById(mine)!.payload).toMatchObject(k.payload("自分の変更"));
    });

    it(`${k.type}: 別の人が、自分が開くより前に保存して終えていたなら、確認は出ない (読み込んであるため)`, async () => {
      await k.write(tmpDir, "元の内容");
      const other = await startEditing(k, OTHER, "ほかの人の変更");
      expect(await service.save(OTHER, other)).toMatchObject({ ok: true });
      await service.discard(OTHER, other);
      const mine = await startEditing(k, TAB_A, "自分の変更");
      expect(await service.save(TAB_A, mine)).toMatchObject({ ok: true });
    });
  }

  for (const k of RELAXED) {
    it(`${k.type}: 別の人 (参加者が違う) の Active な回は、自分の前の回とはみなさない`, async () => {
      await k.write(tmpDir, "元の内容");
      const other = await startEditing(k, OTHER, "ほかの人の変更");
      expect(await service.save(OTHER, other)).toMatchObject({ ok: true });
      const mine = await startEditing(k, TAB_A, "自分の変更");
      // 別の人のセッションがまだ Active で保存の記録がある: 従来どおり確認 (自分のタブの回ではないため)
      expect(await service.save(TAB_A, mine)).toMatchObject({ ok: false, conflict: { other: { editSessionId: other } } });
    });
  }
});

describe("保存の応答が届かなかったとき (#1764 の 6)", () => {
  it("サーバには書けていた: つなぎ直して同じ中身を保存し直しても、確認は出ない (サーバを起動し直しても)", async () => {
    const k = KINDS[0];
    await k.write(tmpDir, "元の内容");
    const id = await startEditing(k, TAB_A, "自分の変更");
    expect(await service.save(TAB_A, id)).toMatchObject({ ok: true }); // この応答が画面に届かなかった
    await new Promise((r) => setTimeout(r, 50));
    const restarted = new EditSessionService(() => undefined);
    await restarted.fetchPayload(TAB_A, id);
    restarted.update(TAB_A, id, k.payload("自分の変更")); // つなぎ直したら下書きを送り直す
    expect(await restarted.save(TAB_A, id)).toMatchObject({ ok: true });
    expect(await fs.readFile(dataFile(k), "utf-8")).toContain("自分の変更");
  });

  it("サーバに届かなかった: 保存の記録は無く、送り直した保存で書ける", async () => {
    const k = KINDS[0];
    await k.write(tmpDir, "元の内容");
    const id = await startEditing(k, TAB_A, "自分の変更");
    // 保存の要求が届かないまま、サーバを起動し直した
    await new Promise((r) => setTimeout(r, 50));
    const restarted = new EditSessionService(() => undefined);
    await restarted.fetchPayload(TAB_A, id);
    expect(restarted.getOrCreateEditSessionStore(tmpDir).getById(id)!.saveHistory).toEqual([]);
    expect(await fs.readFile(dataFile(k), "utf-8")).toContain("元の内容");
    expect(await restarted.save(TAB_A, id)).toMatchObject({ ok: true });
    expect(await fs.readFile(dataFile(k), "utf-8")).toContain("自分の変更");
  });
});

describe("一覧の参加者に、今つながっているかを添える (#1764 の指摘: 別のタブの編集中の下書き)", () => {
  it("つながっている参加者は connected: true、切れた参加者は false", async () => {
    const k = KINDS[0];
    await k.write(tmpDir, "元の内容");
    await startEditing(k, TAB_A, "タブ A");
    await startEditing(k, TAB_B, "タブ B");
    workspaceContextManager.disconnect(TAB_B);
    const { sessions } = service.list(TAB_A, { resourceType: k.type, resourceId: k.id }) as { sessions: Array<{ participants: Record<string, { connected?: boolean }> }> };
    const flags = sessions.flatMap((s) => Object.entries(s.participants).map(([id, p]) => [id, p.connected]));
    expect(flags).toEqual(expect.arrayContaining([[TAB_A, true], [TAB_B, false]]));
  });
});
