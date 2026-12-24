// 3 つのファイルの写し (元・こちら・あちら) を、使い捨ての git のリポジトリで取り込み (git merge-tree)、ぶつかったファイルを返す
//
// 使うのは git の 3 方向の取り込みそのもの (既定の取り込み方。merge driver などの設定は使わない)。
// ぶつかった道は、案で分けたあとの道と、もとのファイル (from) の両方で返す。

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

export class MergeRepo {
  constructor(dir) {
    this.dir = dir ?? fs.mkdtempSync(path.join(os.tmpdir(), "design-layout-merge-"));
    this.blobs = new Map();
    if (!fs.existsSync(path.join(this.dir, "HEAD"))) this.git(["init", "--quiet", "--bare"]);
  }

  git(args, opts = {}) {
    return execFileSync("git", args, {
      cwd: this.dir, encoding: "utf-8", maxBuffer: 1 << 28,
      env: { ...process.env, GIT_DIR: this.dir, GIT_AUTHOR_NAME: "m", GIT_AUTHOR_EMAIL: "m@example.invalid", GIT_COMMITTER_NAME: "m", GIT_COMMITTER_EMAIL: "m@example.invalid", GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z", ...(opts.env ?? {}) },
      input: opts.input,
      stdio: ["pipe", "pipe", "pipe"],
    });
  }

  blob(text) {
    const k = crypto.createHash("sha1").update(text).digest("hex");
    let sha = this.blobs.get(k);
    if (!sha) { sha = this.git(["hash-object", "-w", "--stdin"], { input: text }).trim(); this.blobs.set(k, sha); }
    return sha;
  }

  /** Map<道, {text}> → commit の sha */
  commit(files, parents = []) {
    const index = path.join(this.dir, `index-${process.pid}-${crypto.randomBytes(4).toString("hex")}`);
    try {
      const lines = [...files].map(([p, v]) => `100644 blob ${this.blob(v.text)}\t${p}`).join("\n");
      this.git(["update-index", "--add", "--index-info"], { input: `${lines}\n`, env: { GIT_INDEX_FILE: index } });
      const tree = this.git(["write-tree"], { env: { GIT_INDEX_FILE: index } }).trim();
      return this.git(["commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-m", "x"]).trim();
    } finally {
      fs.rmSync(index, { force: true });
    }
  }

  /** 取り込む。{ clean, conflicts: [道], tree } */
  merge(baseSha, oursSha, theirsSha) {
    try {
      const out = this.git(["merge-tree", "--write-tree", "--name-only", "--no-messages", `--merge-base=${baseSha}`, oursSha, theirsSha]);
      return { clean: true, conflicts: [], tree: out.split("\n")[0].trim() };
    } catch (e) {
      if (e.status !== 1) throw e;
      const lines = String(e.stdout).split("\n").filter(Boolean);
      return { clean: false, conflicts: [...new Set(lines.slice(1))], tree: lines[0] };
    }
  }

  /** 木の中のファイルを読む (Map<道, 文字列>) */
  read(tree) {
    const out = new Map();
    const ls = this.git(["ls-tree", "-r", "-z", tree]).split("\0").filter(Boolean);
    for (const row of ls) {
      const [meta, p] = row.split("\t");
      const sha = meta.split(" ")[2];
      out.set(p, this.git(["cat-file", "blob", sha]));
    }
    return out;
  }

  dispose() { fs.rmSync(this.dir, { recursive: true, force: true }); }
}

/** 取り込んだあとの harmony.json で、同じ番号 (no)・同じ id が 2 つになった一覧 (文字ではぶつからない、中身のぶつかり) */
export function semanticClashes(mergedFiles) {
  const out = [];
  for (const [p, text] of mergedFiles) {
    if (!(p === "harmony.json" || p.endsWith("/harmony.json"))) continue;
    let h;
    try { h = JSON.parse(text); } catch { out.push(`${p}: JSON として読めない`); continue; }
    for (const [k, list] of Object.entries(h?.entities ?? {})) {
      if (!Array.isArray(list)) continue;
      const seen = (key) => { const m = new Map(); for (const r of list) if (r && r[key] !== undefined) m.set(r[key], (m.get(r[key]) ?? 0) + 1); return [...m].filter(([, n]) => n > 1).map(([v]) => v); };
      for (const v of seen("no")) out.push(`${p} の ${k}: 番号 ${v} が 2 つ`);
      for (const v of seen("id")) out.push(`${p} の ${k}: id ${v} が 2 つ`);
    }
  }
  for (const [p, text] of mergedFiles) {
    if (p.endsWith(".json") && /^(<<<<<<<|=======|>>>>>>>)/m.test(text)) out.push(`${p}: ぶつかりの印が残っている`);
  }
  return out;
}
