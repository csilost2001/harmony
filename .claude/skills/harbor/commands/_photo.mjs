// 出来上がりの写真を、自分のカードに付ける (カード HB-1043・docs/handwritten/c1043-photo.md)
//   node harbor.mjs report photo <ファイル> --label <前|後|短い名前>   付ける (同じ名前は差し替え)
//   node harbor.mjs report photo --remove <名前>                       消す
// 受けるのは、設定「出来上がりの写真を受け取る」が入のプロジェクトの、作業の回だけ。形式の見分けは server がする
import fs from "node:fs";
import path from "node:path";
import { gitTry } from "./_git.mjs";
import { Stop, mask, parse, refuse } from "./_base.mjs";
import { needToken, needConv, call } from "./_net.mjs";

/** server の PHOTO_MAX_BYTES (server/src/common/fn/card-photo.ts) と同じ */
export const PHOTO_MAX_BYTES = 500 * 1024;
const USAGE = "使い方: harbor.mjs report photo <ファイル> --label <前|後|短い名前> / harbor.mjs report photo --remove <名前>";
const RULE = "写してよいのは見本のデータだけです。本物のデータの画面・ログインの画面・鍵・個人の名前が写っていたら `report photo --remove <名前>` で消して撮り直してください。写真を GitHub・PR・課題・報告の文に載せないでください";

// 送った写真の写しの置き場。レビューは、ここのファイルで見る (写真の口は人だけが見られる)。
// カードごとに分ける (<置き場>/<カードの番号>/)。会話の使い回しは、同じ作業場所で別のカードをするので、前のカードの写しと混ざらないように (番号は server の答え)。
// 置くのは、受け付けられたときに送った中身そのものだけ。担当が撮ったファイルは、ここからは受けない (付いた写真と違うものが混ざらないように)
const COPIES = path.join(".tmp", "photos");
const EXT = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
const copyDir = () => path.join(gitTry(process.cwd(), "rev-parse", "--show-toplevel") || process.cwd(), COPIES);
/** 名前をファイルの名前にする。道の区切りと点は % の形にする (別の名前が同じファイルにならない) */
const copyName = (name) => name.replace(/[%/\\.:*?"<>|]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
function dropCopy(card, name) {
  if (!Number.isInteger(card)) return;
  for (const ext of Object.values(EXT)) fs.rmSync(path.join(copyDir(), String(card), `${copyName(name)}.${ext}`), { force: true });
}
/** 送った中身を置く。commit に入らないように、置き場ごと git から外す。置けなければ訳を返す (写真はもう付いている) */
function keepCopy(card, name, type, bytes) {
  if (!Number.isInteger(card)) return "カードの番号が分からない";
  try {
    const dir = path.join(copyDir(), String(card));
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(copyDir(), ".gitignore"), "*\n");
    dropCopy(card, name);
    fs.writeFileSync(path.join(dir, `${copyName(name)}.${EXT[type]}`), bytes, { mode: 0o600, flag: "wx" });
    return null;
  } catch (e) { return e.code ?? "失敗"; }
}

/** 写真の口の断りは、何をすればよいかの文が付いているので、そのまま出す */
const refused = (r, what) => (/^(?:400|403|409)-(?:photo|not-work)/.test(r.data?.code ?? "") && r.data.message ? new Stop(4, `${what}: ${r.data.message}`) : refuse(r.status, what, r.data));

export async function cmdReportPhoto(args) {
  const { pos, opt } = parse(args, ["label", "remove"]);
  if (opt.remove !== undefined) {
    if (pos.length || opt.label !== undefined || !opt.remove.trim()) throw new Stop(2, USAGE);
    const name = opt.remove.trim();
    const r = await call("POST", "/api/agent/photo/remove", { conversationId: needConv(), name }, needToken());
    if (r.status !== 200) throw refused(r, "写真を消せません");
    dropCopy(r.data?.card, name);
    console.log(r.data?.removed ? `harbor: 写真「${name}」を消しました` : `harbor: 写真「${name}」はありません`);
    return;
  }
  const name = (opt.label ?? "").trim();
  if (pos.length !== 1 || !name) throw new Stop(2, USAGE);
  if (mask(name) !== name) throw new Stop(2, "--label に秘密らしい文字があります");
  let size;
  try { const st = fs.statSync(pos[0]); size = st.isFile() ? st.size : null; } catch { size = null; }
  if (size === null) throw new Stop(2, `写真のファイルが読めません: ${pos[0]}`);
  if (size > PHOTO_MAX_BYTES) throw new Stop(2, `写真は 1 枚 500KB までです (いまは ${Math.ceil(size / 1024)}KB)。幅を狭めるか jpeg・webp にして、小さくして出し直してください`);
  const inCopies = path.relative(fs.existsSync(copyDir()) ? fs.realpathSync(copyDir()) : copyDir(), fs.realpathSync(pos[0]));
  if (!inCopies.startsWith("..") && !path.isAbsolute(inCopies)) throw new Stop(2, `${COPIES} は、付けた写真の写しを CLI が置く所です。撮ったファイルは別の所 (.tmp/shots など) に置いてください`);
  const bytes = fs.readFileSync(pos[0]);
  const r = await call("POST", "/api/agent/photo", { conversationId: needConv(), name, data: bytes.toString("base64") }, needToken());
  if (r.status !== 200) throw refused(r, "写真を付けられません");
  console.log(`harbor: 写真「${name}」を付けました (${r.data?.count}/${r.data?.max} 枚)。${RULE}`);
  const why = keepCopy(r.data?.card, name, r.data?.type, bytes);
  console.log(why ? `harbor: 写しを ${COPIES} に置けませんでした (${why})。写真は付いています。レビューは写真を見ずに続けます` : `harbor: レビューが見る写しを ${COPIES}/${r.data.card} に置きました (自分でファイルを足したり替えたりしない。commit しない)`);
}
