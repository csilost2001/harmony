/** 画面フローの、保存前の配置 (画面とグループの位置) の写し。画面フローの編集 (FlowEditor.tsx) から分けた (#1611。行数の予算) */
import type { FlowProject } from "../types/flow";
import type { ScreenFlowPositions } from "../types/v3";

export function toScreenFlowPositionsPreview(project: FlowProject): Pick<ScreenFlowPositions, "positions"> {
  const positions: ScreenFlowPositions["positions"] = {};
  for (const screen of project.screens) {
    positions[screen.id] = screen.position;
  }
  for (const group of project.groups ?? []) {
    positions[group.id] = group.position;
  }
  return { positions };
}
