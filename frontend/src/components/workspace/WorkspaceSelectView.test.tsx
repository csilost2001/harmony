import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StartersInfo, WorkspaceState } from "../../store/workspaceStore";

const navigateMock = vi.fn();
let state: WorkspaceState;
let starters: StartersInfo;
const getStartersMock = vi.fn(() => Promise.resolve(starters));
const openSampleMock = vi.fn((..._args: unknown[]) => Promise.resolve("ws-new"));

let locationState: unknown = null;
vi.mock("react-router-dom", () => ({
  useNavigate: () => navigateMock,
  useLocation: () => ({ pathname: "/workspace/select", search: "", hash: "", state: locationState, key: "t" }),
}));

vi.mock("../../mcp/mcpBridge", () => ({
  mcpBridge: {
    startWithoutEditor: vi.fn(),
    // 登録したときに、いまの状態 (つながっている) で 1 回呼ぶ (mcpBridge と同じ)
    onStatusChange: vi.fn((cb: (s: string) => void) => { cb("connected"); return () => {}; }),
  },
}));

vi.mock("../../store/workspaceStore", async () => {
  const actual = await vi.importActual<typeof import("../../store/workspaceStore")>("../../store/workspaceStore");
  return {
    ...actual,
    getState: vi.fn(() => state),
    subscribe: vi.fn(() => () => {}),
    loadWorkspaces: vi.fn(() => Promise.resolve()),
    openWorkspace: vi.fn(),
    getStarters: () => getStartersMock(),
    openSample: (...args: unknown[]) => openSampleMock(...args),
  };
});

vi.mock("./WorkspaceListView", () => ({
  AddWorkspaceDialog: () => <div data-testid="add-dialog-mock" />,
}));

vi.mock("./CreateWorkspaceDialog", () => ({
  CreateWorkspaceDialog: ({ location }: { location: string }) => <div data-testid="create-dialog-mock">{location}</div>,
}));

const { WorkspaceSelectView } = await import("./WorkspaceSelectView");

beforeEach(() => {
  navigateMock.mockReset();
  openSampleMock.mockClear();
  starters = {
    lockdown: false,
    samples: [
      { id: "retail", name: "リテール総合", recommended: true },
      { id: "diary", name: "日記アプリ", recommended: false },
    ],
    samplesUnavailable: null,
    createUnavailable: null,
    location: "~/harmony-workspaces",
  };
  state = {
    workspaces: [],
    active: null,
    lockdown: false,
    lockdownPath: null,
    loading: false,
    error: null,
  };
});

describe("WorkspaceSelectView", () => {
  it("shows workspace store errors after openWorkspace failure remounts the view", () => {
    state = {
      ...state,
      error: "ワークスペースの harmony.json が不正です",
    };

    render(<WorkspaceSelectView />);

    expect(screen.getByText(/harmony\.json が不正/)).toBeVisible();
  });

  it("URL で開いたワークスペースを断られて戻ってきたときは、その理由を出す (#1828)", () => {
    locationState = { openError: "このワークスペースは新しい保存の形 (保存の形 2) です。読み違えないよう断ります。" };
    try {
      render(<WorkspaceSelectView />);
      expect(screen.getByText(/新しい保存の形 \(保存の形 2\)/)).toBeVisible();
    } finally {
      locationState = null;
    }
  });

  it("does not show the e2e bypass sentinel as a user-facing error", () => {
    state = {
      ...state,
      error: "e2e bypass",
    };

    render(<WorkspaceSelectView />);

    expect(screen.queryByText("e2e bypass")).toBeNull();
  });

  it("hides open/create action in lockdown", () => {
    state = {
      ...state,
      lockdown: true,
      lockdownPath: "/locked/project",
    };

    render(<WorkspaceSelectView />);

    // 文言の変更に合わせた (#1782): 開く・作る・サンプルの入口を出さない
    expect(screen.queryByTestId("workspace-open-or-create")).toBeNull();
    expect(screen.queryByTestId("starter-create")).toBeNull();
    expect(screen.queryByTestId("starter-sample")).toBeNull();
    expect(screen.getByText(/固定中のため/)).toBeVisible();
  });

  it("サンプルは 1 回押すだけで複製して開き、ダッシュボードへ進む (勧めるサンプルが選ばれている)", async () => {
    render(<WorkspaceSelectView />);
    const open = await screen.findByTestId("starter-sample-open");
    expect(open).toHaveTextContent("リテール総合");
    expect(open).toHaveTextContent("同梱の原本は変わりません");
    // 作る前に、どこに作られるかを出す
    expect(open).toHaveTextContent("~/harmony-workspaces に複製して開きます");
    fireEvent.click(open);
    await waitFor(() => expect(openSampleMock).toHaveBeenCalledWith("retail", "new"));
    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith("/", { replace: true }));
  });

  it("ほかのサンプルを選んで開ける", async () => {
    render(<WorkspaceSelectView />);
    fireEvent.change(await screen.findByTestId("starter-sample-select"), { target: { value: "diary" } });
    fireEvent.click(screen.getByTestId("starter-sample-open"));
    await waitFor(() => expect(openSampleMock).toHaveBeenCalledWith("diary", "new"));
  });

  it("前に作った複製があれば「前のサンプルを続きから開く」を主にし、「新しく複製する」を横に置く", async () => {
    starters.samples[0].previous = { folder: "retail-2", location: "~/harmony-workspaces/retail-2", createdAt: "2026-12-24T00:00:00.000Z" };
    render(<WorkspaceSelectView />);
    const cont = await screen.findByTestId("starter-sample-continue");
    expect(cont).toHaveTextContent("前のサンプルを続きから開く");
    expect(cont).toHaveTextContent("retail-2");
    expect(screen.queryByTestId("starter-sample-open")).toBeNull();
    // 「新しく複製する」にも、複製先を (マウスを乗せなくても) 出す
    expect(screen.getByTestId("starter-sample-new")).toHaveTextContent("複製先: ~/harmony-workspaces");
    fireEvent.click(cont);
    await waitFor(() => expect(openSampleMock).toHaveBeenCalledWith("retail", "continue"));
    // 開いている最中は、二度押しできない
    expect(screen.getByTestId("starter-sample-new")).toBeDisabled();
  });

  it("前の複製があっても「新しく複製する」で新しい複製を作れる", async () => {
    starters.samples[0].previous = { folder: "retail-2", location: "~/harmony-workspaces/retail-2", createdAt: "2026-12-24T00:00:00.000Z" };
    render(<WorkspaceSelectView />);
    fireEvent.click(await screen.findByTestId("starter-sample-new"));
    await waitFor(() => expect(openSampleMock).toHaveBeenCalledWith("retail", "new"));
  });

  it("既定のフォルダに作れない (git のリポジトリの根など) ときは、複製・作成を押せず理由を出す。前の複製を続きから開くのは使える", async () => {
    starters = { ...starters, createUnavailable: "作る場所 (/workspaces/app) は、git のリポジトリの根です" };
    starters.samples[0].previous = { folder: "retail", location: "/x/retail", createdAt: "2026-12-24T00:00:00.000Z" };
    render(<WorkspaceSelectView />);
    expect(await screen.findByTestId("starter-create-unavailable")).toHaveTextContent("git のリポジトリの根");
    expect(screen.getByTestId("starter-sample-new")).toBeDisabled();
    expect(screen.getByTestId("starter-create")).toBeDisabled();
    expect(screen.getByTestId("starter-sample-continue")).toBeEnabled();
    fireEvent.change(screen.getByTestId("starter-sample-select"), { target: { value: "diary" } });
    expect(screen.getByTestId("starter-sample-open")).toBeDisabled();
  });

  it("同梱のサンプルが無い環境では、押せない理由を出す", async () => {
    starters = { ...starters, samples: [], samplesUnavailable: "このサーバには、同梱のサンプル (examples/) がありません" };
    render(<WorkspaceSelectView />);
    expect(await screen.findByTestId("starter-sample-unavailable")).toHaveTextContent("同梱のサンプル");
    expect(screen.getByTestId("starter-sample-open")).toBeDisabled();
  });

  it("複製に失敗したら、理由を出して、もう一度押せる", async () => {
    openSampleMock.mockRejectedValueOnce(new Error("~/harmony-workspaces に作れませんでした: 書き込む権限がありません (EACCES)"));
    render(<WorkspaceSelectView />);
    fireEvent.click(await screen.findByTestId("starter-sample-open"));
    expect(await screen.findByText(/書き込む権限がありません/)).toBeVisible();
    expect(navigateMock).not.toHaveBeenCalled();
    expect(screen.getByTestId("starter-sample-open")).toBeEnabled();
  });

  it("「新しいワークスペースを作る」に作られる場所を出し、押すと名前を入れる窓が開く。「場所を選んで開く」は道を選ぶ窓", async () => {
    render(<WorkspaceSelectView />);
    const create = await screen.findByTestId("starter-create");
    await waitFor(() => expect(create).toHaveTextContent("~/harmony-workspaces"));
    fireEvent.click(create);
    expect(screen.getByTestId("create-dialog-mock")).toHaveTextContent("~/harmony-workspaces");
    fireEvent.click(screen.getByTestId("workspace-open-or-create"));
    expect(screen.getByTestId("add-dialog-mock")).toBeInTheDocument();
  });
});
