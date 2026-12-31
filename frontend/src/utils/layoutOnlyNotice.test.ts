import { describe, expect, it } from "vitest";
import { layoutOnlyToastText } from "./layoutOnlyNotice";

describe("並びだけの変更の知らせ (#1847)", () => {
  it("ファイルと数を出し、無ければ出さない", () => {
    const t = layoutOnlyToastText({ files: [{ file: "harmony/tables/orders.json", places: 3 }] });
    expect(t).toContain("並びだけの変更も含まれます: harmony/tables/orders.json (3 か所)");
    expect(layoutOnlyToastText({ files: [] })).toBeNull();
    expect(layoutOnlyToastText({} as never)).toBeNull();
    const many = layoutOnlyToastText({ files: [1, 2, 3, 4, 5].map((i) => ({ file: `f${i}.json`, places: i })) });
    expect(many).toContain("ほか 2 ファイル");
  });
});
