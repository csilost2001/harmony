/**
 * 画面の設計の言葉と飛び先の表 (#1768)。仕様 docs/spec/screen-unified-editor.md 2.3.2・2.3.4・2.5・2.7.1・2.7.3
 * U-2: イベントの種類の名前 (名前の無い種類はそのまま出る)
 */
import { describe, expect, it } from "vitest";
import {
  SCREEN_EDITOR_TABS, SCREEN_EVENT_KINDS, SCREEN_ITEM_FIELD_LABELS, describeScreenEvent, formatScreenEditorHash, issueFieldKey,
  parseScreenEditorHash, screenEventEffectLabel, screenEventKindLabel, screenEventKindsToAdd, screenItemFieldTarget,
} from "./screenEditorTerms.js";
import { bundledSamples, type SampleFs } from "./__fixtures__/bundledSamples.js";

const fs = (await import("node:fs" as string)) as SampleFs;

describe("U-2 イベントの種類の名前", () => {
  it("仕様 2.3.2 の 9 種に名前がある", () => {
    expect(Object.fromEntries(SCREEN_EVENT_KINDS.map((k) => [k.id, k.label]))).toEqual({
      click: "押したとき", submit: "送信したとき", change: "値が変わったとき", input: "打っているとき", blur: "離れたとき",
      focus: "入ったとき", dblclick: "ダブルクリックしたとき", select: "選んだとき", confirm: "確定したとき",
    });
  });

  it("名前を付けていない種類は、原本の値をそのまま名前として出し、札を付ける (消さず・隠さない)", () => {
    expect(screenEventKindLabel("click-create")).toBeUndefined();
    expect(describeScreenEvent({ id: "click-create" })).toEqual({ kind: "click-create", kindName: "click-create", named: false, title: "click-create" });
    // 表示名があれば先に出す (仕様の例「新規作成 (click-create)」)
    expect(describeScreenEvent({ id: "click-create", label: "新規作成" }).title).toBe("新規作成 (click-create)");
  });

  it("名前のある種類は日本語の名前。表示名があれば先に出す", () => {
    expect(describeScreenEvent({ id: "change" })).toEqual({ kind: "change", kindName: "値が変わったとき", named: true, title: "値が変わったとき" });
    expect(describeScreenEvent({ id: "submit", label: "検索" }).title).toBe("検索 (送信したとき)");
    expect(describeScreenEvent({}).kindName).toBe("(種類なし)");
  });

  it("同梱のサンプルの全部のイベントが、名前か原本の値で出る (どれも消えない)。retail の storeFilter は「値が変わったとき」", () => {
    const counts: Record<string, number> = {};
    let total = 0;
    let storeFilter: string | undefined;
    for (const s of bundledSamples(fs)) for (const f of s.dir("screens")) {
      for (const it of (f.data.items ?? []) as Array<{ id: string; events?: Array<{ id: string; label?: string }> }>) {
        for (const ev of it.events ?? []) {
          const d = describeScreenEvent(ev);
          expect(d.title.length).toBeGreaterThan(0);
          expect(d.named ? d.kindName : d.kind).toBe(d.named ? screenEventKindLabel(ev.id) : ev.id);
          counts[ev.id] = (counts[ev.id] ?? 0) + 1;
          total++;
          if (s.name === "retail" && f.data.id === "inventory-list" && it.id === "storeFilter") storeFilter = d.kindName;
        }
      }
    }
    // 数え方は仕様 2.3.2 (2026-12-23) と同じ: 33 件。名前の無い種類は click-create と click-update の 2 件
    expect(total).toBe(33);
    expect(counts).toEqual({ click: 14, submit: 12, change: 4, confirm: 1, "click-create": 1, "click-update": 1 });
    expect(storeFilter).toBe("値が変わったとき");
  });

  it("イベントを足す候補: 入力の項目にも出す (動きを押せる)。同じ種類は足せない。リンク・見出しには足せない", () => {
    const ids = (ctx: Parameters<typeof screenEventKindsToAdd>[0]) => screenEventKindsToAdd(ctx).map((k) => k.id);
    expect(ids({ nodeType: "field", direction: "in" })).toEqual(["click", "change", "input", "blur", "focus", "dblclick"]);
    expect(ids({ nodeType: "field", direction: "in", hasOptions: true, existing: ["change"] })).toEqual(["click", "input", "blur", "focus", "dblclick", "select"]);
    expect(ids({ nodeType: "field", direction: "out" })).toEqual(["click", "dblclick"]);
    expect(ids({ nodeType: "button" })).toEqual(["click", "submit", "confirm"]);
    expect(ids({ nodeType: "table" })).toEqual(["dblclick", "select"]);
    expect(ids({ nodeType: "form" })).toEqual(["submit"]);
    expect(ids({ direction: "both" })).toEqual(["click", "change", "input", "blur", "focus", "dblclick"]); // 画面に置いていない項目
    expect(ids({ nodeType: "link" })).toEqual([]);
    expect(ids({ nodeType: "heading" })).toEqual([]);
  });
});

describe("終わったあとにすること (効果) の名前 (2.3.4)", () => {
  it("9 種に名前があり、知らない種類は undefined", () => {
    for (const k of ["setMessage", "showDialog", "refreshList", "setEnabled", "setVisible", "setReadonly", "clear", "setOptions", "applyAjaxResult"]) expect(screenEventEffectLabel(k)).toBeTruthy();
    expect(screenEventEffectLabel("applyAjaxResult")).toBe("応答を受け取る");
    expect(screenEventEffectLabel("toString")).toBeUndefined();
    expect(screenEventEffectLabel("x")).toBeUndefined();
  });
});

describe("右の詳細のタブと欄の名前 (2.2・2.5)", () => {
  it("タブは 見た目 / データ / 動き / チェック", () => {
    expect(SCREEN_EDITOR_TABS.map((t) => t.label)).toEqual(["見た目", "データ", "動き", "チェック"]);
  });
  it("欄の名前に英語の名前を出さない", () => {
    for (const [k, v] of Object.entries(SCREEN_ITEM_FIELD_LABELS)) expect(v, k).not.toMatch(/[A-Za-z]{3,}/);
  });
});

describe("欄のキーから飛び先を引く (2.7.3)", () => {
  const cases: Array<[string, string, string | undefined, Record<string, unknown>?]> = [
    ["label", "look", "label"], ["placeholder", "look", "placeholder"], ["helperText", "look", "helperText"], ["description", "look", "description"],
    ["type", "data", "type"], ["maxLength", "data", "maxLength"], ["nonVisual", "data", "nonVisual"], ["visibleWhen", "data", "visibleWhen"],
    ["errorMessages.required", "data", "errorMessages", { errorMessage: "required" }],
    ["errorMessages.tooBig", "data", "errorMessages", { errorMessage: "tooBig", readOnly: true }],
    ["binding", "data", "binding"], ["binding.ref.tableId", "data", "binding"], ["binding.ref.columnId", "data", "binding"],
    ["binding.formatHint", "data", "binding", { readOnly: true }],
    ["presentation.columns", "data", "columns"], ["presentation.columns[2].label", "data", "columns"], ["presentation.viewDefinitionId", "data", "columns", { readOnly: true }],
    ["presentation.selection", "behavior", "selection"], ["presentation.rowLink.screenRef", "behavior", "rowLink"],
    ["events[1]", "behavior", "events", { event: { index: 1 } }],
    ["events.change.handlerFlowId", "behavior", "handlerFlowId", { event: { kind: "change" }, eventField: "handlerFlowId" }],
    ["events[0].argumentMapping.storeCode", "behavior", "argumentMapping", { event: { index: 0 } }],
    ["events.click.effects", "behavior", "effects"],
    ["props.screenRef", "behavior", "screenRef", { owner: "node" }], ["props.params.id", "behavior", "screenRef", { owner: "node" }],
    ["props.hideOn", "look", "look", { owner: "node" }], ["node.props.title", "look", "look", { owner: "node" }], ["props.label", "look", "buttonText", { owner: "node" }],
    ["itemRef", "data", "itemRef", { owner: "node" }], ["node.id", "look", "nodeId", { owner: "node" }], ["id", "look", "itemId"], ["items[2].id", "look", "itemId"],
    ["refKey", "data", "otherFields", { readOnly: true }], ["defaultValue", "data", "otherFields", { readOnly: true }], ["formula", "data", "otherFields", { readOnly: true }],
    ["items[3].maxLength", "data", "maxLength"],
    ["handlerFlowId", "check", undefined], ["", "check", undefined], ["somethingElse", "check", undefined],
  ];
  for (const [key, tab, field, extra] of cases) {
    it(`${key || "(空)"} → ${tab}${field ? ` / ${field}` : ""}`, () => {
      const t = screenItemFieldTarget(key);
      expect(t.tab).toBe(tab);
      expect(t.field).toBe(field);
      if (field) expect(t.fieldLabel).toBe(SCREEN_ITEM_FIELD_LABELS[field]);
      if (extra) expect(t).toMatchObject(extra);
    });
  }

  it("指摘の文の終わりの (欄の道) を取り出す", () => {
    expect(issueFieldKey("項目「x」の結びつき先のカラム「c」が、テーブル「t」にありません (binding.ref.columnId)")).toBe("binding.ref.columnId");
    expect(issueFieldKey("ボタン「登録」の終わったら … (props.screenRef)")).toBe("props.screenRef");
    expect(issueFieldKey("画面に配置されていない項目が 2 件あります")).toBeUndefined();
    expect(issueFieldKey("… (押す前に移すなら、イベントを外す)")).toBeUndefined();
  });
});

describe("URL の # (2.7.1)", () => {
  it("#item=<ID>・#item=<ID>/<欄のキー>・#node=<ID> を読み書きする", () => {
    expect(parseScreenEditorHash("#item=storeFilter")).toEqual({ kind: "item", itemId: "storeFilter" });
    expect(parseScreenEditorHash("#item=storeFilter/events.change.handlerFlowId")).toEqual({ kind: "item", itemId: "storeFilter", fieldKey: "events.change.handlerFlowId" });
    expect(parseScreenEditorHash("node=newField3")).toEqual({ kind: "node", nodeId: "newField3" });
    expect(parseScreenEditorHash("#foo=1")).toBeNull();
    expect(parseScreenEditorHash("#item=%E0%A4%A")).toBeNull();
    expect(parseScreenEditorHash("")).toBeNull();
    for (const h of [{ kind: "item", itemId: "a b", fieldKey: "presentation.columns[2].label" }, { kind: "node", nodeId: "n/1" }, { kind: "item", itemId: "x" }] as const) {
      expect(parseScreenEditorHash(formatScreenEditorHash(h))).toEqual(h);
    }
    expect(formatScreenEditorHash({ kind: "item", itemId: "x", fieldKey: "events[0].argumentMapping" })).toBe("#item=x/events[0].argumentMapping");
  });
});
