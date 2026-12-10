/**
 * 処理フローを呼ぶ側の文脈 (`@identity.*` の読み先)。生成物に 1 つだけ置く (#1645)。依存なし。
 * `@identity` は式の言語の組み込み (process-flow-expression-language.md §6.6)。名前はこの型の項目だけで、ほかの印の項目は claims。
 * `@identity.*` を読むアクションの Service は、最後の引数でこれを受ける。
 * HTTP の口は callerFrom(req.principal)、ジョブと出来事の受け手は systemContext('<名前>') を渡す。
 */
export interface CallerContext {
  /** human = 人 / app = アプリ / system = ジョブ・出来事の受け手 (要求が無い) / anonymous = 印の無い要求 */
  kind: 'human' | 'app' | 'system' | 'anonymous';
  sub: string | null;
  role: string | null;
  scopes: string[];
  /** 人の代わりに呼んだアプリ (無ければ null) */
  via: string | null;
  /** 印の生の項目 (`@identity.claims.<名前>`) */
  claims: Record<string, unknown>;
}

/** 認証の部品が確かめた相手 (signedHeader の Principal がこの形)。無ければ anonymous */
export function callerFrom(principal?: { kind: 'human' | 'app'; sub: string; role?: string; scopes?: string[]; via?: string; claims?: Record<string, unknown> }): CallerContext {
  if (!principal) return { kind: 'anonymous', sub: null, role: null, scopes: [], via: null, claims: {} };
  return { kind: principal.kind, sub: principal.sub, role: principal.role ?? null, scopes: principal.scopes ?? [], via: principal.via ?? null, claims: principal.claims ?? {} };
}

/** ジョブ・出来事の受け手の文脈。記録に誰の操作かを残せるように sub を持つ。役と権限は持たない */
export function systemContext(name: string): CallerContext {
  return { kind: 'system', sub: `system:${name}`, role: null, scopes: [], via: null, claims: {} };
}

/** `@identity.claims.<name>` の値。無ければ null (継承した名前 (constructor など) は拾わない) */
export function claimValue(ctx: CallerContext, name: string): unknown {
  return Object.hasOwn(ctx.claims, name) ? (ctx.claims[name] ?? null) : null;
}
