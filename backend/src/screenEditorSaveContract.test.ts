/**
 * 画面の設計 (#1768) の 1 段目で shared に置いた、読み込み・保存の重ね方の関数 (screenEditorDocumentFromScreen / applyScreenEditorSave) が、
 * 今の保存 (backend の writeScreenItems) と同じ結果になることを見張る。shared の関数はまだ画面とサーバから使われていないので、
 * 今の保存の動きを変えたら、ここが落ちて、shared の関数も合わせることになる (仕様 docs/spec/screen-unified-editor.md 4.3・6.2 U-1)。
 * アプリのコードは変えない。試験だけ。
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs/promises";
import fss from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { applyScreenEditorSave, screenEditorDocumentFromScreen } from "@harmony/shared";
import { writeScreenEntity, readScreenEntity, writeScreenItems } from "./projectStorage.js";
import { orderForFile } from "./designFileFormat.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SAMPLES = ["diary", "english-learning", "english-learning-tailwind", "household-budget", "realestate", "retail"];
const ROOT = path.join(os.tmpdir(), `screen-editor-save-contract-${process.pid}-${Date.now()}`);

/** 同梱のサンプルの全画面 (sample/file → 原本)。サンプルの原本は読むだけ */
const screens: Array<{ key: string; id: string; data: Record<string, unknown> }> = [];
for (const s of SAMPLES) {
  const harmony = JSON.parse(fss.readFileSync(path.join(REPO, "examples", s, "harmony.json"), "utf8")) as { dataDir?: string };
  const dir = path.join(REPO, "examples", s, harmony.dataDir ?? "", "screens");
  for (const f of fss.readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
    const data = JSON.parse(fss.readFileSync(path.join(dir, f), "utf8")) as Record<string, unknown>;
    screens.push({ key: `${s}/${f}`, id: `${s}--${String(data.id)}`, data: { ...data, id: `${s}--${String(data.id)}` } });
  }
}

beforeAll(async () => {
  await fs.mkdir(path.join(ROOT, "harmony", "screens"), { recursive: true });
  await fs.writeFile(path.join(ROOT, "harmony.json"), JSON.stringify({
    schemaVersion: "v3",
    dataDir: "harmony",
    meta: { id: "00000000-0000-4000-8000-000000000001", name: "t", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" },
    entities: { screens: [...screens.map((x) => ({ id: x.id, name: String(x.data.name ?? x.id), kind: "other", path: "/x" })), { id: "syn", name: "合成", kind: "form", path: "/syn" }] },
  }));
});
afterAll(async () => { await fs.rm(ROOT, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

/** 原本を書き、今の保存で doc を書いたあとの中身と、shared の重ね方の中身を返す (更新日時は今の保存が付けたものにそろえる) */
async function both(id: string, original: Record<string, unknown>, doc: Record<string, unknown>) {
  await writeScreenEntity(id, original, ROOT);
  const current = (await readScreenEntity(id, ROOT)) as Record<string, unknown>;
  await writeScreenItems(id, doc, ROOT);
  const saved = (await readScreenEntity(id, ROOT)) as Record<string, unknown>;
  // 欄の並びは、書き込みの共通の所がスキーマの並びにそろえる (#1803)。shared の重ね方の結果も、同じ並びにしてから比べる
  const shared = orderForFile(path.join(ROOT, "harmony", "screens", `${id}.json`), applyScreenEditorSave(current, doc, String(saved.updatedAt)));
  return { current, saved, shared };
}

describe("shared の保存の重ね方は、今の保存 (writeScreenItems) と同じ結果になる", () => {
  it("同梱のサンプルの全画面: 開いて何も変えずに保存した中身が、今の保存と同じ (欄の並びも同じ)", async () => {
    expect(screens.length).toBeGreaterThanOrEqual(40);
    for (const x of screens) {
      const doc = screenEditorDocumentFromScreen(x.data) as unknown as Record<string, unknown>;
      const r = await both(x.id, x.data, JSON.parse(JSON.stringify(doc)));
      expect(JSON.stringify(r.shared), x.key).toBe(JSON.stringify(r.saved));
      // 何も変えていないので、更新日時のほかは原本のまま
      expect({ ...r.saved, updatedAt: r.current.updatedAt }, x.key).toEqual(r.current);
    }
  });

  const original = {
    id: "syn", uuid: "22222222-2222-4222-8222-222222222222", name: "合成", kind: "form", path: "/syn",
    createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", "x-custom": { keep: true },
    items: [{ id: "a", label: "A", type: "string", refKey: "k", defaultValue: "1" }],
    layout: { version: 1, nodes: [{ id: "a", type: "field", itemRef: "a" }] },
    refreshIntervalSeconds: 30,
    stream: { processFlowId: "f", actionId: "a", on: [{ event: "run", reload: true }] },
  };
  const cases: Array<[string, Record<string, unknown>]> = [
    ["項目を変えた", { screenId: "syn", items: [{ id: "b", label: "B" }] }],
    ["layout の無い文書 (項目定義の保存)", { screenId: "syn", items: [] }],
    ["layout を変えた", { screenId: "syn", items: original.items, layout: { version: 1, nodes: [] } }],
    ["layout が null", { screenId: "syn", items: original.items, layout: null }],
    ["items が配列でない", { screenId: "syn", items: "x" }],
    ["読み直しの間隔と流しを消す (null)", { screenId: "syn", items: original.items, refreshIntervalSeconds: null, stream: null }],
    ["読み直しの間隔と流しが undefined", { screenId: "syn", items: original.items, refreshIntervalSeconds: undefined, stream: undefined }],
    ["読み直しの間隔を変える", { screenId: "syn", items: original.items, refreshIntervalSeconds: 5 }],
    ["誤った読み直しの間隔 (0・小数・文字)", { screenId: "syn", items: original.items, refreshIntervalSeconds: 1.5 }],
    ["誤った読み直しの間隔 (文字)", { screenId: "syn", items: original.items, refreshIntervalSeconds: "10" }],
    ["流しが物でない", { screenId: "syn", items: original.items, stream: ["x"] }],
    ["流しを替える", { screenId: "syn", items: original.items, stream: { processFlowId: "g", actionId: "b", on: [] } }],
    ["文書にない欄 (無視される)", { screenId: "syn", items: original.items, name: "別の名前", extra: 1 }],
  ];
  for (const [name, doc] of cases) {
    it(`同じ入力で同じ結果: ${name}`, async () => {
      const r = await both("syn", original, doc);
      expect(JSON.stringify(r.shared)).toBe(JSON.stringify(r.saved));
    });
  }
});

describe("崩れをそろえた写し (sanitize*) は読み取りだけに使い、原本へ書き戻さない (#1768)", () => {
  it("保存の道は崩れたままの中身を書き (黙って捨てない)、点検は崩れを要確認に出す", async () => {
    const { collectSchemaIssues } = await import("./schemaIssues.js");
    const broken = {
      id: "syn", uuid: "22222222-2222-4222-8222-222222222222", name: "合成", kind: "form", path: "/syn",
      createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
      items: [{ id: "a", label: "A", type: "string", events: [null] }, null],
      layout: { version: 1, nodes: [{ id: "a", type: "field", itemRef: "a" }, null] },
    };
    await writeScreenEntity("syn", broken, ROOT);
    // 開いて何も変えずに保存 (shared の読み込み → 今の保存): null は残る
    await writeScreenItems("syn", screenEditorDocumentFromScreen(broken) as unknown as Record<string, unknown>, ROOT);
    const saved = (await readScreenEntity("syn", ROOT)) as typeof broken;
    expect(saved.items).toEqual(broken.items);
    expect(saved.layout).toEqual(broken.layout);
    // 点検 (スキーマの検査) は、原本の崩れを、ほかの崩れと同じ形で知らせる
    const msgs = (await collectSchemaIssues(ROOT)).filter((x) => String(x.section).includes("合成")).map((x) => x.detail ?? x.message);
    expect(msgs).toEqual(expect.arrayContaining([
      expect.stringContaining("/items/0/events/0"),
      expect.stringContaining("/items/1"),
      expect.stringContaining("/layout/nodes/1"),
    ]));
  });
});
