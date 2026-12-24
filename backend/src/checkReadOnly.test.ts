/**
 * 点検 (designer__check_design・collectExtraIssues) は読み取り: ワークスペースに 1 文字も書かない (#1805)。
 * 前は、スキーマの検査がテーブル・処理フローを「無ければフォルダを作る・uuid を補って書く」読み方で一覧にしていて、
 * データのフォルダが無いワークスペースに空のフォルダを作っていた
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { collectExtraIssues } from "./schemaIssues.js";
import { handleDesignTool } from "./handlers/design.js";

/** フォルダの中の全部のファイルとフォルダ (道 → 中身。フォルダは "<dir>") */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const rel = path.relative(dir, p);
      if (e.isDirectory()) { out[rel] = "<dir>"; walk(p); } else out[rel] = fs.readFileSync(p, "utf8");
    }
  };
  walk(dir);
  return out;
}

describe("点検は読み取り", () => {
  it("データのフォルダが足りない・uuid の無いテーブルがあるワークスペースでも、フォルダもファイルも増やさず、書き換えない", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "check-readonly-"));
    try {
      fs.writeFileSync(path.join(root, "harmony.json"), JSON.stringify({ schemaVersion: "v3", dataDir: "harmony", meta: { id: "t", name: "試験" }, entities: { screens: [], tables: [{ id: "customers" }], processFlows: [] } }));
      fs.mkdirSync(path.join(root, "harmony", "tables"), { recursive: true });
      // uuid の無いテーブル (前の読み方は、uuid を補ってファイルに書いた)
      fs.writeFileSync(path.join(root, "harmony", "tables", "customers.json"), JSON.stringify({ id: "customers", name: "顧客", physicalName: "customers", columns: [{ id: "c1", name: "ID", physicalName: "id", dataType: "INTEGER", primaryKey: true }] }));
      const before = snapshot(root);
      await collectExtraIssues(root);
      const r = await handleDesignTool("designer__check_design", {}, root, "read-only-test");
      expect(JSON.parse((r as { content: Array<{ text: string }> }).content[0].text).summary).toBeDefined();
      expect(snapshot(root)).toEqual(before);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});
