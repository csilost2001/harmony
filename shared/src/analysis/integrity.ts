/**
 * 設計どうしの参照の整合 (要確認): 設計が、実在しないものを指していないか。
 *
 * - 処理フローの DB アクセスのテーブル・画面・画面遷移の行き先・画面項目から呼ぶ処理フロー / アクション
 * - 画面項目のテーブルの列への結びつき、テーブルの外部キーの参照先
 * - 工程の id の重複、レスポンス返却の `responseId`、分岐の道の条件が空
 * - 共通処理の呼び出し (`commonProcess`) の引数と、呼び先の入力の食い違い (余分な引数・必須の入力に渡していない)
 * - 結果の形の宣言 (`outputBinding.shape`) と、あとの工程での読み方の食い違い (一覧を項目名で読む・1 件を添字で読む)
 * - 上のほか、スキーマの `x-ref-kind` (schemas/v3 の参照の宣言) がついた項目が指す、テーブル・画面・処理フローの有無 (どこに書かれていても)
 * - 外部システムの工程の応答の伏せ字 (`responseRedaction`) の型が読めるか・応答を待たない工程に書いていないか (#1653)
 * - 規約の参照 (`@conv.limit.*` `@conv.regex.*` `@conv.msg.*` `@conv.role.*` `@conv.permission.*`) が、規約に定義されているか
 *
 * 画面側の検査 (frontend/src/schemas の各 Validator と `validate:samples`) は、式の中の変数・SQL の列・画面項目の型など、より細かい契約を見る。
 * ここは、AI が `designer__check_design` で最後に確かめるときに、参照の切れた設計を見逃さないための、設計の外へ向かう参照の検査。
 * 純粋関数で、書き込まない。仕様: docs/spec/design-check.md
 */
import type { DesignDocInput, DocIssue } from "../designDocument.js";
import type { FlowStep } from "../flowStructure.js";
import { stepChildLists } from "../flowWords.js";
import { jsonText } from "./common.js";
import { MULTILINE_TEXT_KEYS, textOf } from "../multilineText.js";
import { checkTransactionRules } from "./transactionChecks.js";
import { REF_KINDS_BY_PROPERTY } from "./refKinds.generated.js";
import { responseStreamProblems, screenStreamProblems } from "../screenStream.js";
import { isFatalRedactionProblem, responseRedactionProblems } from "../responseRedaction.js";
import { walkLayout } from "../screenLayout.js";
import { screenFilterProblems, screenNavProblems } from "../screenNav.js";

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** 工程を入れ子ごと、(アクションの id・工程) で歩く */
function* stepsOf(steps: readonly FlowStep[] | undefined): Generator<FlowStep> {
  for (const s of steps ?? []) {
    if (!isRecord(s)) continue;
    yield s as FlowStep;
    for (const g of stepChildLists(s)) yield* stepsOf(g.steps);
  }
}

/** 工程自身の文字 (入れ子の工程・結果の束縛・id を除く)。変数の読み方を調べる */
// (説明文・見出しは式ではない。検証の ok / ng・失敗時の副作用は、入れ子の工程として別に見る)
const OWN_SKIP = new Set(["subSteps", "steps", "onCommit", "onRollback", "onApproved", "onRejected", "onTimeout", "outputBinding", "id", "inlineBranch", "sideEffects", "description", "notes", "heading"]);
// 行の配列で書かれた式・SQL (#1686) は、つないだ 1 つの文字列として見る
const ownText = (s: unknown): string => JSON.stringify(s, (k, v) => (OWN_SKIP.has(k) ? undefined : MULTILINE_TEXT_KEYS.has(k) && Array.isArray(v) && textOf(v) !== undefined ? textOf(v) : v)) ?? "";
const ARRAY_MEMBERS = "length|map|filter|find|findIndex|some|every|reduce|forEach|includes|slice|join|concat|indexOf|sort|flatMap|at|push";
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function checkIntegrity(input: DesignDocInput): DocIssue[] {
  const out: DocIssue[] = [];
  const screenIds = new Set(input.screens.map((s) => s.id));
  const flowIds = new Map(input.flows.map((f) => [f.meta.id, f] as const));
  const tableById = new Map(input.tables.map((t) => [t.id, t] as const));
  const warn = (section: string, message: string, ref?: DocIssue["ref"]): void => { out.push({ severity: "warning", section, message, ...(ref ? { ref } : {}) }); };
  // 伏せ字の指摘のうち、道の形でない見る欄は error (何も伏せずに秘密が流れるため。PR #1676 の再レビューの細かい 1・harbor の決め)
  const redactionIssue = (section: string, message: string, ref?: DocIssue["ref"]): void => { out.push({ severity: isFatalRedactionProblem(message) ? "error" : "warning", section, message, ...(ref ? { ref } : {}) }); };
  // 個別の検査 (上の文言つき) で見た参照。x-ref-kind の一般の検査は、同じ参照を二度指摘しない
  const handled = new WeakMap<object, Set<string>>();
  const seen = (o: unknown, prop: string): void => { if (isRecord(o)) { const s = handled.get(o) ?? new Set<string>(); s.add(prop); handled.set(o, s); } };

  // ── 処理フロー ──
  for (const f of input.flows) {
    const sec = `処理フロー ${f.meta.name ?? f.meta.id}`;
    const ref = { kind: "processFlow" as const, id: f.meta.id };
    seen(f.meta, "screenId");
    if (f.meta.screenId && !screenIds.has(f.meta.screenId)) warn(sec, `呼び出す画面「${f.meta.screenId}」がありません (meta.screenId)`, ref);
    // 試験シナリオの期待する行 (dbRow): match のキーは、tableId の表の列 (id か物理名) でなければならない。
    // 表が無いときは、参照の一般の検査 (x-ref-kind) が指摘するので、ここでは見ない (二重にしない)
    const authoring = (f as unknown as Record<string, unknown>).authoring;
    const scenarios = isRecord(authoring) && Array.isArray(authoring.testScenarios) ? authoring.testScenarios.filter(isRecord) : [];
    for (const sc of scenarios) {
      const scName = typeof sc.name === "string" && sc.name ? `「${sc.name}」` : "";
      const scId = typeof sc.id === "string" ? sc.id : "?";
      for (const group of ["then", "given"]) {
        const items = Array.isArray(sc[group]) ? (sc[group] as unknown[]) : [];
        items.forEach((it, i) => {
          // errorMessage の msgKey は、規約のメッセージ (messages) のキーだけを書く。規約が 1 つも無いワークスペースでは見ない
          if (isRecord(it) && it.kind === "errorMessage" && typeof it.msgKey === "string" && Object.keys(input.messages ?? {}).length > 0 && !Object.hasOwn(input.messages ?? {}, it.msgKey)) {
            const prefixed = it.msgKey.startsWith("@conv.msg.") ? " (キーだけを書きます。「@conv.msg.」は付けません)" : "";
            warn(sec, `試験シナリオ ${scId}${scName} の ${group}[${i}] (errorMessage): msgKey「${it.msgKey}」が、規約のメッセージにありません${prefixed}`, ref);
            return;
          }
          if (!isRecord(it) || it.kind !== "dbRow" || !isRecord(it.match) || typeof it.tableId !== "string") return;
          const t = tableById.get(it.tableId);
          if (!t) return;
          const has = (c: string) => (t.columns ?? []).some((col) => col.id === c || col.physicalName === c);
          for (const k of Object.keys(it.match)) if (!has(k)) warn(sec, `試験シナリオ ${scId}${scName} の ${group}[${i}] (dbRow): match のキー「${k}」が、表「${t.name ?? t.id}」(tableId: ${it.tableId}) の列にありません`, ref);
        });
      }
    }
    const across = new Map<string, number>(); // 工程 id → それを持つアクションの数
    for (const a of f.actions ?? []) {
      // 流しの応答 (#1635 の 2 段目)
      for (const r of a.responses ?? []) {
        if (r.stream === undefined) continue;
        for (const m of responseStreamProblems(r.stream, r.contentType, a.httpRoute?.path)) redactionIssue(sec, `アクション ${a.id ?? "?"} の応答 ${r.id}: ${m}`, ref);
        // 流す出来事の中身の型は、出来事のカタログに書く
        const catalog = f.context?.catalogs?.events ?? {};
        const evs = isRecord(r.stream) && Array.isArray(r.stream.events) ? r.stream.events.filter((e): e is string => typeof e === "string") : [];
        for (const e of evs) if (!(e in catalog)) out.push({ severity: "info", section: sec, message: `アクション ${a.id ?? "?"} の応答 ${r.id}: 流す出来事「${e}」の中身の型が、出来事のカタログ (context.catalogs.events) にありません`, ref });
        // 定期的に読む源 (#1673): 読む表と列があるか
        const sources = isRecord(r.stream) && Array.isArray(r.stream.sources) ? r.stream.sources.filter(isRecord) : [];
        for (const src of sources) {
          const e = typeof src.event === "string" ? src.event : "";
          if (e && !evs.includes(e) && !(e in catalog)) out.push({ severity: "info", section: sec, message: `アクション ${a.id ?? "?"} の応答 ${r.id}: 定期的に読む源の出来事「${e}」の中身の型が、出来事のカタログ (context.catalogs.events) にありません`, ref });
        }
        sources.forEach((src, i) => {
          seen(src, "tableId");
          const tid = typeof src.tableId === "string" ? src.tableId : "";
          if (!tid) return;
          const t = tableById.get(tid);
          const at = `アクション ${a.id ?? "?"} の応答 ${r.id} の定期的に読む源 ${i + 1}`;
          if (!t) { warn(sec, `${at}: 表「${tid}」がありません (tableId)`, ref); return; }
          const has = (c: unknown) => typeof c === "string" && (t.columns ?? []).some((col) => col.id === c || col.physicalName === c);
          const cols = [...(Array.isArray(src.watchColumns) ? src.watchColumns : []), ...(isRecord(src.payload) ? Object.values(src.payload) : []), ...(isRecord(src.closeOnChange) ? [src.closeOnChange.column] : [])];
          for (const c of new Set(cols)) if (typeof c === "string" && !has(c)) warn(sec, `${at}: 列「${c}」が、表「${t.name ?? t.id}」にありません`, ref);
        });
      }
      const ids = new Map<string, number>();
      const responseIds = new Set((a.responses ?? []).map((r) => r.id));
      for (const s of stepsOf(a.steps as FlowStep[] | undefined)) {
        const x = s as Record<string, unknown>;
        const at = `アクション ${a.id ?? "?"} の工程 ${String(x.id ?? "?")}`;
        if (typeof x.id === "string") ids.set(x.id, (ids.get(x.id) ?? 0) + 1);
        if (x.kind === "dbAccess") seen(x, "tableId");
        if (x.kind === "screenTransition") seen(x, "targetScreenId");
        if (x.kind === "dbAccess" && typeof x.tableId === "string" && x.tableId && !tableById.has(x.tableId)) warn(sec, `${at}: テーブル「${x.tableId}」がありません (tableId)`, ref);
        if (x.kind === "screenTransition" && typeof x.targetScreenId === "string" && x.targetScreenId && !screenIds.has(x.targetScreenId)) warn(sec, `${at}: 遷移先の画面「${x.targetScreenId}」がありません (targetScreenId)`, ref);
        if (x.kind === "commonProcess" && typeof x.refId === "string") {
          // 共通処理の呼び出しの契約: 渡す引数 (argumentMapping) と、呼び先の入力 (actions[].inputs) の突き合わせ。呼び先がなければ、参照の検査 (refId) が指摘する
          const callee = flowIds.get(x.refId);
          if (callee) {
            const acts = ((callee.actions ?? []) as unknown[]).filter(isRecord);
            const inputsOf = (act: Record<string, unknown>): Array<Record<string, unknown>> => (Array.isArray(act.inputs) ? act.inputs.filter(isRecord) : []);
            const known = new Set(acts.flatMap(inputsOf).map((i) => String(i.name ?? "")));
            const args = isRecord(x.argumentMapping) ? Object.keys(x.argumentMapping) : [];
            const calleeName = callee.meta.name ?? callee.meta.id;
            for (const k of args) if (!known.has(k)) warn(sec, `${at}: 呼び先の処理フロー「${calleeName}」の入力に、引数「${k}」がありません (argumentMapping)`, ref);
            // アクションが 1 つなら、必須の入力 (既定値がないもの) に引数が渡されているか。複数なら、どのアクションを呼ぶか決められないので見ない
            if (acts.length === 1) {
              for (const inp of inputsOf(acts[0])) if (inp.required === true && inp.defaultValue === undefined && typeof inp.name === "string" && !args.includes(inp.name)) warn(sec, `${at}: 呼び先の処理フロー「${calleeName}」の必須の入力「${inp.name}」に、引数が渡されていません (argumentMapping)`, ref);
            }
          }
        }
        // 外部システムの応答の伏せ字 (#1653)
        if (x.kind === "externalSystem" && x.responseRedaction !== undefined) {
          for (const m of responseRedactionProblems(x.responseRedaction)) redactionIssue(sec, `${at}: ${m}`, ref);
          if (x.fireAndForget === true) warn(sec, `${at}: 応答を待たない (fireAndForget) ので、応答の伏せ字 (responseRedaction) は当たりません`, ref);
        }
        if (x.kind === "return" && typeof x.responseId === "string" && x.responseId && !responseIds.has(x.responseId)) warn(sec, `${at}: レスポンス「${x.responseId}」が、このアクションの responses にありません (responseId)`, ref);
        const ng = isRecord(x.inlineBranch) ? x.inlineBranch.ngResponseId : undefined;
        if (typeof ng === "string" && ng && !responseIds.has(ng)) warn(sec, `${at}: NG のときのレスポンス「${ng}」が、このアクションの responses にありません (inlineBranch.ngResponseId)`, ref);
        if (x.kind === "branch" && Array.isArray(x.branches)) {
          for (const b of x.branches as Array<Record<string, unknown>>) {
            const c = b?.condition;
            if (isRecord(c) && (c.kind === undefined || c.kind === "expression") && typeof c.expression === "string" && !c.expression.trim()) warn(sec, `${at}: 道「${String(b.code ?? b.id ?? "?")}」の条件が空です (常に成り立たない扱いになります)`, ref);
          }
        }
      }
      // 結果の形 (outputBinding.shape) の宣言と、あとの工程での読み方
      // 同じ名前を、別の工程が別の形で宣言しているとき (分岐ごとに同名の変数を作る設計) は、どちらか決められないので見ない
      const shapes = new Map<string, "one" | "list" | null>();
      const allSteps = [...stepsOf(a.steps as FlowStep[] | undefined)];
      for (const s of allSteps) {
        const ob = (s as Record<string, unknown>).outputBinding;
        if (isRecord(ob) && typeof ob.name === "string" && (ob.shape === "one" || ob.shape === "list")) shapes.set(ob.name, shapes.has(ob.name) && shapes.get(ob.name) !== ob.shape ? null : ob.shape);
      }
      const checks = [...shapes].filter((e): e is [string, "one" | "list"] => e[1] !== null).map(([name, shape]) => ({
        name, shape,
        re: shape === "list" ? new RegExp(`@${escapeRe(name)}\\.(?!(?:${ARRAY_MEMBERS})\\b)(\\w+)`) : new RegExp(`@${escapeRe(name)}(?:\\[\\d+\\]|\\.(?:map|filter|forEach|reduce|some|every)\\b)`),
      }));
      if (checks.length) {
        for (const s of allSteps) {
          const text = ownText(s);
          const at = `アクション ${a.id ?? "?"} の工程 ${String((s as Record<string, unknown>).id ?? "?")}`;
          for (const { name, shape, re } of checks) {
            if (shape === "list") {
              const m = re.exec(text);
              if (m) warn(sec, `${at}: 変数「${name}」は一覧 (shape: list) と宣言されていますが、項目名で読んでいます (@${name}.${m[1]})。1 件なら shape を one に、一覧なら添字か繰り返しで読んでください`, ref);
            } else {
              const m = re.exec(text);
              if (m) warn(sec, `${at}: 変数「${name}」は 1 件 (shape: one) と宣言されていますが、一覧として読んでいます (${m[0]})。一覧なら shape を list に、1 件なら添字・一覧の関数なしで読んでください`, ref);
            }
          }
        }
      }
      for (const [id, n] of ids) {
        if (n > 1) warn(sec, `アクション ${a.id ?? "?"} で、工程の id「${id}」が ${n} 回使われています (id は一意にしてください)`, ref);
        across.set(id, (across.get(id) ?? 0) + 1);
      }
    }
    // アクションをまたぐ重複: 工程を id で指す操作 (update_step など) が、どのアクションの工程か決められない。
    // 以前は info で、黙って最初のアクションに当たり、別の工程を書き換える事故が起きた (#1603)。いまは actionId なしでは断るので、振り直しを促す
    const shared = [...across].filter(([, n]) => n > 1).map(([id]) => id);
    if (shared.length) warn(sec, `アクションをまたいで、同じ工程の id が使われています (${shared.slice(0, 5).map((x) => `「${x}」`).join("")}${shared.length > 5 ? ` ほか ${shared.length - 5} 件` : ""})。工程を id で指す操作 (update_step など) は、actionId を付けないと断ります。designer__renumber_step_ids で振り直してください`, ref);
  }

  // ── 共通処理の呼び出しと取引の決まり (#1686) ──
  out.push(...checkTransactionRules(input));

  // ── 画面項目 → テーブルの列・処理フロー ──
  for (const s of input.screens) {
    const sec = `画面 ${s.name ?? s.id}`;
    const ref = { kind: "screen" as const, id: s.id };
    for (const it of s.items ?? []) {
      const r = it.binding?.ref;
      if (it.binding?.kind === "tableColumn") seen(r, "tableId");
      if (it.binding?.kind === "tableColumn" && r?.tableId) {
        const t = tableById.get(r.tableId);
        if (!t) warn(sec, `項目「${it.id}」の結びつき先のテーブル「${r.tableId}」がありません (binding.ref.tableId)`, ref);
        else if (r.columnId && !(t.columns ?? []).some((c) => c.id === r.columnId || c.physicalName === r.columnId)) warn(sec, `項目「${it.id}」の結びつき先のカラム「${r.columnId}」が、テーブル「${t.name ?? t.id}」にありません (binding.ref.columnId)`, ref);
      }
      for (const ev of it.events ?? []) {
        seen(ev, "handlerFlowId");
        if (!ev.handlerFlowId) continue;
        const flow = flowIds.get(ev.handlerFlowId);
        if (!flow) warn(sec, `項目「${it.id}」のイベントが呼ぶ処理フロー「${ev.handlerFlowId}」がありません (handlerFlowId)`, ref);
        else if (ev.handlerActionId && !(flow.actions ?? []).some((a) => a.id === ev.handlerActionId)) warn(sec, `項目「${it.id}」のイベントが呼ぶアクション「${ev.handlerActionId}」が、処理フロー「${flow.meta.name ?? flow.meta.id}」にありません (handlerActionId)`, ref);
      }
    }
  }

  // ── 画面の流し (#1635 の 2 段目) ──
  for (const s of input.screens) {
    if (s.stream === undefined) continue;
    seen(s.stream, "processFlowId");
    const targets = new Set<string>((s.items ?? []).map((it) => it.id));
    if (s.layout) walkLayout(s.layout.nodes, (n) => { targets.add(n.id); });
    for (const p of screenStreamProblems(s.stream, input.flows, targets, { hasRefreshInterval: typeof s.refreshIntervalSeconds === "number", screenPath: s.path ?? "", itemIds: new Set((s.items ?? []).map((it) => it.id)) })) {
      out.push({ severity: p.severity, section: `画面 ${s.name ?? s.id}`, message: p.message, ref: { kind: "screen", id: s.id } });
    }
  }

  // ── 一覧の絞り込み・行の選択と行のリンク・リンクの引数・幅ごとの出し分け (#1650) ──
  const navScreens = input.screens.map((s) => ({ id: s.id, name: s.name, path: s.path }));
  for (const s of input.screens) {
    for (const p of [...screenNavProblems(s, navScreens), ...screenFilterProblems(s, input.flows)]) {
      out.push({ severity: p.severity, section: `画面 ${s.name ?? s.id}`, message: p.message, ref: { kind: "screen", id: s.id } });
    }
  }

  // ── テーブルの外部キー ──
  for (const t of input.tables) {
    for (const c of t.constraints ?? []) {
      if (c.kind !== "foreignKey" || c.noConstraint || !c.referencedTableId) continue;
      seen(c, "referencedTableId");
      const rt = tableById.get(c.referencedTableId);
      const sec = `テーブル ${t.name ?? t.id}`;
      const ref = { kind: "table" as const, id: t.id };
      if (!rt) warn(sec, `外部キーの参照先のテーブル「${c.referencedTableId}」がありません (referencedTableId)`, ref);
      else for (const cid of c.referencedColumnIds ?? []) if (!(rt.columns ?? []).some((col) => col.id === cid || col.physicalName === cid)) warn(sec, `外部キーの参照先のカラム「${cid}」が、テーブル「${rt.name ?? rt.id}」にありません (referencedColumnIds)`, ref);
    }
  }

  // ── スキーマの参照の宣言 (x-ref-kind) がついた項目 ──
  // 項目名 → 種類 の表 (shared/src/analysis/refKinds.generated.ts) は、スキーマから作る。個別の検査が見ていない場所の参照も、同じ宣言で見つかる。
  // 設計の中の id (列・アクション・工程など) は、どの設計の中かを決める文脈が要るので、ここでは設計そのものを指すもの (テーブル・画面・処理フロー) だけ見る
  const exists: Record<string, { label: string; has: (id: string) => boolean }> = {
    table: { label: "テーブル", has: (id) => tableById.has(id) },
    screen: { label: "画面", has: (id) => screenIds.has(id) },
    processFlow: { label: "処理フロー", has: (id) => flowIds.has(id) },
  };
  // id の形だけを見る (式・引用符つきの文字・変数の参照は、id ではない)
  const idLike = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:\-]*$/.test(v);
  // 同じ設計の中で、同じ項目が同じものを何度も指すとき (テストの前提データなど) は、1 件にまとめる (最初の場所 + ほか N か所)
  const scan = (root: unknown, base: string, sec: string, ref: DocIssue["ref"] | undefined): void => {
    const found = new Map<string, { at: string; label: string; id: string; k: string; n: number }>();
    const visit = (node: unknown, ptr: string): void => {
      if (Array.isArray(node)) { node.forEach((n, i) => visit(n, `${ptr}/${i}`)); return; }
      if (!isRecord(node)) return;
      for (const [k, v] of Object.entries(node)) {
        const kinds = Object.hasOwn(REF_KINDS_BY_PROPERTY, k) ? REF_KINDS_BY_PROPERTY[k] : undefined;
        const e = kinds && kinds.length === 1 ? exists[kinds[0]] : undefined;
        if (e && !handled.get(node)?.has(k)) {
          for (const id of Array.isArray(v) ? v : [v]) {
            if (!idLike(id) || e.has(id)) continue;
            const key = `${k}\u0000${id}`;
            const hit = found.get(key);
            if (hit) hit.n += 1; else found.set(key, { at: `${ptr}/${k}`, label: e.label, id, k, n: 1 });
          }
        }
        if (v && typeof v === "object" && k !== "examples") visit(v, `${ptr}/${k}`);
      }
    };
    visit(root, base);
    for (const h of found.values()) warn(sec, `${h.at}: ${h.label}「${h.id}」がありません (${h.k})${h.n > 1 ? ` — ほか ${h.n - 1} か所` : ""}`, ref);
  };
  for (const f of input.flows) scan(f, "", `処理フロー ${f.meta.name ?? f.meta.id}`, { kind: "processFlow", id: f.meta.id });
  for (const s of input.screens) scan(s, "", `画面 ${s.name ?? s.id}`, { kind: "screen", id: s.id });
  for (const t of input.tables) scan(t, "", `テーブル ${t.name ?? t.id}`, { kind: "table", id: t.id });
  // 業務フロー・帳票・画面レイアウトの screenRef / processFlowRef は、それぞれの検査 (businessFlow.ts / report.ts / layoutComponents.ts) が見ているので、まだ宣言しない (二重指摘になる。移すときに宣言する)
  scan(input.transitions ?? [], "/transitions", "画面遷移", undefined);
  // 汎用定義 (状態遷移の処理フロー・初期データのテーブル・要件とジョブの処理フローなど)。初期データの行 (rows) は、値であって参照ではない
  for (const g of input.genericDefinitions ?? []) scan({ ...g, rows: undefined }, "", `汎用定義 ${g.kind}/${g.name}`, undefined);

  // ── 規約の参照 (規約の側が定義されているときだけ) ──
  // 規約の参照: `@conv.<種類>.<キー>` のキーは、英数字・_・.・-・: (権限は `product:view` の形)。`@conv.limit.max-1` のように、あとに式が続くこともあるので、
  // 定義されたキーのどれかで始まり、続きが . - [ から始まるものは、そのキーへの参照として扱う
  const refKeys = (text: string, cat: string): Set<string> => {
    const out = new Set<string>();
    for (const m of text.matchAll(new RegExp(`@conv\\.${cat}\\.([A-Za-z0-9_.:\\-]*[A-Za-z0-9_])`, "g"))) out.add(m[1]);
    return out;
  };
  const resolves = (k: string, defs: Record<string, unknown>): boolean => k in defs || Object.keys(defs).some((d) => k.startsWith(d) && /^[.\-[]/.test(k.slice(d.length)));
  const groups: Array<[string, "limit" | "regex" | "msg" | "role" | "permission", Record<string, unknown> | undefined]> = [
    ["上限値", "limit", input.limits], ["正規表現", "regex", input.regex], ["メッセージ", "msg", input.messages], ["ロール", "role", input.roles], ["権限", "permission", input.permissions],
  ];
  for (const f of input.flows) {
    const text = jsonText(f);
    for (const [label, cat, defs] of groups) {
      // 規約が読めていない (定義がひとつもない) ときは、見ない。全部の参照が「未定義」になって、本当の原因が埋もれるため
      if (!defs || Object.keys(defs).length === 0) continue;
      for (const k of refKeys(text, cat)) {
        if (resolves(k, defs)) continue;
        warn(`処理フロー ${f.meta.name ?? f.meta.id}`, `規約の${label}「@conv.${cat}.${k}」が、規約に定義されていません`, { kind: "processFlow", id: f.meta.id });
      }
    }
    // メッセージに渡す引数 (`@conv.msg.<キー>(name=@x)[ラベル]`、#1605) の名前を、文の引数 (params。無ければ文の {name}) と突き合わせる
    for (const use of msgArgUses(text)) {
      const def = input.messages?.[use.key] as { template?: unknown; params?: unknown } | undefined;
      if (!def) continue;
      const params = Array.isArray(def.params) ? def.params.filter((x): x is string => typeof x === "string")
        : [...String(def.template ?? "").matchAll(/\{([A-Za-z_][\w]*)\}/g)].map((m) => m[1]);
      const at = `処理フロー ${f.meta.name ?? f.meta.id}`;
      const ref = { kind: "processFlow" as const, id: f.meta.id };
      if (use.positional) {
        if (use.positional !== params.length) warn(at, `「@conv.msg.${use.key}(…)」の引数が ${use.positional} 個ですが、メッセージの引数は ${params.length} 個です (${params.join(", ") || "なし"})`, ref);
        continue;
      }
      for (const n of use.names) if (!params.includes(n)) warn(at, `「@conv.msg.${use.key}(…)」の引数「${n}」は、メッセージの引数にありません (${params.join(", ") || "なし"})`, ref);
      for (const n of params) if (!use.names.includes(n)) warn(at, `「@conv.msg.${use.key}(…)」に、メッセージの引数「${n}」が渡されていません`, ref);
    }
  }
  return out;
}

/**
 * 文字列の中の、引数つきのメッセージの参照 `@conv.msg.<キー>(…)` (#1605)。引数が名前つき (`name=式`) なら names、
 * 名前の無い引数なら positional にその数を入れる。括弧の中の括弧・文字列は飛ばして、上の階層の , で分ける
 */
export function msgArgUses(text: string): Array<{ key: string; names: string[]; positional: number }> {
  const out: Array<{ key: string; names: string[]; positional: number }> = [];
  for (const m of text.matchAll(/@conv\.msg\.([A-Za-z0-9_.\-]*[A-Za-z0-9_])\(/g)) {
    const start = (m.index ?? 0) + m[0].length;
    let depth = 0, quote = "", end = -1;
    const parts: string[] = [];
    let cur = "";
    for (let i = start; i < text.length; i++) {
      const c = text[i];
      if (quote) { cur += c; if (c === quote && text[i - 1] !== "\\") quote = ""; continue; }
      if (c === "'" || c === '"') { quote = c; cur += c; continue; }
      if (c === "(" || c === "[" || c === "{") depth++;
      if (c === ")" || c === "]" || c === "}") {
        if (depth === 0 && c === ")") { end = i; break; }
        depth--;
      }
      if (c === "," && depth === 0) { parts.push(cur); cur = ""; continue; }
      cur += c;
    }
    if (end < 0) continue;
    if (cur.trim()) parts.push(cur);
    const args = parts.map((x) => x.trim()).filter(Boolean);
    const named = args.map((x) => /^([A-Za-z_]\w*)\s*=(?!=)/.exec(x)?.[1]);
    if (named.every(Boolean)) out.push({ key: m[1], names: named as string[], positional: 0 });
    else out.push({ key: m[1], names: [], positional: args.length });
  }
  return out;
}
