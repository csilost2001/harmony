/**
 * 一覧と画面のつながり (#1650): 絞り込みの入力・行の選択と行のリンク・リンクの引数・幅ごとの出し分け。
 * 題材は harbor の画面 (ログ・セッション・人の手が要るもの → ボード)。
 */
import { describe, expect, it } from "vitest";
import {
  buildScreenHref, checkIntegrity, paramsForNewTarget, requiredPathParams, screenPathParamSpecs, navValueRef, renameNavItemRefs, screenFilterProblems, screenLoadActions, screenNavProblems, screenPathParams,
  type DesignDocInput, type NavFlowLike, type NavScreenLike,
} from "./index.js";

const screens = [
  { id: "needs-human", name: "人の手が要るもの", path: "/" },
  { id: "board", name: "ボード", path: "/projects/[projectId]/board" },
  { id: "session-detail", name: "セッションの詳細", path: "/sessions/:id" },
  { id: "log", name: "ログ", path: "/log" },
];

const logFlow: NavFlowLike = {
  meta: { id: "log-get" },
  actions: [{ id: "act-001", trigger: "load", inputs: [{ name: "cardId" }, { name: "kind" }, { name: "since" }] }],
};

const logScreen = (): NavScreenLike => ({
  id: "log", path: "/log",
  items: [
    { id: "events", binding: { kind: "flowVariable", path: "events", processFlowId: "log-get" }, presentation: { kind: "list" } },
    { id: "cardId", direction: "in", binding: { kind: "queryParam", path: "cardId" } },
    { id: "kind", direction: "in", binding: { kind: "queryParam", path: "kind" } },
    { id: "since", direction: "in", binding: { kind: "queryParam", path: "since" } },
  ],
});

const codes = (ps: Array<{ code: string }>) => ps.map((p) => p.code);

describe("screenPathParams / buildScreenHref", () => {
  it(":名前 と [名前] の両方を読む", () => {
    expect(screenPathParams("/projects/[projectId]/cards/:cardId")).toEqual(["projectId", "cardId"]);
    expect(screenPathParams("/docs/[...slug]")).toEqual(["slug"]);
    expect(screenPathParams(undefined)).toEqual([]);
  });
  it("道に値を入れ、道に無い名前は問い合わせにする (null は付けない)", () => {
    expect(buildScreenHref("/projects/[projectId]/board", { projectId: 3, cardId: "a b", none: null })).toBe("/projects/3/board?cardId=a%20b");
    expect(buildScreenHref("/sessions/:id", { id: "x/y" })).toBe("/sessions/x%2Fy");
  });
  it("省ける引数 (:名前? と [[...名前]]) を見分ける", () => {
    expect(screenPathParamSpecs("/post/edit/:postId?")).toEqual([{ name: "postId", optional: true }]);
    expect(screenPathParamSpecs("/docs/[[...slug]]")).toEqual([{ name: "slug", optional: true }]);
    expect(requiredPathParams("/projects/[projectId]/post/:postId?")).toEqual(["projectId"]);
  });
  it("省ける引数: 値があれば埋め、無ければ / ごと消す", () => {
    expect(buildScreenHref("/post/edit/:postId?", { postId: 5, q: "x" })).toBe("/post/edit/5?q=x");
    expect(buildScreenHref("/post/edit/:postId?", {})).toBe("/post/edit");
    expect(buildScreenHref("/docs/[[...slug]]", {})).toBe("/docs");
    expect(buildScreenHref("/:id?", {})).toBe("/");
  });
  it("行き先を替えたら、前の行き先の道の引数を落とし、問い合わせは残す。行き先を外したら全部消す", () => {
    expect(paramsForNewTarget({ id: "@row.id", tab: "open" }, "/sessions/:id", "/log", true)).toEqual({ tab: "open" });
    expect(paramsForNewTarget({ id: "@row.id" }, "/sessions/:id", "/cards/:id", true)).toEqual({ id: "@row.id" });
    expect(paramsForNewTarget({ id: "1" }, "/sessions/:id", "/log", true)).toBeUndefined();
    expect(paramsForNewTarget({ tab: "open" }, "/log", undefined, false)).toBeUndefined();
  });
  it("[...名前] に配列を渡すと道の区切りにする。ほかの道の引数に配列は渡せない。問い合わせの配列は名前を繰り返す", () => {
    expect(buildScreenHref("/docs/[...slug]", { slug: ["a b", "c"] })).toBe("/docs/a%20b/c");
    expect(buildScreenHref("/docs/[[...slug]]", { slug: [] })).toBe("/docs");
    expect(() => buildScreenHref("/sessions/:id", { id: [1, 2] })).toThrow(/配列は渡せません/);
    expect(buildScreenHref("/log", { tag: ["a", "b"] })).toBe("/log?tag=a&tag=b");
  });
  it("物 (オブジェクト) は道の引数にも問い合わせにも渡せない (§6.3 と同じ。黙って JSON を埋めない)", () => {
    expect(() => buildScreenHref("/sessions/:id", { id: { a: 1 } })).toThrow(/渡せません/);
    expect(() => buildScreenHref("/log", { f: { a: 1 } })).toThrow(/渡せません/);
  });
  it("値の読み方", () => {
    expect(navValueRef("@row.id")).toEqual({ kind: "row", name: "id" });
    expect(navValueRef("@route.projectId")).toEqual({ kind: "route", name: "projectId" });
    expect(navValueRef("1")).toEqual({ kind: "const", name: "1" });
    expect(navValueRef("@inputs.x").kind).toBe("unknown");
  });
});

describe("一覧の絞り込みの入力 (queryParam → 読むアクションの入力)", () => {
  it("読むアクションは trigger=load", () => {
    expect(screenLoadActions(logScreen(), [logFlow]).map((l) => l.action.id)).toEqual(["act-001"]);
  });
  it("load のアクションが無い処理フロー (送信の結果を出す項目など) は数えない", () => {
    const submit: NavFlowLike = { meta: { id: "log-get" }, actions: [{ id: "act-001", trigger: "submit", inputs: [{ name: "body", required: true }] }] };
    expect(screenLoadActions(logScreen(), [submit])).toEqual([]);
    expect(screenFilterProblems(logScreen(), [submit])).toEqual([]);
  });
  it("入力の名前がそろえば 0 件", () => {
    expect(screenFilterProblems(logScreen(), [logFlow])).toEqual([]);
  });
  it("受け取る入力が無い絞り込み・渡せない必須の入力を知らせる", () => {
    const s = logScreen();
    (s.items as unknown as Array<{ binding: { path?: string } }>)[1].binding.path = "card";
    const f: NavFlowLike = { ...logFlow, actions: [{ ...logFlow.actions![0], inputs: [...logFlow.actions![0].inputs!, { name: "projectId", required: true }] }] };
    const ps = screenFilterProblems(s, [f]);
    expect(codes(ps).sort()).toEqual(["filter-unknown-input", "load-input-missing"]);
    expect(ps.find((p) => p.code === "load-input-missing")?.message).toContain("projectId");
  });
  it("既定値のある必須の入力・セッションに結んだ画面項目は、渡せないと言わない", () => {
    const s = logScreen();
    s.items = [...s.items!, { id: "userId", binding: { kind: "session", path: "user.id" } }];
    const f: NavFlowLike = { ...logFlow, actions: [{ ...logFlow.actions![0], inputs: [...logFlow.actions![0].inputs!, { name: "userId", required: true }, { name: "limit", required: true, defaultValue: 200 }] }] };
    expect(screenFilterProblems(s, [f])).toEqual([]);
  });
  it("processFlowId を省いた結びつきは、処理フローの meta.screenId で自分の画面のものに解く", () => {
    const s = logScreen();
    s.items = s.items!.map((i) => i.binding?.kind === "flowVariable" ? { ...i, binding: { kind: "flowVariable", path: "rows" } } : i);
    const own: NavFlowLike = { ...logFlow, meta: { ...logFlow.meta, screenId: "log" } };
    const other: NavFlowLike = { ...logFlow, meta: { id: "other", screenId: "else" } };
    expect(screenLoadActions(s, [own, other]).map((l) => l.flow.meta.id)).toEqual([logFlow.meta.id]);
    expect(screenLoadActions(s, [other])).toEqual([]);
  });
  it("読むアクションを呼ぶイベントの argumentMapping のキーも、渡せると数える", () => {
    const s = logScreen();
    const f: NavFlowLike = { ...logFlow, actions: [{ ...logFlow.actions![0], inputs: [...logFlow.actions![0].inputs!, { name: "yearMonth", required: true }] }] };
    expect(codes(screenFilterProblems(s, [f]))).toEqual(["load-input-missing"]);
    s.items = [...s.items!, { id: "month", events: [{ handlerFlowId: f.meta.id, handlerActionId: f.actions![0].id, argumentMapping: { yearMonth: "@self.value" } }] }];
    expect(screenFilterProblems(s, [f])).toEqual([]);
    // 別のアクションを呼ぶイベントは数えない
    s.items = [...s.items!.slice(0, -1), { id: "month", events: [{ handlerFlowId: f.meta.id, handlerActionId: "act-save", argumentMapping: { yearMonth: "@self.value" } }] }];
    expect(codes(screenFilterProblems(s, [f]))).toEqual(["load-input-missing"]);
  });
  it("経路に結んだ画面項目 (routeParam) の ID も、読むアクションの入力に渡せる", () => {
    const s = logScreen();
    s.items = [...s.items!, { id: "projectId", binding: { kind: "routeParam", path: "pid" } }];
    const f: NavFlowLike = { ...logFlow, actions: [{ ...logFlow.actions![0], inputs: [...logFlow.actions![0].inputs!, { name: "projectId", required: true }] }] };
    expect(screenFilterProblems(s, [f])).toEqual([]);
  });
});

describe("リンクの引数 (props.params)", () => {
  const needsHuman = (params?: Record<string, string>): NavScreenLike => ({
    id: "needs-human", path: "/", items: [{ id: "cards" }],
    layout: { nodes: [{ id: "toBoard", type: "link", props: { label: "ボード", screenRef: "board", ...(params ? { params } : {}) } }] },
  });
  it("行き先の必須の引数を、元の画面が持たないと警告する (harbor の仮の 1)", () => {
    const ps = screenNavProblems(needsHuman(), screens);
    expect(codes(ps)).toEqual(["link-param-missing"]);
    expect(ps[0].nodeId).toBe("toBoard");
    expect(ps[0].message).toContain("projectId");
  });
  it("引数に書けば通る。元の画面の経路に同じ名前があっても通る", () => {
    expect(screenNavProblems(needsHuman({ projectId: "@item.cards.0.projectId" }), screens)).toEqual([]);
    const s = needsHuman();
    s.path = "/projects/:projectId/inbox";
    expect(screenNavProblems(s, screens)).toEqual([]);
  });
  it("省ける引数は渡さなくてよい (新規作成のリンク)", () => {
    const s: NavScreenLike = { id: "post-list", path: "/posts", layout: { nodes: [{ id: "toNew", type: "link", props: { screenRef: "post-edit" } }] } };
    expect(screenNavProblems(s, [...screens, { id: "post-edit", path: "/post/edit/:postId?" }])).toEqual([]);
  });
  it("この画面の経路の省ける引数は、行き先の省けない引数に暗に渡せない", () => {
    const s: NavScreenLike = { id: "x", path: "/x/:id?", layout: { nodes: [{ id: "l", type: "link", props: { screenRef: "session-detail" } }] } };
    expect(codes(screenNavProblems(s, screens))).toEqual(["link-param-missing"]);
  });
  it("値の誤り: 経路に無い @route・無い画面項目・部品での @row・@inputs (画面では @route)", () => {
    const ps = screenNavProblems(needsHuman({ projectId: "@route.projectId", a: "@item.nope", b: "@row.id", c: "@inputs.projectId" }), screens);
    const text = ps.map((p) => p.message).join("\n");
    expect(codes(ps).filter((c) => c === "nav-bad-value")).toHaveLength(4);
    expect(text).toContain("@route.projectId と書きます");
  });
  it("行き先の無い引数", () => {
    const s: NavScreenLike = { id: "x", path: "/x", layout: { nodes: [{ id: "l", type: "link", props: { params: { a: "1" } } }] } };
    expect(codes(screenNavProblems(s, screens))).toEqual(["params-without-screen"]);
  });
});

describe("行の選択・行のリンク", () => {
  const sessions = (): NavScreenLike => ({
    id: "sessions", path: "/sessions",
    items: [
      { id: "sessions", presentation: { kind: "list", columns: [{ id: "id" }, { id: "title" }], selection: "single", rowLink: { screenRef: "session-detail", params: { id: "@row.id" }, column: "title" } } },
      { id: "takeover", events: [{ argumentMapping: { id: "@screen.sessions.item.sessions.selectedRow.id", version: "@this.item.sessions.selectedRow.version" } }] },
    ],
  });
  it("整っていれば 0 件", () => { expect(screenNavProblems(sessions(), screens)).toEqual([]); });
  it("行のリンクの引数の不足・無い列", () => {
    const s = sessions();
    (s.items![0].presentation as { rowLink: { params?: unknown; column?: string } }).rowLink = { screenRef: "session-detail", column: "nope" } as never;
    expect(codes(screenNavProblems(s, screens)).sort()).toEqual(["link-param-missing", "row-link-bad-column"]);
  });
  it("選んだ行は一覧を名指す (selectedRow)。行を選べない一覧・無い項目・ほかの画面の一覧を指すと警告", () => {
    const s = sessions();
    delete (s.items![0].presentation as { selection?: string }).selection;
    const ps = screenNavProblems(s, screens);
    expect(codes(ps)).toEqual(["selected-row-not-selectable", "selected-row-not-selectable"]);
    expect(ps[0].itemId).toBe("takeover");
    const t = sessions();
    t.items = [t.items![0], { id: "go", events: [{ argumentMapping: { a: "@this.item.nope.selectedRow.id", b: "@screen.other.item.sessions.selectedRow.id" } }] }];
    expect(screenNavProblems(t, screens).map((p) => p.message).join("\n")).toMatch(/「nope」[\s\S]*ほかの画面/);
  });
  it("@self.row は使えない (@self はその項目自身)。selectedRow の書き方を示す。@self.rowCount などは対象外", () => {
    const s = sessions();
    s.items = [s.items![0], { id: "takeover", events: [{ argumentMapping: { id: "@self.row.id", n: "@self.rowCount" } }] }];
    const ps = screenNavProblems(s, screens);
    expect(codes(ps)).toEqual(["self-row"]);
    expect(ps[0].message).toContain("@this.item.<一覧>.selectedRow.id");
  });
  it("自分の画面を uuid で書いた selectedRow も、この画面の一覧として読む", () => {
    const s = { ...sessions(), uuid: "11111111-1111-4111-8111-111111111111" };
    s.items = [s.items![0], { id: "go", events: [{ argumentMapping: { id: "@screen.11111111-1111-4111-8111-111111111111.item.sessions.selectedRow.id" } }] }];
    expect(screenNavProblems(s, screens)).toEqual([]);
  });
  it("リンクの引数の @item.<一覧>.selectedRow も、行を選べる一覧か点検する", () => {
    const s = sessions();
    s.layout = { nodes: [{ id: "toLog", type: "link", props: { screenRef: "log", params: { sid: "@item.sessions.selectedRow.id" } } }] };
    expect(screenNavProblems(s, screens)).toEqual([]);
    delete (s.items![0].presentation as { selection?: string }).selection;
    s.items = [s.items![0]];
    const ps = screenNavProblems(s, screens);
    expect(codes(ps)).toEqual(["selected-row-not-selectable"]);
    expect(ps[0].nodeId).toBe("toLog");
  });
  it("一覧でない項目の選択・行のリンク", () => {
    const s: NavScreenLike = { id: "x", path: "/x", items: [{ id: "a", presentation: { kind: "field", selection: "single", rowLink: { screenRef: "log" } } }] };
    expect(codes(screenNavProblems(s, screens))).toEqual(["row-not-list", "row-not-list"]);
  });
});

describe("幅ごとの出し分け (props.hideOn)", () => {
  it("親子の hideOn を合わせてどの幅でも隠れる部品を知らせる (親で知らせたら子では重ねない)", () => {
    const s: NavScreenLike = { id: "x", path: "/x", layout: { nodes: [
      { id: "p", type: "section", props: { title: "t", hideOn: ["narrow"] }, children: [
        { id: "c", type: "section", props: { title: "t", hideOn: ["medium", "wide"] }, children: [{ id: "g", type: "text", props: { text: "t" } }] },
      ] },
      { id: "q", type: "section", props: { title: "t", hideOn: ["narrow", "medium", "wide"] }, children: [{ id: "h", type: "text", props: { text: "t", hideOn: ["wide"] } }] },
    ] } };
    const ps = screenNavProblems(s, screens);
    expect(ps.map((p) => `${p.code}:${p.nodeId}`)).toEqual(["hidden-everywhere:c", "hidden-everywhere:q"]);
    expect(ps[0].message).toContain("親の部品「p」");
  });
  it("必須の入力を隠す指摘は、祖先が同じ幅で隠しているときは子で重ねない (新しく隠す幅があれば知らせる)", () => {
    const s: NavScreenLike = { id: "x", path: "/x", items: [{ id: "name", required: true }], layout: { nodes: [
      { id: "outer", type: "section", props: { hideOn: ["narrow"] }, children: [
        { id: "inner", type: "form", props: { hideOn: ["narrow"] }, children: [{ id: "f1", type: "field", itemRef: "name" }] },
        { id: "inner2", type: "form", props: { hideOn: ["medium"] }, children: [{ id: "f2", type: "field", itemRef: "name" }] },
      ] },
    ] } };
    const ps = screenNavProblems(s, screens);
    expect(ps.map((p) => `${p.code}:${p.nodeId}`)).toEqual(["hidden-required-input:outer", "hidden-required-input:inner2"]);
    expect(ps[1].message).toContain("中");
    expect(ps[1].message).not.toContain("狭い");
  });
  it("必須の入力を含む部品を、ある幅で隠すと知らせる", () => {
    const s: NavScreenLike = { id: "x", path: "/x", items: [{ id: "name", required: true }, { id: "memo" }], layout: { nodes: [
      { id: "form", type: "form", props: { hideOn: ["narrow"] }, children: [{ id: "f1", type: "field", itemRef: "name" }, { id: "f2", type: "field", itemRef: "memo" }] },
      { id: "side", type: "section", props: { hideOn: ["narrow"] }, children: [{ id: "f3", type: "field", itemRef: "memo" }] },
    ] } };
    const ps = screenNavProblems(s, screens);
    expect(ps.map((p) => `${p.code}:${p.nodeId}`)).toEqual(["hidden-required-input:form"]);
    expect(ps[0].message).toContain("name");
  });
  it("すべての幅で隠すと警告", () => {
    const s: NavScreenLike = { id: "x", path: "/x", layout: { nodes: [
      { id: "a", type: "text", props: { text: "t", hideOn: ["narrow"] } },
      { id: "b", type: "text", props: { text: "t", hideOn: ["narrow", "medium", "wide"] } },
    ] } };
    const ps = screenNavProblems(s, screens);
    expect(codes(ps)).toEqual(["hidden-everywhere"]);
    expect(ps[0].nodeId).toBe("b");
  });
});

describe("画面項目の改名に追従", () => {
  it("リンクの引数と行のリンクの @item.<旧>", () => {
    const s = {
      items: [{ id: "list", presentation: { kind: "table", rowLink: { screenRef: "board", params: { projectId: "@item.pid", x: "@item.pidx" } } } }],
      layout: { version: 1, nodes: [{ id: "sec", type: "section", children: [{ id: "l", type: "link", props: { screenRef: "board", params: { projectId: "@item.pid.value" } } }] }] },
    };
    const r = renameNavItemRefs(s, "pid", "projectNo");
    expect(r.count).toBe(2);
    expect(JSON.stringify(r.screen)).toContain("@item.projectNo.value");
    expect(JSON.stringify(r.screen)).toContain('"x":"@item.pidx"');
    expect(r.screen.items[0].presentation.rowLink.params.projectId).toBe("@item.projectNo");
  });
});

describe("checkIntegrity に出る", () => {
  it("リンクの引数の不足と、絞り込みの入力の食い違い", () => {
    const input = {
      project: { name: "t" },
      screens: [
        { id: "needs-human", name: "人の手が要るもの", path: "/", layout: { version: 1, nodes: [{ id: "toBoard", type: "link", props: { screenRef: "board" } }] } },
        { id: "board", name: "ボード", path: "/projects/[projectId]/board" },
        { id: "log", name: "ログ", path: "/log", items: [
          { id: "events", binding: { kind: "flowVariable", path: "events", processFlowId: "log-get" }, presentation: { kind: "list" } },
          { id: "cardNo", direction: "in", binding: { kind: "queryParam", path: "cardNo" } },
        ] },
      ],
      flows: [{ meta: { id: "log-get" }, actions: [{ id: "act-001", trigger: "load", inputs: [{ name: "cardId" }], steps: [] }] }],
      tables: [],
    } as unknown as DesignDocInput;
    const text = checkIntegrity(input).map((x) => x.detail ?? x.message).join("\n");
    expect(text).toContain("「projectId」に渡す値がありません");
    expect(text).toContain("絞り込みの入力「cardNo」");
  });
});
