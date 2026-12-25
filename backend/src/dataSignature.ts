/**
 * ワークスペースのデータの「署名」。設計のファイル (と harmony.json) の、名前・大きさ・更新時刻から作る。
 * 読み出して計算するだけの重い処理 (設計書の入力・スキーマ違反の検査) の結果を、データが変わるまで使い回すための鍵。
 * 全ファイルを stat するだけなので、全部を読んで検査し直すより桁違いに軽い (約 600 件で数十 ms)。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { resolveDataRoot } from "./projectStorage.js";
import { runSignatureScan } from "./security/heavyReads.js";

async function sigOfDir(dir: string, out: string[], folderToken?: (absDir: string) => Promise<string | null>): Promise<void> {
  let entries: import("node:fs").Dirent[];
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
  const stats = await Promise.all(entries.map(async (e) => {
    const p = path.join(dir, e.name);
    // 隠しフォルダ (.harmony-backups / .harmony-journal など。設計のデータではない) は署名に入れない
    if (e.isDirectory() && e.name.startsWith(".")) return "";
    if (e.isDirectory()) {
      // 1 件 1 ファイルの規約 (#1830) のフォルダは、規約の読み出しの写しの代で代える (数千のファイルを毎回調べない)
      const token = folderToken ? await folderToken(p).catch(() => null) : null;
      if (token !== null) return token;
      const sub: string[] = []; await sigOfDir(p, sub, folderToken); return sub.join("|");
    }
    try { const st = await fs.stat(p); return `${e.name}:${st.size}:${Math.round(st.mtimeMs)}`; } catch { return `${e.name}:?`; }
  }));
  out.push(...stats.sort());
}

export async function dataSignature(root: string): Promise<string> {
  const parts: string[] = [];
  try { const st = await fs.stat(path.join(root, "harmony.json")); parts.push(`harmony.json:${st.size}:${Math.round(st.mtimeMs)}`); } catch { parts.push("harmony.json:-"); }
  const dataRoot = await resolveDataRoot(root).catch(() => null);
  if (dataRoot) {
    const conventionsDir = path.join(dataRoot, "conventions");
    const { conventionsFolderToken } = await import("./conventionsStorage.js");
    // 画面の遷移・図の配置の 1 件 1 ファイルの形のフォルダ (#1831) も、読み出しの写しの代で代える
    const { collectionFolderToken } = await import("./collectionStorage.js");
    // 運用の記録・点検の設定・拡張 (#1832) のフォルダも同じ (拡張は extension-entries/<種類>)
    const { COLLECTION_SPLIT_DEFS, collectionTopDir } = await import("@harmony/shared");
    const collectionDirs = new Set(COLLECTION_SPLIT_DEFS.map((d) => path.join(dataRoot, ...collectionTopDir(d).split("/"))));
    await sigOfDir(dataRoot, parts, async (absDir) => (absDir === conventionsDir ? conventionsFolderToken(root) : collectionDirs.has(absDir) ? collectionFolderToken(root, absDir) : null));
  }
  return parts.join("|");
}

/** 直近 1 件の結果を、署名が同じあいだ使い回す (ワークスペースごと)。同時に来た問い合わせは、同じ計算を共有する */
export function memoizeBySignature<T>(compute: (root: string) => Promise<T>, extraSignature?: (root: string) => Promise<string>): (root: string) => Promise<T> {
  const last = new Map<string, { sig: string; value: Promise<T> }>();
  return async (root: string) => {
    // extraSignature: データフォルダの外にある、結果に効くファイルの署名 (例: ルートの .devcontainer/compose.yml)
    const sig = await runSignatureScan(async () => (extraSignature ? `${await dataSignature(root)}#${await extraSignature(root).catch(() => "?")}` : await dataSignature(root)));
    const hit = last.get(root);
    if (hit && hit.sig === sig) return hit.value;
    const value = compute(root);
    last.set(root, { sig, value });
    value.catch(() => { if (last.get(root)?.value === value) last.delete(root); });
    return value;
  };
}
