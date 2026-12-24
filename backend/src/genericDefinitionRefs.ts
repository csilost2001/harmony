/**
 * 汎用定義 (名前で指す設計) への参照の見つけ方と書き換え方 (#1804。写す・名前を変える道具が使う)。
 *
 * 参照の形は 2 つ:
 * - 式の参照 `@<頭>.<名前>` (例: `@const.OrderConstants`・`@msg.stockShortage`)。頭は種類ごとに決まる (GENERIC_REF_PREFIX。
 *   docs/spec/process-flow-prefix-system.md 3 章。frontend/src/schemas/identifierScope.ts の組み込みの頭と同じ)
 * - 道の参照 `generic-definitions/<種類>/<名前>` (shared の genericDefinitionRefs と同じ形)
 *
 * どちらも、名前の後ろが名前の続きの文字 (英数字・_・-) でないときだけ当てる (`@const.Order` が `@const.OrderX` に当たらない)。
 * 名前と同じ文字列がほかの欄にそのまま入っている所 (式でも道でもない) は、別の意味のことがあるので、ここでは書き換えない。
 * 呼び出す側が「確かめきれない参照」として返す (exactValueMatches)。
 */

/** 汎用定義の種類 → 式の頭 (`@<頭>.<名前>`)。式で指さない種類 (db-function・global など) は無い */
export const GENERIC_REF_PREFIX: Readonly<Record<string, string>> = {
  message: "msg",
  "validation-rule": "validation",
  "application-rule": "rule",
  constants: "const",
  "domain-event": "event",
  "log-event": "logEvent",
  "log-config": "logConfig",
  "ui-behavior": "behavior",
  "data-contract": "contract",
  "domain-type": "type",
  "exception-type": "exception",
  "runtime-policy": "policy",
  "component-definition": "component",
  dialog: "dialog",
  "message-area": "messageArea",
  options: "options",
};

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** 1 つの文字列の中の、汎用定義 (種類 dk・名前 oldName) への参照を newName に替える。数も返す */
export function rewriteGenericRefsInText(text: string, dk: string, oldName: string, newName: string): { text: string; count: number } {
  let count = 0;
  const tail = "(?![A-Za-z0-9_-])";
  let out = text.replace(new RegExp(`generic-definitions/${escapeRe(dk)}/${escapeRe(oldName)}${tail}`, "g"), () => { count++; return `generic-definitions/${dk}/${newName}`; });
  const prefix = GENERIC_REF_PREFIX[dk];
  if (prefix) {
    out = out.replace(new RegExp(`@${escapeRe(prefix)}\\.${escapeRe(oldName)}${tail}`, "g"), () => { count++; return `@${prefix}.${newName}`; });
  }
  return { text: out, count };
}

export interface StringRewrite {
  /** 書き換えた場所 (JSON Pointer) */
  at: string;
  count: number;
}

const ptr = (tokens: Array<string | number>): string => tokens.map((t) => `/${String(t).replace(/~/g, "~0").replace(/\//g, "~1")}`).join("");

/**
 * 値の中の文字列を、入れ子の中まですべて fn で書き換えた写しを返す (fn は {text, count} を返す)。書き換えた場所も返す。
 * 欄の名前 (オブジェクトの鍵) は書き換えない
 */
export function rewriteStringsDeep(value: unknown, fn: (s: string) => { text: string; count: number }): { value: unknown; places: StringRewrite[]; total: number } {
  const places: StringRewrite[] = [];
  let total = 0;
  const walk = (v: unknown, at: Array<string | number>): unknown => {
    if (typeof v === "string") {
      const r = fn(v);
      if (r.count > 0) { places.push({ at: ptr(at), count: r.count }); total += r.count; return r.text; }
      return v;
    }
    if (Array.isArray(v)) return v.map((x, i) => walk(x, [...at, i]));
    if (isRecord(v)) {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) out[k] = walk(x, [...at, k]);
      return out;
    }
    return v;
  };
  const next = walk(value, []);
  return { value: next, places, total };
}

/** 値の中で、文字列がそのまま name と同じ所 (式・道でない参照かもしれない所。書き換えない) */
export function exactValueMatches(value: unknown, name: string, limit = 20): string[] {
  const out: string[] = [];
  const walk = (v: unknown, at: Array<string | number>): void => {
    if (out.length >= limit) return;
    if (typeof v === "string") { if (v === name) out.push(ptr(at)); return; }
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, [...at, i]));
    else if (isRecord(v)) for (const [k, x] of Object.entries(v)) walk(x, [...at, k]);
  };
  walk(value, []);
  return out;
}
