/** 画面項目のイベント効果 (effects) の初期値を作る関数。ScreenItemsView から #1611 で分けた。 */
import type { ScreenItemEventEffect, Identifier } from "../../types/v3";

/**
 * kind 変更時に安全な初期値を返す (#1283)。
 * kind 変更時は必ずこの関数で新規生成し、既存 field は捨てる。
 */
export function defaultEffectFor(kind: ScreenItemEventEffect["kind"]): ScreenItemEventEffect {
  switch (kind) {
    case "clear":
    case "refreshList":
      return { kind, target: "" as Identifier };
    case "setReadonly":
    case "setEnabled":
    case "setVisible":
      return { kind, target: "" as Identifier, value: false };
    case "setOptions":
      return { kind, target: "" as Identifier, value: "" };
    case "showDialog":
    case "setMessage":
      return { kind, target: "" };
    case "applyAjaxResult":
      return { kind, mapping: {} };
  }
}
