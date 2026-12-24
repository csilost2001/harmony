/**
 * designer__check_design の返りを組み立てる (#1805)。
 *
 * 指摘が数百件あっても、AI が何から直すかを先に分かるように、
 * 1. 頭に、エラー・警告の合計 (summary・ok。前と同じ欄) と、種類・設計で絞って 1 件ずつ見る呼び方 (そのまま渡せる引数) を出す
 * 2. 種類ごとのまとめ (名前・件数・深刻さ・入った版・代表の 1 件・直し方)。増えた検査 (since の日より後に入った種類) を先に分けて並べる
 * 3. 1 件ずつの一覧 (`issues`) は、種類 (kind)・設計 (designId) で絞ったとき・all: true のとき・件数が少ないときだけ返す。
 *    返さないときも、エラーは先頭の数件を必ず返す (まとめだけ見て直し忘れない)
 * 何も覚えない。同じ設計・同じ版・同じ引数なら、同じ返り。
 */
import { CHECKS_VERSION, issueHint, issueKindById, isCheckDate, summarizeIssueKinds, type DocIssue, type IssueKindSummary } from "@harmony/shared";
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";

/** 絞らずに呼んだとき、1 件ずつの一覧をそのまま返す件数の上限 */
export const LIST_ALL_UP_TO = 20;
/** 一覧を省いたときにも返すエラーの数 */
export const ERRORS_ALWAYS = 5;

export interface CheckDesignArgs {
  includeInfo?: unknown;
  kind?: unknown;
  designId?: unknown;
  since?: unknown;
  all?: unknown;
}

type Shown = Omit<DocIssue, "detail" | "location"> & { detail: string; location: NonNullable<DocIssue["location"]>; hint?: string };

/** 1 件の指摘の返りの形 (message・detail・location は必ず。hint はあれば) */
function shownIssue(i: DocIssue): Shown {
  const x: Shown = { ...i, detail: i.detail ?? i.message, location: i.location ?? {} };
  delete (x as Partial<Shown>).key; // 印は抑制のための内部の値 (AI は使わない)。返りを軽くする
  const hint = issueHint(x);
  return hint ? { ...x, hint } : x;
}

/** 代表の 1 件 (まとめの中。軽くするため、直し方は種類の側に出す) */
function exampleOf(i: DocIssue): Record<string, unknown> {
  return {
    section: i.section, message: i.message,
    ...(i.detail && i.detail !== i.message ? { detail: i.detail } : {}),
    ...(i.location && Object.keys(i.location).length ? { location: i.location } : {}),
    ...(i.ref ? { ref: i.ref } : {}),
  };
}

/** compact: 1 件ずつの一覧も返すとき。代表の 1 件と直し方の案内は一覧と重なるので出さない (返りを軽くする) */
function kindRow(k: IssueKindSummary, compact = false): Record<string, unknown> {
  if (compact) {
    return {
      kind: k.kind, name: k.name, severity: k.severity, count: k.count, since: k.since, ...(k.isNew ? { isNew: true } : {}),
      howTo: k.howTo, ...(k.bulk ? { bulk: k.bulk } : {}),
    };
  }
  return {
    kind: k.kind, name: k.name, severity: k.severity, count: k.count,
    ...(Object.keys(k.bySeverity).length > 1 ? { bySeverity: k.bySeverity } : {}),
    since: k.since, ...(k.isNew ? { isNew: true } : {}),
    example: exampleOf(k.example), howTo: k.howTo, ...(k.hint ? { hint: k.hint } : {}), ...(k.bulk ? { bulk: k.bulk } : {}),
    open: { kind: k.kind },
  };
}

const asList = (v: unknown): string[] => (typeof v === "string" ? [v] : Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/**
 * all: 点検の全部の指摘 (抑制を除いたもの。種類・印つき)。head: 返りの頭に置く欄 (project・counts など)
 */
export function buildCheckDesignReply(all: readonly DocIssue[], args: CheckDesignArgs, head: Record<string, unknown> & { suppressed: number }): Record<string, unknown> {
  const includeInfo = args.includeInfo === true;
  const since = args.since;
  if (since !== undefined && !isCheckDate(since)) {
    throw new McpError(ErrorCode.InvalidParams, `since は YYYY-MM-DD の日付で渡してください (例: "2026-12-01")。その日より後に入った検査の種類を「増えた検査」として分けます。いまの点検の版は ${CHECKS_VERSION} です`);
  }
  const sum = { error: 0, warning: 0, info: 0 };
  for (const i of all) sum[i.severity]++;
  const visible = all.filter((i) => includeInfo || i.severity !== "info");
  const k = summarizeIssueKinds(visible, isCheckDate(since) ? { since } : {});

  const kinds = asList(args.kind);
  const designIds = asList(args.designId);
  if (kinds.length) {
    // 断るのは、種類の一覧 (ISSUE_KINDS) に無い id だけ。定義にある種類で指摘が 0 件なら、issues: [] で返す
    // (直し終えて同じ引数で確かめた AI が、成功を受け取れるように。端末の --kind と同じ決まり)
    const bad = kinds.filter((x) => !issueKindById(x));
    if (bad.length) {
      throw new McpError(ErrorCode.InvalidParams, `kind「${bad.join("」「")}」という検査の種類はありません。いま指摘のある種類: ${k.kinds.map((x) => x.kind).join(", ") || "なし"} (情報の種類は includeInfo: true で出ます)`);
    }
  }
  const filtered = visible.filter((i) => (!kinds.length || kinds.includes(i.kind ?? "")) && (!designIds.length || (i.ref ? designIds.includes(i.ref.id) : false)));
  const narrowed = kinds.length > 0 || designIds.length > 0;
  const listAll = args.all === true || narrowed || visible.length <= LIST_ALL_UP_TO;
  const repeated = visible.reduce((n, i) => n + (i.repeat ? i.repeat - 1 : 0), 0);
  const designsWithIssues = [...new Set(visible.filter((i) => i.ref).map((i) => i.ref!.id))];

  const reply: Record<string, unknown> = {
    ...head,
    summary: sum,
    ok: sum.error === 0 && sum.warning === 0,
    checksVersion: k.checksVersion,
    // 増えた検査: newAfter の日より後に入った種類 (since の指定。無ければ、いちばん新しい点検の版の種類)
    newChecks: { after: k.newAfter, ...k.newChecks },
    // 1 件ずつ見る呼び方 (そのまま引数に渡せる)
    howToOpen: {
      byKind: k.kinds[0] ? { kind: k.kinds[0].kind } : undefined,
      byDesign: designsWithIssues[0] ? { designId: designsWithIssues[0] } : undefined,
      all: { all: true },
      ...(since === undefined && k.newChecks.kinds ? { newSince: { since: k.newAfter } } : {}),
      note: "kind は下の kinds[].kind、designId は設計の id (指摘の ref.id)。どちらも配列 (1 つなら文字列でもよい)。includeInfo: true で情報 (info) も入る",
    },
    ...(repeated ? { repeated, repeatedNote: "同じ指摘 (重大度・対象・文が同じ) は 1 件にまとめ、重なった数を repeat に書いた" } : {}),
    // 絞ったときは、絞った指摘の種類だけ (全部の種類は、絞らない呼び出しで見る)
    kinds: (narrowed ? k.kinds.filter((x) => filtered.some((i) => i.kind === x.kind)) : k.kinds).map((x) => kindRow(x, listAll)),
  };
  if (listAll) {
    reply.issues = filtered.map(shownIssue);
  } else {
    const errs = filtered.filter((i) => i.severity === "error");
    // エラーは、一覧を省いても先頭の数件を必ず出す
    if (errs.length) reply.errors = errs.slice(0, ERRORS_ALWAYS).map(shownIssue);
    reply.issuesOmitted = filtered.length;
    reply.issuesNote = `指摘が ${filtered.length} 件あるため、1 件ずつの一覧は省いた。kinds の多い順に、kind (例 ${JSON.stringify(reply.howToOpen && (reply.howToOpen as { byKind?: unknown }).byKind)}) か designId で絞って呼ぶと出る (all: true で全部)`;
  }
  return reply;
}
