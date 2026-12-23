/** 試験用のパネル (DashboardView.layout.test)。空かどうかだけ知らせる */
import { useReportPanelEmpty } from "./panelEmpty";

export function makePanel(id: string, empties: ReadonlySet<string>) {
  return function TestPanel() {
    useReportPanelEmpty(empties.has(id));
    return <div data-testid={`panel-${id}`}>{id}</div>;
  };
}
