/**
 * 画面フロー (編集セッションの種類 `flow`) が保存で書き戻す `harmony.json` の部分の写し (#1775)。
 *
 * 画面フローの保存は、画面の一覧・画面のまとまり・画面の遷移と、テーブル・処理フロー・シーケンス・ビューの一覧を、
 * 画面フローが持つ内容で `harmony.json` に書き戻す (frontend の `decomposeFlowProject`)。そのため、編集中に AI などが
 * 画面やテーブルを足す・名前を変えると、保存で黙って消えうる。
 *
 * `harmony.json` は、ほかの設計の保存のたびに一覧の要約 (更新日時など) が書き換わるので、ファイルの中身を丸ごと比べると
 * 余計な確認が増える。そこで、画面フローが書き戻す項目だけを「キー → 値」に写し、3 方向で比べる:
 * 元 (編集を始めた・読み直した・保存したとき) から今までに変わったキーのうち、これから書く中身 (セッションの中身) が
 * 今の値と違うもの (= 保存で元に戻してしまうもの) があれば、上書き確認にする。画面フロー自身が作った画面などは、
 * 書く中身にも入っているので、確認にならない。
 * 一覧の要約 (名前以外の更新日時・列の数など) は、設計のファイルから作り直せるので比べない。
 */
export type FlowProjection = Record<string, string>;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isRecord) : []);
const val = (v: unknown): unknown => (v === undefined || v === "" ? null : v);
const LIST_KINDS = ["tables", "processFlows", "sequences", "views"] as const;

function put(out: FlowProjection, key: string, value: unknown): void {
  out[key] = JSON.stringify(value);
}

/** `harmony.json` から */
export function projectionFromHarmony(harmony: unknown): FlowProjection {
  const out: FlowProjection = {};
  const h = isRecord(harmony) ? harmony : {};
  const e = isRecord(h.entities) ? h.entities : {};
  put(out, "meta:name", val(isRecord(h.meta) ? h.meta.name : undefined));
  for (const s of arr(e.screens)) {
    put(out, `screen:${String(s.id)}`, { name: val(s.name), kind: val(s.kind), path: val(s.path), purpose: val(s.purpose), pageLayoutId: val(s.pageLayoutId), groupId: val(s.groupId) });
  }
  for (const g of arr(e.screenGroups)) put(out, `group:${String(g.id)}`, { name: val(g.name), color: val(g.color) });
  for (const t of arr(e.screenTransitions)) {
    put(out, `edge:${String(t.id)}`, { source: val(t.sourceScreenId), target: val(t.targetScreenId), label: val(t.label), trigger: val(t.trigger) });
  }
  for (const k of LIST_KINDS) for (const x of arr(e[k])) put(out, `${k}:${String(x.id)}`, true);
  return out;
}

/** 画面フローの編集セッションの中身 (frontend の FlowProject) から。形が違えば null (比べられない) */
export function projectionFromFlowPayload(payload: unknown): FlowProjection | null {
  if (!isRecord(payload) || !Array.isArray(payload.screens)) return null;
  const out: FlowProjection = {};
  put(out, "meta:name", val(payload.name));
  for (const s of arr(payload.screens)) {
    put(out, `screen:${String(s.id)}`, { name: val(s.name), kind: val(s.kind), path: val(s.path), purpose: val(s.purpose), pageLayoutId: val(s.pageLayoutId), groupId: val(s.groupId) });
  }
  for (const g of arr(payload.groups)) put(out, `group:${String(g.id)}`, { name: val(g.name), color: val(g.color) });
  for (const t of arr(payload.edges)) {
    put(out, `edge:${String(t.id)}`, { source: val(t.source), target: val(t.target), label: val(t.label), trigger: val(t.trigger) });
  }
  for (const k of LIST_KINDS) for (const x of arr(payload[k])) put(out, `${k}:${String(x.id)}`, true);
  return out;
}

/**
 * 元から今までに変わったキーのうち、書く中身で元に戻してしまうもの (= 黙って消える外の変更)。
 * 書く中身が分からないときは、変わったキーをすべて返す (確認を出す側)
 */
export function undoneExternalChanges(base: FlowProjection, current: FlowProjection, payload: FlowProjection | null): string[] {
  const keys = new Set([...Object.keys(base), ...Object.keys(current)]);
  const out: string[] = [];
  for (const k of keys) {
    if (base[k] === current[k]) continue;
    if (payload && payload[k] === current[k]) continue;
    out.push(k);
  }
  return out.sort();
}
