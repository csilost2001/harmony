import { describe, it, expect } from "vitest";
import { externalChangeText, workspaceFormatUnsupportedText } from "./externalChangeNotice";

describe("外部更新の通知文", () => {
  it("1〜2 件は名前を並べ、3 件以上は「ほか N 件」にする", () => {
    expect(externalChangeText(["tables/orders.json"])).toBe("設計ファイルが外部で更新されました: tables/orders.json");
    expect(externalChangeText(["tables/a.json", "screens/b.json"])).toContain("tables/a.json、screens/b.json");
    expect(externalChangeText(["a.json", "b.json", "c.json", "d.json"])).toBe("設計ファイルが外部で更新されました: a.json、b.json ほか 2 件");
  });
  it("同じファイルの重複・.design.json は 1 件にまとめる", () => {
    expect(externalChangeText(["screens/s.json", "screens/s.design.json"])).toBe("設計ファイルが外部で更新されました: screens/s.json");
  });
});

describe("保存の形の印が、この版の知らないものに外で変わったときの通知文 (#1828)", () => {
  it("保存できなくなったことと、backend の文 (どうすればよいか) を出す", () => {
    const t = workspaceFormatUnsupportedText("このワークスペースは新しい保存の形 (保存の形 2) です。");
    expect(t).toContain("保存できなくなりました");
    expect(t).toContain("新しい保存の形 (保存の形 2)");
  });
  it("文が届かなくても、どうすればよいかを出す", () => {
    expect(workspaceFormatUnsupportedText("")).toContain("Harmony を新しくする");
  });
});

describe("URL で開いたワークスペースが、知らない保存の形で断られたときの知らせ (#1828)", () => {
  it("断りの文なら選択画面へ渡す文を返し、通知 (履歴) にも残す。ほかの失敗では何もしない", async () => {
    const { workspaceOpenRefusal } = await import("./externalChangeNotice");
    const toast = await import("./toast");
    toast.clearToastHistory();
    expect(workspaceOpenRefusal(new Error("id x のワークスペースが見つかりません"))).toBeNull();
    expect(toast.getToastHistory()).toHaveLength(0);
    expect(workspaceOpenRefusal(new Error("このワークスペースは新しい保存の形 (保存の形 2) です。この版の Harmony が読めるのは保存の形 1 までなので、読み違えないよう断ります。"))).toContain("新しい保存の形");
    expect(toast.getToastHistory()[0]?.kind).toBe("error");
    expect(toast.getToastHistory()[0]?.text).toContain("新しい保存の形");
  });
});
