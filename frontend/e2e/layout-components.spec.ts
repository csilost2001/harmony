/**
 * プロジェクト独自部品の E2E。
 *
 * - 画面の部品を選んで「独自部品として登録」→ 画面の部品が参照部品に置き換わり、定義が保存される
 * - 別の画面にパレットから置き、差し込み口 (画面項目) を設定して保存する
 * - 「定義を編集」で定義を直して保存できる (名前・差し込み口の追加)
 * - 空の独自部品を新規作成し、差し込み口を文言に差し込める
 * - 「展開して通常の部品にする」で定義とのつながりを切れる
 * - 使用中の独自部品は確認のうえ削除できる
 */
import fs from "node:fs/promises";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { setupTestWorkspace, cleanupRealWorkspaces, isMcpRunning, type OpenedWorkspace } from "./helpers/realWorkspace";

test.describe.configure({ mode: "serial" });

const KEY = `layout-components-${Date.now()}`;
let ws: OpenedWorkspace;

type Node = { id: string; type: string; componentRef?: string; args?: Record<string, string>; children?: Node[] };
const screenFile = (id: string) => path.join(ws.workspacePath, "harmony", "screens", `${id}.json`);
const componentsFile = () => path.join(ws.workspacePath, "harmony", "layout-components.json");
const readScreen = async (id: string): Promise<{ layout: { nodes: Node[] } }> => JSON.parse(await fs.readFile(screenFile(id), "utf-8"));
const readComponents = async (): Promise<{ components: Array<{ id: string; label: string; params: Array<{ id: string; kind: string }>; nodes: Node[] }> }> => {
  try { return JSON.parse(await fs.readFile(componentsFile(), "utf-8")); } catch { return { components: [] }; }
};
const flat = (ns: Node[]): Node[] => ns.flatMap((n) => [n, ...flat(n.children ?? [])]);

async function openDesigner(page: Page, screenId: string) {
  await ws.gotoActive(page, `/screen/design/${screenId}`);
  const designer = page.getByTestId("screen-layout-designer");
  await expect(designer).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId("layout-canvas")).toBeVisible();
}
async function startEditing(page: Page) {
  await page.getByTestId("edit-mode-start").click();
  await expect(page.getByTestId("edit-mode-save")).toBeVisible({ timeout: 10000 });
}
async function save(page: Page) { await page.getByTestId("edit-mode-save").click(); }
/**
 * 保存後も編集セッションは継続する (spec §159)。同じ画面を別のテストでもう一度保存すると
 * 「別の編集セッションで更新されています」の上書き確認になるため、保存したテストの最後で編集を終える。
 */
async function endEditing(page: Page) {
  await page.getByTestId("edit-mode-discard").click();
  // 保存していない変更があるときだけ確認が出る (保存済み (変更なし) の「編集を終える」は確認なしに閲覧へ戻る (#1764))
  const confirm = page.getByTestId("discard-confirm");
  await Promise.race([confirm.waitFor({ state: "visible", timeout: 10000 }), page.getByTestId("edit-mode-start").waitFor({ state: "visible", timeout: 10000 })]).catch(() => undefined);
  if (await confirm.isVisible().catch(() => false)) await confirm.click();
  await expect(page.getByTestId("edit-mode-start")).toBeVisible({ timeout: 10000 });
}

test.describe("プロジェクト独自部品", () => {
  test.beforeAll(async () => {
    test.skip(!(await isMcpRunning()), "backend 未起動");
    ws = await setupTestWorkspace({ key: KEY, fromExample: "retail" });
  });
  test.afterAll(async () => { await cleanupRealWorkspaces([KEY]); });
  test.afterEach(async () => { await ws?.resetRuntimeState(); });

  test("画面の部品を独自部品として登録すると、参照部品に置き換わり定義が保存される @regression", async ({ page }) => {
    await openDesigner(page, "product-search");
    await startEditing(page);
    await page.getByTestId("layout-node-searchPanel2").click({ position: { x: 5, y: 5 } });
    await page.getByTestId("layout-register-component").click();
    await expect(page.getByTestId("register-component-dialog")).toBeVisible();

    // 画面項目は既定で差し込み口に選ばれている
    const params = page.getByTestId("register-params");
    await expect(params).toContainText("productCode");
    await expect(params).toContainText("searchInventoryButton");
    await expect(page.getByTestId("register-param-on-0")).toBeChecked();

    await expect(page.getByTestId("register-submit")).toBeDisabled(); // 名前が未入力
    await page.getByTestId("register-label").fill("商品検索パネル");
    await page.getByTestId("register-id").fill("product-search-panel");
    await page.getByTestId("register-submit").click();

    await expect(page.getByTestId("register-component-dialog")).toBeHidden();
    await expect(page.getByTestId("layout-component-product-search-panel")).toBeVisible(); // パレットに並ぶ
    // キャンバスでは展開して見える。元の部品の ID を引き継ぐ
    const node = page.getByTestId("layout-node-searchPanel2");
    await expect(node).toHaveAttribute("data-node-type", "component");
    await expect(node).toContainText("商品コード");

    await save(page);
    await expect.poll(async () => (await readScreen("product-search")).layout.nodes.some((n) => n.id === "searchPanel2" && n.type === "component"), { timeout: 10000 }).toBe(true);

    const ref = (await readScreen("product-search")).layout.nodes.find((n) => n.id === "searchPanel2")!;
    expect(ref).toMatchObject({ componentRef: "product-search-panel", args: { productCode: "productCode", storeCode: "storeCode", searchInventoryButton: "searchInventoryButton" } });
    expect(ref.children).toBeUndefined();
    const def = (await readComponents()).components.find((c) => c.id === "product-search-panel")!;
    expect(def.params.map((p) => p.id)).toEqual(expect.arrayContaining(["productCode", "storeCode", "searchInventoryButton"]));
    expect(JSON.stringify(def.nodes)).toContain("{{productCode}}");
    expect(JSON.stringify(def.nodes)).not.toContain('"itemRef":"productCode"');
  });

  test("別の画面にパレットから置き、差し込み口を設定して保存できる @regression", async ({ page }) => {
    await openDesigner(page, "inventory-list");
    await startEditing(page);
    await page.getByTestId("layout-component-product-search-panel").click();
    const placed = page.locator('[data-node-type="component"]');
    await expect(placed).toHaveCount(1);
    // 未設定の差し込み口は警告になる
    await expect(page.getByTestId("layout-component-panel")).toBeVisible();

    await page.getByTestId("layout-arg-productCode").selectOption("productCodeFilter");
    await page.getByTestId("layout-arg-storeCode").selectOption("storeFilter");
    await page.getByTestId("layout-arg-searchInventoryButton").selectOption("");
    await expect(placed).toContainText("商品コード");

    await save(page);
    await expect.poll(async () => flat((await readScreen("inventory-list")).layout.nodes).some((n) => n.type === "component" && n.args?.productCode === "productCodeFilter"), { timeout: 10000 }).toBe(true);
    const ref = flat((await readScreen("inventory-list")).layout.nodes).find((n) => n.type === "component")!;
    expect(ref).toMatchObject({ componentRef: "product-search-panel", args: { productCode: "productCodeFilter", storeCode: "storeFilter" } });
    await endEditing(page);
    // 置いて保存すると、使っている画面の数が増える (商品検索と在庫一覧の 2 画面)
    await page.getByTestId("layout-manage-components").click();
    await expect(page.getByTestId("component-row-product-search-panel")).toContainText("2 画面");
    await page.getByRole("button", { name: "閉じる", exact: true }).first().click();
    await expect(page.getByTestId("component-manager")).toBeHidden();
  });

  test("「定義を編集」で定義を直して保存でき、使っている画面に反映される @regression", async ({ page }) => {
    await openDesigner(page, "inventory-list");
    await startEditing(page);
    await page.locator('[data-node-type="component"]').click({ position: { x: 5, y: 5 } });
    await page.getByTestId("layout-edit-component").click();
    await expect(page.getByTestId("component-editor")).toBeVisible();

    await page.getByTestId("component-label").fill("商品検索パネル (改)");
    await page.getByTestId("component-label").blur();
    await page.getByTestId("component-add-param").click();
    await expect(page.getByTestId("component-param-param4")).toBeVisible();
    await page.getByTestId("component-save").click();
    await expect.poll(async () => (await readComponents()).components.find((c) => c.id === "product-search-panel")?.label, { timeout: 10000 }).toBe("商品検索パネル (改)");
    expect((await readComponents()).components.find((c) => c.id === "product-search-panel")!.params.map((p) => p.id)).toContain("param4");

    // 保存済みの差し込み口の ID は変えられない。追加したばかりのものは保存後に固定される
    await expect(page.getByTestId("component-param-productCode").locator("input.sld-mono")).toBeDisabled();
    await page.getByTestId("component-close").click();
    await expect(page.getByTestId("component-editor")).toBeHidden();
    // 定義の変更が画面のパレットと詳細に反映される
    await expect(page.getByTestId("layout-component-product-search-panel")).toContainText("商品検索パネル (改)");
  });

  test("空の独自部品を新規作成し、差し込み口を文言に差し込める @regression", async ({ page }) => {
    // 前の試験が作る部品に頼らない: サンプル (retail) の独自部品 master-search-panel (3 画面で使用) を使う (#1701)
    // 下書きの送信 (editSession.update) の行方を、WebSocket の要求と応答で追う: 送ったか・止めたか・応答が誤りか
    const draft = { skipped: 0, answered: 0, errors: [] as string[] };
    const pendingUpdates = new Set<string>();
    page.on("console", (m) => { if (m.text().includes("破棄済みの編集セッションへの下書きは送りません")) draft.skipped++; });
    page.on("websocket", (ws) => {
      ws.on("framesent", (f) => {
        const msg = typeof f.payload === "string" ? (JSON.parse(f.payload) as { type?: string; id?: string; method?: string }) : null;
        if (msg?.type === "request" && msg.method === "editSession.update" && msg.id) pendingUpdates.add(msg.id);
      });
      ws.on("framereceived", (f) => {
        const msg = typeof f.payload === "string" ? (JSON.parse(f.payload) as { type?: string; id?: string; error?: string }) : null;
        if (msg?.type !== "response" || !msg.id || !pendingUpdates.delete(msg.id)) return;
        draft.answered++;
        if (msg.error) draft.errors.push(msg.error);
      });
    });
    await openDesigner(page, "inventory-list");
    await startEditing(page);
    // 差し込み口が未設定の部品を置くと、左下に「要確認 N 件」が出る。その表示が、左の欄の下端の
    // 「独自部品の管理…」を覆って押せなくなっていた (#1701: 全件の照合での時間切れの元)
    await page.getByTestId("layout-component-master-search-panel").click();
    await expect(page.getByTestId("page-issue-nav")).toBeVisible();
    // 左の欄を「ボタンがちょうど見える」所まで送っても (利用者が下へ送ったとき・Playwright が押す前に送るとき)、左下の表示の下に隠れない
    const manage = page.getByTestId("layout-manage-components");
    await manage.evaluate((el) => el.scrollIntoView({ block: "end" }));
    expect(await manage.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !!hit && el.contains(hit);
    })).toBe(true);
    await manage.click();
    await expect(page.getByTestId("component-manager")).toBeVisible();
    // 使っている画面の数: サンプルの 3 画面 (商品・店舗・顧客のマスタ)。置いただけで保存していない画面は数えない
    await expect(page.getByTestId("component-row-master-search-panel")).toContainText("3 画面");

    await page.getByTestId("component-new").click();
    await page.getByTestId("component-new-label").fill("お知らせ");
    await page.getByTestId("component-new-id").fill("Bad Id");
    await expect(page.getByTestId("component-new-submit")).toBeDisabled();
    await page.getByTestId("component-new-id").fill("notice-box");
    await page.getByTestId("component-new-submit").click();
    await expect(page.getByTestId("component-editor")).toBeVisible();

    // 差し込み口 (文言) を追加し、文章の部品に差し込む
    const editor = page.getByTestId("component-editor");
    await editor.getByTestId("component-add-param").click();
    await editor.getByTestId("layout-part-text").click();
    await editor.getByTestId("layout-param-chip-text-param1").click();
    await expect(editor.locator("#sld-text")).toHaveValue(/\{\{param1\}\}/);
    await page.getByTestId("component-save").click();
    await expect.poll(async () => (await readComponents()).components.some((c) => c.id === "notice-box"), { timeout: 10000 }).toBe(true);
    const def = (await readComponents()).components.find((c) => c.id === "notice-box")!;
    expect(def.params).toMatchObject([{ id: "param1", kind: "text" }]);
    expect(JSON.stringify(def.nodes)).toContain("{{param1}}");
    await page.getByTestId("component-close").click();
    // 名前は完全一致で探す: タブの閉じるボタン (「〇〇 を閉じる」) が、読み上げで届くようになった (#1611 のアクセシビリティの修正)。部分一致だと、最初の 1 つがタブの側に当たる
    await page.getByRole("button", { name: "閉じる", exact: true }).first().click();
    await expect(page.getByTestId("component-manager")).toBeHidden();

    // 置いた部品は保存せずに破棄する。部品を置いた直後に破棄しても、置いた変更の下書きの送信 (300ms おいて送る) が
    // 破棄のあとに走って「Active 状態ではありません (current: Discarded)」にならない (#1701)
    const before = { skipped: draft.skipped, answered: draft.answered };
    await page.getByTestId("layout-component-master-search-panel").click();
    await endEditing(page);
    await expect.poll(async () => flat((await readScreen("inventory-list")).layout.nodes).some((n) => n.componentRef === "master-search-panel")).toBe(false);
    // 置いた変更の下書きが「破棄の前に送られて応答が来た」か「破棄のあとなので止めた」か、どちらかが済むまで待つ (待ち時間で待たない)
    await expect.poll(() => draft.skipped > before.skipped || draft.answered > before.answered, { timeout: 5000 }).toBe(true);
    await expect.poll(() => pendingUpdates.size).toBe(0);
    expect(draft.errors).toEqual([]);
  });

  test("手書きの部品 (#1659): 印を付けて置き場所を入れると保存に載り、一覧に「手書き」、画面には「ここに手書きの部品が入ります」と出る @regression", async ({ page }) => {
    await openDesigner(page, "inventory-list");
    await page.getByTestId("layout-manage-components").click();
    await page.getByTestId("component-new").click();
    await page.getByTestId("component-new-label").fill("端末の表示");
    await page.getByTestId("component-new-id").fill("console-view");
    await page.getByTestId("component-new-submit").click();
    const editor = page.getByTestId("component-editor");
    await expect(editor).toBeVisible();
    await editor.getByText("手書きの部品 (生成しない)").click();
    await expect(editor.getByTestId("component-handwritten")).toBeChecked();
    await editor.getByTestId("component-impl-module").fill("web/components/Console.tsx");
    await editor.getByTestId("component-impl-module").blur();
    await editor.getByTestId("component-impl-export").fill("Console");
    await page.getByTestId("component-save").click();
    await expect.poll(async () => (await readComponents()).components.find((c) => c.id === "console-view")?.["implementation" as never], { timeout: 10000 })
      .toEqual({ kind: "handwritten", module: "web/components/Console.tsx", export: "Console" });
    await page.getByTestId("component-close").click();
    await expect(page.getByTestId("component-handwritten-console-view")).toHaveText("手書き");
    await page.getByRole("button", { name: "閉じる", exact: true }).first().click();

    // 画面に置くと、仮の見た目の代わりに「ここに手書きの部品が入ります」と出る (保存はしない)
    await startEditing(page);
    await page.getByTestId("layout-component-console-view").click();
    await expect(page.getByTestId("pv-handwritten-slot")).toContainText("ここに手書きの部品が入ります");
    // 右の欄に手書きの印と置き場所。「展開して通常の部品にする」は出さない (手書きとのつながりが切れるため)
    await page.getByTestId("pv-handwritten-slot").click();
    await expect(page.getByTestId("layout-component-handwritten")).toContainText("web/components/Console.tsx");
    await expect(page.getByTestId("layout-detach-component")).toHaveCount(0);
    await expect(page.getByTestId("layout-edit-component")).toBeVisible();
    await endEditing(page);
  });

  test("「展開して通常の部品にする」で定義とのつながりを切れる。使用中の部品は確認して削除できる @regression", async ({ page }) => {
    await openDesigner(page, "inventory-list");
    await startEditing(page);
    await page.locator('[data-node-type="component"]').click({ position: { x: 5, y: 5 } });
    await page.getByTestId("layout-detach-component").click();
    await expect(page.locator('[data-node-type="component"]')).toHaveCount(0);
    await expect(page.locator('[data-node-type="search-panel"]')).toHaveCount(2); // 展開された検索パネル + 元からある検索パネル
    await save(page);
    await expect.poll(async () => flat((await readScreen("inventory-list")).layout.nodes).some((n) => n.type === "component"), { timeout: 10000 }).toBe(false);
    const nodes = flat((await readScreen("inventory-list")).layout.nodes);
    const ids = nodes.map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length); // 展開後も部品 ID は重ならない
    await endEditing(page);

    // product-search がまだ使っているので、削除は確認つき
    await page.getByTestId("layout-manage-components").click();
    await expect(page.getByTestId("component-row-product-search-panel")).toContainText("1 画面");
    page.once("dialog", (d) => { expect(d.message()).toContain("商品検索"); void d.accept(); });
    await page.getByTestId("component-delete-product-search-panel").click();
    await expect(page.getByTestId("component-row-product-search-panel")).toBeHidden();
    await expect.poll(async () => (await readComponents()).components.some((c) => c.id === "product-search-panel"), { timeout: 10000 }).toBe(false);
    // 使われていない部品は確認なしで削除できる
    await page.getByTestId("component-delete-notice-box").click();
    await expect(page.getByTestId("component-row-notice-box")).toBeHidden();
    // サンプル (retail) の独自部品は残っている
    await expect(page.getByTestId("component-row-master-search-panel")).toBeVisible();
  });
});
