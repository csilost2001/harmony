/**
 * 設計書の入力に入らない種類 (シーケンス・DB ビュー・ページレイアウト) の、仮の ID の点検 (#1763)。
 * 見分けは shared の isTemporaryId (作成の窓の「仮の ID を付ける」と同じ決まり)。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { collectTemporaryIdIssues } from "./schemaIssues.js";

const ts = "2026-01-01T00:00:00.000Z";
let ROOT = "";
beforeEach(async () => {
  ROOT = path.join(os.tmpdir(), `temp-id-issues-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  for (const d of ["sequences", "views", "page-layouts"]) await fs.mkdir(path.join(ROOT, "design", d), { recursive: true });
  await fs.writeFile(path.join(ROOT, "harmony.json"), JSON.stringify({ schemaVersion: "v3", dataDir: "design", meta: { id: "t", uuid: "00000000-0000-4000-8000-0000000000d1", name: "t", createdAt: ts, updatedAt: ts }, entities: {} }));
  const put = (dir: string, id: string, name: string) => fs.writeFile(path.join(ROOT, "design", dir, `${id}.json`), JSON.stringify({ id, name }));
  await put("sequences", "sequence-001", "伝票番号");
  await put("sequences", "order-no", "注文番号");
  await put("views", "view-3fa9c2e1", "貸出の集計");
  await put("page-layouts", "layout-002", "共通の枠");
});
afterEach(async () => { await fs.rm(ROOT, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

describe("collectTemporaryIdIssues", () => {
  it("仮の ID (新しい形・以前の「仮の ID を付ける」の形) が残っているものだけを、情報で出す", async () => {
    const got = await collectTemporaryIdIssues(ROOT);
    expect(got.map((i) => [i.severity, i.section])).toEqual([
      ["info", "シーケンス 伝票番号"],
      ["info", "DB ビュー 貸出の集計"],
      ["info", "ページレイアウト 共通の枠"],
    ]);
    expect(got[0].message).toMatch(/^仮の ID「sequence-001」が残っています。.*「ID 変更」/);
  });
});
