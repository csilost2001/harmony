/**
 * 表で見るの行のキー (#1768 仕様 2.4・補足 (2))。表の欄を、行の番号でなく項目に結び付ける。
 *
 * 文書は書くたびに丸ごと写し直す (useResourceEditor の structuredClone) ので、項目の物の同じさは使えない。
 * 前の並びと今の並びを、項目の ID で突き合わせてキーを引き継ぐ:
 * 1. 同じ ID の項目は、前の並びの順に、前のキーを引き継ぐ (行を動かす・元に戻す・やり直し・ほかの行の追加 / 削除)
 * 2. 残った項目は、同じ位置で残ったキーを引き継ぐ (ID を打ち替えている途中の行。位置は変わらない)
 * 3. それでも残った項目には、新しいキー
 */
export function reconcileRowKeys(
  prevIds: readonly string[], prevKeys: readonly string[], nextIds: readonly string[], newKey: () => string,
): string[] {
  const byId = new Map<string, number[]>();
  prevIds.forEach((id, i) => { const l = byId.get(id); if (l) l.push(i); else byId.set(id, [i]); });
  const used = new Set<number>();
  const out: Array<string | undefined> = nextIds.map((id) => {
    const l = byId.get(id);
    const at = l?.shift();
    if (at === undefined) return undefined;
    used.add(at);
    return prevKeys[at];
  });
  for (let i = 0; i < out.length; i++) {
    if (out[i] !== undefined) continue;
    if (i < prevKeys.length && !used.has(i) && !out.includes(prevKeys[i])) { used.add(i); out[i] = prevKeys[i]; }
  }
  return out.map((k) => k ?? newKey());
}
