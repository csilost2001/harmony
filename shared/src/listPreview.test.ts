import { describe, expect, it } from "vitest";
import { listPreviewBody, resolveListColumns, type ListViewDefinitionLike } from "./listPreview.js";
import { layoutToHtml, type DocScreenItem } from "./designDocument.js";
import { expandLayout, type LayoutComponentDef } from "./layoutComponents.js";
import { walkLayout, type LayoutNode, type ScreenLayout } from "./screenLayout.js";

// shared は node の型を持たない (ブラウザでも動く) ので、試験だけ fs を動的に読む
const fs = (await import("node:fs" as string)) as {
  readFileSync(p: URL, enc: "utf8"): string;
  readdirSync(p: URL): string[];
  existsSync(p: URL): boolean;
};

const propertyView: ListViewDefinitionLike = {
  id: "property-list-viewer",
  name: "物件一覧",
  columns: [
    { name: "propertyCode", displayName: "物件コード", type: "string" },
    { name: "price10kYen", displayName: "価格 (万円)", type: "integer", align: "right" },
    { name: "propertyType", displayName: "種別", type: "string", align: "center" },
  ],
};
const viewItem = { presentation: { viewDefinitionId: "property-list-viewer" } };
const find = (id: string) => (id === propertyView.id ? propertyView : undefined);

describe("一覧表の列の決め方 (#1854)", () => {
  it("画面項目に列が無く、ビュー定義を指していれば、ビュー定義の列 (見出しは displayName) を使う", () => {
    const r = resolveListColumns(viewItem, find);
    expect(r.ok).toBe(true);
    if (!r.ok || r.source !== "viewDefinition") throw new Error("ビュー定義の列になっていない");
    expect(r.viewDefinitionName).toBe("物件一覧");
    expect(r.columns.map((c) => c.label)).toEqual(["物件コード", "価格 (万円)", "種別"]);
    expect(r.columns[2].align).toBe("center");
  });

  it("画面項目に列があれば、ビュー定義より画面項目の列を使う", () => {
    const r = resolveListColumns({ presentation: { viewDefinitionId: "property-list-viewer", columns: [{ id: "a", label: "A", type: "string" }] } }, find);
    expect(r.ok && r.source).toBe("item");
    expect(r.ok && r.columns.map((c) => c.label)).toEqual(["A"]);
  });

  it("ビュー定義が見つからない・列が無い・読み込み中・列が未定義は、理由の文つきで ok: false", () => {
    const missing = resolveListColumns({ presentation: { viewDefinitionId: "nope" } }, find);
    expect(missing).toMatchObject({ ok: false, reason: "view-definition-missing", viewDefinitionId: "nope" });
    expect(!missing.ok && missing.message).toContain("見つかりません");
    expect(resolveListColumns({ presentation: { viewDefinitionId: "nope" } }, find, { loading: true })).toMatchObject({ ok: false, reason: "view-definition-loading" });
    expect(resolveListColumns({ presentation: { viewDefinitionId: "e" } }, () => ({ id: "e", name: "空", columns: [] }))).toMatchObject({ ok: false, reason: "view-definition-empty" });
    expect(resolveListColumns({ presentation: {} }, find)).toMatchObject({ ok: false, reason: "no-columns" });
    expect(resolveListColumns(undefined, find)).toMatchObject({ ok: false, reason: "no-columns" });
  });
});

describe("一覧表の見本の行 (#1854)", () => {
  const r = resolveListColumns(viewItem, find);
  const cols = r.ok ? r.columns : [];

  it("サンプルなしでは、型ごとの目安の値を 3 行出す (数は右寄せの印)", () => {
    const b = listPreviewBody(cols);
    if (b.state !== "rows") throw new Error(b.state);
    expect(b.rows).toHaveLength(3);
    expect(b.rows[0].map((c) => c.text)).toEqual(["―", "3", "―"]);
    expect(b.rows[0][1].numeric).toBe(true);
  });

  it("「長い値」のサンプルは、ふつうの値より長い文字を流し込む", () => {
    const typical = listPreviewBody(cols, { sampleMode: "typical" });
    const long = listPreviewBody(cols, { sampleMode: "long" });
    if (typical.state !== "rows" || long.state !== "rows") throw new Error("rows でない");
    expect(long.rows[0][0].text.length).toBeGreaterThan(typical.rows[0][0].text.length);
  });

  it("「データなし」「エラー」「読み込み中」の状態が、表の中身に効く", () => {
    expect(listPreviewBody(cols, { previewState: "empty" })).toEqual({ state: "empty", message: "該当するデータがありません" });
    expect(listPreviewBody(cols, { previewState: "error" }).state).toBe("error");
    expect(listPreviewBody(cols, { previewState: "loading" })).toEqual({ state: "loading", rows: 3 });
  });

  it("設計書 (layoutToHtml) も、ビュー定義の列の見出しと見本の行を出す", () => {
    const layout: ScreenLayout = { version: 1, nodes: [{ id: "t", type: "table", itemRef: "rows" }] } as ScreenLayout;
    const items = [{ id: "rows", label: "物件一覧", ...viewItem }] as unknown as DocScreenItem[];
    const html = layoutToHtml(layout, items, [], [propertyView]);
    expect(html).toContain("<th>物件コード</th>");
    expect(html).toContain("<th>価格 (万円)</th>");
    expect(html).toContain("列: ビュー定義「物件一覧」");
    expect(html).not.toContain("lv-table-empty");
    // ビュー定義を渡さないと、今の枠 (理由の文つき)
    expect(layoutToHtml(layout, items)).toContain("見つかりません");
  });
});

// ── 同梱のサンプル全部で、「枠だけの表」が 0 個 ─────────────────────────────

const examplesDir = new URL("../../examples/", import.meta.url);
const readJson = (u: URL): unknown => JSON.parse(fs.readFileSync(u, "utf8"));
const listJson = (dir: URL): unknown[] => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => readJson(new URL(f, dir))) : []);

interface SampleScreen { id: string; items?: DocScreenItem[]; layout?: ScreenLayout }

const samples = fs.readdirSync(examplesDir)
  .map((ws) => ({ ws, data: new URL(`${ws}/harmony/`, examplesDir) }))
  .filter(({ data }) => fs.existsSync(new URL("screens/", data)))
  .map(({ ws, data }) => {
    const compFile = new URL("layout-components.json", data);
    const components = fs.existsSync(compFile) ? ((readJson(compFile) as { components?: LayoutComponentDef[] }).components ?? []) : [];
    return {
      ws,
      screens: listJson(new URL("screens/", data)) as SampleScreen[],
      viewDefs: (listJson(new URL("view-definitions/", data)) as ListViewDefinitionLike[]).filter((v) => typeof v?.id === "string"),
      components,
    };
  });

describe("同梱のサンプルの一覧表 (#1854)", () => {
  it("サンプルが読めている", () => {
    expect(samples.length).toBeGreaterThan(0);
  });

  it("どの一覧表も列が決まり (画面項目かビュー定義)、設計書に枠だけの表が出ない", () => {
    const bare: string[] = [];
    let tables = 0;
    let fromView = 0;
    for (const s of samples) {
      const vdById = new Map(s.viewDefs.map((v) => [v.id, v]));
      for (const sc of s.screens) {
        if (!sc.layout) continue;
        const items = sc.items ?? [];
        const byId = new Map(items.map((i) => [i.id, i]));
        walkLayout(expandLayout(sc.layout.nodes, s.components).nodes as LayoutNode[], (n) => {
          if (n.type !== "table") return;
          tables++;
          const r = resolveListColumns(n.itemRef ? byId.get(n.itemRef) : undefined, (id) => vdById.get(id));
          if (!r.ok) bare.push(`${s.ws}/${sc.id}#${n.id}: ${r.message}`);
          else if (r.source === "viewDefinition") fromView++;
        });
        const html = layoutToHtml(sc.layout, items, s.components, s.viewDefs);
        if (html.includes("lv-table-empty")) bare.push(`${s.ws}/${sc.id}: 設計書に枠だけの表`);
      }
    }
    expect(bare).toEqual([]);
    expect(tables).toBeGreaterThan(0);
    // 課題の時点で、ビュー定義で列を決めている一覧表は 14 個
    expect(fromView).toBeGreaterThanOrEqual(14);
  });
});

describe("列もビュー定義も無い一覧表 (#1854)", () => {
  it("項目の型が object の配列なら、その欄を列にする", () => {
    const r = resolveListColumns({ type: { kind: "array", itemType: { kind: "object", fields: [{ name: "id", type: "integer" }, { name: "name", type: "string" }] } } }, () => undefined);
    expect(r).toMatchObject({ ok: true, source: "itemType" });
    expect(r.ok && r.columns.map((c) => c.label)).toEqual(["id", "name"]);
  });
});
