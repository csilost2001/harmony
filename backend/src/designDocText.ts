/** 設計書 (buildDesignDocument の HTML) を、章ごとに取り出す・AI が読む文章にする小さな道具 */

/** 設計書 HTML のうち、id の章 (<section id="…">) だけを取り出す。入れ子の <section> を数えて、対応する閉じまで */
export function sliceChapter(html: string, id: string): string | null {
  const m = new RegExp(`<section\\b[^>]*\\bid="${id.replace(/[^A-Za-z0-9_-]/g, "")}"[^>]*>`).exec(html);
  if (!m) return null;
  let depth = 0;
  const re = /<(\/?)section\b[^>]*>/g;
  re.lastIndex = m.index;
  for (let t = re.exec(html); t; t = re.exec(html)) {
    depth += t[1] ? -1 : 1;
    if (depth === 0) return html.slice(m.index, re.lastIndex);
  }
  return html.slice(m.index);
}

/** HTML → 読みやすい文章 (見出しは #、表は 1 行 1 行を ` | ` 区切り)。AI が読む用。文字参照は戻す */
export function htmlToText(html: string): string {
  const dec = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
  return dec(
    html
      .replace(/<(script|style)\b[\s\S]*?<\/\1>/g, "")
      .replace(/<h([1-4])\b[^>]*>/g, (_m, n: string) => `\n${"#".repeat(Number(n))} `)
      .replace(/<\/h[1-4]>/g, "\n")
      .replace(/<\/t[dh]>\s*<t[dh]\b[^>]*>/g, " | ")
      .replace(/<\/(tr|p|li|div|section|table|ul|ol|dt|dd)>/g, "\n")
      .replace(/<br\s*\/?>/g, "\n")
      .replace(/<[^>]+>/g, ""),
  ).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
