/**
 * 一覧の見出しが「○○一覧」にそろっていて、各一覧の画面がそれを使う (#1763)。
 * 見出しは listTitles.ts の 1 か所。画面の文を直接書き換えて、ばらばらに戻らないように、各一覧の画面のソースも見る。
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { LIST_TITLES } from "./listTitles";

const ROOT = path.resolve(__dirname, "..");
const LIST_VIEWS: Record<keyof typeof LIST_TITLES, string> = {
  screen: "flow/ScreenListView.tsx",
  gadget: "gadget/GadgetListView.tsx",
  pageLayout: "page-layout/PageLayoutListView.tsx",
  table: "table/TableListView.tsx",
  processFlow: "process-flow/ProcessFlowListView.tsx",
  businessFlow: "business-flow/BusinessFlowListView.tsx",
  report: "report/ReportListView.tsx",
  sequence: "sequence/SequenceListView.tsx",
  view: "view/ViewListView.tsx",
  viewDefinition: "view-definition/ViewDefinitionListView.tsx",
  workspace: "workspace/WorkspaceListView.tsx",
};

describe("一覧の見出し", () => {
  it("どれも「○○一覧」", () => {
    for (const t of Object.values(LIST_TITLES)) expect(t).toMatch(/^.+一覧$/);
    expect(LIST_TITLES.screen).toBe("画面一覧");
    expect(LIST_TITLES.table).toBe("テーブル一覧");
    expect(LIST_TITLES.processFlow).toBe("処理フロー一覧");
  });
  it("各一覧の画面は、見出しを LIST_TITLES から読む (古い見出しの文が残っていない)", () => {
    for (const [key, file] of Object.entries(LIST_VIEWS)) {
      const src = fs.readFileSync(path.join(ROOT, file), "utf-8");
      expect(src, file).toContain(`LIST_TITLES.${key}`);
    }
    const all = Object.values(LIST_VIEWS).map((f) => fs.readFileSync(path.join(ROOT, f), "utf-8")).join("\n");
    for (const old of ["/> テーブル設計書", "/>処理フロー定義\n", "/> シーケンス定義\n", "/> ビュー定義\n"]) expect(all).not.toContain(old);
  });
});
