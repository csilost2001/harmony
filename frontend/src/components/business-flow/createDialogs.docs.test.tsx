/**
 * 業務フロー・帳票の作成の窓 (#1763 の指摘): 作るときだけの保存で断られた (同じ ID がすでにある) とき、
 * 窓が入れた仮の ID (「仮の ID を付ける」) のままなら次の番号で作り直し、利用者が打った ID なら、窓を開いたまま理由を出して打った内容を残す。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const h = vi.hoisted(() => ({ server: new Set<string>(), saved: [] as string[] }));
const exists = (id: string) => new Error(`[DOC_EXISTS] 「${id}」はすでにあります (別の場所で先に作られた可能性があります)`);
const saveImpl = async (doc: { id: string }) => { if (h.server.has(doc.id)) throw exists(doc.id); h.server.add(doc.id); h.saved.push(doc.id); return doc; };
const listImpl = async () => [...h.server].map((id) => ({ id, name: id, lanes: [], steps: [], sections: [] }));

vi.mock("../../store/businessFlowStore", () => ({
  buildDefaultBusinessFlow: (id: string, name: string) => ({ id, name, lanes: [], steps: [] }),
  deleteBusinessFlow: vi.fn(), errorText: (e: unknown) => String(e instanceof Error ? e.message : e),
  listBusinessFlows: () => listImpl(), saveBusinessFlow: (d: { id: string }) => saveImpl(d),
  useBusinessFlows: () => ({ flows: [], unreadable: [], loaded: true, reload: async () => {} }),
}));
vi.mock("../../store/reportStore", () => ({
  buildDefaultReport: (id: string, name: string) => ({ id, name, sections: [] }),
  deleteReport: vi.fn(), errorText: (e: unknown) => String(e instanceof Error ? e.message : e),
  listReports: () => listImpl(), saveReport: (d: { id: string }) => saveImpl(d),
  useReports: () => ({ flows: [], reports: [], unreadable: [], loaded: true, reload: async () => {} }),
}));
vi.mock("../../mcp/mcpBridge", () => ({ mcpBridge: { request: vi.fn(async () => null), onBroadcast: () => () => undefined, onStatusChange: () => () => undefined, onEvent: () => () => undefined, getStatus: () => "connected", startWithoutEditor: () => undefined, getSessionId: () => "s" } }));
vi.mock("../../hooks/useWorkspacePath", () => ({ useWorkspacePath: () => ({ wsPath: (p: string) => `/w/x${p}`, wsId: "x" }) }));
vi.mock("../../hooks/useLastEditors", () => ({ useLastEditors: () => new Map() }));
const navigate = vi.fn();
vi.mock("react-router-dom", async (orig) => ({ ...(await orig<typeof import("react-router-dom")>()), useNavigate: () => navigate }));

import { BusinessFlowListView } from "./BusinessFlowListView";
import { ReportListView } from "../report/ReportListView";

beforeEach(() => { h.server.clear(); h.saved.length = 0; navigate.mockReset(); });

const CASES = [
  { label: "業務フロー", View: BusinessFlowListView, open: "bf-add", name: "bf-add-name", submit: "bf-add-submit", prefix: "business-flow", route: "/business-flow/edit/" },
  { label: "帳票", View: ReportListView, open: "rp-add", name: "rp-add-name", submit: "rp-add-submit", prefix: "report", route: "/report/edit/" },
];

for (const c of CASES) {
  describe(`${c.label}の作成の窓`, () => {
    const openDialog = async (name: string) => {
      render(<MemoryRouter><c.View /></MemoryRouter>);
      fireEvent.click(await screen.findByTestId(c.open));
      fireEvent.change(screen.getByTestId(c.name), { target: { value: name } });
    };

    it("「仮の ID を付ける」の ID がほかの人に先に使われていたら、次の番号で作り直して開く (先の人の設計は残る)", async () => {
      await openDialog("犬種台帳");
      fireEvent.click(screen.getByTestId("entity-id-use-temporary"));
      expect((screen.getByTestId("entity-id-input") as HTMLInputElement).value).toBe(`${c.prefix}-001`);
      h.server.add(`${c.prefix}-001`); // ほかの人が同じ番号で先に作った
      await act(async () => { fireEvent.click(screen.getByTestId(c.submit)); });
      await waitFor(() => expect(navigate).toHaveBeenCalledWith(`/w/x${c.route}${c.prefix}-002`));
      expect(h.saved).toEqual([`${c.prefix}-002`]);
    });

    it("利用者が打った ID が先に使われていたら、ID を変えず、窓を開いたまま理由を出し、打った内容を残す", async () => {
      await openDialog("犬種台帳");
      fireEvent.change(screen.getByTestId("entity-id-input"), { target: { value: "dog-breeds" } });
      h.server.add("dog-breeds");
      await act(async () => { fireEvent.click(screen.getByTestId(c.submit)); });
      expect(await screen.findByTestId("create-dialog-error")).toHaveTextContent("ほかの人が先に作っています");
      expect((screen.getByTestId("entity-id-input") as HTMLInputElement).value).toBe("dog-breeds");
      expect((screen.getByTestId(c.name) as HTMLInputElement).value).toBe("犬種台帳");
      expect(navigate).not.toHaveBeenCalled();
      expect(h.saved).toEqual([]);
      // ID を直せば、理由は消える
      fireEvent.change(screen.getByTestId("entity-id-input"), { target: { value: "dog-breeds-2" } });
      expect(screen.queryByTestId("create-dialog-error")).toBeNull();
    });

    for (const how of ["キャンセル", "Esc", "枠の外"] as const) {
      it(`断られたあと、${how}で閉じて開き直すと、前の理由は残っていない (同じ ID のままでも)`, async () => {
        await openDialog("犬種台帳");
        fireEvent.change(screen.getByTestId("entity-id-input"), { target: { value: "dog-breeds" } });
        h.server.add("dog-breeds");
        await act(async () => { fireEvent.click(screen.getByTestId(c.submit)); });
        expect(await screen.findByTestId("create-dialog-error")).toBeInTheDocument();
        if (how === "キャンセル") fireEvent.click(screen.getByRole("button", { name: "キャンセル" }));
        else if (how === "Esc") fireEvent.keyDown(screen.getByTestId(c.name), { key: "Escape" });
        else fireEvent.click(document.querySelector(".bfe-modal-overlay")!);
        await waitFor(() => expect(screen.queryByTestId(c.name)).toBeNull());
        fireEvent.click(screen.getByTestId(c.open));
        // 打った ID は残っている (窓を閉じても打ち直さなくてよい) が、前に断られた理由は出さない
        expect((screen.getByTestId("entity-id-input") as HTMLInputElement).value).toBe("dog-breeds");
        expect(screen.queryByTestId("create-dialog-error")).toBeNull();
      });
    }
  });
}
