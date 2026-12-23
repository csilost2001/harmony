/**
 * `npm run check:design` (scripts/check-design.mjs) の端末の出力の形の試験 (#1785)。
 * この行を文字で読む道具があるため、次を見張る:
 *   - まとめの行は「要確認」を含み、続けて「エラー N / 警告 N」(言葉・空白・区切りとも今のまま)。--strict のあり・なし、0 件・1 件以上
 *   - 指摘の行は、空白のあとに「[」で始まる (「    [対象] 人向けの文」)
 *   - 人向けの文には、内部の ID と欄の道を出さない。位置と ID は、すぐ次の行 (「      位置: …」) に出す。
 *     同じ名前の項目が 2 つあっても、次の行の ID で直す所が 1 つに決まる
 *   - --json の指摘は message・detail・location を持つ
 * 使い方: node --test scripts/check-design.test.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.join(root, "scripts", "check-design.mjs");

/** 小さなワークスペースを作る。broken: 画面の項目 2 つ (同じ名前「電話番号」) を、テーブルに無い列に結ぶ */
function workspace(broken) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "check-design-test-"));
  const data = path.join(dir, "harmony");
  for (const d of ["screens", "tables", "process-flows"]) fs.mkdirSync(path.join(data, d), { recursive: true });
  fs.writeFileSync(path.join(dir, "harmony.json"), JSON.stringify({ schemaVersion: "v3", dataDir: "harmony", meta: { id: "t", name: "試験" }, entities: { screens: [{ id: "customer-edit" }], tables: [{ id: "customers" }], processFlows: [] } }));
  fs.writeFileSync(path.join(data, "tables", "customers.json"), JSON.stringify({
    id: "customers", name: "顧客", physicalName: "customers",
    columns: [{ id: "col-01", name: "顧客ID", physicalName: "id", dataType: "INTEGER", primaryKey: true }, { id: "col-02", name: "電話番号", physicalName: "phone", dataType: "VARCHAR", length: 20 }],
  }));
  const bind = (columnId) => ({ kind: "tableColumn", ref: { tableId: "customers", columnId } });
  fs.writeFileSync(path.join(data, "screens", "customer-edit.json"), JSON.stringify({
    id: "customer-edit", name: "顧客の編集", kind: "form", path: "/customers/edit",
    items: broken
      ? [{ id: "phone", label: "電話番号", type: "string", direction: "out", binding: bind("col-06") }, { id: "phone2", label: "電話番号", type: "string", direction: "out", binding: bind("col-07") }]
      : [{ id: "phone", label: "電話番号", type: "string", direction: "out", binding: bind("col-02") }],
    layout: { nodes: [{ id: "sec", type: "section", children: (broken ? ["phone", "phone2"] : ["phone"]).map((id) => ({ id: `f-${id}`, type: "field", itemRef: id })) }] },
  }));
  return dir;
}

const run = (dir, ...flags) => {
  const r = spawnSync(process.execPath, [script, dir, "--no-schema", ...flags], { cwd: root, encoding: "utf8" });
  if (process.env.CHECK_DESIGN_TEST_DEBUG) console.error(r.stdout);
  return { code: r.status, out: r.stdout, err: r.stderr };
};

const SUMMARY = /^ {2}要確認: エラー \d+ \/ 警告 \d+ \/ 情報 \d+/m;

for (const broken of [false, true]) {
  for (const strict of [false, true]) {
    test(`まとめの行の形 (${broken ? "1 件以上" : "0 件"}・--strict ${strict ? "あり" : "なし"})`, () => {
      const dir = workspace(broken);
      try {
        const r = run(dir, ...(strict ? ["--strict"] : []));
        const line = r.out.split("\n").find((l) => l.includes("要確認"));
        assert.ok(line, r.out);
        assert.match(line, SUMMARY);
        assert.match(line, /要確認: エラー \d+ \/ 警告 \d+/);
        if (broken) {
          assert.match(line, /^ {2}要確認: エラー 0 \/ 警告 2 \/ 情報 \d+/);
          assert.equal(r.code, strict ? 1 : 0);
        } else {
          assert.match(line, /^ {2}要確認: エラー 0 \/ 警告 0 \/ 情報 \d+/);
          assert.equal(r.code, 0);
        }
      } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    });
  }
}

test("指摘の行は空白のあとに「[」で始まり、人向けの文には ID と欄の道が無い。位置と ID はすぐ次の行で、同じ名前の項目でも直す所が 1 つに決まる", () => {
  const dir = workspace(true);
  try {
    const lines = run(dir).out.split("\n");
    const issueIdx = lines.map((l, i) => (/^ {4}\[画面 顧客の編集\]/.test(l) ? i : -1)).filter((i) => i >= 0);
    assert.equal(issueIdx.length, 2, lines.join("\n"));
    for (const i of issueIdx) {
      const human = lines[i];
      assert.match(human, /^ +\[/);
      assert.equal(human, "    [画面 顧客の編集] 項目「電話番号」の結びつき先の列が、テーブル「顧客」にありません");
      assert.doesNotMatch(human, /col-0\d|binding\.ref\.columnId|phone/);
      // すぐ次の行に、機械向けの文・欄の道・ID
      const where = lines[i + 1];
      assert.match(where, /^ {6}位置: /);
      assert.match(where, /binding\.ref\.columnId/);
    }
    // 2 つの指摘の人向けの文は同じでも、次の行で、項目の ID と列の ID が分かれる
    const a = lines[issueIdx[0] + 1], b = lines[issueIdx[1] + 1];
    assert.notEqual(a, b);
    assert.match(a, /itemId=phone\b/);
    assert.match(a, /columnId=col-06/);
    assert.match(b, /itemId=phone2\b/);
    assert.match(b, /columnId=col-07/);
    assert.match(a, /項目「phone」の結びつき先のカラム「col-06」が、テーブル「顧客」にありません \(binding\.ref\.columnId\)/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("--json の指摘は message (人向け)・detail (機械向け)・location (位置) を持つ", () => {
  const dir = workspace(true);
  try {
    const r = JSON.parse(run(dir, "--json").out);
    const issues = r.issues.filter((i) => i.section === "画面 顧客の編集");
    assert.equal(issues.length, 2);
    for (const i of issues) {
      assert.equal(typeof i.message, "string");
      assert.equal(typeof i.detail, "string");
      assert.equal(typeof i.location, "object");
      assert.equal(i.location.field, "binding.ref.columnId");
      assert.equal(i.location.ids.itemId.startsWith("phone"), true);
      assert.doesNotMatch(i.message, /col-0\d|binding\.ref/);
    }
    // 読み込みの問題などを含め、どの指摘も 3 つを持つ
    for (const i of r.issues) { assert.equal(typeof i.detail, "string"); assert.equal(typeof i.location, "object"); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("同梱のサンプルの全部の指摘 (情報も) で、人向けの文に欄の道・設計の中の位置が残っていない。どれも機械向けの文と位置を持つ", async () => {
  const { FIELD_PATH_RE, FIELD_PAREN_RE, POINTER_RE } = await import("@harmony/shared");
  const samples = ["retail", "realestate", "diary", "household-budget", "english-learning", "english-learning-tailwind"].map((d) => path.join(root, "examples", d));
  const r = spawnSync(process.execPath, [script, ...samples, "--json", "--info", "--no-schema"], { cwd: root, encoding: "utf8" });
  const results = JSON.parse(r.stdout);
  let n = 0;
  for (const res of results) {
    for (const i of res.issues) {
      n++;
      // 「」の中は設計に書いた値 (名前・キー) なので見ない
      const plain = i.message.replace(/「[^」]*」/g, "「」");
      for (const re of [FIELD_PATH_RE, FIELD_PAREN_RE, POINTER_RE]) assert.doesNotMatch(plain, re, `${res.name}: ${i.message}`);
      assert.equal(typeof i.detail, "string");
      assert.equal(typeof i.location, "object");
    }
  }
  assert.ok(n > 20, `指摘の数 ${n}`);
});
