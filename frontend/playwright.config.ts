import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";
import { devPorts } from "../scripts/lib/dev-ports.mjs";

// 待ち受けの口は作業フォルダごとに決める (#1703)。本体の作業ツリーは 5173 / 5179、linked worktree (harbor のカードの
// 作業フォルダなど) は道から決まる別の口。VITE_PORT / DESIGNER_MCP_PORT で上書きできる (scripts/lib/dev-ports.mjs)。
// reuseExistingServer: true なので、口が同じだと、ほかの作業フォルダのサーバ (別のコード) に繋がって試験してしまう
const PORTS = devPorts({ cwd: path.dirname(fileURLToPath(import.meta.url)) });
const VITE_PORT = PORTS.frontend;
const BACKEND_PORT = PORTS.backend;
const BASE_URL = `http://localhost:${VITE_PORT}`;
// 試験の worker (別プロセス) と補助 (e2e/helpers・e2e/mcp) が同じ口を読めるよう、環境変数に入れる (worker は親の環境を受け継ぐ)
process.env.VITE_PORT = String(VITE_PORT);
process.env.HARMONY_E2E_BACKEND_PORT = String(BACKEND_PORT);
const cliIncludesEndurance = process.argv.some((arg) => arg.includes("@endurance"));
const includeEndurance = process.env.E2E_INCLUDE_ENDURANCE === "1" || cliIncludesEndurance;

// #1342 Proposal C (Codex Round 1 Should-fix): repo root を `import.meta.url` から
// 動的算出することで dev container (`/workspaces/harmony`) / WSL2 native
// (`/home/<user>/projects/harmony` 等) / 別 clone path のいずれでも env が機能する。
// `HARMONY_ALLOWED_BROWSE_ROOTS` は repo root + `/tmp` を `path.delimiter` で連結。
const PLAYWRIGHT_CONFIG_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(PLAYWRIGHT_CONFIG_DIR, "..");
const ALLOWED_BROWSE_ROOTS = `${REPO_ROOT}${path.delimiter}/tmp`;
// E2E 用 backend の「最近使ったワークスペース」記録先 (利用者の ~/.harmony/recent-workspaces.json と分ける)
const E2E_RECENT_FILE = path.join(REPO_ROOT, ".tmp", "e2e-state", "recent-workspaces.json");
// E2E 用 backend の、新しく作る・サンプルを複製する既定のフォルダ (#1782。利用者のホームの harmony-workspaces に作らない)
const E2E_WORKSPACES_DIR = path.join(REPO_ROOT, ".tmp", "e2e-workspaces", "starter-base");

export default defineConfig({
  testDir: "./e2e",
  // e2e/__fixtures__/builders/*.test.ts は Vitest テストのため Playwright から除外
  testMatch: /.*\.spec\.ts$/,
  // #1359: lockdown-routing.spec.ts は専用 config (playwright.lockdown.config.ts) で
  // backend を `DESIGNER_DATA_DIR` 付き lockdown モードで起動した状態でのみ通る。
  // 主 config の backend は通常モードのため本 spec は必ず fail する → 主 config から除外。
  // 実行は `npm run test:e2e:lockdown` で別途。
  testIgnore: /lockdown-routing\.spec\.ts$/,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  // #930: @endurance はデフォルトで除外、明示 grep または E2E_INCLUDE_ENDURANCE=1 で実行
  grepInvert: includeEndurance ? undefined : /@endurance/,
  // 再試行: 既定は CI で 1、ほかは 0。HARMONY_E2E_RETRIES で変えられる (flake の検出には 1 以上にして、`npm run e2e:report` で、再試行で通った試験を一覧する)
  retries: Number.isInteger(Number(process.env.HARMONY_E2E_RETRIES)) && process.env.HARMONY_E2E_RETRIES !== undefined ? Number(process.env.HARMONY_E2E_RETRIES) : (process.env.CI ? 1 : 0),
  // #1359 Phase 3: 並列 worker 数を 2 に既定化 (旧: workers: 1)。
  // Phase 1 (固定 path → worker prefix 化) + Phase 2 (recentStore atomic write による
  // workers > 1 race 解消) + tab-management の dispatchEvent fallback 整備で workers=2
  // 並列実行に必要な infra が整った。実機計測 (workers=2) で fail 数は本シリーズ前の
  // 11 → 6 まで減少、残 6 件は #1342 の pre-existing fail (step-ops×2 / folder-picker×3 +
  // 偶発 flake×1) で本シリーズスコープ外。`undefined` で CPU 数依存 auto-detect ではなく
  // 明示 `2` を採用したのは、開発機 CPU 数によるばらつきを排し runtime 性質を再現可能に
  // するため。CI 化される将来は `process.env.CI ? 4 : 2` 等への調整余地あり。
  // 並列数は HARMONY_E2E_WORKERS で変えられる (既定 2)
  workers: Number(process.env.HARMONY_E2E_WORKERS) > 0 ? Number(process.env.HARMONY_E2E_WORKERS) : 2,
  // 結果は、画面 (list) と、あとで集計する JSON (.tmp/e2e-results.json。遅い試験・再試行で通った試験の一覧: `npm run e2e:report`)
  reporter: [["list"], ["json", { outputFile: "../.tmp/e2e-results.json" }]],
  use: {
    baseURL: BASE_URL,
    // 既定は retry のときだけ trace を残す。回帰の照合 (regression-trace-check --auto-run) は HARMONY_E2E_TRACE=failure で、
    // 失敗した試験の trace を残す。全試験で記録するので、所要時間を抑えるため画面の連続写真 (screenshots) と sources は省き、
    // DOM の写し (snapshots)・操作・console・通信だけにする (#1698)
    trace: process.env.HARMONY_E2E_TRACE === "failure"
      ? { mode: "retain-on-failure", snapshots: true, screenshots: false, sources: false }
      : "on-first-retry",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    // 他のブラウザ (任意)。HARMONY_CROSS_BROWSER=1 のときだけ、@smoke の試験を実行する (cd frontend && npm run e2e:cross-browser)。
    // 要: `npx playwright install --with-deps firefox webkit` (システムのライブラリ。この開発コンテナには入っていない)
    ...(process.env.HARMONY_CROSS_BROWSER === "1"
      ? [
          { name: "firefox", use: { ...devices["Desktop Firefox"] }, grep: /@smoke/ },
          { name: "webkit", use: { ...devices["Desktop Safari"] }, grep: /@smoke/ },
        ]
      : []),
  ],
  // テスト前に dev サーバーを自動起動
  // edit-session e2e (#904) では backend も必要。
  // reuseExistingServer: true なので既存サーバーがあれば再利用され、多重起動しない。
  // backend を手動で別ターミナルで起動している場合は自動 spawn は行われない。
  webServer: [
    {
      command: `npm run dev -- --port ${VITE_PORT} --strictPort`,
      url: BASE_URL,
      // 画面が繋ぐ backend の口 (frontend/src/mcp/backendEndpoint.ts)
      env: { VITE_PORT: String(VITE_PORT), VITE_DESIGNER_MCP_PORT: String(BACKEND_PORT) },
      reuseExistingServer: true, // 既存サーバーが起動中ならそれを再利用 (worktree 環境でも安全)
      timeout: 30000,
    },
    {
      // #1342 Proposal C: workspace-folder-picker.spec.ts は backend `fsBrowse` の
      // allowlist (HARMONY_ALLOWED_BROWSE_ROOTS) に test fixture root (`<repo>/.tmp/*`)
      // が含まれていないと「アクセスが許可されていないパスです」で fail する。
      // 既定値 (os.homedir() のみ) を repo root + tmp に拡張する env を渡す。
      // 既存 backend reuse 時は env が引き継がれないため、test 側に probe による
      // skipIf gate を用意 (workspace-folder-picker.spec.ts の beforeEach 参照)。
      // Codex Round 1 Should-fix: repo root は `import.meta.url` から動的算出する
      // (上の `ALLOWED_BROWSE_ROOTS` 参照) ことで dev container / WSL2 native / 別 clone
      // path の全環境で機能させる。
      // HARMONY_SHOW_E2E_WORKSPACES=1: ワークスペース一覧に E2E 用ワークスペースを表示する (通常は隠す)
      // DESIGNER_RECENT_FILE: 最近使ったワークスペースの記録を E2E 専用にし、利用者の ~/.harmony を汚さない
      // HARMONY_WORKSPACES_DIR: 最初の画面の「新しく作る」「サンプルを開く」の作り先を E2E 専用にする (#1782)
      // DESIGNER_MCP_PORT: backend の口。VITE_PORT: backend が Origin を許す frontend の口 (backend/src/security/originCheck.ts)
      command: `cd ../backend && DESIGNER_MCP_PORT=${BACKEND_PORT} VITE_PORT=${VITE_PORT} HARMONY_E2E_NO_AUTO_ACTIVATE=1 HARMONY_SHOW_E2E_WORKSPACES=1 DESIGNER_RECENT_FILE=${E2E_RECENT_FILE} HARMONY_WORKSPACES_DIR=${E2E_WORKSPACES_DIR} HARMONY_ALLOWED_BROWSE_ROOTS=${ALLOWED_BROWSE_ROOTS} npm run dev`,
      url: `http://localhost:${BACKEND_PORT}`,
      reuseExistingServer: true, // 既存 backend があれば再利用 (常駐 backend に接続)
      timeout: 30000,
      // backend 起動失敗は e2e test の skip (MCP 接続チェック) で吸収するため ignoreHTTPSErrors は不要
      // edit-session specs は backend 起動確認を edit-mode-start の表示でチェックし、
      // 未接続の場合は test.skip() で graceful skip される
      // #959: HARMONY_E2E_NO_AUTO_ACTIVATE=1 で autoActivateOnStartup を skip し
      //       recent.lastActiveId の暗黙引き継ぎを断つ (spec が明示的 workspace.open で制御)
      env: {
        DESIGNER_MCP_PORT: String(BACKEND_PORT),
        VITE_PORT: String(VITE_PORT),
        HARMONY_E2E_NO_AUTO_ACTIVATE: "1",
        DESIGNER_RECENT_FILE: E2E_RECENT_FILE,
        HARMONY_WORKSPACES_DIR: E2E_WORKSPACES_DIR,
        HARMONY_ALLOWED_BROWSE_ROOTS: ALLOWED_BROWSE_ROOTS,
      },
    },
  ],
});
