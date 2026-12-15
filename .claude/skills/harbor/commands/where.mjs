// harbor.mjs のコマンド
//   node harbor.mjs where <言葉> [--project <略号>]   人に伝える設定の場所 (押すボタンの URL) を引く (HB-553・設計 docs/ui/permit-pages.md 6 章)
import { Stop, parse, refuse } from "./_base.mjs";
import { needToken, needConv, callOnce } from "./_net.mjs";

export const usage = 'where <言葉> [--project <略号>]';

// 設定の場所を人に伝えるときは、ここで出た URL を書く。頁やボタンの名前を、自分の言葉で書かない。読むだけ
export async function cmdWhere(args) {
  const { pos, opt } = parse(args, ["project"]);
  if (pos.length > 1) throw new Stop(2, `使い方: harbor.mjs ${usage} (言葉が複数語なら引用符で囲みます)`);
  const q = pos[0] ?? "";
  const project = opt.project ? String(opt.project) : "";
  const route = `/api/ui/anchors?conversationId=${encodeURIComponent(needConv())}&q=${encodeURIComponent(q)}${project ? `&project=${encodeURIComponent(project)}` : ""}`;
  const r = await callOnce("GET", route, undefined, needToken());
  if (r.status === 404 && r.data?.code === "404-no-project") throw new Stop(4, `略号 ${project} のプロジェクトがありません。略号を確かめてください (URL は返しません)`);
  if (r.status !== 200) throw refuse(r.status, "場所を引けません", r.data);
  const rows = r.data.anchors ?? [];
  if (!rows.length) throw new Stop(4, `当たる場所がありません: ${q || "(空)"}。言葉を変えるか、言葉を空にして一覧を見てください`);
  for (const a of rows) {
    console.log(`${a.label}  [${a.name}]`);
    console.log(a.url ? `  ${a.url}` : `  ${a.page} (${project ? "この頁の番号が決まりません" : "--project <略号> を付けると URL になります"})`);
  }
}
