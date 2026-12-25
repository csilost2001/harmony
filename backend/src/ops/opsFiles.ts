/**
 * 運用の記録 (承認・レビューコメント・権限・体裁・生成の記録・通知) を、JSON のファイルとして持つ共通の道具。
 * 設計の原本ではない。`design-check.json` と同じ作法: 読み込みのたびに検証し、読めない項目は捨てて理由を返す。
 * 読めない項目があるファイルへは、書かない (書くとその項目が消えるため)。`discardUnreadable` を明示したときだけ、捨てて書く。
 *
 * 置き場所:
 * - "data"   `<データフォルダ>/<file>`  (チームで共有する記録。git に載る)
 * - "hidden" `<ワークスペース>/.harmony-ops/<file>`  (秘密・個人の記録。`.harmony-ops/.gitignore` で git に載せない)
 */
import fs from "node:fs/promises";
import path from "node:path";
import type { CollectionSplitDef, Parsed } from "@harmony/shared";
import { resolveDataRoot, withFileLock, writeJSON } from "../storageCore.js";
import { CollectionBothFormsError, readCollectionRecords, withCollectionLock, writeCollectionDoc } from "../collectionStorage.js";
import { ensureWorkDir } from "../workDirs.js";

export const OPS_DIR = ".harmony-ops";

export interface OpsSpec<T> {
  file: string;
  scope: "data" | "hidden";
  /**
   * 1 件 1 ファイルで保存できる記録 (#1832。承認・レビューのコメント・生成の記録)。harmony.json の印にこの種類があれば、
   * 1 件ずつのファイル (collectionStorage) から読み書きする。前の形は今までどおり file を読み書きする
   */
  split?: CollectionSplitDef;
  parse: (raw: unknown) => Parsed<T>;
  empty: () => T;
}
export interface Loaded<T> { value: T; problems: string[] }

export interface OpsStore<T> {
  file(root: string): Promise<string>;
  read(root: string): Promise<Loaded<T>>;
  /** 読み込み・検証して、`mutate` で変えて、書く。mutate の中で throw すれば書かない */
  update(root: string, mutate: (v: T) => T | Promise<T>, opts?: { discardUnreadable?: boolean }): Promise<Loaded<T>>;
}

async function ensureHiddenDir(root: string): Promise<string> {
  const dir = path.join(root, OPS_DIR);
  // 秘密 (通知先の URL など) や個人の記録を、利用者の git に載せない (中に .gitignore を置く)
  await ensureWorkDir(dir);
  return dir;
}

export function opsDirOf(root: string): string { return path.join(root, OPS_DIR); }

export function makeOpsStore<T>(spec: OpsSpec<T>): OpsStore<T> {
  const fileOf = async (root: string): Promise<string> => (spec.scope === "hidden" ? path.join(root, OPS_DIR, spec.file) : path.join(await resolveDataRoot(root), spec.file));
  const readAndParse = async (file: string): Promise<Loaded<T>> => {
    let text: string;
    try { text = await fs.readFile(file, "utf-8"); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { value: spec.empty(), problems: [] };
      return { value: spec.empty(), problems: [`${spec.file} を読めません (${e instanceof Error ? e.message : String(e)})`] };
    }
    if (!text.trim()) return { value: spec.empty(), problems: [] };
    let raw: unknown;
    try { raw = JSON.parse(text); } catch (e) {
      return { value: spec.empty(), problems: [`${spec.file} が JSON として読めません (${e instanceof Error ? e.message : String(e)})。ファイルを直してください`] };
    }
    return spec.parse(raw);
  };
  /** 新しい形なら、1 件ずつのファイルからまとめて読む (前の形なら null) */
  // 読めない 1 件のファイルなどの誤り (fileProblems) は、点検の「運用の記録の保存」が知らせるので problems には入れない (同じ指摘を 2 回出さない)。書き込みは断る
  const readSplit = async (root: string): Promise<(Loaded<T> & { both: boolean; fileProblems: string[] }) | null> => {
    if (!spec.split) return null;
    const r = await readCollectionRecords(spec.split, root, { clone: false });
    if (!r.split) return null;
    const parsed = r.doc === null ? { value: spec.empty(), problems: [] as string[] } : spec.parse(r.doc);
    return { value: parsed.value, problems: parsed.problems, both: r.both, fileProblems: r.problems };
  };
  const lock = <R>(root: string, file: string, run: () => Promise<R>): Promise<R> => (spec.split ? withCollectionLock(spec.split, root, run) : withFileLock(file, run));
  return {
    file: fileOf,
    read: async (root) => {
      const s = await readSplit(root);
      if (s) return { value: s.value, problems: s.problems };
      return readAndParse(await fileOf(root));
    },
    update: async (root, mutate, opts = {}) => {
      const file = await fileOf(root);
      // 1 件 1 ファイルにできる記録は、その種類の鍵 (前の形のファイルの鍵と同じ。保存の形を移す命令が終わるのを待ってから取る)
      return lock(root, file, async () => {
        const split = await readSplit(root);
        if (split?.both) throw new CollectionBothFormsError(spec.split!);
        // 1 件のファイルが読めないときは、どちらでも書かない (前の形で JSON が壊れているときと同じ)
        if (split?.fileProblems.length) throw new Error(`${spec.split!.label}の 1 件のファイルに読めないものがあるため、書き換えません。ファイルを直してください: ${split.fileProblems.join(" / ")}`);
        const loaded = split ?? await readAndParse(file);
        const syntaxBroken = loaded.problems.some((m) => m.includes("JSON として読めません") || m.includes("を読めません"));
        if (loaded.problems.length && (!opts.discardUnreadable || syntaxBroken)) throw new Error(`${spec.file} に読めない項目があるため、書き換えません。ファイルを直してください: ${loaded.problems.join(" / ")}`);
        const next = await mutate(structuredClone(loaded.value));
        // 書く前に、もう一度検証する (入力の誤りは、書かずにエラーにする)
        const checked = spec.parse(next);
        if (checked.problems.length) throw new Error(checked.problems.join(" / "));
        // 中身が変わらないときは書かない (無かったファイルを空で作らない・触っただけで差分を出さない。改名とその取り消しが、関係の無い記録を書いていた #1804)
        if (!loaded.problems.length && JSON.stringify(checked.value) === JSON.stringify(loaded.value)) return checked;
        if (spec.scope === "hidden") await ensureHiddenDir(root);
        // 新しい形: 変わった 1 件のファイルだけを書く (読み直しの写しもそこで更新される)
        if (split) await writeCollectionDoc(spec.split!, checked.value, root);
        else await writeJSON(file, checked.value);
        return checked;
      });
    },
  };
}

export { ensureHiddenDir };
