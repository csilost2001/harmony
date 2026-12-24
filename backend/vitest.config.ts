import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // 種類 (shared/src/analysis/issueKinds.ts) の決まらない点検の指摘で止める (新しい検査の種類・入った版の足し忘れに気づく。#1805)
    env: { HARMONY_STRICT_ISSUE_KINDS: "1" },
    include: ["src/**/*.test.ts"],
    exclude: ["dist/**", "node_modules/**"],
  },
});
