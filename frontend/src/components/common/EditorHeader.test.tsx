import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { EditorHeader } from "./EditorHeader";
import * as tabStore from "../../store/tabStore";

describe("EditorHeader", () => {
  it("最小構成で header がレンダリングされる", () => {
    render(<EditorHeader />);
    const header = screen.getByTestId("editor-header");
    expect(header).toBeInTheDocument();
    expect(header.className).toContain("editor-header-light");
  });

  it("variant='dark' でダーククラスが付与される", () => {
    render(<EditorHeader variant="dark" />);
    expect(screen.getByTestId("editor-header").className).toContain("editor-header-dark");
  });

  it("backLink を渡すと戻るボタンが出る", () => {
    const onClick = vi.fn();
    render(<EditorHeader backLink={{ label: "テーブル一覧", onClick }} />);
    const btn = screen.getByTestId("editor-header-back");
    expect(btn).toHaveTextContent("テーブル一覧");
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("backLink を渡さないと戻るボタンは出ない", () => {
    render(<EditorHeader />);
    expect(screen.queryByTestId("editor-header-back")).toBeNull();
  });

  it("title スロットが描画される", () => {
    render(<EditorHeader title={<span data-testid="t">タイトル</span>} />);
    expect(screen.getByTestId("t")).toBeInTheDocument();
  });

  it("centerTools スロットが描画される", () => {
    render(<EditorHeader centerTools={<div data-testid="center">中央</div>} />);
    expect(screen.getByTestId("center")).toBeInTheDocument();
  });

  it("undoRedo を渡すと Undo/Redo ボタンが出て、canUndo/canRedo=false で disabled になる", () => {
    const onUndo = vi.fn();
    const onRedo = vi.fn();
    render(
      <EditorHeader
        undoRedo={{ onUndo, onRedo, canUndo: false, canRedo: false }}
      />,
    );
    const undo = screen.getByTestId("editor-header-undo");
    const redo = screen.getByTestId("editor-header-redo");
    expect(undo).toBeDisabled();
    expect(redo).toBeDisabled();
  });

  it("canUndo/canRedo=true で有効化されクリックが届く", () => {
    const onUndo = vi.fn();
    const onRedo = vi.fn();
    render(
      <EditorHeader
        undoRedo={{ onUndo, onRedo, canUndo: true, canRedo: true }}
      />,
    );
    fireEvent.click(screen.getByTestId("editor-header-undo"));
    fireEvent.click(screen.getByTestId("editor-header-redo"));
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(onRedo).toHaveBeenCalledTimes(1);
  });

  it("undoRedo を渡さないと Undo/Redo は描画されない", () => {
    render(<EditorHeader />);
    expect(screen.queryByTestId("editor-header-undo-redo")).toBeNull();
  });

  it("extraRight スロットが描画される", () => {
    render(<EditorHeader extraRight={<span data-testid="extra">X</span>} />);
    expect(screen.getByTestId("extra")).toBeInTheDocument();
  });

  it("saveReset を渡すと「リセット」が出て、isDirty=true で押せる (保存は「編集中」の帯に一本化したので、ここには出さない)", () => {
    const onSave = vi.fn();
    const onReset = vi.fn();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(
      <EditorHeader
        saveReset={{ isDirty: true, isSaving: false, onSave, onReset }}
      />,
    );
    expect(screen.queryByTitle("保存 (Ctrl+S)")).toBeNull();
    const reset = screen.getByTitle("最後に保存した状態に戻す");
    expect(reset).not.toBeDisabled();
    fireEvent.click(reset);
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("saveReset を渡さないと SaveResetButtons は描画されない", () => {
    render(<EditorHeader />);
    expect(screen.queryByTitle("保存 (Ctrl+S)")).toBeNull();
  });

  describe("頁の見出し (crumbOf を渡したとき #1765)", () => {
    it("左に「区分 › 一覧 › 名前」のパンくずが出て、名前は見出し。一覧の名前を押すと、一覧のタブへ 1 回で戻る", () => {
      const spy = vi.spyOn(tabStore, "openTab").mockImplementation(() => undefined);
      render(<EditorHeader crumbOf="table" title={<span>carts</span>} />);
      const nav = screen.getByTestId("page-breadcrumb");
      expect(nav).toHaveTextContent("データ");
      expect(nav).toHaveTextContent("テーブル一覧");
      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("carts");
      fireEvent.click(screen.getByTestId("breadcrumb-link"));
      expect(spy).toHaveBeenCalledWith(expect.objectContaining({ type: "table-list", resourceId: "main" }));
      spy.mockRestore();
    });

    it("一覧・図の画面 (画面フローなど) は「区分 › 画面名」のあとに見出しを続ける", () => {
      render(<EditorHeader crumbOf="screen-flow" title={<span>リテール総合</span>} />);
      const nav = screen.getByTestId("page-breadcrumb");
      expect(nav).toHaveTextContent("画面");
      expect(nav).toHaveTextContent("画面フロー");
      // 頁の見出し (h1) は画面名。title は、その補足
      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("画面フロー");
      expect(screen.getByText("リテール総合")).toBeInTheDocument();
    });

    it("一覧の所を差し替えられる (汎用定義は種類ごとの一覧へ戻る)", () => {
      render(<EditorHeader crumbOf="generic-definition" crumbList={{ label: "メッセージ一覧", open: { type: "generic-definition-list", resourceId: "message", label: "メッセージ一覧" } }} title="E001" />);
      expect(screen.getByTestId("breadcrumb-link")).toHaveTextContent("メッセージ一覧");
    });

    it("閲覧中 / 編集開始などは、右の端 (ほかの操作・「… その他」より後ろ) に置く", () => {
      render(<EditorHeader crumbOf="table" title="t" extraRight={<button>参照元</button>} more={[{ key: "a", label: "ID を変更", onClick: vi.fn() }]} editMode={<button>編集開始</button>} />);
      const right = screen.getByTestId("editor-header").querySelector(".editor-header-right")!;
      const last = right.lastElementChild!;
      expect(last).toHaveAttribute("data-testid", "editor-header-edit");
      expect(last).toHaveTextContent("編集開始");
      expect(screen.getByTestId("page-more-open")).toBeInTheDocument();
    });
  });
});
