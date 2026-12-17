// harbor.mjs のコマンド
//   node harbor.mjs key pickup   窓口と全体。受け取りの窓 (10 分) が開いていれば、新しい鍵を受け取って置き場に書く (HB-732)。古い鍵がまだ通るときも置き換える
import { Stop } from "./_base.mjs";
import { needToken, needConv, pickupKey } from "./_net.mjs";
import { coordinatorKeyFromEnv } from "./_key.mjs";

export const usage = "key pickup";

export async function cmdKey(args) {
  if (args.length !== 1 || args[0] !== "pickup") throw new Stop(2, "使い方: harbor.mjs key pickup (受け取りの窓が開いている間に、窓口か全体の会話で実行する)");
  if (coordinatorKeyFromEnv()) throw new Stop(2, "鍵を環境の値 (HARBOR_COORDINATOR_KEY・HARBOR_COORDINATOR_KEY_FILE) で渡している会話では受け取りません (受け取ると、渡した鍵が無効になります)");
  const { key, status } = await pickupKey(needToken(), needConv());
  if (key) return console.log("harbor: 新しい鍵を受け取りました (前の鍵は無効になりました)");
  if (status === 0) throw new Stop(6, "harbor の窓口に届きません。HARBOR_API を確かめてください");
  if (status === 404) throw new Stop(4, "受け取れる鍵がありません (受け取りの窓が開いていないか 10 分を過ぎた・この会話が登録された窓口でも全体でもない・トークンが合わない)。今の鍵は変わっていません");
  throw new Stop(4, `鍵を受け取れません (${status ?? "会話の ID の形が違います"})`);
}
