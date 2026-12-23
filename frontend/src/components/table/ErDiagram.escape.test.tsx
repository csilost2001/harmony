/**
 * ER 図の「リレーション追加」の窓の Esc (#1762)。
 * 窓は Esc で閉じるようになったが、テーブルの候補の一覧 (探せる選択) が開いているときの Esc は、
 * 一覧だけを閉じ、窓は閉じない。日本語の変換中の Esc でも閉じない。
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { AddRelationModal } from "./ErDiagram";
import type { Table } from "../../types/v3";

vi.mock("../../mcp/mcpBridge", () => ({
  mcpBridge: { request: vi.fn(async () => null), onEvent: vi.fn(() => () => undefined), onBroadcast: vi.fn(() => () => undefined), onStatusChange: vi.fn(() => () => undefined), getStatus: vi.fn(() => "disconnected"), getSessionId: vi.fn(() => "me") },
}));

// 候補が多い (21 個以上) と、探せる選択 (一覧の開く入力欄) になる
const tables = Array.from({ length: 25 }, (_, i) => ({ id: `t${i}`, physicalName: `table_${i}`, name: `テーブル${i}`, columns: [] })) as unknown as Table[];

function open() {
  const onClose = vi.fn();
  render(<AddRelationModal tables={tables} onAdd={vi.fn()} onClose={onClose} />);
  return onClose;
}

describe("リレーション追加の窓の Esc (#1762)", () => {
  it("題を名前にした dialog になっている", () => {
    open();
    expect(screen.getByRole("dialog", { name: /リレーション追加/ }).getAttribute("aria-modal")).toBe("true");
  });

  it("候補の一覧が開いているときの Esc は、一覧だけを閉じる。次の Esc で窓を閉じる", () => {
    const onClose = open();
    const combo = screen.getByRole("combobox", { name: "参照元テーブル" });
    fireEvent.focus(combo);
    fireEvent.change(combo, { target: { value: "table_1" } });
    expect(screen.getByRole("listbox", { name: "参照元テーブルの候補" })).toBeTruthy();
    fireEvent.keyDown(combo, { key: "Escape" });
    expect(screen.queryByRole("listbox", { name: "参照元テーブルの候補" })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(combo, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("日本語の変換中の Esc では閉じず、メモに打った文字が残る", () => {
    const onClose = open();
    const memo = screen.getByPlaceholderText("例: 顧客は複数の注文を持つ") as HTMLInputElement;
    fireEvent.change(memo, { target: { value: "顧客はちゅうもん" } });
    fireEvent.keyDown(memo, { key: "Escape", isComposing: true });
    expect(onClose).not.toHaveBeenCalled();
    expect(memo.value).toBe("顧客はちゅうもん");
  });
});
