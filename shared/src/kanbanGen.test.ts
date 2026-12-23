import { describe, expect, it } from "vitest";
import type { DesignDocInput } from "./designDocument.js";
import { buildDesignDocument } from "./designDocument.js";
import { buildKanbanPlans, checkKanbans, generateKanbanConfig } from "./kanbanGen.js";

// shared は node の型を持たない (ブラウザでも動く) ので、試験だけ fs を動的に読む
const fs = (await import("node:fs" as string)) as { readFileSync(p: URL, enc: "utf8"): string };
const designText = fs.readFileSync(new URL("../../ai-skills/generate-code/golden-examples/kanban-react/design.json", import.meta.url), "utf8");
const design = (): DesignDocInput => JSON.parse(designText) as DesignDocInput;
type Rec = Record<string, unknown>;
const view = (d: DesignDocInput): Rec => (d.viewDefinitions as Rec[])[0];
const kanban = (d: DesignDocInput): Rec => view(d).kanban as Rec;
const machine = (d: DesignDocInput): Rec => d.genericDefinitions!.find((g) => g.kind === "state-machine") as Rec;

describe("カンバンの生成の材料 (#1636)", () => {
  it("列は lanes の順で、複数の状態をまとめる。どの列にも無い状態は unplacedStates", () => {
    const [p] = buildKanbanPlans(design());
    expect(p.viewDefinitionId).toBe("board-kanban");
    expect(p.lanes.map((l) => [l.id, l.label, l.states.map((s) => s.name)])).toEqual([
      ["draft", "起票", ["Draft"]],
      ["ready", "対応待ち", ["Ready"]],
      ["working", "対応中", ["Working"]],
      ["needsHuman", "人の手が要る", ["Waiting", "Stopped"]],
      ["review", "レビュー", ["ReviewReady", "Reviewing"]],
      ["confirming", "確認待ち", ["Confirming"]],
      ["done", "完了", ["Done"]],
    ]);
    expect(p.lanes[3].states.map((s) => s.label)).toEqual(["判断待ち", "止まった"]);
    expect(p.unplacedStates).toEqual(["Withdrawn"]);
    expect(p.groupBy).toBe("state");
    expect(p.keyColumn).toBe("id");
    expect(p.versionColumn).toBe("version");
    expect(p.cardColumns.map((c) => c.name)).toEqual(["number", "title", "priority", "claimedBy"]); // 見本に「担当」の列 (読むだけの印) を足したので追従
  });

  it("動かせるのは manual の遷移だけで、遷移の処理フローがあればそれを、無ければ moveAction を呼ぶ", () => {
    const [p] = buildKanbanPlans(design());
    const moves = p.moves.map((m) => `${m.from}>${m.to}@${m.lane}`);
    // 人でない遷移 (割り当て・報告) は入らない。列に無い先 (Withdrawn) も入らない
    expect(moves).toEqual(["Draft>Ready@ready", "Confirming>Done@done", "Confirming>Ready@ready", "Stopped>Ready@ready", "Ready>Draft@draft", "Waiting>Draft@draft", "Stopped>Draft@draft"]);
    const viaMove = p.moves.find((m) => m.from === "Draft")!;
    expect(viaMove.call).toEqual({ processFlowId: "card-transition", actionId: "act-001", method: "POST", path: "/api/cards/:id/transition", keyInput: "id", keyAliases: [], toInput: "to", versionInput: "version" });
    const own = p.moves.find((m) => m.to === "Done")!;
    // 遷移の処理フロー: 主キーの入力は <表>Id、先の状態は UPDATE のリテラルなので渡さない
    expect(own.call).toEqual({ processFlowId: "card-complete", actionId: "act-001", method: "POST", path: "/api/cards/:cardId/complete", keyInput: "cardId", keyAliases: [], toInput: null, versionInput: "version" });
    expect(p.problems.filter((x) => x.severity === "error")).toEqual([]);
  });

  it("列の中の状態の順で、いまの状態から行ける最初の状態を先にする", () => {
    const d = design();
    const lanes = kanban(d).lanes as Rec[];
    lanes[0].states = ["Withdrawn", "Draft"]; // 起票の列に取り下げもまとめる
    const [p] = buildKanbanPlans(d);
    expect(p.moves.filter((m) => m.from === "Stopped" && m.lane === "draft").map((m) => m.to)).toEqual(["Draft"]);
    expect(p.moves.filter((m) => m.lane === "draft").map((m) => `${m.from}>${m.to}`)).toEqual(["Ready>Draft", "Waiting>Draft", "Stopped>Draft"]);
    // 同じ列の中の動き (Draft → Withdrawn) は、列を変えないので落とせない
    expect(p.moves.some((m) => m.from === "Draft" && m.to === "Withdrawn")).toBe(false);
  });

  it("lanes が無ければ、状態 1 つにつき 1 列 (状態の一覧の順)", () => {
    const d = design();
    delete kanban(d).lanes;
    const [p] = buildKanbanPlans(d);
    expect(p.lanes.map((l) => l.id)).toEqual(["Draft", "Ready", "Working", "Waiting", "ReviewReady", "Reviewing", "Confirming", "Done", "Stopped", "Withdrawn"]);
    expect(p.lanes.map((l) => l.label)[0]).toBe("起票");
    expect(p.unplacedStates).toEqual([]);
  });

  it("設定の誤りを problems に返す", () => {
    const d = design();
    const k = kanban(d);
    (k.lanes as Rec[])[1].states = ["Ready", "Draft", "Nope"]; // Draft が 2 つの列・無い状態
    (k.lanes as Rec[])[2].id = "draft"; // 列の id の重なり
    k.versionColumn = "rev";
    delete k.moveAction;
    const [p] = buildKanbanPlans(d);
    const errors = p.problems.filter((x) => x.severity === "error").map((x) => x.message);
    expect(errors).toEqual(expect.arrayContaining([
      expect.stringContaining("「Nope」"),
      expect.stringContaining("状態「Draft」が 2 つの列"),
      expect.stringContaining("列の id「draft」"),
      expect.stringContaining("版の列「rev」"),
      expect.stringContaining("処理フロー (processFlowId) が無く、moveAction もありません"),
    ]));
  });

  it("呼び先に、カンバンから渡せない必須の入力がある遷移は、動きから外して info (入力の画面から起こす遷移。error にしない。レビューの指摘 4)", () => {
    const d = design();
    const f = d.flows.find((x) => x.meta.id === "card-complete")!;
    (f.actions[0].inputs as Rec[]).push({ name: "reason", type: "string", required: true });
    const [p] = buildKanbanPlans(d);
    expect(p.moves.some((m) => m.to === "Done")).toBe(false);
    expect(p.problems.filter((x) => x.severity !== "info")).toEqual([]);
    expect(p.problems.find((x) => x.message.includes("必須の入力「reason」"))!.severity).toBe("info");
  });

  it("パスの :名前 が、渡す入力 (鍵・先の状態・版) に無ければ error (レビューの指摘 5)", () => {
    const d = design();
    const f = d.flows.find((x) => x.meta.id === "card-transition")!;
    (f.actions[0].httpRoute as Rec).path = "/api/boards/:boardId/cards/:id/transition";
    const [p] = buildKanbanPlans(d);
    const errors = p.problems.filter((x) => x.severity === "error").map((x) => x.message);
    expect(errors).toEqual([expect.stringContaining(":boardId")]); // 同じ口の誤りは 1 件にまとめる
    expect(p.moves.filter((m) => m.call?.processFlowId === "card-transition")).toEqual([]);
  });

  it("鍵の候補が入力に 2 つある (id と cardId) ときは、パスに出る名前を鍵の入力にする (再レビューの Nit 2)", () => {
    for (const required of [true, false]) {
      const d = design();
      const f = d.flows.find((x) => x.meta.id === "card-transition")!;
      (f.actions[0].httpRoute as Rec).path = "/api/cards/:cardId/transition";
      (f.actions[0].inputs as Rec[]).push({ name: "cardId", type: "number", required });
      const [p] = buildKanbanPlans(d);
      expect(p.problems.filter((x) => x.severity === "error")).toEqual([]);
      expect(p.problems.some((x) => x.message.includes("cardId"))).toBe(false);
      const call = p.moves.find((m) => m.from === "Draft" && m.to === "Ready")!.call!;
      expect(call.keyInput).toBe("cardId");
      expect(call.keyAliases).toEqual(["id"]); // id も必須の鍵の候補なので、同じ値を渡す
    }
  });

  it("同じ誤りは 1 件にまとめる (鍵の列が無いと、動きの数だけ並ばない。Nit 1)", () => {
    const d = design();
    delete kanban(d).keyColumn;
    const [p] = buildKanbanPlans(d);
    expect(p.problems.filter((x) => x.severity === "error")).toHaveLength(1);
    expect(p.problems.find((x) => x.severity === "error")!.message).toContain("keyColumn");
  });

  it("状態の無い列は error (Nit 2)", () => {
    const d = design();
    (kanban(d).lanes as Rec[])[2].states = [];
    const [p] = buildKanbanPlans(d);
    expect(p.problems.some((x) => x.severity === "error" && x.message.includes("列「対応中」に状態がありません"))).toBe(true);
  });

  it("同じ元から同じ列への 2 つ目の人の遷移は、使わないことを info で知らせる (Nit 3)", () => {
    const d = design();
    (kanban(d).lanes as Rec[])[0].states = ["Draft", "Withdrawn"];
    (machine(d).transitions as Rec[]).push({ from: "Stopped", to: "Withdrawn", trigger: "人が取り下げる", manual: true });
    const [p] = buildKanbanPlans(d);
    expect(p.moves.filter((m) => m.from === "Stopped" && m.lane === "draft").map((m) => m.to)).toEqual(["Draft"]);
    expect(p.problems.some((x) => x.severity === "info" && x.message.includes("Stopped → Withdrawn") && x.message.includes("Stopped → Draft"))).toBe(true);
  });

  it("先の状態を受ける入力が無く、UPDATE のリテラルが遷移の先と違えば error", () => {
    const d = design();
    const f = d.flows.find((x) => x.meta.id === "card-complete")!;
    (f.actions[0].steps as Rec[])[0].sql = "UPDATE card SET state = 'Ready' WHERE id = @inputs.cardId";
    const [p] = buildKanbanPlans(d);
    expect(p.problems.some((x) => x.severity === "error" && x.message.includes("'Ready'") && x.message.includes("Done"))).toBe(true);
  });

  it("manual の遷移が無ければ warning (引いて動かせない)", () => {
    const d = design();
    for (const t of machine(d).transitions as Rec[]) delete t.manual;
    const [p] = buildKanbanPlans(d);
    expect(p.moves).toEqual([]);
    expect(p.problems.some((x) => x.severity === "warning" && x.message.includes("manual"))).toBe(true);
  });

  it("groupBy の列が状態のカラムと違えば warning・状態遷移が無ければ error", () => {
    const d = design();
    view(d).groupBy = "title";
    let [p] = buildKanbanPlans(d);
    expect(p.problems.some((x) => x.severity === "warning" && x.message.includes("groupBy"))).toBe(true);
    kanban(d).stateMachine = "Nothing";
    [p] = buildKanbanPlans(d);
    expect(p.problems.some((x) => x.severity === "error" && x.message.includes("「Nothing」"))).toBe(true);
  });

  it("点検 (check_design) は、ビュー定義の節で problems を出し、設計書の要確認にも入る", () => {
    const d = design();
    delete kanban(d).moveAction;
    const issues = checkKanbans(d);
    expect(issues.some((i) => i.severity === "error" && i.section === "ビュー定義 board-kanban")).toBe(true);
    expect(buildDesignDocument(d).issues.some((i) => i.section === "ビュー定義 board-kanban")).toBe(true);
    // 見本そのままでは error / warning が無い (列に無い状態は info)
    expect(checkKanbans(design()).filter((i) => i.severity !== "info")).toEqual([]);
  });

  it("kanban の設定は kind = kanban のときだけ", () => {
    const d = design();
    view(d).kind = "list";
    expect(buildKanbanPlans(d)).toEqual([]);
    expect(checkKanbans(d).some((i) => i.severity === "warning" && (i.detail ?? i.message).includes("kind"))).toBe(true);
  });

  it("generateKanbanConfig は、部品 (kanban-model.ts) の KanbanConfig の形の TypeScript を書く", () => {
    const [p] = buildKanbanPlans(design());
    const ts = generateKanbanConfig(p);
    expect(ts).toContain("import type { KanbanConfig } from './kanban-model';");
    expect(ts).toContain("export const boardKanbanConfig: KanbanConfig = ");
    const json = JSON.parse(ts.slice(ts.indexOf("= ") + 2, ts.lastIndexOf(";")));
    expect(json.lanes[3]).toEqual({ id: "needsHuman", label: "人の手が要る", states: ["Waiting", "Stopped"] });
    expect(json.moves[0]).toEqual({ from: "Draft", to: "Ready", lane: "ready", call: { method: "POST", path: "/api/cards/:id/transition", keyInput: "id", toInput: "to", versionInput: "version" } });
    expect(json.stateLabels.Stopped).toBe("止まった");
  });

  // ─── #1684: カードのリンク・読むだけのカード・携帯の幅 ───
  const screenOf = (d: DesignDocInput): Rec => d.screens[0] as unknown as Rec;
  const errorsOf = (d: DesignDocInput): string[] => buildKanbanPlans(d)[0].problems.filter((x) => x.severity === "error").map((x) => x.message);

  it("cardLink: 画面の path と、引数 → 列の対応を材料に出す (見本は error 無し)", () => {
    const [p] = buildKanbanPlans(design());
    expect(p.cardLink).toEqual({ screenId: "card-detail", path: "/cards/:cardId", args: [{ name: "cardId", column: "id" }] });
    expect(p.problems.filter((x) => x.severity !== "info")).toEqual([]);
  });

  it("cardLink: params に無い :名前 は、同じ名前の列で埋める (暗に渡す)。params が無くてもよい", () => {
    const d = design();
    screenOf(d).path = "/cards/:id";
    delete (kanban(d).cardLink as Rec).params;
    const [p] = buildKanbanPlans(d);
    expect(p.cardLink).toEqual({ screenId: "card-detail", path: "/cards/:id", args: [{ name: "id", column: "id" }] });
    expect(p.problems.filter((x) => x.severity !== "info")).toEqual([]);
  });

  it("cardLink: Next.js の [id] / [[...tab]] の書き方は、:名前 / :名前? にそろえる。道に無い params は問い合わせ (info)", () => {
    const d = design();
    screenOf(d).path = "/cards/[cardId]/[[...tab]]";
    (kanban(d).cardLink as Rec).params = { cardId: "id", from: "title" };
    const [p] = buildKanbanPlans(d);
    expect(p.cardLink).toEqual({ screenId: "card-detail", path: "/cards/:cardId/:tab?", args: [{ name: "cardId", column: "id" }, { name: "from", column: "title" }] });
    expect(p.problems.filter((x) => x.severity === "error")).toEqual([]); // 省ける :tab? は、埋められなくても error にしない
    expect(p.problems.some((x) => x.severity === "info" && x.message.includes("「from」") && x.message.includes("問い合わせ"))).toBe(true);
  });

  it("cardLink の誤り: 画面が無い・path が無い・:名前 を埋められない・params の列が無い は error", () => {
    let d = design();
    (kanban(d).cardLink as Rec).screenId = "nothing";
    expect(errorsOf(d)).toEqual([expect.stringContaining("「nothing」")]);

    d = design();
    delete screenOf(d).path;
    expect(errorsOf(d)).toEqual([expect.stringContaining("path がありません")]);

    d = design();
    screenOf(d).path = "/boards/:boardId/cards/:cardId";
    expect(errorsOf(d)).toEqual([expect.stringContaining(":boardId")]);

    d = design();
    (kanban(d).cardLink as Rec).params = { cardId: "nope" };
    expect(errorsOf(d)).toEqual([expect.stringContaining("「nope」")]);
  });

  it("cardLink の誤りは check_design (checkKanbans) にも、ビュー定義の節で出る", () => {
    const d = design();
    (kanban(d).cardLink as Rec).screenId = "nothing";
    expect(checkKanbans(d).some((i) => i.severity === "error" && i.section === "ビュー定義 board-kanban" && i.message.includes("カードのリンク"))).toBe(true);
  });

  it("readOnlyWhen: 列と値を材料に出す。列が columns に無ければ error", () => {
    expect(buildKanbanPlans(design())[0].readOnlyWhen).toEqual({ column: "claimedBy" });
    const d = design();
    kanban(d).readOnlyWhen = { column: "state", values: ["Done", 1, true] };
    expect(buildKanbanPlans(d)[0].readOnlyWhen).toEqual({ column: "state", values: ["Done", 1, true] });
    kanban(d).readOnlyWhen = { column: "nope" };
    expect(errorsOf(d)).toEqual([expect.stringContaining("「nope」")]);
  });

  it("narrowLayout: 既定は stack。scroll を選べる", () => {
    const d = design();
    expect(buildKanbanPlans(d)[0].narrowLayout).toBe("stack");
    kanban(d).narrowLayout = "scroll";
    expect(buildKanbanPlans(d)[0].narrowLayout).toBe("scroll");
  });

  it("narrowLayout: tabs (携帯の幅で列の名前のタブを並べ、1 列ずつ切り替える。#1691) を選べ、設定に入る。知らない値は error", () => {
    const d = design();
    kanban(d).narrowLayout = "tabs";
    expect(buildKanbanPlans(d)[0].narrowLayout).toBe("tabs");
    expect(errorsOf(d)).toEqual([]);
    const ts = generateKanbanConfig(buildKanbanPlans(d)[0]);
    expect(JSON.parse(ts.slice(ts.indexOf("= ") + 2, ts.lastIndexOf(";"))).narrowLayout).toBe("tabs");
    kanban(d).narrowLayout = "grid";
    expect(errorsOf(d)).toEqual([expect.stringContaining("stack・scroll・tabs")]);
  });

  it("generateKanbanConfig: cardLink・readOnlyWhen・narrowLayout を設定に入れる。無ければ cardLink・readOnlyWhen は書かない", () => {
    const d = design();
    kanban(d).narrowLayout = "scroll";
    const parse = (ts: string) => JSON.parse(ts.slice(ts.indexOf("= ") + 2, ts.lastIndexOf(";")));
    const json = parse(generateKanbanConfig(buildKanbanPlans(d)[0]));
    expect(json.cardLink).toEqual({ screenId: "card-detail", path: "/cards/:cardId", args: [{ name: "cardId", column: "id" }] });
    expect(json.readOnlyWhen).toEqual({ column: "claimedBy" });
    expect(json.narrowLayout).toBe("scroll");
    delete kanban(d).cardLink;
    delete kanban(d).readOnlyWhen;
    delete kanban(d).narrowLayout;
    const bare = parse(generateKanbanConfig(buildKanbanPlans(d)[0]));
    expect("cardLink" in bare).toBe(false);
    expect("readOnlyWhen" in bare).toBe(false);
    expect(bare.narrowLayout).toBe("stack");
  });

  it("readOnlyWhen.values: 物など、文字・数・真偽でない値は「空です」と分けて error", () => {
    const d = design();
    kanban(d).readOnlyWhen = { column: "state", values: [{ a: 1 }] };
    expect(errorsOf(d)).toEqual([expect.stringContaining("文字・数・真偽でない値")]);
    kanban(d).readOnlyWhen = { column: "state", values: [] };
    expect(errorsOf(d)).toEqual([expect.stringContaining("空です")]);
  });

  it("warning: 読むだけの列が groupBy で values が無い (すべて読むだけになる) / カードのリンク先がガジェットの画面", () => {
    const warns = (d: DesignDocInput): string[] => buildKanbanPlans(d)[0].problems.filter((x) => x.severity === "warning").map((x) => x.message);
    let d = design();
    kanban(d).readOnlyWhen = { column: "state" };
    expect(warns(d)).toEqual([expect.stringContaining("すべてのカードが読むだけ")]);
    kanban(d).readOnlyWhen = { column: "state", values: ["Done"] };
    expect(warns(d)).toEqual([]);
    d = design();
    screenOf(d).purpose = "gadget";
    expect(warns(d)).toEqual([expect.stringContaining("ガジェット")]);
    expect(buildKanbanPlans(d)[0].cardLink).not.toBeNull(); // warning なので、リンクは作る
  });
});
