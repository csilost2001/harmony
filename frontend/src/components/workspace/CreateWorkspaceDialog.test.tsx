/**
 * 名前を入れるだけで新しいワークスペースを作る窓 (#1782)。
 * 作る前に場所を出す・作れない理由をその場で出す・失敗しても入れた名前を消さない・場所を選ぶ窓へ移れる。
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CreatePreview } from "../../store/workspaceStore";

const mocks = vi.hoisted(() => ({
  preview: vi.fn<(name: string) => Promise<CreatePreview>>(),
  create: vi.fn<(name: string) => Promise<string>>(),
}));

vi.mock("../../store/workspaceStore", () => ({
  previewCreateWorkspace: (name: string) => mocks.preview(name),
  createNamedWorkspace: (name: string) => mocks.create(name),
}));

const { CreateWorkspaceDialog } = await import("./CreateWorkspaceDialog");

function setup() {
  const onClose = vi.fn();
  const onCreated = vi.fn();
  const onPickLocation = vi.fn();
  render(<CreateWorkspaceDialog location="~/harmony-workspaces" onClose={onClose} onCreated={onCreated} onPickLocation={onPickLocation} />);
  return { onClose, onCreated, onPickLocation, input: screen.getByTestId("create-workspace-name") as HTMLInputElement };
}

beforeEach(() => {
  mocks.preview.mockReset();
  mocks.create.mockReset();
  mocks.preview.mockImplementation(async (name) => ({ ok: true, folder: name.replace(/\s+/g, "-"), displayName: name, location: `~/harmony-workspaces/${name.replace(/\s+/g, "-")}` }));
  mocks.create.mockResolvedValue("ws-1");
});

describe("新しいワークスペースを作る窓", () => {
  it("名前を入れる前から、作る場所を出す。名前を入れると、そのフォルダの場所になる", async () => {
    const { input } = setup();
    expect(screen.getByTestId("create-workspace-location")).toHaveTextContent("~/harmony-workspaces");
    expect(screen.getByTestId("create-workspace-submit")).toBeDisabled();
    fireEvent.change(input, { target: { value: "受注 管理" } });
    await waitFor(() => expect(screen.getByTestId("create-workspace-location")).toHaveTextContent("~/harmony-workspaces/受注-管理"));
    expect(screen.getByTestId("create-workspace-submit")).toBeEnabled();
  });

  it("作れない名前 (同じ名前・使えない文字) は、理由を出して押せない", async () => {
    mocks.preview.mockResolvedValue({ ok: false, reason: "同じ名前のフォルダ「keep」がすでにあります。別の名前にしてください", location: "~/harmony-workspaces/keep", exists: true });
    const { input } = setup();
    fireEvent.change(input, { target: { value: "keep" } });
    expect(await screen.findByTestId("create-workspace-problem")).toHaveTextContent("同じ名前");
    expect(screen.getByTestId("create-workspace-submit")).toBeDisabled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("Enter でも作って開く", async () => {
    const { input, onCreated } = setup();
    fireEvent.change(input, { target: { value: "受注管理" } });
    await waitFor(() => expect(screen.getByTestId("create-workspace-submit")).toBeEnabled());
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("ws-1"));
    expect(mocks.create).toHaveBeenCalledWith("受注管理");
  });

  it("打っている途中 (前の名前の確かめが残っている間) は作らない", async () => {
    const { input } = setup();
    fireEvent.change(input, { target: { value: "abc" } });
    await waitFor(() => expect(screen.getByTestId("create-workspace-submit")).toBeEnabled());
    fireEvent.change(input, { target: { value: "abcd" } });
    expect(screen.getByTestId("create-workspace-submit")).toBeDisabled();
  });

  it("作るのに失敗しても、入れた名前を残し、理由を出す", async () => {
    mocks.create.mockRejectedValue(new Error("~/harmony-workspaces に作れませんでした: 書き込む権限がありません (EACCES)"));
    const { input, onCreated } = setup();
    fireEvent.change(input, { target: { value: "受注管理" } });
    await waitFor(() => expect(screen.getByTestId("create-workspace-submit")).toBeEnabled());
    await act(async () => { fireEvent.click(screen.getByTestId("create-workspace-submit")); });
    expect(await screen.findByTestId("create-workspace-error")).toHaveTextContent("書き込む権限がありません");
    expect(input.value).toBe("受注管理");
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("「場所を選んで開く」で、道を選ぶ窓へ移る", () => {
    const { onPickLocation } = setup();
    fireEvent.click(screen.getByRole("button", { name: /場所を選んで開く/ }));
    expect(onPickLocation).toHaveBeenCalled();
  });
});
