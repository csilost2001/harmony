// 許可の範囲の頭の `cd <いまの場所> && ` を外す (カード HB-1172・課題 #256・docs/handwritten/c1172-cd-head.md)。
// Claude Code は、会話のいまの場所と一字一句同じ `cd <場所> && ` だけを命令の頭から外して道具に渡す (2.1.358 で確かめた)。門番は文字が全部同じかを見るので、
// 付けたまま許可されると通らない。引用符・終わりの「/」・「;」・2 つ以上の空白・途中の cd は、Claude Code も外さないので、ここでも変えない。
/** 外した範囲。外さないなら null */
export function withoutCdHead(scope, cwd = process.cwd()) {
  if (!/^\/[^\s"'`$\\;&|<>()]*$/.test(cwd)) return null; // 引用符の要る道は、そのままの形では打てない
  const head = `cd ${cwd} && `;
  const text = String(scope).trim();
  const rest = text.startsWith(head) ? text.slice(head.length) : "";
  return rest && rest === rest.trim() ? rest : null;
}
export const cdHeadNote = (scope, cwd = process.cwd()) => `harbor: 範囲の頭の「cd ${cwd} &&」を外して依頼を作りました (Claude Code が、いまの場所と同じ cd を外して道具に渡すため)。許可されたら、${cwd} にいるまま、次の範囲のとおりに打ってください\n  ${scope}`;
