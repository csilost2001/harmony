/**
 * 設計の点検の設定 (`<データフォルダ>/design-check.json`): 要確認の抑制と、独自の検査ルール。
 * 設計の原本ではなく運用の設定。形の検証は shared の `parseCheckSettings`。読み込みのたびに検証し、壊れた項目は捨てて理由を返す
 * (手で書き換えた 1 行の誤りで、点検全体を止めない)。書き込むときは、検証に通らなければ書かずにエラーにする。
 * 1 件 1 ファイルの形 (harmony.json の印に design-check。#1832) では、抑制 1 件・ルール 1 件ずつのファイル
 * (`design-check/suppressions/<印>.json`・`design-check/rules/<id>.json`) から読み書きする (collectionStorage)。
 * 仕様: docs/spec/design-check.md・docs/spec/records-storage.md
 */
import fs from "node:fs/promises";
import path from "node:path";
import { DESIGN_CHECK_DEF, emptyCheckSettings, isValidDate, issueKey, parseCheckSettings, type CheckSettings, type IssueSeverity, type CustomRule } from "@harmony/shared";
import { ensureDataDirFromRoot, resolveDataRoot, writeJSON } from "./storageCore.js";
import { CollectionBothFormsError, readCollectionRecords, withCollectionLock, writeCollectionDoc } from "./collectionStorage.js";
import { sameJsonValue } from "./designFileFormat.js";

export const designCheckFile = (dataRoot: string): string => path.join(dataRoot, "design-check.json");

export interface LoadedCheckSettings { settings: CheckSettings; problems: string[] }

/**
 * ファイルを読んで、検証する。「無い」(空の設定) と「JSON として壊れている」を区別する。
 * 壊れているファイルを空として読むと、抑制・ルールが黙って効かなくなり、次の保存で内容が消えるため、問題として返す (書き込みはしない)。
 */
async function readAndParse(file: string): Promise<LoadedCheckSettings> {
  let text: string;
  try { text = await fs.readFile(file, "utf-8"); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { settings: emptyCheckSettings(), problems: [] };
    return { settings: emptyCheckSettings(), problems: [`design-check.json を読めません (${e instanceof Error ? e.message : String(e)})`] };
  }
  if (!text.trim()) return { settings: emptyCheckSettings(), problems: [] };
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (e) {
    return { settings: emptyCheckSettings(), problems: [`design-check.json が JSON として読めません (${e instanceof Error ? e.message : String(e)})。抑制・独自ルールは適用されていません。ファイルを直してください`] };
  }
  return parseCheckSettings(raw);
}

/** 新しい形なら、1 件ずつのファイルからまとめて読む (前の形なら null)。broken: 読めない 1 件のファイルがある */
// 読めない 1 件のファイルなどの誤り (fileProblems) は、点検の「点検の設定の保存」が知らせるので problems には入れない (同じ指摘を 2 回出さない)。書き込みは断る
async function readSplit(root: string): Promise<(LoadedCheckSettings & { both: boolean; fileProblems: string[] }) | null> {
  const r = await readCollectionRecords(DESIGN_CHECK_DEF, root, { clone: false });
  if (!r.split) return null;
  const parsed = r.doc === null ? { settings: emptyCheckSettings(), problems: [] as string[] } : parseCheckSettings(r.doc);
  return { settings: parsed.settings, problems: parsed.problems, both: r.both, fileProblems: r.problems };
}

export async function readCheckSettings(root: string): Promise<LoadedCheckSettings> {
  const split = await readSplit(root);
  if (split) return { settings: split.settings, problems: split.problems };
  return readAndParse(designCheckFile(await resolveDataRoot(root)));
}

/**
 * 読み込み・検証して、`mutate` で変えて、書く。読み込みで捨てられる項目があるファイルへは、書かない (書くと、その項目が消えるため)。
 * `discardUnreadable` が true のときだけ、JSON として読める範囲で、読めない項目を捨てて書く (利用者が、捨てることを承知した場合)。
 * JSON の構文が壊れているファイルへは、どちらでも書かない (何が書かれていたか分からなくなるため)。
 */
async function update(root: string, mutate: (s: CheckSettings) => CheckSettings, discardUnreadable = false): Promise<LoadedCheckSettings> {
  const dataRoot = await ensureDataDirFromRoot(root);
  const file = designCheckFile(dataRoot);
  // 鍵は前の形のファイルの鍵と同じ (保存の形を移す命令が終わるのを待ってから取る)
  return withCollectionLock(DESIGN_CHECK_DEF, root, async () => {
    const split = await readSplit(root);
    if (split?.both) throw new CollectionBothFormsError(DESIGN_CHECK_DEF);
    if (split?.fileProblems.length) throw new Error(`点検の設定の 1 件のファイルに読めないものがあるため、書き換えません。ファイルを直してください: ${split.fileProblems.join(" / ")}`);
    // 読み込みで捨てられる項目 (手書きの誤り) があるまま書くと、その項目が消えてしまう。直すまで、書き換えない
    const loaded = split ?? await readAndParse(file);
    const syntaxBroken = loaded.problems.some((m) => m.includes("JSON として読めません") || m.includes("を読めません"));
    if (loaded.problems.length && (!discardUnreadable || syntaxBroken)) throw new Error(`design-check.json に読めない項目があるため、書き換えません。ファイルを直してください: ${loaded.problems.join(" / ")}`);
    const next = mutate(structuredClone(loaded.settings));
    // 書く前に、もう一度検証する (利用者の入力の誤りは、書かずにエラーにする)
    const checked = parseCheckSettings(next);
    if (checked.problems.length) throw new Error(checked.problems.join(" / "));
    // 新しい形: 変わった 1 件のファイルだけを書く (抑制を 1 件足しても、ほかのファイルは変わらない)
    if (split) await writeCollectionDoc(DESIGN_CHECK_DEF, checked.settings, root);
    else await writeJSON(file, checked.settings);
    return checked;
  });
}

/**
 * 抑制の頼み。`detail` は機械向けの文 (印を作った文)、`message` は人向けの文 (#1785)。
 * `detail` の無い頼み (前の版の画面) は、`message` を機械向けの文として扱う
 */
export interface SuppressInput { key: string; reason: string; expiresOn?: string; by?: string; severity: IssueSeverity; section: string; message: string; detail?: string }

/** 抑制の 1 件を確かめて、保存する形にする (誤りは Error) */
function suppressionEntry(input: SuppressInput, now: Date) {
  if (typeof input.reason !== "string" || !input.reason.trim()) throw new Error("抑制する理由を書いてください");
  if (input.reason.length > 2000) throw new Error("理由が長すぎます (2000 文字まで)");
  if (typeof input.key !== "string" || !/^i-[0-9a-f]{16}$/.test(input.key)) throw new Error("抑制する指摘の印が正しくありません");
  // 印は、重大度・対象・内容から決まる。送られた内容と印が合わないものは受け付けない (別の指摘を止めてしまわないように)
  // 印は機械向けの文から作る (前から保存されている印と同じ形。人向けの文を直しても、抑制は外れない)
  const machine = typeof input.detail === "string" && input.detail ? input.detail : input.message;
  if (issueKey({ severity: input.severity, section: input.section, message: machine }) !== input.key) throw new Error("指摘の内容と印が合いません。画面を読み込み直してください");
  if (input.expiresOn !== undefined && input.expiresOn !== "" && !isValidDate(input.expiresOn)) throw new Error("期限は YYYY-MM-DD の日付で書いてください");
  return {
    key: input.key, reason: input.reason.trim(), at: now.toISOString(), severity: input.severity, section: String(input.section).slice(0, 2000), message: String(machine).slice(0, 2000), // 印は全文から決まる。表示用の控えは、長ければ切る
    ...(typeof input.message === "string" && input.message && input.message !== machine ? { text: input.message.slice(0, 2000) } : {}),
    ...(input.expiresOn ? { expiresOn: input.expiresOn } : {}), ...(input.by?.trim() ? { by: input.by.trim() } : {}),
  };
}

type SuppressionEntry = ReturnType<typeof suppressionEntry>;

/** 同じ印の抑制は、その場で置き換える。理由・期限・中身が前と同じなら、前のまま (抑制した時刻を進めない。#1827) */
function putSuppression(s: CheckSettings, entry: SuppressionEntry): CheckSettings {
  const i = s.suppressions.findIndex((x) => x.key === entry.key);
  if (i < 0) return { ...s, suppressions: [...s.suppressions, entry] };
  if (sameJsonValue(withoutAt(s.suppressions[i]), withoutAt(entry))) return s;
  return { ...s, suppressions: s.suppressions.map((x, j) => (j === i ? entry : x)) };
}

/** 要確認を、理由つきで抑制する (同じ key は上書き)。理由は必須 */
export async function suppressIssue(root: string, input: SuppressInput, now = new Date()): Promise<LoadedCheckSettings> {
  const entry = suppressionEntry(input, now);
  return update(root, (s) => putSuppression(s, entry));
}

/** 一度にまとめて抑制できる件数 */
export const SUPPRESS_BATCH_MAX = 1000;

/**
 * 同じ種類の要確認を、同じ理由でまとめて抑制する (#1805)。1 件ずつ確かめ、1 件でも誤りがあれば何も書かない。
 * 保存は 1 件ずつの抑制と同じ形 (design-check.json の suppressions に 1 件ずつ残る。前の抑制の読み方は変わらない)
 */
export async function suppressIssues(root: string, inputs: SuppressInput[], now = new Date()): Promise<LoadedCheckSettings> {
  if (!Array.isArray(inputs) || inputs.length === 0) throw new Error("抑制する指摘を選んでください");
  if (inputs.length > SUPPRESS_BATCH_MAX) throw new Error(`一度にまとめて抑制できるのは ${SUPPRESS_BATCH_MAX} 件までです`);
  const entries = inputs.map((x, i) => { try { return suppressionEntry(x, now); } catch (e) { throw new Error(`${i + 1} 件目: ${(e as Error).message}`); } });
  return update(root, (s) => entries.reduce((acc, e) => putSuppression(acc, e), s));
}

const withoutAt = (x: object): object => { const { at: _at, ...rest } = x as { at?: unknown }; void _at; return rest; };

export async function unsuppressIssue(root: string, key: string): Promise<LoadedCheckSettings> {
  if (typeof key !== "string" || !key) throw new Error("抑制を外す指摘の印を指定してください");
  return update(root, (s) => ({ ...s, suppressions: s.suppressions.filter((x) => x.key !== key) }));
}

/** 期限切れ・該当のなくなった抑制を、まとめて外す */
export async function removeSuppressions(root: string, keys: string[]): Promise<LoadedCheckSettings> {
  const set = new Set(keys);
  return update(root, (s) => ({ ...s, suppressions: s.suppressions.filter((x) => !set.has(x.key)) }));
}

/** 独自ルールを、まとめて置き換える (形が正しくなければ書かずにエラー) */
export async function saveRules(root: string, rules: unknown, discardUnreadable = false): Promise<LoadedCheckSettings> {
  if (!Array.isArray(rules)) throw new Error("ルールの一覧の形が正しくありません");
  const probe = parseCheckSettings({ version: 1, suppressions: [], rules });
  if (probe.problems.length || probe.settings.rules.length !== rules.length) throw new Error(probe.problems.join(" / ") || "ルールを読めませんでした");
  return update(root, (s) => ({ ...s, rules: probe.settings.rules as CustomRule[] }), discardUnreadable);
}

export { emptyCheckSettings };
