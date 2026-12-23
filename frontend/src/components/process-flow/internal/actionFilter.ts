import type { ActionDefinition } from "../../../types/v3";
import { getActionTriggerLabel } from "./actionTriggerConstants";

/** 検索の文字に合うアクション (名前・契機の名前・契機の値) */
export function filterActions(actions: readonly ActionDefinition[], query: string): ActionDefinition[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...actions];
  return actions.filter((a) => a.name.toLowerCase().includes(q)
    || getActionTriggerLabel(a.trigger).toLowerCase().includes(q)
    || String(a.trigger).toLowerCase().includes(q));
}
