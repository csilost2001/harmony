// 生成: npm run export:runtime-context (#1648)。手で直さない (設計を直して作り直す)。
// @identity.* (呼び出し元) と @request.* (要求の頭) の読み先。式の仕様 §6.6・§6.7
import { createHash } from 'node:crypto';

/**
 * 処理フローを呼ぶ側の文脈 (`@identity.*` の読み先)。生成物に 1 つだけ置く (#1645)。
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
  return Object.prototype.hasOwnProperty.call(ctx.claims, name) ? (ctx.claims[name] ?? null) : null;
}

/**
 * 要求の頭 (`@request.<名前>`。式の仕様 §6.7・#1648)。`@request.*` を読むアクションの Service は、
 * `ctx` のあとの引数でこれを受ける。HTTP の口は requestHeadFrom(req)、ジョブと出来事の受け手は NO_REQUEST を渡す。
 */
export interface RequestHead {
  /** `Authorization: Bearer <トークン>` のトークンの sha256 (16 進の小文字)。トークンそのものは持たない */
  tokenSha256: string | null;
  /** HTTP のメソッド (大文字) */
  method: string | null;
  /** 要求の道 (問い合わせの ? より前) */
  path: string | null;
}

/** 要求の無い呼び出し (ジョブ・出来事の受け手) の頭。どれも null */
export const NO_REQUEST: Readonly<RequestHead> = Object.freeze({ tokenSha256: null, method: null, path: null });

/** HTTP の要求 (express の Request の形) から、要求の頭を作る */
export function requestHeadFrom(req: { method?: string; path?: string; url?: string; headers?: Record<string, string | string[] | undefined> }): RequestHead {
  const auth = req.headers?.['authorization'];
  const m = typeof auth === 'string' ? /^Bearer\s+(\S+)\s*$/i.exec(auth) : null;
  const path = req.path ?? (typeof req.url === 'string' ? req.url.split('?')[0] : undefined);
  return {
    tokenSha256: m ? createHash('sha256').update(m[1]).digest('hex') : null,
    method: req.method ? req.method.toUpperCase() : null,
    path: path ?? null,
  };
}
