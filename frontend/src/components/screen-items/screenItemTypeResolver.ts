/**
 * 画面項目 type フィールド補完 Resolver (#1260 Phase 4)。
 *
 * primitive (string / number / ...) + fieldType extension (namespace:kind) を統合した候補を返す。
 * fieldKind の制約なし (常に active を返す) で、ScreenItemsView の type 列専用として使用する。
 * 基本の型は日本語の名前 (文字・整数…) で出し、設計データの名前 (string など) でも探せる (#1768 仕様 2.5。表で見るの「型」の列)。
 */

import type { Candidate, CompletionContext, Resolver } from "../../utils/reference-completer/types";
import { PRIMITIVE_TYPES } from "./internal/screenItemsConstants";

/** 基本の型の日本語の名前 (表で見る・右の詳細・一括変更で同じ。仕様 2.5) */
export const PRIMITIVE_TYPE_LABELS: Readonly<Record<string, string>> = { string: "文字", integer: "整数", number: "数値", date: "日付", datetime: "日時", boolean: "真偽", json: "JSON" };

/** 型の欄に打った文字 → 原本の型 (日本語の名前・設計データの名前のどちらでもよい。どちらでもなければ拡張の型の名前) */
export function parseTypeText(v: string): { primitive: string } | { extensionRef: string } | null {
  const t = v.trim();
  if (t === "") return null;
  const byLabel = Object.entries(PRIMITIVE_TYPE_LABELS).find(([, l]) => l === t)?.[0];
  if (byLabel) return { primitive: byLabel };
  if ((PRIMITIVE_TYPES as readonly string[]).includes(t)) return { primitive: t };
  return { extensionRef: t };
}

/** 原本の型 → 型の欄に出す文字 (基本の型は日本語の名前) */
export function typeText(type: unknown): string {
  if (typeof type === "string") return PRIMITIVE_TYPE_LABELS[type] ?? type;
  const o = type as { kind?: string; extensionRef?: string } | null;
  if (o?.kind === "extension") return o.extensionRef ?? "";
  return o?.kind ? (STRUCTURED_TYPE_LABELS[o.kind] ?? o.kind) : "";
}

/** 構造の型 (配列・オブジェクトなど) の名前。表では読むだけ (右の詳細の「データ」と同じ。仕様 2.2) */
export const STRUCTURED_TYPE_LABELS: Readonly<Record<string, string>> = { array: "配列", object: "オブジェクト", tableList: "一覧", tableRow: "一覧の行", file: "ファイル" };

/** 表の型の欄で直せない (構造の型) か */
export function isStructuredType(type: unknown): boolean {
  return typeof type === "object" && type !== null && (type as { kind?: string }).kind !== "extension";
}

/** 画面項目 type フィールド用補完 Resolver。primitive + fieldType extension を統合する。 */
export const screenItemTypeResolver: Resolver = {
  id: "screenItemType",

  match(value: string, _cursorPos: number, ctx: CompletionContext) {
    const lower = value.toLowerCase();

    const primitives: Candidate[] = (PRIMITIVE_TYPES as readonly string[]).map((t) => ({
      value: PRIMITIVE_TYPE_LABELS[t] ?? t,
      hint: t,
    }));

    const extensions: Candidate[] = [];
    const seen = new Set<string>();
    for (const ft of ctx.extensions?.fieldTypes ?? []) {
      if (ft.namespace) {
        const full = `${ft.namespace}:${ft.kind}`;
        if (!seen.has(full)) {
          seen.add(full);
          extensions.push({ value: full, hint: ft.label });
        }
      }
    }

    const all = [...primitives, ...extensions].filter((c) =>
      c.value.toLowerCase().includes(lower) ||
      (c.hint ?? "").toLowerCase().includes(lower),
    );

    // 今の値そのものが 1 つだけ当たる (もう決まっている) ときは、選ぶものが無いので出さない。
    // 欄に入っただけ (Tab) や、項目名から型を埋めたときに、候補が下の道具の帯を覆わないように (#1768)
    if (all.length === 1 && all[0].value === value) return { phase: "idle" };

    return {
      phase: "active",
      resolverId: "screenItemType",
      prefix: value,
      candidates: all,
      replaceLen: value.length,
    };
  },
};
