/**
 * ワークスペース (harmony.json + dataDir 配下の JSON) を読み、設計書の入力 (DesignDocInput) に組み立てる。
 * export-design-doc.mjs (HTML 出力) と check-design.mjs (要確認事項の検査) が共有する。
 */
import fs from "node:fs";
import path from "node:path";
import { COLLECTION_SPLIT_DEFS, DESIGN_CHECK_DEF, SCREEN_TRANSITIONS_DEF, assembleCollectionDoc, collectionStorageDocIssues, isCollectionSplit, mergeCollectionSources, partValueAt, withPartValue, CONVENTIONS_CATALOG_FILE, CONVENTIONS_DIR, conventionsStorageDocIssues, isConventionsSplit, mergeConventionsSources, ENTITY_LIST_DEFS, assembleEntityList, entityListStorageDocIssues, entryOfDoc, hasLegacyEntityLists, isEntityListsSplit, orderOfDoc, LAYOUT_COMPONENTS_DIR, LAYOUT_COMPONENTS_FILE, UnsupportedWorkspaceFormatError, assertWorkspaceFormat, dropBrokenFlowParts, layoutComponentStorageDocIssues, mergeLayoutComponentSources, parseCheckSettings, parseDocTemplate, sanitizeBusinessFlow, sanitizeProcessFlow, sanitizeReport, sanitizeScreen, sanitizeTable, summarizeOpenApi } from "@harmony/shared";

const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; } };
/** ファイルが無ければ null、あるのに読めない (JSON が壊れている) ときは例外 */
const readJsonStrict = (p) => {
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, "utf8"));
};

/**
 * 独自部品を 2 つの形 (layout-components.json / layout-components/<id>.json。#1801) から読んで、backend と同じ決まりでまとめる (読むだけ)。
 * @param {string} dataDir データフォルダ
 * @returns {ReturnType<typeof mergeLayoutComponentSources>}
 */
export function readLayoutComponentsFromDataDir(dataDir) {
  const readOne = (p) => { try { return { doc: JSON.parse(fs.readFileSync(p, "utf8")) }; } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; } };
  const singleFile = path.join(dataDir, LAYOUT_COMPONENTS_FILE);
  const dir = path.join(dataDir, LAYOUT_COMPONENTS_DIR);
  const single = fs.existsSync(singleFile) ? readOne(singleFile) : null;
  const files = fs.existsSync(dir) && fs.statSync(dir).isDirectory()
    ? fs.readdirSync(dir).filter((n) => n.endsWith(".json") && !n.startsWith(".")).sort().map((name) => ({ name, ...readOne(path.join(dir, name)) }))
    : null;
  return mergeLayoutComponentSources({ single, files });
}

/**
 * 規約を 2 つの形 (conventions/catalog.json / 1 件 1 ファイル conventions/<区分>/<キー>.json。#1830) から読んで、backend と同じ決まりでまとめる (読むだけ)。
 * 外の道具が規約を読むときは、catalog.json を直接読まずにこれを使う (どちらの形も同じに読める)
 * @param {string} dataDir データフォルダ
 * @param {boolean} split harmony.json の印が、規約を分けた形か (shared の isConventionsSplit)
 * @returns {ReturnType<typeof mergeConventionsSources>}
 */
export function readConventionsFromDataDir(dataDir, split) {
  const readOne = (p) => { try { return { doc: JSON.parse(fs.readFileSync(p, "utf8")) }; } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; } };
  const dir = path.join(dataDir, CONVENTIONS_DIR);
  const catalogFile = path.join(dir, CONVENTIONS_CATALOG_FILE);
  const catalog = fs.existsSync(catalogFile) ? readOne(catalogFile) : null;
  const files = [];
  if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
    for (const d of fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name).sort()) {
      for (const name of fs.readdirSync(path.join(dir, d)).filter((n) => n.endsWith(".json") && !n.startsWith(".")).sort()) files.push({ dir: d, name, ...readOne(path.join(dir, d, name)) });
    }
  }
  return mergeConventionsSources({ split, catalog, files });
}

/**
 * 画面の遷移・画面フローの配置・ER 図の配置 (#1831) を 2 つの形 (前の形のファイル / 1 件 1 ファイル) から読んで、backend と同じ決まりでまとめる (読むだけ)。
 * 外の道具が遷移・配置を読むときは、harmony.json の entities.screenTransitions・screen-flow-positions.json・er-layout.json を直接読まずにこれを使う
 * (どちらの形も同じに読める)
 * @param {string} dir ワークスペースのルート
 * @param {string} split 種類の名前 (screen-transitions・screen-flow-positions・er-layout・approvals・review-comments・generation・design-check・extension-steps など。#1832)
 * @param {any} [harmonyRaw] harmony.json の中身 (読んであれば。印を読む)
 * @returns {{ doc: any, issues: Array<object>, mode: string }} doc は前の形のファイルの形 (遷移は harmony.json の形)。無ければ null
 */
export function readCollectionFromWorkspace(dir, split, harmonyRaw) {
  const def = COLLECTION_SPLIT_DEFS.find((d) => d.split === split);
  if (!def) throw new Error(`知らない種類です: ${split}`);
  const harmony = harmonyRaw ?? readJson(path.join(dir, "harmony.json"));
  const dataDir = path.join(dir, harmony?.dataDir ?? "harmony");
  const readOne = (p) => { try { return { doc: JSON.parse(fs.readFileSync(p, "utf8")) }; } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; } };
  const singleFile = def.atRoot ? path.join(dir, "harmony.json") : path.join(dataDir, def.file);
  const single = def.atRoot ? { doc: harmony } : fs.existsSync(singleFile) ? readOne(singleFile) : null;
  const files = [];
  def.parts.forEach((p, i) => {
    const d = path.join(dataDir, ...p.dir.split("/"));
    if (!fs.existsSync(d) || !fs.statSync(d).isDirectory()) return;
    for (const name of fs.readdirSync(d).filter((n) => n.endsWith(".json") && !n.startsWith(".")).sort()) files.push({ part: i, name, ...readOne(path.join(d, name)) });
  });
  const merged = mergeCollectionSources(def, { split: isCollectionSplit(def, harmony), single, files });
  return { doc: assembleCollectionDoc(def, merged), issues: merged.issues, mode: merged.mode };
}

/** 独自部品を読んでまとめる。読めないファイル・両方の形・食い違いは problems に入れる (読めないファイルは error、ほかは警告) */
function loadLayoutComponents(dataDir, problems, warn) {
  const merged = readLayoutComponentsFromDataDir(dataDir);
  for (const i of layoutComponentStorageDocIssues(merged.issues)) {
    // 読めないファイルは、これまでどおりの文 (「… を読めない」) で読み込みの問題にする
    const unreadable = merged.issues.find((x) => x.message === i.message && (x.code === "single-unreadable" || x.code === "file-unreadable"));
    if (unreadable) { problems.push({ severity: "error", section: "読み込み", message: `${unreadable.file} を読めない (JSON が壊れている) ため設計書に含めません` }); warn(`警告: ${unreadable.file} を読めない (JSON が壊れている) ため設計書に含めません`); continue; }
    problems.push(i);
  }
  return merged.components;
}

/**
 * harmony.json を読み、一覧を持たない形 (印の split に entity-lists。#1829) なら、7 種類の一覧を各設計のファイルから作って entities に入れた写しを返す
 * (backend の readProject と同じ決まり。shared の assembleEntityList)。前の形はそのまま。harmony.json が読めなければ null。
 * 外の道具が一覧を読むときは、harmony.json の entities を直接読まずにこれを使う (どちらの形も同じに読める)
 * @param {string} dir ワークスペースのルート
 * @returns {{ harmony: any, issues: Array<object> } | null}
 */
export function readHarmonyWithEntityLists(dir) {
  const file = readJson(path.join(dir, "harmony.json"));
  if (!file || typeof file !== "object") return null;
  // 画面の遷移を 1 本 1 ファイルにした形 (#1831) では、遷移のファイルから entities.screenTransitions を作って入れる (backend の readProject と同じ)
  const transitionIssues = [];
  let harmony = file;
  if (isCollectionSplit(SCREEN_TRANSITIONS_DEF, file)) {
    const r = readCollectionFromWorkspace(dir, SCREEN_TRANSITIONS_DEF.split, file);
    const v = partValueAt(r.doc, SCREEN_TRANSITIONS_DEF.parts[0].path);
    if (v !== undefined) harmony = withPartValue(file, SCREEN_TRANSITIONS_DEF.parts[0].path, v);
    transitionIssues.push(...r.issues);
  }
  if (!isEntityListsSplit(harmony)) return { harmony, issues: [], transitionIssues };
  const dataDir = path.join(dir, harmony.dataDir ?? "harmony");
  const legacy = hasLegacyEntityLists(harmony);
  const entities = { ...(harmony.entities ?? {}) };
  const issues = [];
  for (const def of ENTITY_LIST_DEFS) {
    const seen = new Map();
    for (const d of def.dirs) {
      const abs = path.join(dataDir, d);
      if (!fs.existsSync(abs)) continue;
      for (const n of fs.readdirSync(abs).sort()) {
        if (!n.endsWith(".json") || n.startsWith(".") || n.endsWith(".design.json")) continue;
        const id = n.slice(0, -5);
        if (seen.has(id)) continue;
        const file = `${d}/${n}`;
        let doc;
        try { doc = JSON.parse(fs.readFileSync(path.join(abs, n), "utf8")); } catch { seen.set(id, { id, file, error: "JSON として読めません" }); continue; }
        if (!doc || typeof doc !== "object" || Array.isArray(doc)) { seen.set(id, { id, file, error: "オブジェクトではありません" }); continue; }
        seen.set(id, { id, file, entry: entryOfDoc(def, id, doc), order: orderOfDoc(def, doc) });
      }
    }
    const r = assembleEntityList(def, [...seen.values()], legacy && Array.isArray(entities[def.listKey]) ? entities[def.listKey] : null);
    entities[def.listKey] = r.list;
    issues.push(...r.issues);
  }
  if (legacy) issues.push({ severity: "warning", code: "both-forms", listKey: "screens", file: "harmony.json", message: "設計の一覧が harmony.json と各設計のファイルの両方にあります。読むのは続けますが、Harmony では一覧の保存と設計の保存・削除を断ります。designer__migrate_storage (npm run migrate:storage) で片付けてください" });
  return { harmony: { ...harmony, entities }, issues, transitionIssues };
}

let _version;
/** この Harmony の版 (ルートの package.json。断る文に入れる) */
function harmonyVersion() {
  if (_version === undefined) {
    try { _version = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", "..", "package.json"), "utf8")).version || undefined; } catch { _version = undefined; }
  }
  return _version;
}

/**
 * コマンド用: loadWorkspaceInput と同じ。この版が知らない保存の形のワークスペースなら、断る文を出して終了コード 2 で止まる (1 文字も書かない。#1828)
 * @param {string} dir
 * @param {(msg: string) => void} [warn]
 */
export function loadWorkspaceInputOrExit(dir, warn) {
  try {
    return loadWorkspaceInput(dir, warn);
  } catch (e) {
    if (e instanceof UnsupportedWorkspaceFormatError) { console.error(`読めません: ${e.message}`); process.exit(2); }
    throw e;
  }
}

/**
 * @param {string} dir ワークスペースのルート (harmony.json のあるディレクトリ)
 * @param {(msg: string) => void} warn 警告の出力先 (問題は `problems` にも入る)
 * @returns {{ input: object, counts: object, dataDir: string, problems: Array<{severity: string, section: string, message: string}> } | null} harmony.json が読めなければ null
 *   この版が知らない保存の形 (storageFormat)・スキーマの版なら UnsupportedWorkspaceFormatError を投げる (コマンドは loadWorkspaceInputOrExit を使う)
 *   problems: 設計書に載せられなかったもの (壊れた JSON は error、harmony.json に登録されていないファイルは warning)
 */
export function loadWorkspaceInput(dir, warn = console.warn) {
  const problems = [];
  const report = (severity, message) => { problems.push({ severity, section: "読み込み", message }); warn(`警告: ${message}`); };
  // 読めない (壊れた) ファイルは黙って捨てず、問題として返し、設計書に載らないことを伝える
  const listJson = (d, filter = () => true) =>
    fs.existsSync(d)
      ? fs.readdirSync(d).filter((f) => f.endsWith(".json") && filter(f)).sort().flatMap((f) => {
          const data = readJson(path.join(d, f));
          if (data === null) report("error", `${path.join(path.basename(d), f)} を読めない (JSON が壊れている) ため設計書に含めません`);
          return data === null ? [] : [data];
        })
      : [];
  /** 1 つのファイル (規約カタログなど)。無ければ null (問題にしない)、壊れていれば問題にして null */
  const readOptional = (p, label) => {
    try { return readJsonStrict(p); } catch { report("error", `${label} を読めない (JSON が壊れている) ため設計書に含めません`); return null; }
  };

  const rawHarmony = readJson(path.join(dir, "harmony.json"));
  if (!rawHarmony) return null;
  // この版が知らない保存の形 (storageFormat)・スキーマの版のワークスペースは、読み違えないよう、読む前に断る (#1828)
  assertWorkspaceFormat(rawHarmony, { harmonyVersion: harmonyVersion(), where: dir });
  // 一覧を持たない形 (#1829) は、各設計のファイルから一覧を作る (並び・番号は backend と同じ)。読めないファイルは下の listJson が知らせる
  const withLists = readHarmonyWithEntityLists(dir);
  const harmony = withLists?.harmony ?? rawHarmony;
  for (const i of entityListStorageDocIssues((withLists?.issues ?? []).filter((x) => x.code !== "file-unreadable"))) problems.push(i);
  const dataDir = path.join(dir, harmony.dataDir ?? "harmony");
  // 画面の遷移・図の配置の保存の形の指摘 (#1831。backend の点検と同じ。前の形は、1 件ずつのフォルダの片付け忘れだけ)
  for (const def of COLLECTION_SPLIT_DEFS) {
    const split = isCollectionSplit(def, rawHarmony);
    // 前の形は、片付け忘れの 1 件ずつのファイルだけを知らせる (前の形のファイルが読めないことは、ほかの点検が知らせる。backend の点検と同じ)
    const issues = def === SCREEN_TRANSITIONS_DEF && split ? (withLists?.transitionIssues ?? []) : readCollectionFromWorkspace(dir, def.split, rawHarmony).issues.filter((x) => split || x.code === "leftover-files");
    for (const i of collectionStorageDocIssues(issues)) problems.push(i);
  }

  // 画面は harmony.json の登録順に並べる
  const screensRaw = listJson(path.join(dataDir, "screens"), (f) => !f.includes(".design.") && !f.includes("puck"));
  const order = (harmony.entities?.screens ?? []).map((s) => s.id);
  const screens = [...screensRaw].sort((a, b) => {
    const ia = order.indexOf(a.id), ib = order.indexOf(b.id);
    return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
  });
  // 処理フロー・テーブルは、harmony.json の一覧の順に並べ、一覧に載っていないファイルも後ろに含める (ファイルが原本。
  // アプリの設計書ビューと同じ)。載っていないものは、一覧に載せるよう知らせるだけ (情報)。
  const pickRegistered = (all, registry, label, idOf) => {
    if (!Array.isArray(registry)) return all;
    const ids = registry.map((e) => e.id);
    const registered = ids.map((id) => all.find((x) => idOf(x) === id)).filter(Boolean);
    const extra = all.filter((x) => !ids.includes(idOf(x))).sort((a, b) => String(idOf(a)).localeCompare(String(idOf(b))));
    for (const u of extra) problems.push({ severity: "info", section: "読み込み", message: `${label}「${idOf(u)}」は harmony.json の一覧に載っていません (設計書・検査には含めました。アプリで保存すると一覧に載ります)` });
    return [...registered, ...extra];
  };
  const flows = pickRegistered(listJson(path.join(dataDir, "process-flows")), harmony.entities?.processFlows, "処理フロー", (f) => f.meta?.id);
  const tables = pickRegistered(listJson(path.join(dataDir, "tables")), harmony.entities?.tables, "テーブル", (t) => t.id);
  // 規約は 2 つの形 (catalog.json / 1 件 1 ファイル。#1830)。まとめ方は backend と同じ決まり (shared の mergeConventionsSources)
  let conventions;
  if (isConventionsSplit(rawHarmony)) {
    const merged = readConventionsFromDataDir(dataDir, true);
    conventions = merged.catalog;
    for (const i of conventionsStorageDocIssues(merged.issues)) problems.push(i);
  } else {
    conventions = readOptional(path.join(dataDir, "conventions", "catalog.json"), "conventions/catalog.json");
    const leftovers = readConventionsFromDataDir(dataDir, false);
    for (const i of conventionsStorageDocIssues(leftovers.issues.filter((x) => x.code === "leftover-files"))) problems.push(i);
  }
  // 独自部品は 2 つの形 (1 つのファイル layout-components.json / 1 件 1 ファイル layout-components/<id>.json。#1801)。
  // まとめ方 (両方あるとき・食い違い・並び) は backend と同じ決まり (shared の mergeLayoutComponentSources)
  const layoutComponents = loadLayoutComponents(dataDir, problems, warn);
  // プロジェクト共通の目録 (関数・秘密など。処理フローの目録の土台)。式の名前空間の生成が関数の目録を読む (#1648)
  const projectCatalogs = readOptional(path.join(dataDir, "catalogs", "external.json"), "catalogs/external.json");
  const businessFlows = listJson(path.join(dataDir, "business-flows"));
  const reports = listJson(path.join(dataDir, "reports"));

  // 汎用定義 (種類と名前つき。未使用の検出・影響分析が参照の走査に使う)
  const genericDefinitions = [];
  const genRoot = path.join(dataDir, "generic-definitions");
  if (fs.existsSync(genRoot)) {
    for (const kind of fs.readdirSync(genRoot, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name).sort()) {
      for (const g of listJson(path.join(genRoot, kind))) genericDefinitions.push({ ...g, kind });
    }
  }
  // ビュー定義 (カンバンの点検と生成が使う。#1636)
  const viewDefinitions = listJson(path.join(dataDir, "view-definitions")).filter((v) => v && typeof v.id === "string");
  // 点検の設定 (抑制・独自ルール)。読めない項目は捨てて、問題として知らせる
  const checkFile = path.join(dataDir, "design-check.json");
  let checkSettings;
  if (isCollectionSplit(DESIGN_CHECK_DEF, rawHarmony)) {
    // 1 件 1 ファイルの形 (#1832): 抑制・ルール 1 件ずつのファイルからまとめる (読めない 1 件のファイルは、上の保存の形の指摘が知らせる)
    const doc = readCollectionFromWorkspace(dir, DESIGN_CHECK_DEF.split, rawHarmony).doc;
    if (doc) {
      const parsed = parseCheckSettings(doc);
      checkSettings = parsed.settings;
      for (const m of parsed.problems) problems.push({ severity: "warning", section: "読み込み", message: `点検の設定: ${m}` });
    }
  } else if (fs.existsSync(checkFile)) {
    try {
      const parsed = parseCheckSettings(JSON.parse(fs.readFileSync(checkFile, "utf8")));
      checkSettings = parsed.settings;
      for (const m of parsed.problems) problems.push({ severity: "warning", section: "読み込み", message: `design-check.json: ${m}` });
    } catch { report("error", "design-check.json を読めない (JSON が壊れている) ため、抑制・独自ルールを適用しません"); }
  }
  // 設計書の体裁・改訂履歴 (document-template.json)。読めない項目は捨てて、問題として知らせる
  const templateFile = path.join(dataDir, "document-template.json");
  let template;
  if (fs.existsSync(templateFile)) {
    try {
      const parsed = parseDocTemplate(JSON.parse(fs.readFileSync(templateFile, "utf8")));
      template = parsed.template;
      for (const m of parsed.problems) problems.push({ severity: "warning", section: "読み込み", message: `document-template.json: ${m}` });
    } catch { report("error", "document-template.json を読めない (JSON が壊れている) ため、設計書の体裁・改訂履歴を適用しません"); }
  }
  // 外部システムの OpenAPI の定義 (ワークスペース内の JSON だけ。URL は取りに行かない)
  const externalSpecs = Object.create(null); // キーは設計の値。`__proto__` で Object.prototype を触らない
  for (const f of flows) {
    for (const e of Object.values(f.context?.catalogs?.externalSystems ?? {})) {
      const src = typeof e?.openApiSpec === "string" ? e.openApiSpec.trim() : "";
      if (!src || Object.hasOwn(externalSpecs, src)) continue;
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(src)) { externalSpecs[src] = { source: src, skipped: "url", operations: [] }; continue; }
      const root = path.resolve(dir);
      let real = null;
      try {
        const base = fs.realpathSync(root);
        for (const c of [path.resolve(dir, src), path.resolve(dataDir, src)]) {
          if (c !== root && !c.startsWith(root + path.sep)) continue; // 文字列として外を指す
          if (!fs.existsSync(c)) continue;
          const r = fs.realpathSync(c); // リンクをたどった先も、ワークスペースの中でなければ読まない
          if (r === base || r.startsWith(base + path.sep)) { real = r; break; }
        }
      } catch { real = null; }
      if (!real) { externalSpecs[src] = { source: src, error: "ファイルが見つかりません (ワークスペースの外は読みません)", operations: [] }; continue; }
      if (!/\.json$/i.test(real)) { externalSpecs[src] = { source: src, error: "JSON 形式の OpenAPI だけ読めます (YAML は照合していません)", operations: [] }; continue; }
      try {
        const st = fs.statSync(real);
        if (!st.isFile() || st.size > 5 * 1024 * 1024) { externalSpecs[src] = { source: src, error: st.isFile() ? "ファイルが大きすぎます (5 MB まで)" : "通常のファイルではありません", operations: [] }; continue; }
        externalSpecs[src] = summarizeOpenApi(src, JSON.parse(fs.readFileSync(real, "utf8")));
      } catch { externalSpecs[src] = { source: src, error: "JSON として読めません", operations: [] }; }
    }
  }

  // 一覧であるはずの項目が null や文字になっている書きかけの設計で、検査・設計書が落ちないよう、読める形にそろえる
  // (backend の designInput.ts と同じ。写しを直す。崩れはスキーマの検査が原本から知らせる。#1768)
  const cleanFlow = (f) => { const c = structuredClone(f); dropBrokenFlowParts(c); return sanitizeProcessFlow(c); };
  const input = {
    project: { name: harmony.meta?.name ?? path.basename(dir), description: harmony.meta?.description },
    ...(typeof harmony.techStack?.database?.type === "string" ? { database: harmony.techStack.database.type } : {}),
    screens: screens.map(sanitizeScreen),
    flows: flows.map(cleanFlow),
    tables: tables.map(sanitizeTable),
    transitions: harmony.entities?.screenTransitions ?? [],
    messages: conventions?.msg ?? {},
    layoutComponents,
    businessFlows: businessFlows.map(sanitizeBusinessFlow),
    reports: reports.map(sanitizeReport),
    roles: conventions?.role ?? {},
    permissions: conventions?.permission ?? {},
    limits: conventions?.limit ?? {},
    regex: conventions?.regex ?? {},
    db: conventions?.db ?? {},
    genericDefinitions,
    viewDefinitions,
    ...(checkSettings ? { checkSettings } : {}),
    ...(template ? { template } : {}),
    ...(Object.keys(externalSpecs).length ? { externalSpecs: { ...externalSpecs } } : {}),
    ...(projectCatalogs && typeof projectCatalogs === "object" && !Array.isArray(projectCatalogs) ? { projectCatalogs } : {}),
  };
  return { input, dataDir, problems, counts: { screens: screens.length, flows: flows.length, tables: tables.length, businessFlows: businessFlows.length, reports: reports.length } };
}
