import { describe, expect, it } from "vitest";
import { errorMessage, loadFailureText, projectImportFailureText } from "./errorText";

describe("errorText (利用者に見せる失敗の文)", () => {
  it("errorMessage: Error の文をそのまま。先頭の「Error:」「TypeError:」は外す。理由が無ければ空", () => {
    expect(errorMessage(new Error("タイムアウト"))).toBe("タイムアウト");
    expect(errorMessage("Error: 読めません")).toBe("読めません");
    expect(errorMessage("TypeError: x is not a function")).toBe("x is not a function");
    expect(errorMessage(null)).toBe("");
    expect(errorMessage(undefined)).toBe("");
    // 文の途中の「Error:」は外さない
    expect(errorMessage("保存の Error: 権限")).toBe("保存の Error: 権限");
  });

  it("loadFailureText: 接続できないときだけ、接続の案内を出す。ほかの失敗には、原因 (詳しく) だけ", () => {
    const offline = loadFailureText("設計を検査", new Error("tableStore: backend が初期化されていません (wsBridge 未接続)"));
    expect(offline).toContain("設計を検査できませんでした。サーバにつながっているか確かめて、ページを読み込み直してください");
    const broken = loadFailureText("設計を検査", new Error("flow.steps is not iterable"));
    expect(broken).toContain("設計を検査できませんでした (詳しく: flow.steps is not iterable)");
    expect(broken).not.toContain("サーバにつながっているか");
    expect(loadFailureText("最近の編集を取得", null)).toBe("最近の編集を取得できませんでした。ページを読み込み直しても変わらなければ、「詳しく」の内容を確かめてください");
  });

  it("projectImportFailureText: JSON として読めないファイルには、選び直しの案内。ほかは原文", () => {
    let syntax: unknown;
    try { JSON.parse("{ x"); } catch (e) { syntax = e; }
    expect(projectImportFailureText(syntax)).toMatch(/^ファイルを読めませんでした。Harmony の画面フローから書き出した JSON ファイルを選んでください \(詳しく: /);
    expect(projectImportFailureText(new Error("不正なプロジェクトファイルです"))).toBe("不正なプロジェクトファイルです。Harmony の画面フローから書き出した JSON ファイルを選んでください");
    expect(projectImportFailureText(new Error("保存できませんでした"))).toBe("保存できませんでした");
  });
});
