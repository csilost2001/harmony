import { describe, it, expect, beforeEach } from "vitest";
import { buildDeepLinkUrl, deepLinkHash, deepLinkKey, findDeepLinkElement, linkFromKey, parseDeepLink } from "./deepLink";

describe("parseDeepLink / deepLinkHash", () => {
  it("#kind=id を読み、書き戻せる (ID は URL 用に符号化)", () => {
    expect(parseDeepLink("#step=s3")).toEqual({ kind: "step", id: "s3" });
    expect(parseDeepLink("item=qty")).toEqual({ kind: "item", id: "qty" });
    expect(parseDeepLink(deepLinkHash({ kind: "marker", id: "a b/c" }))).toEqual({ kind: "marker", id: "a b/c" });
  });
  it("直す欄 (/ の後) と入っている所 (&in=) を読み書きする (#1767)。ID の中の / は符号化して区切りと分ける", () => {
    expect(parseDeepLink("#item=phone/maxLength")).toEqual({ kind: "item", id: "phone", field: "maxLength" });
    expect(parseDeepLink("#step=s1/argumentMapping.extraArg&in=act1")).toEqual({ kind: "step", id: "s1", field: "argumentMapping.extraArg", within: "act1" });
    const link = { kind: "item" as const, id: "a/b", field: "events[0].handlerFlowId" };
    expect(deepLinkHash(link)).toBe("#item=a%2Fb/events[0].handlerFlowId");
    expect(parseDeepLink(deepLinkHash(link))).toEqual(link);
    expect(parseDeepLink(deepLinkHash({ kind: "constraint", id: "fk 1", field: "referencedTableId" }))).toEqual({ kind: "constraint", id: "fk 1", field: "referencedTableId" });
    expect(parseDeepLink("#action=a1")).toEqual({ kind: "action", id: "a1" });
  });
  it("知らない種類・空・壊れた符号化は null", () => {
    expect(parseDeepLink("#foo=bar")).toBeNull();
    expect(parseDeepLink("#step=")).toBeNull();
    expect(parseDeepLink("#step=%E0%A4%A")).toBeNull();
    expect(parseDeepLink("")).toBeNull();
  });
});

describe("リンクの組み立て", () => {
  it("開いているページに、末尾を付ける (検索の文字列は残す)", () => {
    expect(buildDeepLinkUrl({ origin: "http://localhost:5173", pathname: "/w/ws/process-flow/edit/a", search: "?x=1" }, { kind: "step", id: "s3" })).toBe("http://localhost:5173/w/ws/process-flow/edit/a?x=1#step=s3");
  });
  it("印の値の往復", () => {
    expect(deepLinkKey({ kind: "step", id: "s3" })).toBe("step:s3");
    expect(linkFromKey("step:s3")).toEqual({ kind: "step", id: "s3" });
    expect(linkFromKey("nokind:x")).toBeNull();
  });
});

describe("findDeepLinkElement", () => {
  beforeEach(() => { document.body.innerHTML = `<div id="r"><div data-deeplink="step:s3" id="a"></div><div data-column-id="c1" id="b"></div><div data-node-id="n1" id="c"></div></div>`; });
  const root = () => document.getElementById("r")!;
  it("印・既存のカラムの行・部品の ID から探す", () => {
    expect(findDeepLinkElement(root(), { kind: "step", id: "s3" })?.id).toBe("a");
    expect(findDeepLinkElement(root(), { kind: "column", id: "c1" })?.id).toBe("b");
    expect(findDeepLinkElement(root(), { kind: "node", id: "n1" })?.id).toBe("c");
    expect(findDeepLinkElement(root(), { kind: "step", id: "none" })).toBeNull();
  });
  it("隠れているタブ (display: none) の中のものは後にする", () => {
    document.body.innerHTML = `<div id="r"><div style="display: none"><div data-node-id="n1" id="hidden"></div></div><div><div data-node-id="n1" id="shown"></div></div></div>`;
    expect(findDeepLinkElement(root(), { kind: "node", id: "n1" })?.id).toBe("shown");
  });
  it("業務フローの工程・レーン、帳票の項目 (部の中)・部の印からも探す", () => {
    document.body.innerHTML = `<div id="r"><svg><g data-step="s1" id="st"></g><g data-lane="L1" id="ln"></g></svg><div data-section="sec" id="sec"><span data-field="f1" id="fld"></span></div></div>`;
    expect(findDeepLinkElement(root(), { kind: "step", id: "s1" })?.id).toBe("st");
    expect(findDeepLinkElement(root(), { kind: "lane", id: "L1" })?.id).toBe("ln");
    expect(findDeepLinkElement(root(), { kind: "item", id: "f1", within: "sec" })?.id).toBe("fld");
    expect(findDeepLinkElement(root(), { kind: "section", id: "sec" })?.id).toBe("sec");
  });
});
