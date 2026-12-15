// harbor.mjs のコマンド
//   node harbor.mjs slot lend --from <略号> --to <略号> [--count 1] --until <時刻> --reason "<理由>" / slot lend --from … --to … --cancel --reason …   全体だけ。同時実行数の一時の貸し借り (最長 4 時間)
import { Stop, parse, number } from "./_base.mjs";
import { overrideAt, override } from "./_scope.mjs";

// 全体だけ: 同時実行数の一時の貸し借り
const LEND_USAGE = '使い方: harbor.mjs slot lend --from <略号> --to <略号> [--count 1] --until <時刻> --reason "<理由>" / slot lend --from <略号> --to <略号> --cancel --reason "<理由>"';
export async function cmdSlot(args) {
  const [sub, ...rest] = args;
  const { pos, opt } = parse(rest, ["from", "to", "count", "until", "reason"], ["cancel"]);
  if (sub !== "lend" || pos.length || !opt.from || !opt.to || (opt.cancel ? opt.until !== undefined || opt.count !== undefined : opt.until === undefined)) throw new Stop(2, LEND_USAGE);
  const fields = { lendFrom: opt.from, lendTo: opt.to };
  if (opt.cancel) {
    const d = await override("lend-cancel", opt, fields, "貸した枠を返せません");
    return console.log(`harbor: 上書き #${d.id} (slot lend) を返しました`);
  }
  if (opt.count !== undefined) fields.count = number(opt.count, "--count");
  const d = await override("lend", opt, fields, "枠を貸せません");
  console.log(`harbor: 上書き #${d.id}: ${opt.from} の枠を ${opt.to} に ${fields.count ?? 1} 本貸しました (${overrideAt(d.expiresAt)} まで。全体の同時実行数は変わりません。貸す側の動いている回は止めません)`);
}

export const usage = 'slot lend --from … --to … [--count N] --until 時刻 --reason … [--cancel]';
