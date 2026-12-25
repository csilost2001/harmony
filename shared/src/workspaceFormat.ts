/**
 * ワークスペースの保存の形の印 (`harmony.json` の `storageFormat`) を読み、この版の Harmony が読める形かを決める。
 *
 * 設計のファイルの分け方が変わったワークスペースを、前の版の Harmony が黙って読み違えない (一覧が空に見える・古い形のファイルを作る)
 * ように、読む前・書く前に、ここで断る。画面・MCP・コマンド (点検・書き出し・移行) のどれも、この関数で決める。
 *
 * 印の形: `{ version: <1 以上の整数>, split?: [<分けた種類の名前>...], writtenBy?: <移した Harmony の版> }`
 * - 印が無い: いまの形 (保存の形 1・分けた種類なし)
 * - `version` がこの版の知っている数 (SUPPORTED_STORAGE_FORMAT) より大きい: 断る
 * - `split` に、この版の知らない名前 (KNOWN_STORAGE_SPLITS に無いもの) が 1 つでもある: 断り、その名前を文に出す
 *   (分ける種類は 1 つずつ増え、移す命令は種類を選べる。数だけだと、一覧の分けは読めるが規約の分けは読めない途中の版が、
 *   規約を分けたワークスペースを「知っている版」とみて読み違える)
 * - 形が違う (オブジェクトでない・`version` が 1 以上の整数でない・`split` が文字の配列でない・知らない欄がある): 断る
 * - スキーマの版 (`schemaVersion`) がこの版より新しい `vN`: 断る
 * - `writtenBy` は人に見せるだけで、判定に使わない
 * すでにある独自部品の 1 件 1 ファイルの形 (layout-components/。#1801) には印が無く、そのまま読む (印を後から求めて、今のワークスペースを断らない)。
 *
 * 印を書くのは、保存の形を移す命令だけ (保存のたびには書き換えない)。仕様: docs/spec/schema-migration.md「保存の形の印」
 */

/** この版の Harmony が読み書きできる保存の形の、いちばん大きい数 (印が無いワークスペースは 1) */
export const SUPPORTED_STORAGE_FORMAT = 1;

/**
 * この版の Harmony が知っている、分けた種類 (`storageFormat.split`) の名前 (分ける変更が 1 つ入るごとに足す)。
 * - `entity-lists`: 設計の一覧 (7 種類) を harmony.json に持たず、各設計のファイルから作る形 (#1829。entityLists.ts)
 * - `conventions`: 規約を 1 件 1 ファイル (`conventions/<区分>/<キー>.json`) に分けた形 (#1830。conventionStorage.ts)
 * - `screen-transitions`・`screen-flow-positions`・`er-layout`: 画面の遷移・画面フローの配置・ER 図の配置を 1 件 1 ファイルに分けた形 (#1831。collectionFiles.ts)
 * - `approvals`・`review-comments`・`generation`: 運用の記録 (承認・レビューのコメント・生成の記録) を 1 件 1 ファイルに分けた形 (#1832。collectionFiles.ts)
 * - `design-check`: 点検の設定 (抑制・独自ルール) を 1 件 1 ファイルに分けた形 (#1832)
 * - `extension-steps`・`extension-field-types`・`extension-triggers`・`extension-db-operations`・`extension-response-types`: 拡張を 1 件 1 ファイルに分けた形 (#1832)
 */
export const KNOWN_STORAGE_SPLITS: readonly string[] = [
  "entity-lists", "conventions", "screen-transitions", "screen-flow-positions", "er-layout",
  "approvals", "review-comments", "generation", "design-check",
  "extension-steps", "extension-field-types", "extension-triggers", "extension-db-operations", "extension-response-types",
];

/** この版の Harmony が読むスキーマの版 (`schemaVersion`)。これより新しい `vN` は断る */
export const SUPPORTED_SCHEMA_VERSION = "v3";

/** `storageFormat` に書ける欄 (これ以外の欄は「形が違う」) */
const STORAGE_FORMAT_KEYS = new Set(["version", "split", "writtenBy"]);

/** 断るときの理由の種類 */
export type WorkspaceFormatProblemCode =
  /** 保存の形の数 (`version`) が、この版より新しい */
  | "storage-format-newer"
  /** 分けた種類 (`split`) に、この版の知らない名前がある */
  | "storage-format-unknown-split"
  /** 保存の形の印の形が違う (オブジェクトでない・数でない・知らない欄など) */
  | "storage-format-unreadable"
  /** スキーマの版 (`schemaVersion`) が、この版より新しい */
  | "schema-version-newer";

export interface WorkspaceFormatProblem {
  code: WorkspaceFormatProblemCode;
  /** ワークスペースの保存の形の数 (形が違って読めないときは null) */
  storageFormat: number | null;
  /** 分けた種類のうち、この版の知らない名前 (storage-format-unknown-split のとき) */
  unknownSplits?: string[];
  /** 印に書かれた、その形へ移した Harmony の版 (あれば。見せるだけ) */
  writtenBy?: string;
  /** ワークスペースのスキーマの版 (`schemaVersion`。あれば) */
  schemaVersion?: string;
  /** この版が読める保存の形のいちばん大きい数 */
  supportedStorageFormat: number;
  /** 人と AI に見せる文 (何が新しいか・どの版で書かれたか・どうすればよいか) */
  message: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const schemaVersionNumber = (v: string): number | null => {
  const m = /^v(\d+)$/.exec(v);
  return m ? Number(m[1]) : null;
};
const clip = (v: string, n = 40): string => (v.length > n ? `${v.slice(0, n)}…` : v);

/** 断る文の後ろに付ける、どうすればよいか */
function remedy(where?: string): string {
  const target = where ? ` (${where})` : "";
  return `このワークスペース${target}には 1 文字も書いていません。`
    + "使い続けるには、Harmony を新しくするか、新しい版の Harmony の「前の形へ戻す」命令 (移す命令の `--to single`) で、このワークスペースを前の形へ戻してください"
    + " (決まり: docs/spec/schema-migration.md「保存の形の印」)";
}

/** 印の形が違うときの理由 (形が正しければ null) */
function shapeProblem(raw: unknown): string | null {
  if (!isRecord(raw)) return "オブジェクトではありません";
  const extra = Object.keys(raw).filter((k) => !STORAGE_FORMAT_KEYS.has(k));
  if (extra.length) return `知らない欄があります (${extra.slice(0, 5).map((k) => clip(k)).join("、")})`;
  const v = raw.version;
  if (!(typeof v === "number" && Number.isInteger(v) && v >= 1)) return "version が 1 以上の整数ではありません";
  if (raw.split !== undefined && !(Array.isArray(raw.split) && raw.split.every((s) => typeof s === "string" && s.length > 0))) return "split が種類の名前 (文字) の配列ではありません";
  return null;
}

/**
 * `harmony.json` の中身 (JSON を読んだ値) から、この版が読める形かを決める。読めるなら null。
 * `harmony.json` そのものが読めない (JSON でない・オブジェクトでない) 場合は、呼び出し側の今までの扱いに任せる (ここでは null)。
 *
 * @param opts.harmonyVersion この Harmony の版 (文に入れる)
 * @param opts.where 文に入れる、ワークスペースの場所 (道など)
 * @param opts.knownSplits この版が知っている分けた種類 (試験用。既定は KNOWN_STORAGE_SPLITS)
 * @param opts.supportedVersion この版が読める保存の形の数 (試験用。既定は SUPPORTED_STORAGE_FORMAT)
 * @param opts.supportedSchemaVersion この版が読むスキーマの版 (既定は SUPPORTED_SCHEMA_VERSION。backend は移行の枠組みの最新の版を渡す)
 */
export function checkWorkspaceFormat(
  project: unknown,
  opts: { harmonyVersion?: string; where?: string; knownSplits?: readonly string[]; supportedVersion?: number; supportedSchemaVersion?: string } = {},
): WorkspaceFormatProblem | null {
  if (!isRecord(project)) return null;
  const supportedVersion = opts.supportedVersion ?? SUPPORTED_STORAGE_FORMAT;
  const knownSplits = opts.knownSplits ?? KNOWN_STORAGE_SPLITS;
  const self = opts.harmonyVersion ? `この Harmony (${opts.harmonyVersion})` : "この版の Harmony";
  const schemaVersion = typeof project.schemaVersion === "string" ? project.schemaVersion : undefined;
  const raw = project.storageFormat;
  // writtenBy は見せるだけ (判定に使わない。文字でなければ出さない)
  const writtenBy = isRecord(raw) && typeof raw.writtenBy === "string" && raw.writtenBy.trim() ? clip(raw.writtenBy.trim()) : undefined;
  const by = writtenBy ? `Harmony ${writtenBy} で書かれた` : "この版より新しい Harmony で書かれた";
  const common = { ...(writtenBy ? { writtenBy } : {}), ...(schemaVersion ? { schemaVersion } : {}), supportedStorageFormat: supportedVersion };

  if (raw !== undefined) {
    const shape = shapeProblem(raw);
    if (shape) {
      return {
        code: "storage-format-unreadable", storageFormat: null, ...common,
        message: `このワークスペースの harmony.json の保存の形の印 (storageFormat) の形が違います (${shape}: ${clip(JSON.stringify(raw) ?? "", 80)})。`
          + `新しい形のワークスペースかもしれないため、${self} は読み違えないよう断ります。` + remedy(opts.where),
      };
    }
    const sf = raw as { version: number; split?: string[] };
    if (sf.version > supportedVersion) {
      return {
        code: "storage-format-newer", storageFormat: sf.version, ...common,
        message: `このワークスペースは新しい保存の形 (保存の形 ${sf.version}。${by}もの) です。`
          + `${self} が読めるのは保存の形 ${supportedVersion} までなので、読み違えないよう断ります。` + remedy(opts.where),
      };
    }
    const unknown = [...new Set((sf.split ?? []).filter((s) => !knownSplits.includes(s)))];
    if (unknown.length) {
      const names = unknown.slice(0, 10).map((s) => `「${clip(s)}」`).join("・") + (unknown.length > 10 ? ` ほか ${unknown.length - 10} 種類` : "");
      const known = knownSplits.length ? `${knownSplits.map((s) => `「${s}」`).join("・")} だけ` : "ありません";
      return {
        code: "storage-format-unknown-split", storageFormat: sf.version, unknownSplits: unknown, ...common,
        message: `このワークスペースは、設計のファイルを新しい形に分けています (この版の知らない分け方: ${names}。${by}もの)。`
          + `${self} が読める分け方は${known}なので、読み違えないよう断ります。` + remedy(opts.where),
      };
    }
  }
  const sv = schemaVersion ? schemaVersionNumber(schemaVersion) : null;
  const supportedSchema = opts.supportedSchemaVersion ?? SUPPORTED_SCHEMA_VERSION;
  const supported = schemaVersionNumber(supportedSchema) ?? schemaVersionNumber(SUPPORTED_SCHEMA_VERSION)!;
  if (sv !== null && sv > supported) {
    return {
      code: "schema-version-newer", storageFormat: isRecord(raw) && typeof raw.version === "number" ? raw.version : 1, ...common,
      message: `このワークスペースは新しいスキーマの版 (${schemaVersion}。${by}もの) です。`
        + `${self} が読めるのはスキーマの版 ${supportedSchema} までなので、読み違えないよう断ります。` + remedy(opts.where),
    };
  }
  return null;
}

/** 断る文に必ず入る言葉 (画面が、ワークスペースを開けなかった理由がこれかを見分ける。文を変えるときは一緒に直す) */
export const WORKSPACE_FORMAT_REFUSAL_MARK = "読み違えないよう断ります";

/** エラーの文が、この仕組みの断り (知らない保存の形) か */
export function isWorkspaceFormatRefusal(message: unknown): message is string {
  return typeof message === "string" && message.includes(WORKSPACE_FORMAT_REFUSAL_MARK);
}

/** 読めない形のワークスペースを、読む前・書く前に断る例外。message は人と AI に見せる文 */
export class UnsupportedWorkspaceFormatError extends Error {
  readonly code = "WORKSPACE_FORMAT_UNSUPPORTED";
  constructor(readonly problem: WorkspaceFormatProblem) {
    super(problem.message);
    this.name = "UnsupportedWorkspaceFormatError";
  }
}

/** 読めない形なら UnsupportedWorkspaceFormatError を投げる */
export function assertWorkspaceFormat(project: unknown, opts: { harmonyVersion?: string; where?: string } = {}): void {
  const problem = checkWorkspaceFormat(project, opts);
  if (problem) throw new UnsupportedWorkspaceFormatError(problem);
}
