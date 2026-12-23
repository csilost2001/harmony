/**
 * editSessionService.test.ts (#1345)
 *
 * EditSessionService.save の resource change broadcast 契約を固定する。
 * 通常保存 handler は originating client を exclude する一方、editSession.save は
 * same-SPA consumer と originating editor の双方へ echo する。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { EditSessionService } from "./editSessionService.js";
import { WsBridge } from "../wsBridge.js";
import { workspaceContextManager, _resetForTest as resetWorkspaceStateForTest } from "../workspaceState.js";

type BroadcastCall = {
  wsId: string | null;
  event: string;
  data: unknown;
  excludeClientId?: string;
};

let tmpDir: string;
let otherTmpDir: string;
let broadcasts: BroadcastCall[];
let service: EditSessionService;

beforeEach(async () => {
  resetWorkspaceStateForTest();
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "edit-session-service-test-"));
  otherTmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "edit-session-service-other-"));
  await fs.writeFile(
    path.join(tmpDir, "harmony.json"),
    JSON.stringify({ schemaVersion: "v3", dataDir: "data" }, null, 2),
    "utf-8",
  );

  workspaceContextManager.connect("client-editor");
  workspaceContextManager.connect("client-consumer");
  workspaceContextManager.connect("client-other-workspace");
  workspaceContextManager.setActivePath("client-editor", tmpDir);
  workspaceContextManager.setActivePath("client-consumer", tmpDir);
  workspaceContextManager.setActivePath("client-other-workspace", otherTmpDir);

  broadcasts = [];
  service = new EditSessionService((opts) => {
    broadcasts.push(opts);
  });
});

afterEach(async () => {
  resetWorkspaceStateForTest();
  // save 後の非同期な履歴書き込みが残っていると ENOTEMPTY になるため、削除はリトライする
  await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  await fs.rm(otherTmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe("EditSessionService.save resource change broadcast", () => {
  it("tableChanged は originating editor を除外せず同 workspace consumer にも届く契約", async () => {
    const { editSession } = service.create("client-editor", "table", "orders", "受注");
    const editSessionId = (editSession as { id: string }).id;
    service.attachAsView("client-consumer", editSessionId, "別ページ consumer");
    service.update("client-editor", editSessionId, {
      id: "orders",
      name: "受注",
      columns: [],
    });

    const result = await service.save("client-editor", editSessionId);

    expect(result.ok).toBe(true);
    const tableChanged = broadcasts.find((call) => call.event === "tableChanged");
    expect(tableChanged).toEqual({
      wsId: tmpDir,
      event: "tableChanged",
      data: { tableId: "orders" },
    });
    expect(tableChanged?.excludeClientId).toBeUndefined();

    const deliveredClientIds = workspaceContextManager
      .getClientIdsByPath(tableChanged?.wsId ?? "")
      .filter((clientId) => clientId !== tableChanged?.excludeClientId);

    expect(deliveredClientIds).toContain("client-consumer");
    expect(deliveredClientIds).toContain("client-editor");
    expect(deliveredClientIds).not.toContain("client-other-workspace");
  });

  it("業務フローの編集セッションを保存すると、business-flows/<id>.json に書かれて businessFlowChanged が配信される", async () => {
    const { editSession } = service.create("client-editor", "business-flow", "order-flow", "業務フロー");
    const editSessionId = (editSession as { id: string }).id;
    service.update("client-editor", editSessionId, {
      id: "order-flow", name: "注文フロー", lanes: [{ id: "l1", name: "顧客" }], steps: [{ id: "s1", lane: "l1", kind: "start", name: "開始" }],
    });

    const result = await service.save("client-editor", editSessionId);
    expect(result.ok).toBe(true);

    const written = JSON.parse(await fs.readFile(path.join(tmpDir, "data", "business-flows", "order-flow.json"), "utf-8"));
    expect(written.name).toBe("注文フロー");
    expect(broadcasts.find((call) => call.event === "businessFlowChanged")?.data).toEqual({ flowId: "order-flow" });
  });

  it("保存すると、一覧 (harmony.json の entities) の要約 (名前・列数) も保存した内容に合わせる。並び番号は保ち、要約が変わらなければ harmony.json を書かない (#1627)", async () => {
    const project = {
      schemaVersion: "v3", dataDir: "data",
      entities: { viewDefinitions: [{ id: "orders-list", no: 3, name: "注文一覧", kind: "list", columnCount: 0 }] },
    };
    await fs.writeFile(path.join(tmpDir, "harmony.json"), JSON.stringify(project, null, 2), "utf-8");
    const { editSession } = service.create("client-editor", "view-definition", "orders-list", "注文一覧");
    const editSessionId = (editSession as { id: string }).id;
    service.update("client-editor", editSessionId, {
      id: "orders-list", name: "注文一覧 (改)", kind: "list", sourceTableId: "orders",
      columns: [{ name: "orderNumber", type: "string" }],
    });

    expect((await service.save("client-editor", editSessionId)).ok).toBe(true);
    const harmonyPath = path.join(tmpDir, "harmony.json");
    const after = JSON.parse(await fs.readFile(harmonyPath, "utf-8"));
    expect(after.entities.viewDefinitions[0]).toMatchObject({ id: "orders-list", no: 3, name: "注文一覧 (改)", kind: "list", sourceTableId: "orders", columnCount: 1 });
    // 一覧の要約は、変更の通知より前に書く (通知を受けて読み直す一覧が、新しい名前を読む)
    expect(broadcasts.some((call) => call.event === "viewDefinitionChanged")).toBe(true);

    // 同じ内容でもう一度保存しても、harmony.json は書き換えない
    const mtime = (await fs.stat(harmonyPath)).mtimeMs;
    await new Promise((r) => setTimeout(r, 20));
    service.update("client-editor", editSessionId, {
      id: "orders-list", name: "注文一覧 (改)", kind: "list", sourceTableId: "orders",
      columns: [{ name: "orderNumber", type: "string" }],
    });
    expect((await service.save("client-editor", editSessionId)).ok).toBe(true);
    expect((await fs.stat(harmonyPath)).mtimeMs).toBe(mtime);
  });

  it("ページレイアウトを保存すると、一覧の要約 (名前・region の数・割り当て・処理フローの有無) も合わせる (#1627)", async () => {
    const project = {
      schemaVersion: "v3", dataDir: "data",
      entities: { pageLayouts: [{ id: "main-layout", no: 2, name: "旧名", regionCount: 0, assignmentCount: 0, hasProcessFlow: false, hasDesign: false }] },
    };
    await fs.writeFile(path.join(tmpDir, "harmony.json"), JSON.stringify(project, null, 2), "utf-8");
    const { editSession } = service.create("client-editor", "page-layout", "main-layout", "旧名");
    const editSessionId = (editSession as { id: string }).id;
    service.update("client-editor", editSessionId, {
      id: "main-layout", name: "共通の枠", maturity: "draft", processFlowId: "layout-init",
      regions: [{ id: "header" }, { id: "footer" }],
      assignments: { header: "site-header" },
    });

    expect((await service.save("client-editor", editSessionId)).ok).toBe(true);
    const after = JSON.parse(await fs.readFile(path.join(tmpDir, "harmony.json"), "utf-8"));
    expect(after.entities.pageLayouts[0]).toEqual({
      id: "main-layout", no: 2, name: "共通の枠", maturity: "draft",
      regionCount: 2, assignmentCount: 1, hasProcessFlow: true, hasDesign: true,
    });
  });

  it("処理フローを保存すると、一覧の要約に screenId・注記の数も合わせ、原本から外した項目は一覧からも消す (#1627)", async () => {
    const project = {
      schemaVersion: "v3", dataDir: "data",
      entities: { processFlows: [{ id: "order-confirm", no: 1, name: "注文確定", flowType: "screen", screenId: "order-screen", actionCount: 0, notesCount: 0 }] },
    };
    await fs.writeFile(path.join(tmpDir, "harmony.json"), JSON.stringify(project, null, 2), "utf-8");
    const { editSession } = service.create("client-editor", "process-flow", "order-confirm", "注文確定");
    const editSessionId = (editSession as { id: string }).id;
    service.update("client-editor", editSessionId, {
      meta: { id: "order-confirm", name: "注文を確定する", flowType: "screen" }, // screenId を外した
      authoring: { notes: [{ id: "n1" }] },
      actions: [{
        id: "a1", steps: [
          { id: "s1", kind: "branch", notes: [{ id: "n2" }], branches: [{ steps: [{ id: "s2", notes: [{ id: "n3" }] }] }] },
          { id: "s3", kind: "loop", steps: [{ id: "s4", notes: [{ id: "n4" }] }] },
        ],
      }],
    });

    expect((await service.save("client-editor", editSessionId)).ok).toBe(true);
    const after = JSON.parse(await fs.readFile(path.join(tmpDir, "harmony.json"), "utf-8"));
    expect(after.entities.processFlows[0]).toEqual({
      id: "order-confirm", no: 1, name: "注文を確定する", flowType: "screen", actionCount: 1, notesCount: 4,
    });
  });

  it("帳票の編集セッションを保存すると、reports/<id>.json に書かれて reportChanged が配信される", async () => {
    const { editSession } = service.create("client-editor", "report", "delivery", "帳票");
    const editSessionId = (editSession as { id: string }).id;
    service.update("client-editor", editSessionId, { id: "delivery", name: "納品書", sections: [{ id: "s1", kind: "detail", fields: [] }] });

    const result = await service.save("client-editor", editSessionId);
    expect(result.ok).toBe(true);

    const written = JSON.parse(await fs.readFile(path.join(tmpDir, "data", "reports", "delivery.json"), "utf-8"));
    expect(written.name).toBe("納品書");
    expect(broadcasts.find((call) => call.event === "reportChanged")?.data).toEqual({ reportId: "delivery" });
  });

  it("業務フロー・帳票の編集セッションは、書けない形の payload を保存すると失敗し、ファイルも作らず、変更の通知も出さない", async () => {
    for (const [type, id, bad, dir] of [
      ["business-flow", "bad-flow", { id: "bad-flow", name: "x", lanes: [] }, "business-flows"], // steps が無い
      ["report", "bad-report", { id: "bad-report", name: "x" }, "reports"], // sections が無い
    ] as const) {
      const { editSession } = service.create("client-editor", type, id, "x");
      const editSessionId = (editSession as { id: string }).id;
      service.update("client-editor", editSessionId, bad);
      await expect(service.save("client-editor", editSessionId)).rejects.toThrow(/の形で指定してください/);
      await expect(fs.access(path.join(tmpDir, "data", dir, `${id}.json`))).rejects.toThrow();
      expect(broadcasts.find((c) => c.event === (type === "report" ? "reportChanged" : "businessFlowChanged"))).toBeUndefined();
    }
  });

  it("#1368 Codex Round 3 Must-fix: long composite generic-definition resourceId (>64 chars) も WS handler が accept する", async () => {
    // assertSafeName は max 64 chars だが、`${kind}__${name}` 形式は最大 64 + 2 + 64 = 130 chars
    // schema-valid な長い name で 64 chars を超える事例を捕捉する (Round 3 で観測):
    //   kind = "data-contract" (13 chars), name = 52-char schema-valid name → 13+2+52 = 67 chars
    const { editSessionHandlers } = await import("../wsHandlers/editSession.js");
    const createHandler = editSessionHandlers["editSession.create"];
    const longName = "A_very_long_but_schema_valid_generic_def_name_OrderForm";
    expect(longName.length).toBe(55);
    const longResourceId = `data-contract__${longName}`;
    expect(longResourceId.length).toBeGreaterThan(64); // assertSafeName max 64 を超える

    let respondedResult: unknown = undefined;
    let respondedError: string | undefined;
    const captures: Array<{ rid: string }> = [];
    const stubBridge = {
      editSessionCreate: (_clientId: string, _rt: string, rid: string) => {
        captures.push({ rid });
        return { editSession: { id: "stub-long-es", resourceId: rid } };
      },
    };

    await createHandler({
      params: {
        resourceType: "generic-definition",
        resourceId: longResourceId,
        displayLabel: "tester",
      },
      clientId: "client-test",
      root: () => tmpDir,
      wsId: () => tmpDir,
      respond: (r) => { respondedResult = r; },
      respondError: (e) => { respondedError = e; },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      bridge: stubBridge as any,
    });

    expect(respondedError).toBeUndefined();
    expect(respondedResult).toEqual({ editSession: { id: "stub-long-es", resourceId: longResourceId } });
    expect(captures[0].rid).toBe(longResourceId);
  });

  it("#1368 Codex Round 3 Must-fix: WS handler が generic-definition resourceId の decoded kind / name を別個に検証する (invalid は reject)", async () => {
    const { editSessionHandlers } = await import("../wsHandlers/editSession.js");
    const createHandler = editSessionHandlers["editSession.create"];

    // ケース 1: `__` separator 無し → reject
    let errFromMissingSep: string | undefined;
    await createHandler({
      params: { resourceType: "generic-definition", resourceId: "no-separator-here" },
      clientId: "c1", root: () => tmpDir, wsId: () => tmpDir,
      respond: () => undefined,
      respondError: (e) => { errFromMissingSep = e; },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      bridge: {} as any,
    });
    expect(errFromMissingSep).toMatch(/generic-definition resourceId.*'\${kind}__\${name}'/);

    // ケース 2: 不正な decoded kind (`_` を含む = kind regex 違反) → reject
    let errFromBadKind: string | undefined;
    await createHandler({
      params: { resourceType: "generic-definition", resourceId: "data_contract__Order" },
      clientId: "c2", root: () => tmpDir, wsId: () => tmpDir,
      respond: () => undefined,
      respondError: (e) => { errFromBadKind = e; },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      bridge: {} as any,
    });
    expect(errFromBadKind).toMatch(/decoded kind/);
  });

  it("#1368 Codex Round 2 Must-fix: WS handler editSession.create が resourceType=\"generic-definition\" を accept する (VALID_RESOURCE_TYPES allowlist)", async () => {
    // backend/src/wsHandlers/editSession.ts の VALID_RESOURCE_TYPES に "generic-definition"
    // が含まれていないと、frontend GenericDefinitionEditor の `editSession.create` が
    // assertResourceType で reject される (Round 2 で観測 — 実 browser 経路で動作不能だった)。
    //
    // editSessionHandlers["editSession.create"] を直接呼出し、stub bridge で
    // editSessionCreate を caputure する。
    const { editSessionHandlers } = await import("../wsHandlers/editSession.js");
    const createHandler = editSessionHandlers["editSession.create"];
    expect(createHandler).toBeDefined();

    let respondedResult: unknown = undefined;
    let respondedError: string | undefined;
    const captures: Array<{ clientId: string; rt: string; rid: string }> = [];
    const stubBridge = {
      editSessionCreate: (clientId: string, rt: string, rid: string, _label?: string) => {
        captures.push({ clientId, rt, rid });
        return { editSession: { id: "stub-es-id", resourceType: rt, resourceId: rid } };
      },
    };

    await createHandler({
      params: {
        resourceType: "generic-definition",
        resourceId: "data-contract__OrderForm",
        displayLabel: "tester",
      },
      clientId: "client-test",
      root: () => tmpDir,
      wsId: () => tmpDir,
      respond: (r) => { respondedResult = r; },
      respondError: (e) => { respondedError = e; },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      bridge: stubBridge as any,
    });

    expect(respondedError).toBeUndefined();
    expect(respondedResult).toEqual({
      editSession: { id: "stub-es-id", resourceType: "generic-definition", resourceId: "data-contract__OrderForm" },
    });
    expect(captures).toHaveLength(1);
    expect(captures[0]).toMatchObject({ rt: "generic-definition", rid: "data-contract__OrderForm" });
  });

  it("#1368 Codex Round 1 Must-fix: 不正な decoded kind / name は store.save 前に reject される", async () => {
    // 不正な kind ( `_` を含む = kind regex `[a-z][a-z0-9:-]{0,63}` 違反)
    // resourceId 全体としては assertSafeName `[A-Za-z0-9_-]{1,64}` を通る (= editSession.create で reject されない)
    // → 本 PR の pre-validation で reject されることを検証
    const invalidResourceId = "data_contract__Order"; // `_` が kind 部に紛れている
    const { editSession } = service.create("client-editor", "generic-definition", invalidResourceId, "編集者A");
    const editSessionId = (editSession as { id: string }).id;
    service.update("client-editor", editSessionId, { kind: "data_contract", name: "Order" });

    await expect(service.save("client-editor", editSessionId)).rejects.toThrow(/decoded generic-definition kind/);

    // store.save 前に reject されているため saveHistory には追加されていない
    const gdChanged = broadcasts.find((call) => call.event === "genericDefinitionChanged");
    expect(gdChanged).toBeUndefined();
    const saved = broadcasts.find((call) => call.event === "editSession.saved");
    expect(saved).toBeUndefined();
  });

  it("#1368 Codex Round 1 Must-fix: `__` separator 無しの resourceId は store.save 前に reject される", async () => {
    const invalidResourceId = "no-separator-here";
    const { editSession } = service.create("client-editor", "generic-definition", invalidResourceId, "編集者A");
    const editSessionId = (editSession as { id: string }).id;
    service.update("client-editor", editSessionId, { kind: "x", name: "Y" });

    await expect(service.save("client-editor", editSessionId)).rejects.toThrow(/'__' separator not found/);
  });

  it("#1368: generic-definition は resourceId を `${kind}__${name}` から分解して file 書込 + genericDefinitionChanged broadcast", async () => {
    // frontend は editSessionRawId = `${kind}/${name}` を `/` → `__` 置換した resourceId を渡す。
    // backend は `__` を delimiter として分割し、kind / name を復元して writeGenericDefinition で保存する。
    const kind = "data-contract";
    const name = "OrderForm";
    const resourceId = `${kind}__${name}`;
    const payload = {
      $schema: "../../../../schemas/v3/generic-definition.v3.schema.json",
      name,
      kind,
      purpose: "受注フォームのデータ契約",
      responsibilities: ["商品コード入力", "数量入力"],
      targets: ["frontend"],
    };

    const { editSession } = service.create("client-editor", "generic-definition", resourceId, "編集者A");
    const editSessionId = (editSession as { id: string }).id;
    service.update("client-editor", editSessionId, payload);

    const result = await service.save("client-editor", editSessionId);
    expect(result.ok).toBe(true);

    // broadcast event 確認
    const gdChanged = broadcasts.find((call) => call.event === "genericDefinitionChanged");
    expect(gdChanged).toEqual({
      wsId: tmpDir,
      event: "genericDefinitionChanged",
      data: { kind, name },
    });
    expect(gdChanged?.excludeClientId).toBeUndefined();

    // 実 file 書込確認 (workspace 直下 data/generic-definitions/<kind>/<name>.json)
    const filePath = path.join(tmpDir, "data", "generic-definitions", kind, `${name}.json`);
    const written = JSON.parse(await fs.readFile(filePath, "utf-8")) as { kind: string; name: string };
    expect(written.kind).toBe(kind);
    expect(written.name).toBe(name);
  });

  it("WsBridge adapter 経由でも originating editor と same-workspace consumer に tableChanged を送信する", async () => {
    const bridge = new WsBridge();
    const sentByClient = new Map<string, string[]>([
      ["client-editor", []],
      ["client-consumer", []],
      ["client-other-workspace", []],
    ]);
    const clients = (bridge as unknown as { clients: Map<string, { readyState: number; send: (message: string, cb?: (err?: Error) => void) => void }> }).clients;

    for (const [clientId, sent] of sentByClient.entries()) {
      clients.set(clientId, {
        readyState: 1,
        send: vi.fn((message: string, cb?: (err?: Error) => void) => {
          sent.push(message);
          cb?.();
        }),
      });
    }

    const { editSession } = bridge.editSessionCreate("client-editor", "table", "orders", "受注");
    const editSessionId = (editSession as { id: string }).id;
    bridge.editSessionAttachAsView("client-consumer", editSessionId, "別ページ consumer");
    bridge.editSessionUpdate("client-editor", editSessionId, {
      id: "orders",
      name: "受注",
      columns: [],
    });

    const result = await bridge.editSessionSave("client-editor", editSessionId);

    expect(result.ok).toBe(true);
    const tableChangedMessage = JSON.stringify({
      type: "broadcast",
      event: "tableChanged",
      data: { tableId: "orders" },
    });

    expect(sentByClient.get("client-editor")).toContain(tableChangedMessage);
    expect(sentByClient.get("client-consumer")).toContain(tableChangedMessage);
    expect(sentByClient.get("client-other-workspace")).not.toContain(tableChangedMessage);
  });
});


describe("EditSessionService.save の衝突判定 (ISSUE #1528: 同じ画面の、同じブラウザの、デザインと項目定義だけを緩める)", () => {
  const edit = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: "受注", columns: [], ...extra });
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const create = (client: string, type: "table" | "screen-item", id: string, label: string) =>
    (service.create(client, type, id, label).editSession as { id: string }).id;

  it("screen-item: 同じブラウザの別のセッションの保存が、自分が始まる前に済んでいれば、衝突しない (デザイン → 項目定義)", async () => {
    const design = create("client-editor", "screen-item", "scr-1", "デザイン");
    service.update("client-editor", design, edit("scr-1"));
    expect((await service.save("client-editor", design)).ok).toBe(true);
    await wait(5);
    const items = create("client-editor", "screen-item", "scr-1", "項目定義");
    service.update("client-editor", items, edit("scr-1", { note: "後から" }));
    expect((await service.save("client-editor", items)).ok).toBe(true);
  });

  it("screen-item: 保存していない変更が無い (clean) 同じブラウザの別のセッションは、元が進む。続けて保存しても衝突しない (デザイン → 項目定義 → デザイン)", async () => {
    const design = create("client-editor", "screen-item", "scr-1", "デザイン");
    service.update("client-editor", design, edit("scr-1", { v: "デザイン" }));
    expect((await service.save("client-editor", design)).ok).toBe(true);
    await wait(5);
    const items = create("client-editor", "screen-item", "scr-1", "項目定義");
    service.update("client-editor", items, edit("scr-1", { v: "項目定義" }));
    expect((await service.save("client-editor", items)).ok).toBe(true);
    await wait(5);
    service.update("client-editor", design, edit("scr-1", { v: "デザイン 2 回目" }));
    expect((await service.save("client-editor", design)).ok).toBe(true);
  });

  it("screen-item: 保存していない変更が残っているセッションは、元が進まない。別のセッションが保存したあとに保存すると、衝突する。上書きすれば、その後は衝突しない", async () => {
    const a = create("client-editor", "screen-item", "scr-1", "デザイン");
    const b = create("client-editor", "screen-item", "scr-1", "項目定義");
    service.update("client-editor", a, edit("scr-1", { v: "A" })); // a は、保存していない変更を持つ
    service.update("client-editor", b, edit("scr-1", { v: "B" }));
    expect((await service.save("client-editor", b)).ok).toBe(true);
    await wait(5);
    const conflict = await service.save("client-editor", a);
    expect(conflict.ok).toBe(false);
    expect((await service.save("client-editor", a, { force: true })).ok).toBe(true);
    await wait(5);
    service.update("client-editor", a, edit("scr-1", { v: "A2" }));
    expect((await service.save("client-editor", a)).ok).toBe(true);
  });

  it("screen-item でも、別のブラウザ (別の利用者) のセッションには、緩和を使わない: 自分が始まる前の保存でも衝突する (従来どおり)", async () => {
    const other = create("client-consumer", "screen-item", "scr-1", "別の人");
    service.update("client-consumer", other, edit("scr-1", { v: "他" }));
    expect((await service.save("client-consumer", other)).ok).toBe(true);
    await wait(5);
    const mine = create("client-editor", "screen-item", "scr-1", "自分");
    service.update("client-editor", mine, edit("scr-1", { v: "自分" }));
    expect((await service.save("client-editor", mine)).ok).toBe(false);
  });

  // #1764 で仕様を変えた: 以前は「screen-item 以外は、同じブラウザでも、保存済みの別のセッションがあれば衝突」。
  // いまは、同じタブの前の回 (保存していない変更が無く、その保存を新しい回が読み込んである) とは衝突しない。
  // 処理フロー・汎用定義などは今の確認を残す (詳しくは editSessionOwnRound.test.ts)
  it("table: 同じタブの前の回 (保存済み・変更なし) の保存は、新しい回が読み込んであれば衝突しない。処理フローは従来どおり衝突する (#1764)", async () => {
    const first = create("client-editor", "table", "orders", "受注");
    service.update("client-editor", first, edit("orders"));
    expect((await service.save("client-editor", first)).ok).toBe(true);
    await wait(5);
    const second = create("client-editor", "table", "orders", "受注");
    service.update("client-editor", second, edit("orders", { note: "後から" }));
    expect((await service.save("client-editor", second)).ok).toBe(true);

    const pf = (n: string) => ({ meta: { id: "pf1", name: n }, actions: [] });
    const pf1 = (service.create("client-editor", "process-flow", "pf1", "処理").editSession as { id: string }).id;
    service.update("client-editor", pf1, pf("1 回目"));
    expect((await service.save("client-editor", pf1)).ok).toBe(true);
    await wait(5);
    const pf2 = (service.create("client-editor", "process-flow", "pf1", "処理").editSession as { id: string }).id;
    service.update("client-editor", pf2, pf("2 回目"));
    expect((await service.save("client-editor", pf2)).ok).toBe(false);
  });
});
