import { defineConfig } from "vitest/config";

// shared (frontend / backend 共通の純粋な関数) の単体試験。試験は、ビルドした dist ではなく、src を直接読む (#1611)
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    exclude: ["dist/**", "node_modules/**"],
  },
});
