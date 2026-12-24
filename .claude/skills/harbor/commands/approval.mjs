// harbor.mjs のコマンド
//   node harbor.mjs approval use --scope "<範囲>"                          承認の要る操作の直前に、その範囲の同意を 1 回使う (通らなければ終了コード 4。操作をしない)
import { MAX_SCOPE, Stop, parse, refuse } from "./_base.mjs";
import { needToken, needConv, call } from "./_net.mjs";

// 承認の要る操作の直前に、その範囲の同意を 1 回使う (門番が自分で使う承認は、harbor が使わずに断り、同じ命令を打つように返す・カード HB-1097)。通らなければ操作をしない (範囲が違う・まだ届いていない・もう使った・進めないと答えた)
export async function cmdApproval(args) {
  const { pos, opt } = parse(args, ["scope"]);
  if (pos[0] !== "use" || pos.length !== 1) throw new Stop(2, '使い方: approval use --scope "<範囲>"');
  const scope = String(opt.scope ?? "").trim();
  if (!scope) throw new Stop(2, '--scope "<範囲>" が要ります (承認を聞いたときと同じ文)');
  if (scope.length > MAX_SCOPE) throw new Stop(2, `--scope は ${MAX_SCOPE} 文字までです`);
  const r = await call("POST", "/api/agent/approval/use", { conversationId: needConv(), scope }, needToken());
  if (r.status === 409 && r.data?.code === "409-by-gate") throw new Stop(4, `approval use は要りません: ${r.data.message}`);
  if (r.status !== 200) throw refuse(r.status, "この範囲の同意がありません。操作をしないでください (要るなら report ask --approve で聞き直す)", r.data);
  console.log(`harbor: 問い ${r.data?.questionId ?? ""} の同意を使いました (範囲: ${scope})。この範囲の操作を 1 回だけ行えます`);
}

export const usage = 'approval use --scope …';
