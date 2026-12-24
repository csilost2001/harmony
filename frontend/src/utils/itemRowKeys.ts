/**
 * 表で見るの行のキー (#1768 仕様 2.4)。表の欄を、行の番号でなく項目に結び付ける。
 *
 * 文書は書くたびに丸ごと写し直す (useResourceEditor の structuredClone) ので、項目の物の同じさは使えない。
 * 前の並びと今の並びを、項目の ID で突き合わせてキーを引き継ぐ:
 * 0. 行の数が同じで、ID が違う行が 1 つだけ (1 つの ID の欄を打っている・その元に戻す) なら、キーは全部そのまま (位置で引き継ぐ)。
 *    打っている途中の値がほかの行の ID と同じになっても、ほかの行のキーを取らない。取ると、打っている行が作り直されて
 *    フォーカスが外れ、打ちかけの ID が行き場を失う
 * 1. ほかは、同じ ID の行が、前の並びの順に、前のキーを引き継ぐ (行を動かす・元に戻す・やり直し・ほかの行の追加 / 削除)
 * 2. 残った行は、同じ位置で残ったキーを引き継ぐ
 * 3. それでも残った行には、新しいキー
 */
export function reconcileRowKeys(
  prevIds: readonly string[], prevKeys: readonly string[], nextIds: readonly string[], newKey: () => string,
): string[] {
  if (prevIds.length === nextIds.length && prevKeys.length === prevIds.length) {
    let diff = 0;
    for (let i = 0; i < nextIds.length && diff <= 1; i++) if (prevIds[i] !== nextIds[i]) diff++;
    if (diff <= 1) return [...prevKeys];
  }
  const byId = new Map<string, number[]>();
  prevIds.forEach((id, i) => { const l = byId.get(id); if (l) l.push(i); else byId.set(id, [i]); });
  const used = new Set<number>();
  const out: Array<string | undefined> = nextIds.map((id) => {
    const at = byId.get(id)?.shift();
    if (at === undefined) return undefined;
    used.add(at);
    return prevKeys[at];
  });
  for (let i = 0; i < out.length; i++) {
    if (out[i] !== undefined) continue;
    if (i < prevKeys.length && !used.has(i)) { used.add(i); out[i] = prevKeys[i]; }
  }
  return out.map((k) => k ?? newKey());
}
