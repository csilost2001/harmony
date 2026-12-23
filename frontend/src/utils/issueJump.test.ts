/**
 * 要確認の「直す」の、画面の側の仕組み (#1767): 編集画面に選んでもらう順番・欄の探し方・印・選び方の補助。
 * 欄の探し方は、各編集画面の今の形 (見出し・続きの行・右の詳細) を小さく写した HTML で確かめる。
 * 本物の画面での確かめは E2E (e2e/issue-jump.spec.ts)。
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  clearPendingJump, getPendingJump, jumpLink, locateJumpField, markJumpField, registerJumpSelector, revealJumpField, runJumpSelectors, screenItemsJumpRow,
  selectFlowStepForJump, selectReportPartForJump, selectScreenItemForJump, setPendingJump,
} from "./issueJump";

beforeEach(() => { document.body.innerHTML = ""; clearPendingJump(); });

describe("編集画面に選んでもらう", () => {
  it("今の URL の編集画面だけが呼ばれ、まだ選べない画面は、選べるまで待つ。全部が選び終えたら要素を探してよい", () => {
    let ready = false;
    const a = vi.fn(() => (ready ? true : false));
    const other = vi.fn();
    const offA = registerJumpSelector({ kinds: ["column", "constraint"], path: "/table/edit/customers", select: a });
    const offB = registerJumpSelector({ kinds: ["column"], path: "/table/edit/orders", select: other });
    setPendingJump({ kind: "column", id: "c1", field: "length" });
    const p = getPendingJump()!;
    expect(runJumpSelectors(p, "/w/ws/table/edit/customers")).toBe(false);
    ready = true;
    expect(runJumpSelectors(p, "/w/ws/table/edit/customers")).toBe(true);
    // 選び終えた画面は、もう呼ばない (選び直さない)
    expect(runJumpSelectors(p, "/w/ws/table/edit/customers")).toBe(true);
    expect(a).toHaveBeenCalledTimes(2);
    expect(other).not.toHaveBeenCalled();
    offA(); offB();
  });

  it("あとから出てきた編集画面 (別のタブを開いてから出る列のタブ) も呼ぶ", () => {
    const tab = vi.fn();
    const offTab = registerJumpSelector({ kinds: ["column"], path: "/table/edit/t", select: tab });
    setPendingJump({ kind: "column", id: "c1" });
    const p = getPendingJump()!;
    expect(runJumpSelectors(p, "/w/ws/table/edit/t")).toBe(true);
    const cols = vi.fn();
    const offCols = registerJumpSelector({ kinds: ["column"], path: "/table/edit/t", select: cols });
    runJumpSelectors(p, "/w/ws/table/edit/t");
    expect(cols).toHaveBeenCalledTimes(1);
    offTab(); offCols();
  });

  it("道の中の符号化した文字 (日本語の ID) も、同じ道として見る", () => {
    const s = vi.fn();
    const off = registerJumpSelector({ kinds: ["step"], path: "/process-flow/edit/受注", select: s });
    setPendingJump({ kind: "step", id: "s1" });
    runJumpSelectors(getPendingJump()!, `/w/ws/process-flow/edit/${encodeURIComponent("受注")}`);
    expect(s).toHaveBeenCalled();
    off();
  });
});

describe("欄を探す", () => {
  it("項目定義の画面: 本体の行の欄は見出しで、詳細・入力の誤りの文・イベントは続きの行で探す", () => {
    document.body.innerHTML = `<table><thead><tr><th></th><th>#</th><th>ID</th><th>ラベル</th><th>型</th><th>方向</th><th>必須</th><th>最小長</th><th>最大長</th><th>入力の形式 (正規表現)</th><th>説明</th><th>操作</th></tr></thead><tbody>
      <tr data-grid-row="0" data-deeplink="item:phone" id="row">${"<td></td>".repeat(12)}</tr>
      <tr class="screen-items-detail-row"><td><label id="ph"><span class="screen-items-detail-label">placeholder</span><input></label><div class="screen-items-output-section" id="bind"><div class="screen-items-output-title">Binding 設定</div><label id="fmt2"><span class="screen-items-detail-label">表示フォーマット</span><input></label></div></td></tr>
      <tr class="screen-items-error-row"><td><label id="req"><span class="screen-items-error-label">required</span><input></label><label id="fmt"><span class="screen-items-error-label">invalidFormat</span><input></label></td></tr>
      <tr class="screen-items-event-row"><td><div class="screen-items-event-card"><label id="evid"><span class="screen-items-event-label">id</span><input value="change"></label><label id="flow"><span class="screen-items-event-label">呼ぶ処理フロー<code class="hm-key-name">handlerFlowId</code></span><input></label></div></td></tr>
      <tr data-grid-row="1" data-deeplink="item:mail">${"<td></td>".repeat(12)}</tr></tbody></table>`;
    const row = document.getElementById("row")!;
    const at = (field: string) => locateJumpField(document, row, { kind: "item", id: "phone", field });
    const tr = row as HTMLTableRowElement;
    expect(at("maxLength")).toBe(tr.cells[8]);
    expect(at("pattern")).toBe(tr.cells[9]);
    expect(at("id")).toBe(tr.cells[2]);
    expect(at("items[0].label")).toBe(tr.cells[3]);
    expect(at("placeholder")?.id).toBe("ph");
    expect(at("errorMessages.required")?.id).toBe("req");
    expect(at("errorMessages.pattern")?.id).toBe("fmt");
    expect(at("events.change.handlerFlowId")?.id).toBe("flow");
    expect(at("events[0].id")?.id).toBe("evid");
    // 値の出所と保存先・表示書式は、詳細の行の「Binding 設定」(表示・入力と表示の項目だけに出る)
    expect(at("binding.ref.columnId")?.id).toBe("bind");
    expect(at("displayFormat")?.id).toBe("fmt2");
    // 項目定義の画面に無い欄は探さない
    expect(at("options")).toBeNull();
  });

  it("項目定義の画面で開く続きの行", () => {
    expect(screenItemsJumpRow("helperText")).toBe("detail");
    expect(screenItemsJumpRow("binding.ref.tableId")).toBe("detail");
    expect(screenItemsJumpRow("errorMessages.maxLength")).toBe("error");
    expect(screenItemsJumpRow("events[1].argumentMapping")).toBe("events");
    expect(screenItemsJumpRow("maxLength")).toBeNull();
    expect(screenItemsJumpRow(undefined)).toBeNull();
  });

  it("テーブルの列: 詳細が開いていれば詳細の欄、表で編集なら見出しの列", () => {
    document.body.innerHTML = `<div data-row-id="c1" id="row"></div><div data-testid="column-detail"><label class="tbl-field" id="len"><span>長さ</span><input></label><label class="tbl-field" id="sc"><span>スケール</span><input></label><label class="column-flag-label" id="nn"><input type="checkbox">NOT NULL</label></div>`;
    const row = document.getElementById("row")!;
    expect(locateJumpField(document, row, { kind: "column", id: "c1", field: "scale" })?.id).toBe("sc");
    expect(locateJumpField(document, row, { kind: "column", id: "c1", field: "notNull" })?.id).toBe("nn");
    document.body.innerHTML = `<table class="cg-table"><thead><tr><th>No</th><th>物理名</th><th>表示名</th><th>データ型</th><th>長さ</th><th>スケール</th><th title="NOT NULL">NN</th></tr></thead><tbody><tr data-column-id="c1" id="g">${"<td></td>".repeat(7)}</tr></tbody></table>`;
    const g = document.getElementById("g") as HTMLTableRowElement;
    expect(locateJumpField(document, g, { kind: "column", id: "c1", field: "physicalName" })).toBe(g.cells[1]);
    expect(locateJumpField(document, g, { kind: "column", id: "c1", field: "notNull" })).toBe(g.cells[6]);
  });

  it("制約: 一覧の行の要約。処理フローの工程: 工程のカードの欄の印 (無ければ欄の道の頭)。業務フロー: 右の設定の欄", () => {
    document.body.innerHTML = `<div class="constraint-row" data-deeplink="constraint:fk1" id="c"><div class="constraint-row-summary" id="sum"></div></div>
      <div data-deeplink="step:s1" id="st"><div data-field-path="sql" id="sql"></div><div data-field-path="argumentMapping" id="am"></div></div>
      <div data-testid="business-flow-editor"><svg><g data-step="b1" id="bs"></g></svg><section data-testid="bf-step-inspector"><label class="bfe-field" id="lane"><span>レーン</span><select data-testid="bf-step-lane"></select></label><div class="bfe-next" id="next"></div></section></div>`;
    const el = (id: string) => document.getElementById(id)!;
    expect(locateJumpField(document, el("c"), { kind: "constraint", id: "fk1", field: "referencedTableId" })?.id).toBe("sum");
    expect(locateJumpField(document, el("st"), { kind: "step", id: "s1", field: "sql" })?.id).toBe("sql");
    expect(locateJumpField(document, el("st"), { kind: "step", id: "s1", field: "argumentMapping.extraArg" })?.id).toBe("am");
    expect(locateJumpField(document, el("st"), { kind: "step", id: "s1", field: "tableId" })).toBeNull();
    expect(locateJumpField(document, el("bs"), { kind: "step", id: "b1", field: "lane" })?.id).toBe("lane");
    expect(locateJumpField(document, el("bs"), { kind: "step", id: "b1", field: "next" })?.id).toBe("next");
  });
});

describe("「直す」の飛び先 → リンク", () => {
  it("欄まで届く飛び先だけ欄を付ける (入力の項目の結びの欄など、欄まで届かないものは選ぶまで)", () => {
    expect(jumpLink({ reach: "field", select: { kind: "item", id: "a", field: "maxLength" } })).toEqual({ kind: "item", id: "a", field: "maxLength" });
    expect(jumpLink({ reach: "element", select: { kind: "item", id: "a", field: "binding.ref.columnId" } })).toEqual({ kind: "item", id: "a" });
    expect(jumpLink({ reach: "field", select: { kind: "step", id: "s", field: "sql", within: "a1" } })).toEqual({ kind: "step", id: "s", field: "sql", within: "a1" });
    expect(jumpLink({ reach: "design" })).toBeNull();
  });
});

describe("工程のカードの中だけを見る (入れ子の工程は除く)", () => {
  const nested = `<div class="step-card-wrapper" data-deeplink="step:p" id="p"><div class="step-card"><div class="step-card-header" data-expanded="true" id="ph"></div>
      <div data-field-path="sql" id="psql"></div>
      <div class="step-card-wrapper" data-deeplink="step:c" id="c"><div class="step-card"><div class="step-card-header" data-expanded="false" id="ch"></div><div data-field-path="runIf" id="crun"></div><div data-field-path="sql" id="csql"></div></div></div>
    </div></div>`;
  it("開いている工程では、入れ子の閉じた工程のカードを開かない", () => {
    document.body.innerHTML = nested;
    const clicked = vi.fn();
    document.getElementById("ch")!.addEventListener("click", clicked);
    expect(revealJumpField(document.getElementById("p")!, { kind: "step", id: "p", field: "id" })).toBe(false);
    expect(clicked).not.toHaveBeenCalled();
  });
  it("欄は、その工程のカードのものだけ (入れ子の工程の同じ欄には付けない)", () => {
    document.body.innerHTML = nested;
    const p = document.getElementById("p")!;
    expect(locateJumpField(document, p, { kind: "step", id: "p", field: "sql" })?.id).toBe("psql");
    expect(locateJumpField(document, p, { kind: "step", id: "p", field: "runIf" })).toBeNull();
    expect(locateJumpField(document, document.getElementById("c")!, { kind: "step", id: "c", field: "runIf" })?.id).toBe("crun");
  });
});

describe("欄を出す", () => {
  it("閉じている工程のカードは、見出しを押して開く (開いていれば何もしない)。業務フローの工程は開かない", () => {
    document.body.innerHTML = `<div class="step-card-wrapper" data-deeplink="step:s1" id="st"><div class="step-card"><div class="step-card-header" data-expanded="false" id="h"></div></div></div>`;
    const clicked = vi.fn();
    document.getElementById("h")!.addEventListener("click", clicked);
    expect(revealJumpField(document.getElementById("st")!, { kind: "step", id: "s1", field: "sql" })).toBe(true);
    expect(clicked).toHaveBeenCalledTimes(1);
    document.getElementById("h")!.setAttribute("data-expanded", "true");
    expect(revealJumpField(document.getElementById("st")!, { kind: "step", id: "s1", field: "sql" })).toBe(false);
    expect(revealJumpField(document.getElementById("st")!, { kind: "item", id: "s1", field: "sql" })).toBe(false);
  });
});

describe("印", () => {
  it("欄に印を付けて欄にフォーカスを置く (中の入力欄には入れない)。ほかの所を押すと外れる", () => {
    document.body.innerHTML = `<label id="f"><input id="in"></label><button id="other">x</button>`;
    const f = document.getElementById("f")!;
    markJumpField(f);
    expect(f.classList.contains("issue-jump-mark")).toBe(true);
    expect(document.activeElement).toBe(f);
    f.querySelector("input")!.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(f.classList.contains("issue-jump-mark")).toBe(true);
    document.getElementById("other")!.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(f.classList.contains("issue-jump-mark")).toBe(false);
  });
});

describe("編集画面ごとの選び方 (表示の状態だけを変える)", () => {
  it("項目定義: 行を選び、欄のある続きの行を開く。無い項目は、まだ選べない", () => {
    const select = vi.fn(); const detail = vi.fn(); const error = vi.fn(); const events = vi.fn();
    const items = [{ id: "a" }, { id: "phone" }];
    expect(selectScreenItemForJump({ kind: "item", id: "phone", field: "errorMessages.required" }, items, { select, detail, error, events })).toBe(true);
    expect(select).toHaveBeenCalledWith(new Set([1]));
    expect(error).toHaveBeenCalledTimes(1);
    const grow = error.mock.calls[0][0] as (s: Set<number>) => Set<number>;
    expect([...grow(new Set([0]))]).toEqual([0, 1]);
    expect(detail).not.toHaveBeenCalled();
    expect(selectScreenItemForJump({ kind: "item", id: "nope" }, items, { select, detail, error, events })).toBe(false);
    // 結びの欄: 表示の項目は詳細の行を開き、入力の項目 (既定も入力) は開かない (直接の URL で欄つきで開いても)
    const rows = [{ id: "out", direction: "out" }, { id: "both", direction: "both" }, { id: "in", direction: "in" }, { id: "dflt" }];
    detail.mockClear();
    for (const id of ["out", "both"]) selectScreenItemForJump({ kind: "item", id, field: "binding.ref.columnId" }, rows, { select, detail, error, events });
    expect(detail).toHaveBeenCalledTimes(2);
    detail.mockClear();
    for (const id of ["in", "dflt"]) expect(selectScreenItemForJump({ kind: "item", id, field: "binding.ref.columnId" }, rows, { select, detail, error, events })).toBe(true);
    expect(detail).not.toHaveBeenCalled();
    expect(select).toHaveBeenLastCalledWith(new Set([3]));
    expect(selectScreenItemForJump({ kind: "item", id: "a" }, undefined, { select, detail, error, events })).toBe(false);
  });

  it("処理フロー: 工程の入っているアクション (入れ子の中も) に切り替えて工程を選ぶ。添えたアクションを先に見る", () => {
    const action = vi.fn(); const steps = vi.fn();
    const group = { actions: [
      { id: "a1", steps: [{ id: "s1", kind: "dbAccess" }] },
      { id: "a2", steps: [{ id: "b", kind: "branch", branches: [{ id: "br", steps: [{ id: "s1", kind: "compute" }, { id: "deep", kind: "compute" }] }] }] },
    ] };
    expect(selectFlowStepForJump({ kind: "step", id: "deep" }, group, { action, steps })).toBe(true);
    expect(action).toHaveBeenLastCalledWith("a2");
    expect(steps).toHaveBeenLastCalledWith(new Set(["deep"]));
    selectFlowStepForJump({ kind: "step", id: "s1", within: "a2" }, group, { action, steps });
    expect(action).toHaveBeenLastCalledWith("a2");
    selectFlowStepForJump({ kind: "step", id: "s1" }, group, { action, steps });
    expect(action).toHaveBeenLastCalledWith("a1");
    expect(selectFlowStepForJump({ kind: "action", id: "a2" }, group, { action, steps })).toBe(true);
    expect(selectFlowStepForJump({ kind: "step", id: "none" }, group, { action, steps })).toBe(false);
    expect(selectFlowStepForJump({ kind: "step", id: "s1" }, null, { action, steps })).toBe(false);
  });

  it("帳票: 見本の項目は入っている部ごと選ぶ (部を添えたときは、その部の中)。部も選べる", () => {
    const sel = vi.fn();
    const report = { sections: [{ id: "h", fields: [{ id: "f1" }] }, { id: "d", fields: [{ id: "f1" }, { id: "f2" }] }] };
    expect(selectReportPartForJump({ kind: "item", id: "f1", within: "d" }, report, sel)).toBe(true);
    expect(sel).toHaveBeenLastCalledWith({ sectionId: "d", fieldId: "f1" });
    expect(selectReportPartForJump({ kind: "item", id: "f2" }, report, sel)).toBe(true);
    expect(sel).toHaveBeenLastCalledWith({ sectionId: "d", fieldId: "f2" });
    expect(selectReportPartForJump({ kind: "section", id: "h" }, report, sel)).toBe(true);
    expect(sel).toHaveBeenLastCalledWith({ sectionId: "h" });
    expect(selectReportPartForJump({ kind: "item", id: "none" }, report, sel)).toBe(false);
    expect(selectReportPartForJump({ kind: "item", id: "f1" }, null, sel)).toBe(false);
  });
});
