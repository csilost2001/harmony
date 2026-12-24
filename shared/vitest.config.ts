import { defineConfig } from "vitest/config";

// shared (frontend / backend 共通の純粋な関数) の単体試験。試験は、ビルドした dist ではなく、src を直接読む (#1611)
export default defineConfig({
  test: {
    // 種類 (shared/src/analysis/issueKinds.ts) の決まらない点検の指摘で止める (新しい検査の種類・入った版の足し忘れに気づく。#1805)
    env: { HARMONY_STRICT_ISSUE_KINDS: "1" },
    include: ["src/**/*.test.ts"],
    exclude: ["dist/**", "node_modules/**"],
  },
});
