/**
 * 見本 (examples/) の structuredObject の schema が、どちらの AI でも動く書き方になっているか (docs/spec/ai-client.md 4.3)。
 * 見本の設計の JSON を全部歩き、responseFormat.kind が structuredObject のものを checkResponseSchema() にかける。
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { checkResponseSchema } from "../src/index";

const EXAMPLES = join(__dirname, "..", "..", "..", "examples");
const SKIP_DIRS = new Set(["node_modules", "generated", ".harmony-backups", ".harmony-journal", ".edit-sessions", ".edit-sessions-history"]);

function* jsonFiles(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) yield* jsonFiles(join(dir, e.name));
    } else if (e.name.endsWith(".json")) yield join(dir, e.name);
  }
}

function* structuredSchemas(node: unknown, path: string): Generator<{ path: string; schema: Record<string, unknown> }> {
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) yield* structuredSchemas(node[i], `${path}[${i}]`);
    return;
  }
  if (!node || typeof node !== "object") return;
  const o = node as Record<string, unknown>;
  const rf = o.responseFormat as Record<string, unknown> | undefined;
  if (rf && rf.kind === "structuredObject" && rf.schema && typeof rf.schema === "object") yield { path: `${path}.responseFormat.schema`, schema: rf.schema as Record<string, unknown> };
  for (const [k, v] of Object.entries(o)) yield* structuredSchemas(v, `${path}.${k}`);
}

describe("見本の structuredObject の schema", () => {
  const found: Array<{ file: string; path: string; schema: Record<string, unknown> }> = [];
  for (const file of jsonFiles(EXAMPLES)) {
    let data: unknown;
    try {
      data = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      continue; // 設計でない JSON (壊れた見本の試験用など) は見ない
    }
    for (const s of structuredSchemas(data, "$")) found.push({ file: relative(EXAMPLES, file), ...s });
  }

  it("見本に structuredObject がある (探し方が壊れていない)", () => {
    expect(found.length).toBeGreaterThanOrEqual(2);
    expect(found.map((f) => f.file)).toContain(join("diary", "harmony", "process-flows", "ai-tag-suggest.json"));
  });

  it("すべて checkResponseSchema() で指摘 0 件", () => {
    const issues = found.flatMap((f) => checkResponseSchema(f.schema).map((i) => `${f.file} ${f.path}${i.path}: ${i.message}`));
    expect(issues).toEqual([]);
  });
});
