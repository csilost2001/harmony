/**
 * 処理フローを呼ぶ側の文脈 (`@identity.*` の読み先)。生成物に 1 つだけ置く (#1645)。依存なし。
 * `@identity.*` を読むアクションの Service は、最後の引数でこれを受ける。
 * HTTP の口は callerFrom(req.principal)、ジョブと出来事の受け手は systemContext('<名前>') を渡す。
 */
export interface CallerContext {
  /** human = 人 / app = アプリ / system = ジョブ・出来事の受け手 (要求が無い) / anonymous = 印の無い要求 */
  kind: 'human' | 'app' | 'system' | 'anonymous';
  sub: string | null;
  role: string | null;
  scopes: string[];
  /** 印の生の項目 (`@identity.deviceId` のような、上に無い名前を読む) */
  claims: Record<string, unknown>;
}

/** 認証の部品が確かめた相手 (signedHeader の Principal がこの形)。無ければ anonymous */
export function callerFrom(principal?: { kind: 'human' | 'app'; sub: string; role?: string; scopes?: string[]; claims?: Record<string, unknown> }): CallerContext {
  if (!principal) return { kind: 'anonymous', sub: null, role: null, scopes: [], claims: {} };
  return { kind: principal.kind, sub: principal.sub, role: principal.role ?? null, scopes: principal.scopes ?? [], claims: principal.claims ?? {} };
}

/** ジョブ・出来事の受け手の文脈。記録に誰の操作かを残せるように sub を持つ。役と権限は持たない */
export function systemContext(name: string): CallerContext {
  return { kind: 'system', sub: `system:${name}`, role: null, scopes: [], claims: {} };
}

/** `@identity.<name>` の値。無ければ null (空文字や undefined にしない) */
export function identityValue(ctx: CallerContext, name: string): unknown {
  if (name === 'sub' || name === 'role' || name === 'scopes') return ctx[name];
  return ctx.claims[name] ?? null;
}
