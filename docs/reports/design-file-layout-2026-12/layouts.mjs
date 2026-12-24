// 設計のファイルの分け方の案を、ワークスペースのファイルの写しに当てる (測るための写し。Harmony の保存の形は変えない)
//
// どの関数も「ワークスペースの根からの道 → 文字列」の Map を受け取り、案の形に写した新しい Map を返す。
// 返す Map の値は { text, from } で、from は「もとはどのファイルだったか」(ぶつかりを、もとのファイルごとに数えるため)。
// 案の形は docs/reports/design-file-layout-2026-12.md の「案」の章と同じ。

/** 一覧 (harmony.json) の項目のうち、設計のファイルから作る欄 (backend/src/registrySummaries.ts の DERIVED_SUMMARY_FIELDS と同じ) */
export const DERIVED_SUMMARY_FIELDS = {
  screens: ["updatedAt", "hasDesign"],
  tables: ["updatedAt", "columnCount"],
  processFlows: ["updatedAt", "actionCount", "notesCount", "screenId"],
  views: ["updatedAt"],
  viewDefinitions: ["updatedAt", "columnCount"],
  sequences: ["updatedAt"],
  pageLayouts: ["updatedAt", "regionCount", "assignmentCount", "hasProcessFlow", "hasDesign"],
};
/** 設計のファイルが 1 件 1 ファイルである種類 (一覧を持たない案で、一覧から消す) */
export const FILE_BACKED_LISTS = Object.keys(DERIVED_SUMMARY_FIELDS);

const isRec = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const json = (v) => `${JSON.stringify(v, null, 2)}\n`;
const parse = (t) => { try { return JSON.parse(t); } catch { return undefined; } };
/** ファイル名にできる名前 (id に / などがあるときの守り) */
const safe = (s) => String(s).replace(/[^A-Za-z0-9._-]/g, "_");

/** Map<道, 文字列> → Map<道, {text, from}> */
export function wrap(files) {
  const out = new Map();
  for (const [p, text] of files) out.set(p, { text, from: p });
  return out;
}

/** harmony.json の道ごとに、データのフォルダ (dataDir) を返す */
function workspaces(files) {
  const out = [];
  for (const [p, v] of files) {
    if (p !== "harmony.json" && !p.endsWith("/harmony.json")) continue;
    const h = parse(v.text);
    if (!isRec(h)) continue;
    const root = p === "harmony.json" ? "" : p.slice(0, -"harmony.json".length);
    out.push({ manifest: p, root, data: `${root}${typeof h.dataDir === "string" ? `${h.dataDir.replace(/\/$/, "")}/` : ""}` });
  }
  return out;
}

function editJson(files, p, fn) {
  const v = files.get(p);
  if (!v) return;
  const d = parse(v.text);
  if (d === undefined) return;
  const next = fn(d);
  files.set(p, { text: json(next ?? d), from: v.from });
}

/** 1 つのファイルを、いくつかのファイルに分ける (分けた先の from は、もとのファイル) */
function splitFile(files, p, fn) {
  const v = files.get(p);
  if (!v) return;
  const d = parse(v.text);
  if (d === undefined) return;
  const parts = fn(d);
  if (!parts) return;
  files.delete(p);
  for (const [np, val] of parts) files.set(np, { text: json(val), from: v.from });
}

// ── 案 ─────────────────────────────────────────────────────────────────

/** A. 一覧の写しの値 (更新日時・数など) と、ワークスペースの更新日時 (meta.updatedAt) を harmony.json に書かない */
export function noDerived(files) {
  for (const w of workspaces(files)) {
    editJson(files, w.manifest, (h) => {
      if (isRec(h.meta)) delete h.meta.updatedAt;
      if (isRec(h.entities)) {
        for (const [k, fields] of Object.entries(DERIVED_SUMMARY_FIELDS)) {
          const list = h.entities[k];
          if (Array.isArray(list)) for (const row of list) if (isRec(row)) for (const f of fields) delete row[f];
        }
      }
    });
  }
  return files;
}

/** A0. ワークスペースの更新日時 (harmony.json の meta.updatedAt) を、設計の直しでは進めない (保存の形は変えずにできる) */
export function noManifestTime(files) {
  for (const w of workspaces(files)) editJson(files, w.manifest, (h) => { if (isRec(h.meta)) delete h.meta.updatedAt; });
  return files;
}

/** B. 1 件 1 ファイルの種類の一覧を harmony.json に持たない (設計のファイルから読むときに作る)。A を含む */
export function noRegistry(files) {
  noDerived(files);
  for (const w of workspaces(files)) {
    editJson(files, w.manifest, (h) => {
      if (isRec(h.entities)) for (const k of FILE_BACKED_LISTS) delete h.entities[k];
    });
  }
  return files;
}

/**
 * C. 画面の遷移を、1 件 1 ファイル (<データ>/screen-transitions/<id>.json) にする。
 * いまの遷移の id は「tr-<空いている いちばん小さい番号>」なので、2 つの枝で足すと同じ id (同じファイル名) になる。
 * この案では、番号の id を「<遷移元>--<遷移先>」(同じ組が 2 つ目なら -2) に置き換えて写す (案: 新しい遷移の id を番号で振らない)
 */
export function splitTransitions(files) {
  for (const w of workspaces(files)) {
    const v = files.get(w.manifest);
    const h = v && parse(v.text);
    if (!isRec(h) || !isRec(h.entities) || !Array.isArray(h.entities.screenTransitions)) continue;
    const list = h.entities.screenTransitions;
    delete h.entities.screenTransitions;
    files.set(w.manifest, { text: json(h), from: v.from });
    const used = new Set();
    list.forEach((t, i) => {
      let id = isRec(t) && typeof t.id === "string" ? t.id : `transition-${i}`;
      if (/^tr-\d+$/.test(id) && isRec(t)) {
        const stem = `${t.sourceScreenId}--${t.targetScreenId}`;
        id = stem;
        for (let n = 2; used.has(id); n++) id = `${stem}-${n}`;
        t = { ...t, id };
      }
      used.add(id);
      files.set(`${w.data}screen-transitions/${safe(id)}.json`, { text: json(t), from: v.from });
    });
  }
  return files;
}

/**
 * D. 画面フロー・ER 図の配置を、1 件 1 ファイルにする。
 * 画面フロー: 画面 (とグループ) の座標を <データ>/screen-flow-positions/<id>.json に、遷移の線の付け所を …/transitions/<遷移の id>.json に
 * (空のものは作らない)。ファイルの更新日時は持たない。
 * ER 図: テーブルの座標を <データ>/er-layout/<テーブルの id>.json に。概念上の関連 (logicalRelations) は er-layout.json に残す
 */
export function splitPositions(files) {
  for (const w of workspaces(files)) {
    for (const name of ["screen-flow-positions", "er-layout"]) {
      splitFile(files, `${w.data}${name}.json`, (d) => {
        if (!isRec(d) || !isRec(d.positions)) return null;
        const out = Object.entries(d.positions).map(([id, pos]) => [`${w.data}${name}/${safe(id)}.json`, pos]);
        // 線の付け所が空の遷移は、ファイルを作らない (既定の付け所)
        if (isRec(d.transitions)) for (const [id, t] of Object.entries(d.transitions)) if (!isRec(t) || Object.keys(t).length) out.push([`${w.data}${name}/transitions/${safe(id)}.json`, t]);
        const { positions, transitions, updatedAt, ...rest } = d;
        void positions; void transitions; void updatedAt;
        if (Object.keys(rest).length) out.push([`${w.data}${name}.json`, rest]);
        return out;
      });
    }
  }
  return files;
}

/** E. 独自部品を 1 件 1 ファイル (<データ>/layout-components/<id>.json。#1801 の新しい形: order を 10 おき) にする */
export function splitLayoutComponents(files) {
  for (const w of workspaces(files)) {
    splitFile(files, `${w.data}layout-components.json`, (d) => {
      if (!isRec(d) || !Array.isArray(d.components)) return null;
      return d.components.map((c, i) => [`${w.data}layout-components/${safe(c?.id ?? i)}.json`, { version: 1, order: (i + 1) * 10, component: c }]);
    });
  }
  return files;
}

/** F. 規約を、1 件 1 ファイル (<データ>/conventions/<区分>/<キー>.json) にする。区分の外の欄は catalog.json に残す */
export function splitConventions(files) {
  for (const w of workspaces(files)) {
    const p = `${w.data}conventions/catalog.json`;
    const v = files.get(p);
    const d = v && parse(v.text);
    if (!isRec(d)) continue;
    const head = {};
    for (const [k, val] of Object.entries(d)) {
      if (isRec(val) && !["$schema"].includes(k)) {
        for (const [key, entry] of Object.entries(val)) files.set(`${w.data}conventions/${safe(k)}/${safe(key)}.json`, { text: json(entry), from: v.from });
      } else if (k !== "updatedAt") head[k] = val;
    }
    files.set(p, { text: json(head), from: v.from });
  }
  return files;
}

/** F2. 規約を、区分ごとのファイル (<データ>/conventions/<区分>.json) にする (F と比べるため) */
export function splitConventionsByCategory(files) {
  for (const w of workspaces(files)) {
    const p = `${w.data}conventions/catalog.json`;
    const v = files.get(p);
    const d = v && parse(v.text);
    if (!isRec(d)) continue;
    const head = {};
    for (const [k, val] of Object.entries(d)) {
      if (isRec(val)) files.set(`${w.data}conventions/${safe(k)}.json`, { text: json(val), from: v.from });
      else if (k !== "updatedAt") head[k] = val;
    }
    files.set(p, { text: json(head), from: v.from });
  }
  return files;
}

/** G. 拡張 (<データ>/extensions/*.json) を、種類ごと・1 件 1 ファイル (<データ>/extensions/<名前空間>/<種類>/<id>.json) にする */
export function splitExtensions(files) {
  for (const w of workspaces(files)) {
    for (const p of [...files.keys()]) {
      if (!p.startsWith(`${w.data}extensions/`) || !p.endsWith(".json") || p.slice(`${w.data}extensions/`.length).includes("/")) continue;
      const v = files.get(p);
      const d = parse(v.text);
      if (!isRec(d)) continue;
      const ns = typeof d.namespace === "string" ? d.namespace : p.split("/").pop().replace(/\..*$/, "");
      const head = {};
      for (const [k, val] of Object.entries(d)) {
        if (Array.isArray(val)) val.forEach((e, i) => files.set(`${w.data}extensions/${safe(ns)}/${k}/${safe(e?.id ?? e?.kind ?? e?.value ?? i)}.json`, { text: json(e), from: v.from }));
        else if (isRec(val) && k !== "$schema") for (const [key, e] of Object.entries(val)) files.set(`${w.data}extensions/${safe(ns)}/${k}/${safe(key)}.json`, { text: json(e), from: v.from });
        else head[k] = val;
      }
      files.set(p, { text: json(head), from: v.from });
    }
  }
  return files;
}

/** H. 設計のファイルの「書き込み」(authoring: マーカー・注記) を、本体の隣のファイル (<id>.authoring.json) にする */
export function splitAuthoring(files) {
  for (const w of workspaces(files)) {
    for (const p of [...files.keys()]) {
      if (!p.startsWith(w.data) || !p.endsWith(".json") || p.endsWith(".authoring.json")) continue;
      const v = files.get(p);
      const d = parse(v.text);
      if (!isRec(d) || !isRec(d.authoring)) continue;
      const a = d.authoring;
      delete d.authoring;
      files.set(p, { text: json(d), from: v.from });
      files.set(p.replace(/\.json$/, ".authoring.json"), { text: json(a), from: v.from });
    }
  }
  return files;
}

/** I. 処理フローを、処理 (action) ごとのファイル (<データ>/process-flows/<id>/<action の id>.json) と本体 (<id>/flow.json) にする */
export function splitFlowActions(files) {
  for (const w of workspaces(files)) {
    for (const p of [...files.keys()]) {
      const m = p.startsWith(`${w.data}process-flows/`) && p.match(/process-flows\/([^/]+)\.json$/);
      if (!m) continue;
      splitFile(files, p, (d) => {
        if (!isRec(d) || !Array.isArray(d.actions)) return null;
        const { actions, ...rest } = d;
        const base = `${w.data}process-flows/${m[1]}`;
        return [[`${base}/flow.json`, { ...rest, actionOrder: actions.map((a, i) => a?.id ?? `action-${i}`) }],
          ...actions.map((a, i) => [`${base}/${safe(a?.id ?? `action-${i}`)}.json`, a])];
      });
    }
  }
  return files;
}

/** J. 設計のファイル (データのフォルダの中) に、更新日時 (いちばん外の updatedAt と meta.updatedAt) を書かない */
export function noFileTimes(files) {
  for (const w of workspaces(files)) {
    for (const p of [...files.keys()]) {
      if (!p.startsWith(w.data) || !p.endsWith(".json")) continue;
      editJson(files, p, (d) => {
        if (!isRec(d)) return d;
        delete d.updatedAt;
        if (isRec(d.meta)) delete d.meta.updatedAt;
        return d;
      });
    }
  }
  return files;
}

/** K. 点検の設定 (design-check.json) の抑制と独自ルールを、1 件 1 ファイル (<データ>/design-check/<suppressions|rules>/<key>.json) にする */
export function splitDesignCheck(files) {
  for (const w of workspaces(files)) {
    splitFile(files, `${w.data}design-check.json`, (d) => {
      if (!isRec(d)) return null;
      const out = [];
      const rest = {};
      for (const [k, val] of Object.entries(d)) {
        if (Array.isArray(val)) val.forEach((e, i) => out.push([`${w.data}design-check/${k}/${safe(e?.key ?? e?.id ?? i)}.json`, e]));
        else rest[k] = val;
      }
      out.push([`${w.data}design-check.json`, rest]);
      return out;
    });
  }
  return files;
}

/** L. 運用の記録 (承認・レビューのスレッド・生成の記録) を、1 件 1 ファイル (<データ>/<approvals|review-comments|generation>/<鍵>.json) にする */
export function splitOpsRecords(files) {
  // 1 件の鍵 (ファイル名): 承認は設計の種類と id (同じ id の画面とテーブルを分ける)・スレッドは自分の id・生成の記録は基準と生成物の道
  const KEYS = {
    "approvals.json": ["items", (e) => `${e.kind}-${e.id}`],
    "review-comments.json": ["threads", (e) => e.id],
    "generation.json": ["outputs", (e) => `${e.base ?? "workspace"}-${e.path}`],
  };
  for (const w of workspaces(files)) {
    for (const [name, [listKey, keyOf]] of Object.entries(KEYS)) {
      splitFile(files, `${w.data}${name}`, (d) => {
        if (!isRec(d) || !Array.isArray(d[listKey])) return null;
        const dir = `${w.data}${name.replace(/\.json$/, "")}`;
        const { [listKey]: list, ...rest } = d;
        const out = list.map((e, i) => [`${dir}/${safe(isRec(e) ? keyOf(e) : `item-${i}`)}.json`, e]);
        out.push([`${w.data}${name}`, rest]);
        return out;
      });
    }
  }
  return files;
}

const pipe = (...fns) => (f) => fns.reduce((acc, fn) => fn(acc), f);
/** 勧める組 (効く順の上から: 一覧を持たない・配置・遷移・独自部品・規約・拡張・点検の設定・運用の記録) */
export const RECOMMENDED = pipe(noRegistry, splitPositions, splitTransitions, splitLayoutComponents, splitConventions, splitExtensions, splitDesignCheck, splitOpsRecords);

/** 案の一覧 (名前 → 写す関数)。並びは報告書の表と同じ */
export const LAYOUTS = {
  "いま": (f) => f,
  "A0 ワークスペースの更新日時を進めない": noManifestTime,
  "A 一覧の写しの値を書かない": noDerived,
  "B 一覧を持たない": noRegistry,
  "C 画面の遷移を 1 件 1 ファイル": splitTransitions,
  "D 画面フローの配置を 1 件 1 ファイル": splitPositions,
  "E 独自部品を 1 件 1 ファイル": splitLayoutComponents,
  "F 規約を 1 件 1 ファイル": splitConventions,
  "F2 規約を区分ごと": splitConventionsByCategory,
  "G 拡張を 1 件 1 ファイル": splitExtensions,
  "K 点検の設定を 1 件 1 ファイル": splitDesignCheck,
  "L 運用の記録を 1 件 1 ファイル": splitOpsRecords,
  "H マーカー・注記を隣のファイル": splitAuthoring,
  "I 処理フローを処理ごと": splitFlowActions,
  "J 設計のファイルに更新日時を書かない": noFileTimes,
  "勧める組 (B+C+D+E+F+G+K+L)": RECOMMENDED,
  "勧める組 + H + I": pipe(RECOMMENDED, splitAuthoring, splitFlowActions),
  "勧める組 + H + I + J": pipe(RECOMMENDED, splitAuthoring, splitFlowActions, noFileTimes),
};

/** 案を当てる (もとの Map は変えない) */
export function applyLayout(name, files) {
  const fn = LAYOUTS[name];
  if (!fn) throw new Error(`案が無い: ${name}`);
  return fn(wrap(files));
}
