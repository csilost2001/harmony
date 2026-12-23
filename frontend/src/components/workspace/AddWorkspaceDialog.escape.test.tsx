/**
 * ワークスペースの追加の窓の Esc (#1762)。
 * 窓は role="dialog" になり、ほかの窓と同じく Esc で閉じるようになった。打った文字をうっかり失わないよう、
 * 最近使ったものの候補の一覧が開いているときの Esc は一覧だけを閉じ、日本語の変換中の Esc では閉じない。
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// vi.mock factory は hoist されるので、内部で参照する mock は vi.hoisted で持ち上げる
const mocks = vi.hoisted(() => {
  const recentEntries = [
    { id: "ws-1", path: "/home/user/projects/diary", name: "Diary", lastOpenedAt: null },
    { id: "ws-2", path: "/home/user/projects/retail", name: "Retail", lastOpenedAt: null },
  ];
  const baseState = {
    workspaces: recentEntries,
    active: null,
    lockdown: false,
    lockdownPath: null,
    loading: false,
    error: null,
  };
  return {
    inspectWorkspaceMock: vi.fn(),
    getHostInfoMock: vi.fn(),
    openWorkspaceMock: vi.fn(),
    initAndOpenMock: vi.fn(),
    recentEntries,
    baseState,
  };
});


vi.mock("react-router-dom", () => ({
  useNavigate: () => vi.fn(),
}));

vi.mock("../../mcp/mcpBridge", () => ({
  mcpBridge: {
    onStatusChange: vi.fn(() => () => {}),
    request: vi.fn(),
  },
}));

// BackendFolderPicker は内部で browseFs (mcpBridge.request 経由) を呼ぶ。
// AddWorkspaceDialog のテストでは picker 内部までは検証しないので、軽量モックに差し替える。
vi.mock("./BackendFolderPicker", () => ({
  BackendFolderPicker: ({ onSelect, onClose }: { onSelect: (p: string) => void; onClose: () => void }) => (
    <div data-testid="picker-mock">
      <button data-testid="picker-mock-select" onClick={() => onSelect("/picked/path")}>select</button>
      <button data-testid="picker-mock-close" onClick={onClose}>close</button>
    </div>
  ),
}));

vi.mock("../../store/workspaceStore", async () => {
  const actual = await vi.importActual<typeof import("../../store/workspaceStore")>("../../store/workspaceStore");
  return {
    ...actual,
    getState: vi.fn(() => mocks.baseState),
    subscribe: vi.fn(() => () => {}),
    loadWorkspaces: vi.fn(),
    openWorkspace: mocks.openWorkspaceMock,
    inspectWorkspace: mocks.inspectWorkspaceMock,
    initAndOpen: mocks.initAndOpenMock,
    removeWorkspace: vi.fn(),
    getHostInfo: mocks.getHostInfoMock,
  };
});

import { AddWorkspaceDialog } from "./WorkspaceListView";

describe("ワークスペースの追加の窓の Esc (#1762)", () => {
  beforeEach(() => {
    mocks.getHostInfoMock.mockReset();
    mocks.getHostInfoMock.mockResolvedValue({ platform: "linux", homeDir: "/home/user", isWsl: false });
    mocks.inspectWorkspaceMock.mockReset();
    mocks.inspectWorkspaceMock.mockResolvedValue({ status: "notFound" });
  });

  function open() {
    const onClose = vi.fn();
    render(<AddWorkspaceDialog onClose={onClose} onAdded={() => {}} />);
    return { onClose, dialog: screen.getByRole("dialog", { name: "プロジェクトを開く / 作成" }), input: screen.getByTestId("workspace-path-input") as HTMLInputElement };
  }

  it("候補の一覧が開いているときの Esc は、一覧だけを閉じ、打った文字は残る。次の Esc で窓を閉じる", () => {
    const { onClose, dialog, input } = open();
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    fireEvent.change(input, { target: { value: "/home/user/projects/r" } });
    expect(screen.getByRole("listbox", { name: "最近使ったワークスペース" })).toBeTruthy();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("listbox", { name: "最近使ったワークスペース" })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(input.value).toBe("/home/user/projects/r");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("日本語の変換中の Esc では閉じない", () => {
    const { onClose, input } = open();
    fireEvent.change(input, { target: { value: "/home/user/しごと" } });
    fireEvent.keyDown(input, { key: "Escape", isComposing: true });
    expect(onClose).not.toHaveBeenCalled();
    expect(input.value).toBe("/home/user/しごと");
  });
});
