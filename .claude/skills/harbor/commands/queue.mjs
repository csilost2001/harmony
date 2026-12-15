// harbor.mjs のコマンド
//   node harbor.mjs queue <番号>… [--until <時刻>] --reason … / queue --clear --reason …
import { Stop, parse, cardArg } from "./_base.mjs";
import { overrideAt, override } from "./_scope.mjs";

const QUEUE_USAGE = '使い方: harbor.mjs queue <番号|HB-番号> [<番号>…] [--until <時刻>] --reason "<理由>" / queue --clear --reason "<理由>"';

export async function cmdQueue(args) {
  const { pos, opt } = parse(args, ["until", "reason", "project"], ["clear", "as-proxy"]);
  if (opt.clear ? pos.length || opt.until !== undefined : !pos.length || opt.project !== undefined) throw new Stop(2, QUEUE_USAGE);
  if (opt.clear) {
    const d = await override("queue-clear", opt, opt.project ? { ref: opt.project } : {}, "queue を消せません");
    return console.log(`harbor: 上書き #${d.id} (queue) を消しました`);
  }
  const cards = pos.map((p) => cardArg(p, "カードの番号"));
  const ref = cards.find((c) => c.ref)?.ref;
  const d = await override("queue", opt, { numbers: cards.map((c) => c.n), cardRefs: cards.map((c) => c.ref ?? null), ...(ref ? { ref } : {}) }, "queue できません");
  console.log(`harbor: 上書き #${d.id}: ${d.cards} の順で、ほかより先に開きます (${overrideAt(d.expiresAt)} まで。空きの条件は今のまま)`);
}

export const usage = 'queue <番号>… [--until 時刻] --reason … / queue --clear --reason …';
