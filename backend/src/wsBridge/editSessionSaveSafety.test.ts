/**
 * 編集セッションの保存で、内容が失われる道を塞ぐ (#1775)。
 *
 * 1. 原本のファイルに書けなかった保存は、どの種類でも保存の失敗として返り、保存の記録・保存のときの控え・
 *    「保存された」の知らせを残さない (画面は下書きと変更ありの印を残す)。もう一度保存すると書ける
 * 2. 一覧の要約 (harmony.json) だけが書けなかったときは、保存は成功のまま、知らせ (warnings) を返す
 * 3. 編集を始めたあと (または最後に読み直したあと) に、編集セッションを通らない書き込み (AI の MCP など) があれば、
 *    保存の前に上書き確認 (conflict.other.kind = "external") を返す。ふつうの保存・自分の続けての保存・
 *    AI が同じ編集セッションで書いたときは、確認を返さない
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { EditSessionService } from "./editSessionService.js";
import { workspaceContextManager, _resetForTest as resetWorkspaceStateForTest } from "../workspaceState.js";
import { hasUnsavedChangesInSession, type DraftResourceType } from "../editSessionStore.js";
import {
  writeTable, writeProcessFlow, writeView, writeViewDefinition, writePageLayout, writeScreenItems,
  writeSequence, writeBusinessFlow, writeReport, writeGenericDefinition, writeConventions, writeExtensionsFile,
} from "../projectStorage.js";

type BroadcastCall = { wsId: string | null; event: string; data: unknown };

let tmpDir: string;
let broadcasts: BroadcastCall[];
let service: EditSessionService;

const HUMAN = "client-human";
const OTHER = "client-other";
const AI = "mcp-ai";

beforeEach(async () => {
  resetWorkspaceStateForTest();
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "edit-session-safety-"));
  await fs.writeFile(path.join(tmpDir, "harmony.json"), JSON.stringify({
    schemaVersion: "v3", dataDir: "data",
    entities: {
      screens: [{ id: "s1", no: 1, name: "画面1", kind: "list", path: "/s1", hasDesign: false }],
      tables: [{ id: "orders", no: 1, name: "古い名前" }],
    },
  }, null, 2), "utf-8");
  for (const c of [HUMAN, OTHER, AI]) { workspaceContextManager.connect(c); workspaceContextManager.setActivePath(c, tmpDir); }
  broadcasts = [];
  service = new EditSessionService((opts) => { broadcasts.push(opts); });
});

afterEach(async () => {
  vi.restoreAllMocks();
  resetWorkspaceStateForTest();
  await chmodTree(path.join(tmpDir, "data"), 0o755).catch(() => undefined);
  await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function chmodTree(dir: string, mode: number): Promise<void> {
  await fs.chmod(dir, mode);
  for (const e of await fs.readdir(dir, { withFileTypes: true })) if (e.isDirectory()) await chmodTree(path.join(dir, e.name), mode);
}

interface Kind {
  type: DraftResourceType;
  id: string;
  /** データフォルダからの、原本のファイル */
  file: string;
  /** 変更の通知の名前 */
  event: string;
  payload: (name: string) => Record<string, unknown>;
  /** 編集セッションを通らない書き込み (AI の MCP の tool が呼ぶのと同じ書き込み) */
  externalWrite: (root: string, name: string) => Promise<unknown>;
}

const KINDS: Kind[] = [
  { type: "table", id: "orders", file: "tables/orders.json", event: "tableChanged",
    payload: (n) => ({ id: "orders", name: n, columns: [] }), externalWrite: (r, n) => writeTable("orders", { id: "orders", name: n, columns: [] }, r) },
  { type: "process-flow", id: "pf1", file: "process-flows/pf1.json", event: "processFlowChanged",
    payload: (n) => ({ meta: { id: "pf1", name: n }, actions: [] }), externalWrite: (r, n) => writeProcessFlow("pf1", { meta: { id: "pf1", name: n }, actions: [] }, r) },
  { type: "view", id: "v1", file: "views/v1.json", event: "viewChanged",
    payload: (n) => ({ id: "v1", name: n }), externalWrite: (r, n) => writeView("v1", { id: "v1", name: n }, r) },
  { type: "view-definition", id: "vd1", file: "view-definitions/vd1.json", event: "viewDefinitionChanged",
    payload: (n) => ({ id: "vd1", name: n }), externalWrite: (r, n) => writeViewDefinition("vd1", { id: "vd1", name: n }, r) },
  { type: "page-layout", id: "pl1", file: "page-layouts/pl1.json", event: "pageLayoutChanged",
    payload: (n) => ({ id: "pl1", name: n }), externalWrite: (r, n) => writePageLayout("pl1", { id: "pl1", name: n }, r) },
  { type: "screen-item", id: "s1", file: "screens/s1.json", event: "screenItemsChanged",
    payload: (n) => ({ screenId: "s1", items: [{ id: n, label: n, type: "string" }] }),
    externalWrite: (r, n) => writeScreenItems("s1", { screenId: "s1", items: [{ id: n, label: n, type: "string" }] }, r) },
  { type: "sequence", id: "sq1", file: "sequences/sq1.json", event: "sequenceChanged",
    payload: (n) => ({ id: "sq1", name: n }), externalWrite: (r, n) => writeSequence("sq1", { id: "sq1", name: n }, r) },
  { type: "business-flow", id: "bf1", file: "business-flows/bf1.json", event: "businessFlowChanged",
    payload: (n) => ({ id: "bf1", name: n, lanes: [], steps: [] }), externalWrite: (r, n) => writeBusinessFlow("bf1", { id: "bf1", name: n, lanes: [], steps: [] }, r) },
  { type: "report", id: "rp1", file: "reports/rp1.json", event: "reportChanged",
    payload: (n) => ({ id: "rp1", name: n, sections: [] }), externalWrite: (r, n) => writeReport("rp1", { id: "rp1", name: n, sections: [] }, r) },
  { type: "generic-definition", id: "message__m1", file: "generic-definitions/message/m1.json", event: "genericDefinitionChanged",
    payload: (n) => ({ name: "m1", kind: "message", label: n }), externalWrite: (r, n) => writeGenericDefinition("m1", "message", { name: "m1", kind: "message", label: n }, r) },
];

const dataFile = (k: Kind) => path.join(tmpDir, "data", ...k.file.split("/"));
const idOf = (r: { editSession: unknown }) => (r.editSession as { id: string }).id;
const store = () => service.getOrCreateEditSessionStore(tmpDir);
const events = () => broadcasts.map((b) => b.event);

/** 編集を始めて、中身を 1 回変えたセッション */
function startEditing(k: Kind, who = HUMAN, name = "人の変更"): string {
  const id = idOf(service.create(who, k.type, k.id, who));
  service.update(who, id, k.payload(name));
  return id;
}

/** 原本のファイルの名前 (データフォルダの中) への置き換え (rename) を、容量不足で失敗させる */
function failRenameInto(match: (dest: string) => boolean, code = "ENOSPC"): void {
  const real = fs.rename.bind(fs);
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (match(String(to))) {
      const e = new Error(`${code}: no space left on device, rename '${String(from)}' -> '${String(to)}'`) as NodeJS.ErrnoException;
      e.code = code;
      throw e;
    }
    return real(from, to);
  });
}

async function expectFailedSave(k: Kind, editSessionId: string, reason: RegExp): Promise<void> {
  broadcasts = [];
  await expect(service.save(HUMAN, editSessionId)).rejects.toThrow(/保存できませんでした \(ファイルに書けません: /);
  await expect(service.save(HUMAN, editSessionId)).rejects.toThrow(reason);
  const s = store().getById(editSessionId)!;
  // 保存の記録を残さない (保存していない変更があるまま)
  expect(s.saveHistory).toEqual([]);
  expect(hasUnsavedChangesInSession(s)).toBe(true);
  expect(s.payload).toMatchObject(k.payload("人の変更"));
  // ほかの人・別のタブに「保存された」と知らせない
  expect(events()).not.toContain("editSession.saved");
  expect(events()).not.toContain(k.event);
  // 保存のときの控え (履歴の「保存」) も残さない
  const { history } = await service.listHistory(HUMAN, k.type, k.id);
  expect((history as Array<{ reason?: string }>).filter((h) => h.reason === "save")).toEqual([]);
  await expect(fs.access(dataFile(k))).rejects.toThrow();
}

async function expectSavedNow(k: Kind, editSessionId: string): Promise<void> {
  broadcasts = [];
  const res = await service.save(HUMAN, editSessionId);
  expect(res).toMatchObject({ ok: true });
  const s = store().getById(editSessionId)!;
  expect(s.saveHistory).toHaveLength(1);
  expect(hasUnsavedChangesInSession(s)).toBe(false);
  expect(events()).toContain("editSession.saved");
  expect(events()).toContain(k.event);
  await expect(fs.access(dataFile(k))).resolves.toBeUndefined();
}

describe("原本のファイルに書けなかった保存は、どの種類でも失敗として返る (#1775 の 2・3)", () => {
  for (const k of KINDS) {
    it(`${k.type}: 容量不足で書けない → 失敗。記録・知らせ・控えを残さず、もう一度保存すると書ける`, async () => {
      const id = startEditing(k);
      failRenameInto((to) => to === dataFile(k));
      await expectFailedSave(k, id, /ディスクの空き容量が足りません/);
      vi.restoreAllMocks();
      await expectSavedNow(k, id);
    });

    it(`${k.type}: 書けないフォルダ → 失敗。記録・知らせ・控えを残さず、書けるようにすると書ける`, async () => {
      const id = startEditing(k);
      const dir = path.dirname(dataFile(k));
      await fs.mkdir(dir, { recursive: true });
      await chmodTree(path.join(tmpDir, "data"), 0o555);
      await expectFailedSave(k, id, /書き込む権限がありません|EACCES/);
      await chmodTree(path.join(tmpDir, "data"), 0o755);
      await expectSavedNow(k, id);
    });
  }

  it("書けなかった保存のあと、ほかの人の保存は衝突にならない (失敗した保存を「保存した」とみなさない)", async () => {
    const k = KINDS[0];
    const mine = startEditing(k);
    failRenameInto((to) => to === dataFile(k));
    await expect(service.save(HUMAN, mine)).rejects.toThrow(/保存できませんでした/);
    vi.restoreAllMocks();
    const theirs = idOf(service.create(OTHER, k.type, k.id, OTHER));
    service.update(OTHER, theirs, k.payload("ほかの人の変更"));
    expect(await service.save(OTHER, theirs)).toMatchObject({ ok: true });
    // 自分のもう一度の保存は、ほかの人の保存のあとなので、上書き確認になる (黙って上書きしない)
    const again = await service.save(HUMAN, mine);
    expect(again).toMatchObject({ ok: false, conflict: { other: { editSessionId: theirs, kind: "session" } } });
  });

  it("2 段の保存 (確かめ → 書く) の書く段でも、書けなければ失敗として返る", async () => {
    const k = KINDS[0];
    const id = startEditing(k);
    expect(await service.save(HUMAN, id, { stage: "checkOnly" })).toEqual({ ok: true });
    failRenameInto((to) => to === dataFile(k));
    await expect(service.save(HUMAN, id, { stage: "commit" })).rejects.toThrow(/保存できませんでした/);
    expect(store().getById(id)!.saveHistory).toEqual([]);
  });

  it("上書きの保存 (force) でも、書けなければ失敗として返る", async () => {
    const k = KINDS[0];
    const id = startEditing(k);
    failRenameInto((to) => to === dataFile(k));
    await expect(service.save(HUMAN, id, { force: true })).rejects.toThrow(/保存できませんでした/);
    expect(store().getById(id)!.saveHistory).toEqual([]);
  });
});

describe("一覧の要約 (harmony.json) だけが書けなかったとき (#1775 の本文の最後)", () => {
  it("画面: 設計の内容は保存でき、保存は成功のまま、一覧が古いことを知らせる。次の保存で直る", async () => {
    const k = KINDS.find((x) => x.type === "screen-item")!;
    const id = idOf(service.create(HUMAN, k.type, k.id, HUMAN));
    service.update(HUMAN, id, { screenId: "s1", items: [], layout: { version: 1, nodes: [{ id: "n1", type: "text", props: { text: "x" } }] } });
    failRenameInto((to) => path.basename(to) === "harmony.json");
    const res = await service.save(HUMAN, id);
    expect(res.ok).toBe(true);
    expect((res as { warnings?: string[] }).warnings?.[0]).toMatch(/一覧の要約を更新できませんでした/);
    expect(JSON.parse(await fs.readFile(dataFile(k), "utf-8")).layout.nodes[0].id).toBe("n1");
    expect(events()).toContain("editSession.saved");
    vi.restoreAllMocks();
    service.update(HUMAN, id, { screenId: "s1", items: [], layout: { version: 1, nodes: [{ id: "n1", type: "text", props: { text: "y" } }] } });
    const res2 = await service.save(HUMAN, id);
    expect(res2).toMatchObject({ ok: true });
    expect((res2 as { warnings?: string[] }).warnings).toBeUndefined();
    const project = JSON.parse(await fs.readFile(path.join(tmpDir, "harmony.json"), "utf-8"));
    expect(project.entities.screens[0].hasDesign).toBe(true);
  });

  it("テーブル: 一覧の要約が書けなくても、保存は成功のまま知らせる", async () => {
    const k = KINDS[0];
    const id = startEditing(k);
    failRenameInto((to) => path.basename(to) === "harmony.json");
    const res = await service.save(HUMAN, id);
    expect(res.ok).toBe(true);
    expect((res as { warnings?: string[] }).warnings?.[0]).toMatch(/一覧の要約を更新できませんでした/);
    await expect(fs.access(dataFile(k))).resolves.toBeUndefined();
  });
});

describe("編集セッションを通らない書き込みのあとの保存は、上書き確認になる (#1775 の 7)", () => {
  for (const k of KINDS) {
    it(`${k.type}: 編集を始めたあとの AI の書き込み → 上書き確認。キャンセル (保存しない) なら自分の変更は残る。上書きで書ける`, async () => {
      await k.externalWrite(tmpDir, "元の内容");
      const id = startEditing(k);
      await service.rebase(HUMAN, id); // 編集を始めたときの版を覚え終わるのを待つ (rebase は同じ版を覚え直すだけ)
      await k.externalWrite(tmpDir, "AI の変更");
      broadcasts = [];
      const res = await service.save(HUMAN, id);
      expect(res).toMatchObject({ ok: false, conflict: { other: { kind: "external", displayLabel: "編集セッションの外 (AI など)" } } });
      // 確かめだけ (2 段の保存の前段) でも同じ
      expect(await service.save(HUMAN, id, { stage: "checkOnly" })).toMatchObject({ ok: false, conflict: { other: { kind: "external" } } });
      // キャンセル: 何も書かず、記録も残さない。自分の変更は残る
      const s = store().getById(id)!;
      expect(s.saveHistory).toEqual([]);
      expect(s.payload).toMatchObject(k.payload("人の変更"));
      expect(events()).not.toContain("editSession.saved");
      expect(await fs.readFile(dataFile(k), "utf-8")).toContain("AI の変更");
      // 上書き
      expect(await service.save(HUMAN, id, { force: true })).toMatchObject({ ok: true });
      expect(await fs.readFile(dataFile(k), "utf-8")).toContain("人の変更");
    });

    it(`${k.type}: 原本が無かったところへ、編集を始めたあとに AI が作った → 上書き確認`, async () => {
      const id = startEditing(k);
      await service.rebase(HUMAN, id);
      await k.externalWrite(tmpDir, "AI が作った");
      expect(await service.save(HUMAN, id)).toMatchObject({ ok: false, conflict: { other: { kind: "external" } } });
    });

    it(`${k.type}: 読み直したあと (rebase) なら、その前の AI の書き込みでは確認を出さない`, async () => {
      await k.externalWrite(tmpDir, "元の内容");
      const id = startEditing(k);
      await service.rebase(HUMAN, id);
      await k.externalWrite(tmpDir, "AI の変更");
      await service.rebase(HUMAN, id); // 画面が読み直した
      expect(await service.save(HUMAN, id)).toMatchObject({ ok: true });
    });
  }

  it("X-09 の再現: 画面で編集を始めたあと、AI がセッションを通らずに書き、利用者が帯を閉じて保存すると、AI の変更が黙って上書きされる (直したあとは確認になる)", async () => {
    const k = KINDS.find((x) => x.type === "screen-item")!;
    await k.externalWrite(tmpDir, "元の内容");
    const id = startEditing(k);
    await new Promise((r) => setTimeout(r, 50)); // 編集を始めたときの版を覚え終わるまで (rebase に頼らない)
    await k.externalWrite(tmpDir, "AIの変更"); // designer__set_screen_layout と同じ書き込み
    const res = await service.save(HUMAN, id);
    expect(res).toMatchObject({ ok: false, conflict: { other: { kind: "external" } } });
    expect(await fs.readFile(dataFile(k), "utf-8")).toContain("AIの変更");
  });

  it("自分の保存のあとの AI の書き込みも、次の保存の前に確認になる", async () => {
    const k = KINDS[0];
    const id = startEditing(k);
    expect(await service.save(HUMAN, id)).toMatchObject({ ok: true });
    await k.externalWrite(tmpDir, "AI の変更");
    service.update(HUMAN, id, k.payload("人の 2 回目"));
    expect(await service.save(HUMAN, id)).toMatchObject({ ok: false, conflict: { other: { kind: "external" } } });
  });

  it("覚えた版は、セッションのファイルにも残る (サーバを起動し直しても調べられる)", async () => {
    const k = KINDS[0];
    await k.externalWrite(tmpDir, "元の内容");
    const id = startEditing(k);
    await service.rebase(HUMAN, id);
    const persisted = JSON.parse(await fs.readFile(path.join(tmpDir, ".edit-sessions", `${id}.json`), "utf-8"));
    expect(typeof persisted.baseFileVersion).toBe("string");
  });

  it("参加していないセッションの読み直しは断る", async () => {
    const id = startEditing(KINDS[0]);
    await expect(service.rebase(OTHER, id)).rejects.toThrow(/参加していない/);
  });
});

describe("余計な確認を出さない (#1775 の 8)", () => {
  for (const k of KINDS) {
    it(`${k.type}: ふつうの保存と、自分の続けての保存`, async () => {
      await k.externalWrite(tmpDir, "元の内容");
      const id = startEditing(k);
      expect(await service.save(HUMAN, id)).toMatchObject({ ok: true });
      service.update(HUMAN, id, k.payload("2 回目"));
      expect(await service.save(HUMAN, id)).toMatchObject({ ok: true });
      service.update(HUMAN, id, k.payload("3 回目"));
      expect(await service.save(HUMAN, id)).toMatchObject({ ok: true });
    });
  }

  it("AI が同じ編集セッションに入って書いて保存したあと、人が続けて保存しても確認を出さない", async () => {
    const k = KINDS[0];
    const id = startEditing(k);
    service.attachAsView(AI, id, "Claude@AI", HUMAN);
    service.transferEdit(AI, id);
    service.update(AI, id, k.payload("AI の変更"));
    expect(await service.save(AI, id)).toMatchObject({ ok: true });
    service.transferEdit(HUMAN, id);
    service.update(HUMAN, id, k.payload("人の続き"));
    expect(await service.save(HUMAN, id)).toMatchObject({ ok: true });
  });

  it("AI が別の編集セッションで保存したとき、そのセッションが Active のうちはセッションどうしの確認 1 つだけ (編集セッションの外とはみなさない)", async () => {
    const k = KINDS[0];
    const mine = startEditing(k);
    const ai = startEditing(k, AI, "AI の変更");
    expect(await service.save(AI, ai)).toMatchObject({ ok: true });
    expect(await service.save(HUMAN, mine)).toMatchObject({ ok: false, conflict: { other: { editSessionId: ai, kind: "session" } } });
  });

  it("別のセッションが保存して終わったあと (AI の create → update → save → discard) の保存は、確認を出す (どちらの判定にもかからず黙って消えていた)", async () => {
    const k = KINDS.find((x) => x.type === "screen-item")!;
    await k.externalWrite(tmpDir, "元の内容");
    const mine = startEditing(k);
    await service.rebase(HUMAN, mine);
    const ai = startEditing(k, AI, "AI の変更");
    expect(await service.save(AI, ai)).toMatchObject({ ok: true });
    await service.discard(AI, ai);
    const res = await service.save(HUMAN, mine);
    expect(res).toMatchObject({ ok: false, conflict: { other: { kind: "external" } } });
    expect((res as { conflict: { other: { displayLabel: string } } }).conflict.other.displayLabel).toMatch(/終わった編集セッション/);
    expect(await fs.readFile(dataFile(k), "utf-8")).toContain("AI の変更");
    // 上書きすれば自分の内容で書ける
    expect(await service.save(HUMAN, mine, { force: true })).toMatchObject({ ok: true });
    expect(await fs.readFile(dataFile(k), "utf-8")).toContain("人の変更");
  });

  it("汎用定義の画面の形 (保存のたびにセッションを破棄して作り直す): B の保存のあとの A の保存は確認になる", async () => {
    const k = KINDS.find((x) => x.type === "generic-definition")!;
    await k.externalWrite(tmpDir, "元の内容");
    const a = startEditing(k, HUMAN, "A の変更");
    await service.rebase(HUMAN, a);
    const b = startEditing(k, OTHER, "B の変更");
    await service.rebase(OTHER, b);
    expect(await service.save(OTHER, b)).toMatchObject({ ok: true });
    await service.discard(OTHER, b);
    const b2 = idOf(service.create(OTHER, k.type, k.id, OTHER)); // 作り直し
    await service.rebase(OTHER, b2);
    expect(await service.save(HUMAN, a)).toMatchObject({ ok: false, conflict: { other: { kind: "external" } } });
    // 作り直した B は、自分の保存の中身から続けるので、続けての保存で確認は出ない
    service.update(OTHER, b2, k.payload("B の 2 回目"));
    expect(await service.save(OTHER, b2)).toMatchObject({ ok: true });
  });

  it("同じ画面のデザインと項目定義を同じブラウザで行き来しても、片方の保存で、もう片方に外の書き込みの確認を出さない", async () => {
    const k = KINDS.find((x) => x.type === "screen-item")!;
    await k.externalWrite(tmpDir, "元の内容");
    const design = idOf(service.create(HUMAN, k.type, k.id, HUMAN));
    const items = idOf(service.create(HUMAN, k.type, k.id, HUMAN));
    await service.rebase(HUMAN, items);
    service.update(HUMAN, design, k.payload("デザインの変更"));
    expect(await service.save(HUMAN, design)).toMatchObject({ ok: true });
    service.update(HUMAN, items, k.payload("項目定義の変更"));
    expect(await service.save(HUMAN, items)).toMatchObject({ ok: true });
  });

  it("中身が同じ書き直し (触っただけ) では確認を出さない", async () => {
    const k = KINDS[0];
    await k.externalWrite(tmpDir, "元の内容");
    const id = startEditing(k);
    await service.rebase(HUMAN, id);
    const before = await fs.readFile(dataFile(k));
    await fs.writeFile(dataFile(k), before);
    expect(await service.save(HUMAN, id)).toMatchObject({ ok: true });
  });
});

describe("元の版は、画面が実際に読んだ中身の版 (#1775 の 7・レビューの条件)", () => {
  it("読み直しの知らせ (rebase) のあと、画面が読むまでの間に書かれた変更は、読んだことにしない (保存の前に確認になる)", async () => {
    const k = KINDS[0];
    await k.externalWrite(tmpDir, "元の内容");
    const id = startEditing(k);
    // 画面は rebase の応答を待ってから原本を読む。応答のあと・読む前に AI が書いた
    await service.rebase(HUMAN, id);
    await k.externalWrite(tmpDir, "AI の変更 (知らせと読みの間)");
    // 画面はその後に読んだが、元の版は rebase の時点のもの → 保存の前に確認になる (黙って上書きしない)
    expect(await service.save(HUMAN, id)).toMatchObject({ ok: false, conflict: { other: { kind: "external" } } });
  });

  it("元の版を覚えていない (この決まりの前のセッション・改名で付け替えた) ときは、確認を出す側に倒す", async () => {
    const k = KINDS[0];
    await k.externalWrite(tmpDir, "元の内容");
    const id = startEditing(k);
    await service.rebase(HUMAN, id);
    delete store().getById(id)!.baseFileVersion;
    const res = await service.save(HUMAN, id);
    expect(res).toMatchObject({ ok: false, conflict: { other: { kind: "external" } } });
    expect((res as { conflict: { other: { displayLabel: string } } }).conflict.other.displayLabel).toMatch(/版が分からない/);
    // 上書きすると書け、その版を覚えるので、次からは確認を出さない
    expect(await service.save(HUMAN, id, { force: true })).toMatchObject({ ok: true });
    service.update(HUMAN, id, k.payload("2 回目"));
    expect(await service.save(HUMAN, id)).toMatchObject({ ok: true });
  });

  it("資源の ID の改名でセッションを付け替えたら、元の版を忘れ、次の保存は確認になる", async () => {
    const k = KINDS[0];
    await k.externalWrite(tmpDir, "元の内容");
    const id = startEditing(k);
    await service.rebase(HUMAN, id);
    await service.migrateResourceIdRaw(tmpDir, "table", "orders", "table", "orders");
    expect(await service.save(HUMAN, id)).toMatchObject({ ok: false, conflict: { other: { kind: "external" } } });
  });

  it("サーバを起動し直したあと: セッションのファイルから元の版を読み戻し、外の書き込みを確かめられる", async () => {
    const k = KINDS[0];
    await k.externalWrite(tmpDir, "元の内容");
    const id = startEditing(k);
    await service.rebase(HUMAN, id);
    await new Promise((r) => setTimeout(r, 50)); // セッションのファイルへの書き出しを待つ
    // 起動し直し (メモリの中身は無くなる)
    const restarted = new EditSessionService(() => undefined);
    await restarted.fetchPayload(HUMAN, id); // 画面がつなぎ直して中身を読む (ファイルから戻す)
    await k.externalWrite(tmpDir, "AI の変更");
    expect(await restarted.save(HUMAN, id)).toMatchObject({ ok: false, conflict: { other: { kind: "external" } } });
  });

  it("サーバを起動し直したあと、元の版が残っていないセッション (この決まりの前に作ったもの) は、確認を出す側に倒す", async () => {
    const k = KINDS[0];
    await k.externalWrite(tmpDir, "元の内容");
    const id = startEditing(k);
    await service.rebase(HUMAN, id);
    await new Promise((r) => setTimeout(r, 50));
    const file = path.join(tmpDir, ".edit-sessions", `${id}.json`);
    const persisted = JSON.parse(await fs.readFile(file, "utf-8"));
    delete persisted.baseFileVersion;
    await fs.writeFile(file, JSON.stringify(persisted));
    const restarted = new EditSessionService(() => undefined);
    await restarted.fetchPayload(HUMAN, id);
    expect(await restarted.save(HUMAN, id)).toMatchObject({ ok: false, conflict: { other: { kind: "external" } } });
  });
});

describe("画面の側が本体を書く種類 (規約・拡張・画面フロー) の外の書き込み (レビューの条件 2)", () => {
  const writeHarmony = async (mut: (h: Record<string, unknown> & { entities: Record<string, unknown[]> }) => void) => {
    const f = path.join(tmpDir, "harmony.json");
    const h = JSON.parse(await fs.readFile(f, "utf-8"));
    h.entities.screenTransitions ??= [];
    mut(h);
    await fs.writeFile(f, JSON.stringify(h, null, 2));
  };
  /** 画面フローの編集セッションの中身 (frontend の FlowProject の形) */
  const flowPayload = (over: Record<string, unknown> = {}) => ({
    version: 1, name: "テスト",
    screens: [{ id: "s1", no: 1, name: "画面1", kind: "list", path: "/s1", hasDesign: false, position: { x: 0, y: 0 }, size: { width: 1, height: 1 } }],
    groups: [], edges: [], tables: [{ id: "orders", no: 1, name: "古い名前" }], processFlows: [], sequences: [], views: [],
    ...over,
  });

  it("規約: 編集を始めたあとの AI の書き込み → 確かめ (checkOnly) で確認。画面が書いて記録 (commit) したあとは確認を出さない", async () => {
    await writeConventions({ version: 1, msg: {} }, tmpDir);
    const id = idOf(service.create(HUMAN, "convention", "singleton", HUMAN));
    service.update(HUMAN, id, { version: 1, msg: { a: 1 } });
    await service.rebase(HUMAN, id);
    await writeConventions({ version: 1, msg: { ai: 1 } }, tmpDir); // designer__save_conventions と同じ書き込み
    expect(await service.save(HUMAN, id, { stage: "checkOnly" })).toMatchObject({ ok: false, conflict: { other: { kind: "external" } } });
    // 上書き: 画面が本体を書いてから記録
    await writeConventions({ version: 1, msg: { a: 1 } }, tmpDir);
    expect(await service.save(HUMAN, id, { stage: "commit" })).toMatchObject({ ok: true });
    service.update(HUMAN, id, { version: 1, msg: { a: 2 } });
    expect(await service.save(HUMAN, id, { stage: "checkOnly" })).toEqual({ ok: true });
  });

  it("拡張: 編集を始めたあとの AI の書き込み (同じ種類のファイル) → 確認。別の種類のファイルなら確認を出さない", async () => {
    await writeExtensionsFile("steps", { namespace: "a", steps: {} }, tmpDir, { skipValidation: true });
    const id = idOf(service.create(HUMAN, "extension", "steps", HUMAN));
    await service.rebase(HUMAN, id);
    await writeExtensionsFile("fieldTypes", { namespace: "a", fieldTypes: [] }, tmpDir, { skipValidation: true });
    expect(await service.save(HUMAN, id, { stage: "checkOnly" })).toEqual({ ok: true });
    await writeExtensionsFile("steps", { namespace: "a", steps: { x: {} } }, tmpDir, { skipValidation: true });
    expect(await service.save(HUMAN, id, { stage: "checkOnly" })).toMatchObject({ ok: false, conflict: { other: { kind: "external" } } });
  });

  it("画面フロー: 編集中に AI がテーブルを足した・画面の名前を変えた → 保存で消えるので確認", async () => {
    const id = idOf(service.create(HUMAN, "flow", "singleton", HUMAN));
    await service.rebase(HUMAN, id);
    service.update(HUMAN, id, flowPayload());
    await writeHarmony((h) => { h.entities.tables.push({ id: "ai-table", no: 2, name: "AI のテーブル" }); }); // designer__add_table
    const res = await service.save(HUMAN, id, { stage: "checkOnly" });
    expect(res).toMatchObject({ ok: false, conflict: { other: { kind: "external" } } });
    // 画面の名前の変更も同じ
    const id2 = idOf(service.create(OTHER, "flow", "singleton", OTHER));
    await service.rebase(OTHER, id2);
    service.update(OTHER, id2, flowPayload({ tables: [{ id: "orders" }, { id: "ai-table" }] }));
    await writeHarmony((h) => { (h.entities.screens[0] as Record<string, unknown>).name = "AI が変えた名前"; });
    expect(await service.save(OTHER, id2, { stage: "checkOnly" })).toMatchObject({ ok: false, conflict: { other: { kind: "external" } } });
  });

  it("画面フロー: 画面フロー自身が作った画面 (書く中身にもある)・一覧の要約だけの変更では確認を出さない", async () => {
    const id = idOf(service.create(HUMAN, "flow", "singleton", HUMAN));
    await service.rebase(HUMAN, id);
    const newScreen = { id: "s2", no: 2, name: "新しい画面", kind: "form", path: "/s2", hasDesign: false, position: { x: 0, y: 0 }, size: { width: 1, height: 1 } };
    service.update(HUMAN, id, flowPayload({ screens: [...flowPayload().screens, newScreen] }));
    await writeHarmony((h) => {
      h.entities.screens.push({ id: "s2", no: 2, name: "新しい画面", kind: "form", path: "/s2", hasDesign: false });
      (h.entities.tables[0] as Record<string, unknown>).updatedAt = "2026-12-24T00:00:00Z"; // ほかの設計の保存で要約だけが変わった
      (h.entities.screens[0] as Record<string, unknown>).hasDesign = true;
    });
    expect(await service.save(HUMAN, id, { stage: "checkOnly" })).toEqual({ ok: true });
  });

  it("画面フロー: 画面が書いて記録 (commit) したあとは、その版を元にする", async () => {
    const id = idOf(service.create(HUMAN, "flow", "singleton", HUMAN));
    await service.rebase(HUMAN, id);
    service.update(HUMAN, id, flowPayload({ name: "新しい名前" }));
    expect(await service.save(HUMAN, id, { stage: "checkOnly" })).toEqual({ ok: true });
    await writeHarmony((h) => { (h as { meta?: Record<string, unknown> }).meta = { name: "新しい名前" }; }); // persistProject
    expect(await service.save(HUMAN, id, { stage: "commit" })).toMatchObject({ ok: true });
    service.update(HUMAN, id, flowPayload({ name: "新しい名前", tables: [] }));
    expect(await service.save(HUMAN, id, { stage: "checkOnly" })).toEqual({ ok: true });
  });

  describe("別々の遷移を同時に足して保存する (#1827: 遷移を足してもワークスペースの更新日時は進まない。判定はその値に頼らない)", () => {
    const screens = [
      { id: "s1", no: 1, name: "画面1", kind: "list", path: "/s1", hasDesign: false },
      { id: "s2", no: 2, name: "画面2", kind: "form", path: "/s2", hasDesign: false },
    ];
    const node = (s: typeof screens[number]) => ({ ...s, position: { x: 0, y: 0 }, size: { width: 1, height: 1 } });
    const edge = (source: string, target: string) => ({ id: `${source}--${target}`, source, target, label: "", trigger: "click" });
    const withEdges = (edges: unknown[]) => flowPayload({ screens: screens.map(node), edges });
    const meta = { id: "t", uuid: "b8894d2c-d0b5-4a14-8068-64b66011c29e", name: "テスト", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
    /** 画面フローの保存が書く harmony.json (persistFlowProject と同じく、遷移の一覧を、画面の持つ一覧で書き戻す。更新日時は今にして送る) */
    const persistFlow = async (edges: Array<{ id: string; source: string; target: string }>) => {
      const { readProject, writeProject } = await import("../projectStorage.js");
      const cur = await readProject(tmpDir) as Record<string, unknown> & { entities: Record<string, unknown> };
      await writeProject({ ...cur, meta: { ...(cur.meta as object), updatedAt: new Date().toISOString() }, entities: { ...cur.entities, screenTransitions: edges.map((e) => ({ id: e.id, sourceScreenId: e.source, targetScreenId: e.target, trigger: "click" })) } }, tmpDir);
    };
    const harmonyAt = async () => JSON.parse(await fs.readFile(path.join(tmpDir, "harmony.json"), "utf-8")).meta.updatedAt;
    beforeEach(async () => {
      await writeHarmony((h) => { (h as Record<string, unknown>).meta = meta; h.entities.screens = screens; h.entities.screenTransitions = []; });
    });

    it("人と AI: 人の編集中に AI が別の遷移を足す → 人の保存は、確かめ (checkOnly) で上書きの確認になる (黙って AI の遷移を消さない)", async () => {
      const id = idOf(service.create(HUMAN, "flow", "singleton", HUMAN));
      await service.rebase(HUMAN, id);
      service.update(HUMAN, id, withEdges([edge("s1", "s2")]));
      const { addEdgeToFiles } = await import("../screenFlowFiles.js");
      const r = await addEdgeToFiles(tmpDir, { source: "s2", target: "s1", label: "AI" }); // designer__add_edge (ブラウザ無し)
      expect(r.edgeId).toBe("s2--s1");
      expect(await harmonyAt(), "AI が遷移を足しても、ワークスペースの更新日時は進まない").toBe(meta.updatedAt);
      expect(await service.save(HUMAN, id, { stage: "checkOnly" })).toMatchObject({ ok: false, conflict: { other: { kind: "external" } } });
      // AI の遷移を取り込んで (読み直して) 足せば、確認にならない
      await service.rebase(HUMAN, id);
      service.update(HUMAN, id, withEdges([edge("s2", "s1"), edge("s1", "s2")]));
      expect(await service.save(HUMAN, id, { stage: "checkOnly" })).toEqual({ ok: true });
    });

    it("人と人: 2 人が同時に別々の遷移を足す → 先に保存した人の遷移があるので、あとの人の保存は確認になる (黙って上書きしない)", async () => {
      const a = idOf(service.create(HUMAN, "flow", "singleton", HUMAN));
      await service.rebase(HUMAN, a);
      const b = idOf(service.create(OTHER, "flow", "singleton", OTHER));
      await service.rebase(OTHER, b);
      service.update(HUMAN, a, withEdges([edge("s1", "s2")]));
      service.update(OTHER, b, withEdges([edge("s2", "s1")]));
      // 先の人: 確かめ → 画面が本体を書く → 記録
      expect(await service.save(HUMAN, a, { stage: "checkOnly" })).toEqual({ ok: true });
      await persistFlow([edge("s1", "s2")]);
      expect(await service.save(HUMAN, a, { stage: "commit" })).toMatchObject({ ok: true });
      expect(await harmonyAt(), "遷移を足しても、ワークスペースの更新日時は進まない").toBe(meta.updatedAt);
      // あとの人: 先の人の遷移を消してしまうので、確認になる
      const res = await service.save(OTHER, b, { stage: "checkOnly" });
      expect(res).toMatchObject({ ok: false });
      expect(JSON.parse(await fs.readFile(path.join(tmpDir, "harmony.json"), "utf-8")).entities.screenTransitions.map((t: { id: string }) => t.id)).toEqual(["s1--s2"]);
    });
  });

  it("ER 図は調べない (図の位置だけで、AI が書く道が無く、失っても置き直せる)", async () => {
    const id = idOf(service.create(HUMAN, "er-layout", "singleton", HUMAN));
    expect(await service.save(HUMAN, id, { stage: "checkOnly" })).toEqual({ ok: true });
  });
});
