/**
 * 画面の設計 (#1768) の 1 段目で shared に置いた、読み込み・保存の関数 (screenEditorDocumentFromScreen / applyScreenEditorSave) が、
 * 今の画面の読み込み (loadScreenItems) と保存 (saveScreenItems) と同じ結果になることを見張る。shared の関数はまだ画面から使われていないので、
 * 今の読み込み・保存の動きを変えたら、ここが落ちて、shared の関数も合わせることになる (仕様 docs/spec/screen-unified-editor.md 4.3・6.2 U-1)。
 * サーバの保存 (writeScreenItems) との比べは backend/src/screenEditorSaveContract.test.ts。アプリのコードは変えない。試験だけ。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applyScreenEditorSave, screenEditorDocumentFromScreen } from "@harmony/shared";

vi.mock("./flowStore", () => ({ loadProject: vi.fn(async () => ({ screens: [] })) }));

import { setScreenStorageBackend } from "./screenStore";
import { clearItemsFromCache, loadScreenItems, saveScreenItems, type ScreenItemsDocument } from "./screenItemsStore";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SAMPLES = ["diary", "english-learning", "english-learning-tailwind", "household-budget", "realestate", "retail"];

/** 同梱のサンプルの全画面 (読むだけ) */
const screens: Array<{ key: string; data: Record<string, unknown> }> = [];
for (const s of SAMPLES) {
  const harmony = JSON.parse(fs.readFileSync(path.join(REPO, "examples", s, "harmony.json"), "utf8")) as { dataDir?: string };
  const dir = path.join(REPO, "examples", s, harmony.dataDir ?? "", "screens");
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
    screens.push({ key: `${s}/${f}`, data: JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as Record<string, unknown> });
  }
}

/** サーバの代わり: 1 つの画面の原本を返し、保存された中身を覚える */
let stored: Record<string, unknown> = {};
let written: Record<string, unknown> | null = null;
beforeEach(() => {
  written = null;
  setScreenStorageBackend({
    loadScreenEntity: async () => JSON.parse(JSON.stringify(stored)),
    saveScreenEntity: async (_id, data) => { written = JSON.parse(JSON.stringify(data)) as Record<string, unknown>; },
  });
});
afterEach(() => { setScreenStorageBackend(null); });

async function load(raw: Record<string, unknown>): Promise<ScreenItemsDocument> {
  stored = raw;
  clearItemsFromCache(String(raw.id));
  return loadScreenItems(String(raw.id));
}

describe("shared の読み込みは、今の画面の読み込み (loadScreenItems) と同じ結果になる", () => {
  it("同梱のサンプルの全画面", async () => {
    expect(screens.length).toBeGreaterThanOrEqual(40);
    for (const x of screens) {
      const doc = await load(x.data);
      expect(JSON.stringify(screenEditorDocumentFromScreen(x.data)), x.key).toBe(JSON.stringify(doc));
    }
  });

  const base = { id: "syn", name: "合成", kind: "form", path: "/syn", updatedAt: "2026-01-01T00:00:00.000Z", items: [{ id: "a" }] };
  const cases: Array<[string, Record<string, unknown>]> = [
    ["layout・読み直しの間隔・流しが無い", base],
    ["すべてある", { ...base, layout: { version: 1, nodes: [] }, refreshIntervalSeconds: 10, stream: { processFlowId: "f" } }],
    ["読み直しの間隔と流しが null", { ...base, refreshIntervalSeconds: null, stream: null }],
    ["layout が null", { ...base, layout: null }],
    ["items が配列でない", { ...base, items: "x" }],
  ];
  for (const [name, raw] of cases) {
    it(`同じ入力で同じ結果: ${name}`, async () => {
      const doc = await load(raw);
      expect(JSON.stringify(screenEditorDocumentFromScreen(raw))).toBe(JSON.stringify(doc));
    });
  }
});

describe("shared の保存の重ね方は、今の画面の保存 (saveScreenItems) と同じ結果になる (画面の $schema の補いのほか)", () => {
  /** 今の画面の保存は、読み込みの既定 ($schema・kind・path の補い) を重ねて送るので、その欄だけはそろえて比べる */
  const compare = async (raw: Record<string, unknown>, doc: ScreenItemsDocument, key: string) => {
    stored = raw;
    clearItemsFromCache(String(raw.id));
    await saveScreenItems(doc);
    const sent = written!;
    const shared = applyScreenEditorSave(raw, doc as unknown as Record<string, unknown>, String(sent.updatedAt));
    const { $schema: _s, uuid: _u, createdAt: _c, kind: _k, path: _p, name: _n, ...rest } = sent;
    void _s; void _u; void _c; void _k; void _p; void _n;
    const { $schema: _s2, uuid: _u2, createdAt: _c2, kind: _k2, path: _p2, name: _n2, ...restShared } = shared;
    void _s2; void _u2; void _c2; void _k2; void _p2; void _n2;
    expect(rest, key).toEqual(restShared);
    // 補いの欄は、原本にあれば原本の値のまま
    for (const k of ["uuid", "createdAt", "kind", "path", "name"] as const) if (raw[k] !== undefined) expect(sent[k], `${key} ${k}`).toEqual(raw[k]);
  };

  it("同梱のサンプルの全画面: 開いて何も変えずに保存", async () => {
    for (const x of screens) {
      const doc = await load(x.data);
      await compare(x.data, doc, x.key);
    }
  });

  const raw = { id: "syn", name: "合成", kind: "form", path: "/syn", updatedAt: "2026-01-01T00:00:00.000Z", items: [{ id: "a" }], layout: { version: 1, nodes: [] }, refreshIntervalSeconds: 10, stream: { processFlowId: "f" } };
  const docs: Array<[string, Partial<ScreenItemsDocument>]> = [
    ["項目を変えた", { items: [{ id: "b" }] as never }],
    ["layout の無い文書", { layout: undefined }],
    ["読み直しの間隔と流しを消す", { refreshIntervalSeconds: null, stream: null }],
    ["読み直しの間隔を変える", { refreshIntervalSeconds: 30 }],
  ];
  for (const [name, patch] of docs) {
    it(`同じ入力で同じ結果: ${name}`, async () => {
      const doc = { ...(await load(raw)), ...patch } as ScreenItemsDocument;
      if ("layout" in patch && patch.layout === undefined) delete doc.layout;
      await compare(raw, doc, name);
    });
  }
});
