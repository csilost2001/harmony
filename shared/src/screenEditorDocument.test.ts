/**
 * 画面の設計の文書の読み書きと、同じ画面の中の項目の ID の付け替え (#1768)。仕様 docs/spec/screen-unified-editor.md 6.2
 * U-1: 同梱のサンプルの全画面で、読む → 何も変えずに保存の中身を作る → 原本と同じ (更新日時を除く)
 * U-5 (ブラウザなしの分): 項目の ID を変えたとき、同じ画面の中の参照がすべて付け替わる
 */
import { describe, expect, it } from "vitest";
import { applyScreenEditorSave, renameItemInScreen, screenEditorDocumentFromScreen } from "./screenEditorDocument.js";
import { validateLayoutWithComponents, type LayoutComponentDef } from "./layoutComponents.js";
import { screenNavProblems } from "./screenNav.js";
import { walkLayout, type LayoutNode, type ScreenLayout } from "./screenLayout.js";
import { bundledSamples, type SampleFs } from "./__fixtures__/bundledSamples.js";

const fs = (await import("node:fs" as string)) as SampleFs;
const samples = bundledSamples(fs);
const screensOf = (s: (typeof samples)[number]) => s.dir("screens");
const defsOf = (s: (typeof samples)[number]) => ((s.file("layout-components.json") as { components?: LayoutComponentDef[] } | undefined)?.components ?? []);

describe("U-1 開いて何も変えずに保存しても、原本が変わらない (同梱のサンプルの全画面)", () => {
  let total = 0;
  for (const s of samples) {
    it(`${s.name}: 全画面で、保存の中身が原本と同じ (欄の並びも同じ。更新日時のほか)`, () => {
      const screens = screensOf(s);
      expect(screens.length).toBeGreaterThan(0);
      for (const f of screens) {
        const doc = screenEditorDocumentFromScreen(f.data);
        const saved = applyScreenEditorSave(f.data, doc, String(f.data.updatedAt));
        expect(JSON.stringify(saved, null, 2), f.name).toBe(JSON.stringify(f.data, null, 2));
        // 文書は通信 (JSON) を通って届く。通ったあとでも同じ
        const viaWire = applyScreenEditorSave(f.data, JSON.parse(JSON.stringify(doc)), String(f.data.updatedAt));
        expect(JSON.stringify(viaWire), f.name).toBe(JSON.stringify(f.data));
        // 更新日時だけが変わる
        const later = applyScreenEditorSave(f.data, doc, "2099-01-01T00:00:00.000Z");
        expect({ ...later, updatedAt: f.data.updatedAt }, f.name).toEqual(f.data);
        total++;
      }
    });
  }
  it("同梱のサンプルの画面を 1 つ残らず見た", () => { expect(total).toBeGreaterThanOrEqual(40); });
});

describe("保存の中身の重ね方 (今の保存と同じ)", () => {
  const base = {
    id: "s1", name: "画面", updatedAt: "2026-01-01T00:00:00.000Z", "x-custom": { keep: true },
    items: [{ id: "a", label: "A", refKey: "k", defaultValue: "1", formula: "@x" }],
    layout: { version: 1, nodes: [{ id: "a", type: "field", itemRef: "a" }] },
    refreshIntervalSeconds: 30, stream: { processFlowId: "f" },
  };

  it("今の画面が扱わない欄 (画面の欄・項目の欄) は消えない", () => {
    const doc = screenEditorDocumentFromScreen(base);
    const saved = applyScreenEditorSave(base, doc, "t");
    expect(saved["x-custom"]).toEqual({ keep: true });
    expect(saved.items).toEqual(base.items);
  });

  it("layout の無い文書 (今の項目定義の保存) は、原本の layout を残す", () => {
    const saved = applyScreenEditorSave(base, { screenId: "s1", updatedAt: "", items: [] }, "t");
    expect(saved.layout).toEqual(base.layout);
    expect(saved.items).toEqual([]);
  });

  it("読み直しの間隔と流し: null は消す・欄が無ければ原本のまま・1 未満や物でない値は原本のまま", () => {
    expect(applyScreenEditorSave(base, { items: [], refreshIntervalSeconds: null, stream: null }, "t")).not.toHaveProperty("refreshIntervalSeconds");
    expect(applyScreenEditorSave(base, { items: [], stream: null }, "t")).not.toHaveProperty("stream");
    expect(applyScreenEditorSave(base, { items: [] }, "t")).toMatchObject({ refreshIntervalSeconds: 30, stream: { processFlowId: "f" } });
    expect(applyScreenEditorSave(base, { items: [], refreshIntervalSeconds: 0 }, "t").refreshIntervalSeconds).toBe(30);
    expect(applyScreenEditorSave(base, { items: [], refreshIntervalSeconds: 5 }, "t").refreshIntervalSeconds).toBe(5);
    expect(applyScreenEditorSave(base, { items: [], stream: "x" }, "t").stream).toEqual({ processFlowId: "f" });
  });

  it("原本を書き換えない", () => {
    const copy = JSON.parse(JSON.stringify(base));
    applyScreenEditorSave(base, { items: [{ id: "z" }], refreshIntervalSeconds: null, stream: null }, "t");
    expect(base).toEqual(copy);
  });
});

/** 同じ画面の中で、項目 ID `id` をまだ指している所 (付け替えの漏れ) を数える */
function leftoverRefs(screen: Record<string, unknown>, id: string, defs: readonly LayoutComponentDef[]): string[] {
  const out: string[] = [];
  const esc = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const sid = String(screen.id).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const itemExpr = new RegExp(`@(?:this|screen\\.${sid})\\.item\\.${esc}(?![A-Za-z0-9_$])`);
  const navExpr = new RegExp(`^@item\\.${esc}(?=$|\\.)`);
  const layout = screen.layout as ScreenLayout | undefined;
  if (layout?.nodes) walkLayout(layout.nodes, (n) => {
    if (n.itemRef === id) out.push(`部品 ${n.id} の itemRef`);
    if (n.type === "component" && n.args) {
      const def = defs.find((d) => d.id === n.componentRef);
      for (const p of def?.params ?? []) if (p.kind === "item" && n.args[p.id] === id) out.push(`部品 ${n.id} の差し込み口 ${p.id}`);
    }
    for (const [k, v] of Object.entries(n.props?.params ?? {})) if (navExpr.test(v)) out.push(`部品 ${n.id} の引数 ${k}`);
  });
  for (const it of (screen.items ?? []) as Array<Record<string, unknown>>) {
    const text = JSON.stringify({ events: it.events, presentation: it.presentation });
    if (itemExpr.test(text)) out.push(`項目 ${String(it.id)} のイベントの式`);
    const rl = (it.presentation as { rowLink?: { params?: Record<string, string> } } | undefined)?.rowLink;
    for (const [k, v] of Object.entries(rl?.params ?? {})) if (navExpr.test(v)) out.push(`項目 ${String(it.id)} の行のリンクの引数 ${k}`);
    for (const ev of (it.events ?? []) as Array<{ effects?: Array<{ target?: string }> }>) for (const e of ev.effects ?? []) if (e.target === id) out.push(`項目 ${String(it.id)} の効果の対象`);
  }
  if (itemExpr.test(JSON.stringify(screen.stream ?? null))) out.push("流しの式");
  return out;
}

const problemsOf = (screen: Record<string, unknown>, defs: readonly LayoutComponentDef[], screens: Array<{ id: string; name?: string; path?: string }>) => [
  ...validateLayoutWithComponents(screen.layout as ScreenLayout | undefined, (screen.items ?? []) as never, defs, new Set(screens.map((x) => x.id))),
  ...screenNavProblems(screen as never, screens),
].length;

describe("U-5 項目の ID を変えると、同じ画面の中の参照がすべて付け替わる (同梱のサンプルの全画面・全項目)", () => {
  for (const s of samples) {
    it(`${s.name}: どの項目の ID を変えても、古い ID を指す所が残らず、指摘が増えず、戻すと原本と同じ`, () => {
      const defs = defsOf(s);
      const files = screensOf(s);
      const all = files.map((f) => ({ id: String(f.data.id), name: f.data.name as string | undefined, path: f.data.path as string | undefined }));
      let renamed = 0;
      for (const f of files) {
        const screen = f.data;
        const before = problemsOf(screen, defs, all);
        for (const it of (screen.items ?? []) as Array<{ id: string }>) {
          const newId = `${it.id}Renamed`;
          const r = renameItemInScreen(screen, it.id, newId, defs, [String(screen.id)]);
          const ids = ((r.screen.items ?? []) as Array<{ id: string }>).map((x) => x.id);
          expect(ids, `${f.name} ${it.id}`).toContain(newId);
          expect(ids, `${f.name} ${it.id}`).not.toContain(it.id);
          expect(leftoverRefs(r.screen, it.id, defs), `${f.name} ${it.id}`).toEqual([]);
          expect(problemsOf(r.screen, defs, all), `${f.name} ${it.id}`).toBe(before);
          // 古い ID を ID に持つ部品 (今もこの項目を表すもの) があれば、部品の ID も変わる
          let owner = false;
          walkLayout(((screen.layout as ScreenLayout | undefined)?.nodes ?? []) as LayoutNode[], (n) => { if (n.id === it.id && n.itemRef === it.id) owner = true; });
          expect(r.renamedNodeId, `${f.name} ${it.id}`).toBe(owner ? newId : undefined);
          // 逆に変えると原本に戻る (付け替えが取りこぼし・付けすぎをしない)
          const back = renameItemInScreen(r.screen, newId, it.id, defs, [String(screen.id)]);
          expect(back.screen, `${f.name} ${it.id}`).toEqual(screen);
          expect(back.refs).toBe(r.refs);
          renamed++;
        }
        // 原本を書き換えない
        expect(JSON.stringify(screen, null, 2)).toBe(JSON.stringify(JSON.parse(f.text), null, 2));
      }
      expect(renamed).toBeGreaterThan(0);
    });
  }
});

describe("renameItemInScreen: 部品の ID・マーカー・同じ項目を参照する 2 つ目の部品", () => {
  const screen = {
    id: "s1",
    items: [
      { id: "save", label: "登録", events: [{ id: "click", handlerFlowId: "f", argumentMapping: { a: "@this.item.save.value", b: "@screen.s1.item.save", c: "@screen.other.item.save", d: "@this.item.saveX" } }] },
      { id: "list", presentation: { rowLink: { screenRef: "s2", params: { id: "@item.save" } } } },
    ],
    layout: { version: 1, nodes: [{ id: "bar", type: "button-bar", children: [{ id: "save", type: "button", itemRef: "save", props: { params: { x: "@item.save.id" } } }, { id: "save2", type: "button", itemRef: "save" }] }] },
    authoring: { markers: [{ id: "m1", anchor: { fieldPath: "$.items[save].label" } }, { id: "m2", anchor: { fieldPath: "$.layout.nodes[save]" } }, { id: "m3", anchor: { fieldPath: "$.items[saveX]" } }] },
  };

  it("部品の ID が項目の ID と同じ部品だけ、部品の ID も変える (2 つ目の save2 は変えない)。同じ画面の式・引数・マーカーも付け替える", () => {
    const r = renameItemInScreen(screen, "save", "register", [], ["s1"]);
    expect(r.renamedNodeId).toBe("register");
    const bar = (r.screen.layout.nodes[0] as LayoutNode).children!;
    expect(bar.map((n) => [n.id, n.itemRef])).toEqual([["register", "register"], ["save2", "register"]]);
    expect(bar[0].props?.params).toEqual({ x: "@item.register.id" });
    expect(r.screen.items[0].id).toBe("register");
    expect(r.screen.items[0].events![0].argumentMapping).toEqual({ a: "@this.item.register.value", b: "@screen.s1.item.register", c: "@screen.other.item.save", d: "@this.item.saveX" });
    expect(r.screen.items[1].presentation!.rowLink.params).toEqual({ id: "@item.register" });
    expect(r.screen.authoring.markers.map((m) => m.anchor.fieldPath)).toEqual(["$.items[register].label", "$.layout.nodes[register]", "$.items[saveX]"]);
    // itemRef 2・部品の ID 1・部品の引数 1・行のリンク 1・イベントの式 2・マーカー 2
    expect(r.refs).toBe(9);
  });

  it("新しい ID の部品がすでにあれば、部品の ID は変えない (マーカーの部品の位置も変えない)", () => {
    const r = renameItemInScreen(screen, "save", "save2", [], ["s1"]);
    expect(r.renamedNodeId).toBeUndefined();
    const bar = (r.screen.layout.nodes[0] as LayoutNode).children!;
    expect(bar.map((n) => n.id)).toEqual(["save", "save2"]);
    expect(r.screen.authoring.markers.map((m) => m.anchor.fieldPath)).toEqual(["$.items[save2].label", "$.layout.nodes[save]", "$.items[saveX]"]);
  });

  it("見張りが働く: 項目の ID だけを変えた画面 (今の X-10 の道) は、漏れとして見つかる", () => {
    const onlyItems = { ...screen, items: screen.items.map((it) => (it.id === "save" ? { ...it, id: "register" } : it)) };
    expect(leftoverRefs(onlyItems, "save", [])).toEqual([
      "部品 save の itemRef", "部品 save の引数 x", "部品 save2 の itemRef", "項目 register のイベントの式", "項目 list の行のリンクの引数 id",
    ]);
  });

  it("同じ ID・空の ID は何もしない", () => {
    expect(renameItemInScreen(screen, "save", "save", []).screen).toBe(screen);
    expect(renameItemInScreen(screen, "", "x", []).refs).toBe(0);
  });
});
