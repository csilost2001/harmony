// playwright.config.ts
//
// diary アプリ E2E テスト — Playwright 設定
// 置き場所と立て方は templates/e2e/playwright/SETUP.md。DB・backend・web は e2e/global-setup.ts が立てて消す。
//
// 実行方法 (アプリのルートで):
//   npx playwright test --workers=1

import { defineConfig, devices } from '@playwright/test';
import { WEB_PORT } from './e2e/env';

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.e2e.spec.ts',
  globalSetup: './e2e/global-setup.ts',

  // SQLite --workers=1 必須 (D-7): 並列実行すると DB ロック競合が発生する
  fullyParallel: false,
  workers: 1,

  // CI 設定
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,

  reporter: [
    ['html', { outputFolder: 'playwright-report', open: 'never' }],
    ['list'],
  ],

  use: {
    baseURL: `http://127.0.0.1:${WEB_PORT}`,

    // 画面を見たいときは --headed
    headless: true,

    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',

    // タイムアウト設定 (ネットワーク遅延を考慮)
    actionTimeout: 10_000,
    navigationTimeout: 30_000,
  },

  // テストタイムアウト (1 シナリオあたり)
  timeout: 60_000,

  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
