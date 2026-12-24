/**
 * 一覧の行の「読めないファイル」の印 (#1829): 設計の一覧を各設計のファイルから作る形で、読めないファイルの行 (unreadable: true) にだけ出る。
 * 画面フローの組み立ても、行の印を画面の箱へ写す
 */
import { describe, it, expect, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { UnreadableMark } from "./UnreadableMark";
import { composeFlowProject } from "../../store/flowStore";
import type { Harmony } from "../../types/v3";

afterEach(() => cleanup());

describe("UnreadableMark", () => {
  it("unreadable: true の行にだけ「読めないファイル」を出す", () => {
    const { rerender } = render(<UnreadableMark item={{ id: "a", name: "a", unreadable: true }} />);
    expect(screen.getByRole("status").textContent).toContain("読めないファイル");
    rerender(<UnreadableMark item={{ id: "b", name: "b" }} />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("画面フローの組み立ては、読めない画面の印を写す (ほかの画面には付けない)", () => {
    const persisted = {
      schemaVersion: "v3", dataDir: "harmony", meta: { id: "p", uuid: "00000000-0000-4000-8000-000000000001", name: "p", createdAt: "2026-12-25T00:00:00.000Z", updatedAt: "2026-12-25T00:00:00.000Z" },
      entities: { screens: [{ id: "ok", no: 1, name: "読める", updatedAt: "2026-12-25T00:00:00.000Z" }, { id: "broken", no: 2, name: "broken", updatedAt: "2026-12-25T00:00:00.000Z", unreadable: true }] },
    } as unknown as Harmony;
    const fp = composeFlowProject(persisted, { positions: {}, transitions: {}, updatedAt: "2026-12-25T00:00:00.000Z" } as never);
    expect(fp.screens.map((s) => [s.id, s.unreadable ?? false])).toEqual([["ok", false], ["broken", true]]);
  });
});
