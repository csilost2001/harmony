/**
 * MCP の tool 呼び出しの共通の守り (改善提案 50 件 第 2 弾、#1611)。
 *
 * - 引数の検査: tool の inputSchema の「必須」と、最上位の引数の型を、handler に渡す前に確かめる。誤りは、tool 名つきの同じ形の文で返す
 * - 時間切れ: handler が返らないとき、AI を待たせ続けない (HARMONY_MCP_TOOL_TIMEOUT_MS。既定 120 秒)
 * - 応答の大きさの上限: 読み取りの tool の応答が大きすぎるとき、AI の文脈を埋めずに、絞り込み方を返す (HARMONY_MCP_MAX_RESPONSE_CHARS。既定 200 万文字)
 * - エラーの安定した code: 文面が変わっても、AI が code で分岐できる (文の末尾の `[code: …]`)
 * - 廃止予定の tool: 一覧の説明の先頭に印を付け、呼ばれたら応答に案内を添える
 * 仕様: docs/spec/mcp-design-access.md「呼び出しの共通の決まり」
 */
import { isReadOnlyTool } from "./security/mcpAccess.js";

export interface GuardTool {
  name: string;
  description?: string;
  inputSchema?: unknown;
  /** 廃止予定 (あれば)。since: いつから / use: 代わりに使う tool / removeAfter: これより後の版で消す */
  deprecated?: { since: string; use?: string; removeAfter?: string; note?: string };
  [k: string]: unknown;
}

/** エラーの code (増やすときは、docs/spec/mcp-design-access.md の表にも足す。試験が、表と一致することを見張る) */
export const ERROR_CODES = {
  INVALID_ARGS: "引数の誤り (必須の引数がない・型が違う・値が決まりに合わない)",
  UNKNOWN_TOOL: "その名前の tool がない",
  NOT_ALLOWED: "この接続では使えない tool (読み取り専用・拒否リスト・プロファイル)",
  CONFLICT: "いまの状態ではできない (編集中のセッションがある・ほかの保存と競合した)",
  WORKSPACE_UNSET: "ワークスペースが選ばれていない",
  WORKSPACE_UNAVAILABLE: "接続の URL (?workspace=) で決めた作業先を開けない (別の作業先へは落とさない。URL を直す)",
  WORKSPACE_PINNED: "接続の URL (?workspace=) で作業先を決めた接続では、作業先を切り替えられない (workspace_open / workspace_close)",
  WORKSPACE_MISMATCH: "書く道具の expectWorkspace が、今の作業先と違う (書いていない)",
  WORKSPACE_FORMAT_UNSUPPORTED: "作業先が、この版の Harmony の知らない保存の形 (harmony.json の storageFormat) かスキーマの版。読みも書きもしない (Harmony を新しくするか、新しい版で前の形へ戻す)",
  NOT_FOUND: "指定した設計・工程などが見つからない",
  TIMEOUT: "時間切れ (処理は裏で続いていることがある)",
  RESPONSE_TOO_LARGE: "応答が大きすぎる (絞り込んで呼び直す)",
  INTERNAL: "上のどれでもない失敗",
} as const;
export type ErrorCodeName = keyof typeof ERROR_CODES;

const num = (raw: string | undefined, dflt: number, min: number): number => {
  const n = Number(raw);
  return Number.isFinite(n) && n >= min ? Math.floor(n) : dflt;
};
/** tool 1 回の時間切れ (ミリ秒)。0 で無効 */
export const toolTimeoutMs = (env: NodeJS.ProcessEnv = process.env): number => (env.HARMONY_MCP_TOOL_TIMEOUT_MS === "0" ? 0 : num(env.HARMONY_MCP_TOOL_TIMEOUT_MS, 120_000, 1));
/** 読み取りの tool の応答の上限 (文字数)。0 で無効 */
export const maxResponseChars = (env: NodeJS.ProcessEnv = process.env): number => (env.HARMONY_MCP_MAX_RESPONSE_CHARS === "0" ? 0 : num(env.HARMONY_MCP_MAX_RESPONSE_CHARS, 2_000_000, 1000));

/** 文の末尾の code の印 */
export const codeTag = (code: ErrorCodeName, tool: string): string => ` [code: ${code}, tool: ${tool.slice(0, 80)}]`;
/** すでに code の印が付いているか (二重に付けない) */
export const hasCodeTag = (text: string): boolean => /\[code: [A-Z_]+, tool: [^\]]*\]\s*$/.test(text);

/**
 * エラーの文から、code を決める (handler が code を決めていない失敗用)。分からなければ INTERNAL。
 * NOT_ALLOWED は、ここでは決めない: 接続の設定で断ったかどうかは、断った場所 (mcpServer の権限・プロファイルの確認) が知っている。
 * handler は、接続の設定と関係のない失敗 (ファイルを読めない・編集中) にも JSON-RPC の -32600 を使うので、-32600 だけでは決められない
 */
export function classifyError(message: string, jsonRpcCode?: number): ErrorCodeName {
  if (jsonRpcCode === -32601) return "UNKNOWN_TOOL";
  // 重い読み取りの順番待ちが長すぎた (HeavyReadBusyError): 処理は始まっていない
  if (/重い読み取り.*混み合って/.test(message)) return "TIMEOUT";
  if (/編集中の?セッション|編集中のため|競合|衝突|ロックされて|ほかの保存/.test(message)) return "CONFLICT";
  if (/見つかりません|存在しません|not found/i.test(message)) return "NOT_FOUND";
  if (jsonRpcCode === -32602) return "INVALID_ARGS";
  return "INTERNAL";
}

const typeName = (v: unknown): string => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);
const TYPE_LABEL: Record<string, string> = { string: "文字列", number: "数値", integer: "整数", boolean: "真偽値 (true / false)", object: "オブジェクト", array: "配列", null: "null" };
const matchesType = (v: unknown, t: string): boolean => {
  switch (t) {
    case "string": return typeof v === "string";
    // 数値・真偽値を文字列で渡す AI クライアントがある ("5"・"true")。これまで通っていた呼び出しを断らないよう、形が合えば通す (handler は、数値・真偽値でなければ既定の値で動く)
    case "number": return (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)));
    case "integer": return (typeof v === "number" && Number.isInteger(v)) || (typeof v === "string" && /^-?\d+$/.test(v.trim()));
    case "boolean": return typeof v === "boolean" || v === "true" || v === "false";
    case "object": return !!v && typeof v === "object" && !Array.isArray(v);
    case "array": return Array.isArray(v);
    case "null": return v === null;
    default: return true; // 知らない型の宣言は、検査しない
  }
};

/**
 * 引数を、tool の inputSchema の最上位 (required・properties の type) と突き合わせる。誤りがあれば、その文 (tool 名つき)。なければ null。
 * 入れ子の中身・enum・形 (id の形など) は、各 handler が業務の言葉で確かめる (ここでは、どの tool でも同じ「無い・型が違う」だけ)。
 * 宣言にない引数は断らない (説明にない引数を足す AI を、落とさない。handler は読まない)。
 */
export function validateArgs(tool: GuardTool, args: Record<string, unknown>): string | null {
  const schema = (tool.inputSchema ?? {}) as { required?: unknown; properties?: Record<string, { type?: unknown }> };
  const props = schema.properties && typeof schema.properties === "object" ? schema.properties : {};
  const required = Array.isArray(schema.required) ? schema.required.filter((x): x is string => typeof x === "string") : [];
  const problems: string[] = [];
  // 無い = キーが無い (undefined)。null は「渡した」として handler に任せる (null に意味を持たせている引数を、ここで断らない)
  const missing = required.filter((k) => args[k] === undefined);
  if (missing.length) problems.push(`必須の引数がありません: ${missing.join("、")}`);
  for (const [k, v] of Object.entries(args)) {
    if (v === undefined || v === null || !Object.hasOwn(props, k)) continue;
    const t = props[k]?.type;
    const types = (Array.isArray(t) ? t : [t]).filter((x): x is string => typeof x === "string");
    if (types.length === 0 || types.some((x) => matchesType(v, x))) continue;
    problems.push(`引数「${k}」は ${types.map((x) => TYPE_LABEL[x] ?? x).join(" か ")} で指定してください (渡されたのは ${TYPE_LABEL[typeName(v)] ?? typeName(v)})`);
  }
  if (problems.length === 0) return null;
  const all = Object.keys(props);
  return `${tool.name}: ${problems.join("。")}。${required.length ? `必須: ${required.join("、")}。` : ""}${all.length ? `使える引数: ${all.join("、")}` : "この tool に引数はありません"}`;
}

export class ToolTimeoutError extends Error {
  constructor(public readonly tool: string, public readonly ms: number) {
    super(`${tool} が ${Math.round(ms / 1000)} 秒たっても終わらないので、待つのをやめました。処理は裏で続いていることがあります。書き込みの tool なら、同じ呼び出しを繰り返す前に、設計を読み直して (get_* / designer__get_changes_since) 反映されたかを確かめてください。読み取りの tool なら、対象を絞って呼び直してください`);
  }
}

/** p が ms 以内に終わらなければ ToolTimeoutError。ms が 0 なら、そのまま待つ */
export async function withTimeout<T>(p: Promise<T>, ms: number, tool: string): Promise<T> {
  if (!(ms > 0)) return p;
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([p, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new ToolTimeoutError(tool, ms)), ms); })]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

interface ToolResult { content?: Array<{ type?: string; text?: unknown }>; isError?: boolean; [k: string]: unknown }

/**
 * 読み取りの tool の応答が上限を超えていたら、絞り込み方の案内に差し替える (超えていなければ、そのまま)。
 * 書き込みの tool は差し替えない (書き込みは済んでいて、応答はその結果の報告なので、失敗に見せない)。
 * 途中で切った JSON は読めないので、切った中身は返さない。
 */
export function capResponse(tool: GuardTool | undefined, name: string, result: unknown, limit: number): unknown {
  if (!(limit > 0) || !isReadOnlyTool(name)) return result;
  const r = result as ToolResult;
  const size = (r.content ?? []).reduce((n, c) => n + (typeof c.text === "string" ? c.text.length : 0), 0);
  if (size <= limit) return result;
  const props = Object.keys(((tool?.inputSchema ?? {}) as { properties?: Record<string, unknown> }).properties ?? {});
  // 1 つを指す id (processFlowId など) は、絞り込みではない (それを渡した結果が大きい)。複数の id・件数・章・種類・期間だけを案内する
  const narrowing = props.filter((p) => /^(limit|offset|ids|.*Ids|kinds?|query|chapters?|sections?|include.*|only.*|since|actionId|stepId|max.*)$/.test(p));
  return {
    content: [{ type: "text", text: `エラー: ${name} の応答が大きすぎます (${size.toLocaleString("en-US")} 文字。上限 ${limit.toLocaleString("en-US")} 文字)。${narrowing.length ? `引数で絞って呼び直してください (絞り込みに使える引数: ${narrowing.join("、")})` : "対象を 1 つずつ読む tool (get_* / list_* で id を調べてから) に分けてください"}。上限は、サーバの HARMONY_MCP_MAX_RESPONSE_CHARS で変えられます${codeTag("RESPONSE_TOO_LARGE", name)}` }],
    isError: true,
  };
}

/** 廃止予定の tool の、一覧に出す説明 (先頭に印) */
export function deprecatedDescription(tool: GuardTool): string {
  const d = tool.deprecated;
  if (!d) return tool.description ?? "";
  return `[廃止予定 (${d.since} から)${d.use ? `。代わりに ${d.use}` : ""}] ${tool.description ?? ""}`;
}

/** 廃止予定の tool を呼んだときに、応答へ添える案内 (廃止予定でなければ null) */
export function deprecationNotice(tool: GuardTool | undefined): string | null {
  const d = tool?.deprecated;
  if (!tool || !d) return null;
  return `(お知らせ: ${tool.name} は ${d.since} から廃止予定です。${d.use ? `代わりに ${d.use} を使ってください。` : ""}${d.removeAfter ? `${d.removeAfter} より後の版で無くなります。` : ""}${d.note ?? ""})`;
}

/** 応答に、廃止予定の案内を足す (content の末尾に 1 つ) */
export function withDeprecationNotice(tool: GuardTool | undefined, result: unknown): unknown {
  const note = deprecationNotice(tool);
  if (!note) return result;
  const r = result as ToolResult;
  return { ...r, content: [...(r.content ?? []), { type: "text", text: note }] };
}
