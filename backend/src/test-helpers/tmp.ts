/**
 * 試験用の一時フォルダ (#1557 の 38)。決まった名前 (/tmp/__xxx_test など) は、並べて流した別の回・別の作業フォルダの回とぶつかる。
 * os.tmpdir() の下に、毎回違う名前で作る (mkdtemp)。終わったら rmTmp で消す。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** 毎回違う名前の一時フォルダを作って、そのパスを返す */
export const makeTmpDir = (label: string): string => fs.mkdtempSync(path.join(os.tmpdir(), `harmony-test-${label}-`));

/** 一時フォルダを消す (無くても失敗しない) */
export const rmTmp = (dir: string): void => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });

/** 作らずに「無いパス」だけが要るとき (作られないことを確かめる試験など): 毎回違う名前のパス */
export const unusedTmpPath = (label: string): string => path.join(os.tmpdir(), `harmony-test-${label}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
