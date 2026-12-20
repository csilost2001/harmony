/**
 * MCP の Resource: いま開いているワークスペースの設計書 (画面の /document・export:doc と同じ紙面) を、章ごとに読む (#1557 の 50)。
 *
 * - harmony://project/document/sections   章の一覧 (番号・見出し・大きさ・節)
 * - harmony://project/document/<n>        第 n 章 (level 1 の章と、その下の節 (level 2) をまとめて)
 * - harmony://project/document/<n>.<m>    第 n 章の第 m 節だけ (章が大きいとき)
 * 形は、HTML のタグを落とした文章 (見出しは #、表は ` | ` 区切り。designer__get_design_document の text と同じ)。Markdown にしない訳:
 * 設計書の中身は表と入れ子の一覧が中心で、HTML → Markdown の変換は表の崩れが出やすい。tool と同じ変換にそろえると、AI が両方で同じ文を読める。
 * 入力は loadDesignInputFromRoot (データが変わらないあいだ使い回す・重い読み取りの上限の中)。章への分割も、同じ入力が使い回されるあいだは作り直さない。
 */
import { buildDesignDocument, type DesignDocInput } from "@harmony/shared";
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import { loadDesignInputFromRoot } from "./designInput.js";
import { htmlToText, sliceChapter } from "./designDocText.js";
import { runHeavyRead } from "./security/heavyReads.js";

interface Section { id: string; title: string; text: string }
interface Chapter { n: number; id: string; title: string; text: string; sections: Section[] }

const cache = new WeakMap<object, Chapter[]>();

function split(input: DesignDocInput): Chapter[] {
  const doc = buildDesignDocument(input);
  const chapters: Chapter[] = [];
  for (const t of doc.toc) {
    const body = htmlToText(sliceChapter(doc.html, t.id) ?? "");
    if (t.level === 1 || chapters.length === 0) chapters.push({ n: chapters.length + 1, id: t.id, title: t.title, text: body, sections: [] });
    else chapters[chapters.length - 1].sections.push({ id: t.id, title: t.title, text: body });
  }
  return chapters;
}

async function chaptersOf(root: string): Promise<Chapter[]> {
  const { input } = await loadDesignInputFromRoot(root); // 使い回される同じ入力 (同じ object)
  const hit = cache.get(input);
  if (hit) return hit;
  const built = await runHeavyRead(async () => split(input));
  cache.set(input, built);
  return built;
}

const bad = (m: string) => new McpError(ErrorCode.InvalidParams, m);
const totalChars = (c: Chapter): number => c.text.length + c.sections.reduce((n, s) => n + s.text.length, 0);

/** 上限を超える文は、上限で切って、切ったことと読み方を末尾に書く (途中で切った本文を、切ったと分からずに渡さない) */
function clip(text: string, limit: number, how: string): string {
  if (!(limit > 0) || text.length <= limit) return text;
  return `${text.slice(0, limit)}\n\n(長いので ${limit.toLocaleString("en-US")} 文字で切りました。${how}上限は HARMONY_MCP_MAX_RESPONSE_CHARS で変えられます)`;
}

/** harmony://project/document/<sub> の中身 (text, mimeType)。root が無ければ、ワークスペース未選択の失敗 */
export async function readDesignDocumentResource(root: string | null, sub: string | undefined, limit: number): Promise<{ mimeType: string; text: string }> {
  if (!root) throw bad("ワークスペースが選ばれていません (designer__workspace_open で開いてください)");
  if (sub === undefined) throw bad("章を指定してください。一覧は harmony://project/document/sections、1 章は harmony://project/document/<番号>");
  const chapters = await chaptersOf(root);
  if (sub === "sections") {
    const body = chapters.map((c) => ({
      n: c.n, id: c.id, title: c.title, chars: totalChars(c), uri: `harmony://project/document/${c.n}`,
      ...(c.sections.length ? { sections: c.sections.map((s, i) => ({ m: i + 1, id: s.id, title: s.title, chars: s.text.length, uri: `harmony://project/document/${c.n}.${i + 1}` })) } : {}),
    }));
    return { mimeType: "application/json", text: JSON.stringify({ chapters: body, note: "harmony://project/document/<n> で 1 章、大きな章は harmony://project/document/<n>.<m> で 1 節ずつ読む。画面の /document・export:doc と同じ紙面の文章版" }, null, 2) };
  }
  const m = /^(\d+)(?:\.(\d+))?$/.exec(sub);
  if (!m) throw bad(`見つかりません: harmony://project/document/${sub} (一覧は harmony://project/document/sections)`);
  const chapter = chapters.find((c) => c.n === Number(m[1]));
  if (!chapter) throw bad(`章 ${m[1]} がありません (${chapters.length ? `1〜${chapters.length}` : "章がありません"}。一覧は harmony://project/document/sections)`);
  if (m[2] !== undefined) {
    const section = chapter.sections[Number(m[2]) - 1];
    if (!section) throw bad(`第 ${chapter.n} 章に、節 ${m[2]} がありません (${chapter.sections.length ? `1〜${chapter.sections.length}` : "この章に節はありません"}。一覧は harmony://project/document/sections)`);
    return { mimeType: "text/plain", text: clip(section.text, limit, "これより細かく分ける単位はありません。") };
  }
  const whole = [chapter.text, ...chapter.sections.map((s) => s.text)].join("\n\n");
  if (!(limit > 0) || whole.length <= limit) return { mimeType: "text/plain", text: whole };
  // 大きすぎる章: 章の頭の文 + 節ごとの読み方の案内 (節が無ければ、上限で切る)
  if (chapter.sections.length === 0) return { mimeType: "text/plain", text: clip(chapter.text, limit, "この章に節はありません。") };
  const total = whole.length.toLocaleString("en-US"), lim = limit.toLocaleString("en-US");
  const intro = `\n\n(この章は ${total} 文字で、上限 ${lim} 文字を超えるため、節に分けて読んでください:\n`;
  const outro = (shown: number) => `${shown < chapter.sections.length ? `- ほか ${chapter.sections.length - shown} 節は、harmony://project/document/sections の一覧から\n` : ""}上限は HARMONY_MCP_MAX_RESPONSE_CHARS で変えられます)`;
  // 案内は、上限の中に収める (節が多くて案内だけで上限を超えるときは、載せる節を減らし、残りは一覧へ誘う)
  const lines = chapter.sections.map((sec, i) => `- harmony://project/document/${chapter.n}.${i + 1} ${sec.title} (${sec.text.length.toLocaleString("en-US")} 文字)\n`);
  let shown = 0, used = intro.length + outro(0).length;
  while (shown < lines.length && used + lines[shown].length + outro(shown + 1).length - outro(shown).length <= limit) { used += lines[shown].length + outro(shown + 1).length - outro(shown).length; shown++; }
  const guide = `${intro}${lines.slice(0, shown).join("")}${outro(shown)}`;
  const room = limit - guide.length;
  const head = room <= 0 ? "" : chapter.text.length <= room ? chapter.text : `${chapter.text.slice(0, room - 1)}…`; // room が 0 以下のとき、章の頭の文は載せない (clip の「0 = 切らない」を使わない)
  const out = `${head}${guide}`;
  return { mimeType: "text/plain", text: out.length > limit ? out.slice(0, limit) : out }; // 上限が案内より小さいほど小さいときだけ、最後の砦として切る
}
