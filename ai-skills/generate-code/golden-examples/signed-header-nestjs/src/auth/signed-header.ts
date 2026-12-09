// 前段 (逆プロキシ) が要求ごとに付ける署名つきの印 (JWT) で、人とアプリを見分ける (techStack.auth.method = signedHeader。#1634)。
// 生成物に 1 つ。設計の値 (ヘッダー名・JWKS の置き場所) は呼ぶ側が渡す。フレームワークに依存しない (Node 18 以降の crypto と fetch)。
// 写し方: ai-skills/generate-code/templates/backend/typescript-nestjs/AUTH_SIGNED_HEADER.md
//
// 確かめること (どれか 1 つでも外れたら拒否):
//   - 署名: 頭の alg が EdDSA (Ed25519) だけ。kid で JWKS の鍵を選ぶ。kid が見つからなければ JWKS を読み直す (10 秒に 1 度まで)
//   - aud: このアプリの名前 (文字か、文字の配列に含まれる)
//   - 期限: exp が過ぎていない・iat が未来すぎない (時計のずれは 30 秒まで)・寿命 (exp - iat) が長すぎない (既定 5 分まで)
//   - 要求との結び付き: method と path (query を除く) が、印の method・path と同じ
//   - 使い回し: jti を exp + 30 秒まで覚え、2 度目は拒否
//   - 人とアプリ: sub が app: で始まればアプリ。act があれば、act.sub は app: で始まらなければならない (人の代わりにアプリが呼ぶ)。
//     act があるのに sub も app: なら拒否 (アプリを人として通さない)
//   - 形: 3 つの部分は base64url の文字だけ
// iss は見ない (前段を 1 つに決め、aud と鍵で守る)。公開鍵を読めないとき・壊れた印は、すべて IdentityError (401) にする。
// 印や鍵の中身はログに出さない。

import { createPublicKey, verify as verifySignature, type KeyObject } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export class IdentityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IdentityError';
  }
}

/** 見分けた相手 */
export interface Principal {
  /** human = 人 (人の代わりにアプリが呼ぶときも、相手は人。via に呼んだアプリ) / app = アプリ */
  kind: 'human' | 'app';
  sub: string;
  /** 人の役 (このアプリの中の役。割り当ての無い人は undefined) */
  role?: string;
  /** アプリの範囲 */
  scopes: string[];
  /** 人の代わりに呼んだアプリ (act.sub) */
  via?: string;
  /** 印の生の項目 (必要なら業務が読む) */
  claims: Record<string, unknown>;
}

const B64URL = /^[A-Za-z0-9_-]*$/;
const b64url = (s: string) => {
  if (!B64URL.test(s)) throw new IdentityError('印の形が違います (base64url でない文字)');
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
};
const parseJson = (s: string, what: string): Record<string, unknown> => {
  try {
    const v = JSON.parse(b64url(s).toString('utf8'));
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error();
    return v as Record<string, unknown>;
  } catch {
    throw new IdentityError(`印の${what}が読めません`);
  }
};

/** JWKS (公開鍵の一覧) を、ファイルか URL から読む。kid が無いときの読み直しは minRefreshMs に 1 度まで */
export class JwksSource {
  private keys = new Map<string, KeyObject>();
  private loadedAt = -Infinity;
  private loading: Promise<void> | null = null;

  constructor(
    /** https:// か http:// で始まれば URL、それ以外はファイルの道 (設計の techStack.auth.jwks) */
    private readonly location: string,
    private readonly now: () => number = Date.now,
    private readonly minRefreshMs = 10_000,
    /** 読み込みの時間切れ (応えない相手で要求を止めたままにしない) */
    private readonly timeoutMs = 5_000,
  ) {}

  /** kid の鍵。無ければ読み直す (minRefreshMs に 1 度まで)。読めなければ IdentityError */
  async key(kid: string): Promise<KeyObject | undefined> {
    if (!this.keys.has(kid) && this.now() - this.loadedAt >= this.minRefreshMs) await this.reload();
    return this.keys.get(kid);
  }

  private reload(): Promise<void> {
    this.loading ??= (async () => {
      try {
        const text = /^https?:\/\//.test(this.location)
          ? await fetch(this.location, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(this.timeoutMs), redirect: 'error' })
            .then((r) => { if (!r.ok) throw new Error(`状態 ${r.status}`); return r.text(); })
          : await readFile(this.location, 'utf8');
        const jwks = JSON.parse(text) as { keys?: unknown };
        const next = new Map<string, KeyObject>();
        for (const k of Array.isArray(jwks.keys) ? jwks.keys : []) {
          const j = k as { kty?: unknown; crv?: unknown; kid?: unknown };
          if (j?.kty !== 'OKP' || j.crv !== 'Ed25519' || typeof j.kid !== 'string' || !j.kid) continue; // Ed25519 だけ
          try { next.set(j.kid, createPublicKey({ key: k, format: 'jwk' } as Parameters<typeof createPublicKey>[0])); }
          catch { /* 壊れた鍵は 1 本だけ飛ばす (ほかの鍵まで使えなくしない) */ }
        }
        this.keys = next; // 読めたときだけ取り替える (失敗しても、前の鍵で続ける)
      } catch (e) {
        throw new IdentityError(`公開鍵を読めません (${e instanceof IdentityError ? e.message : e instanceof Error ? e.name : 'unknown'})`);
      } finally {
        this.loadedAt = this.now(); // 失敗しても、すぐには読み直さない (相手を叩き続けない)
        this.loading = null;
      }
    })();
    return this.loading;
  }
}

export interface VerifyOptions {
  jwks: JwksSource;
  /** このアプリの名前 (印の aud) */
  audience: string;
  /** 印の寿命 (exp - iat) の上限 (秒)。既定 300 */
  maxLifetimeSec?: number;
  now?: () => number;
  /** 時計のずれの許し (ミリ秒)。既定 30000 */
  skewMs?: number;
}

export class SignedHeaderVerifier {
  /** jti → 覚えておく期限 (秒) */
  private readonly seen = new Map<string, number>();
  private lastSweep = 0;

  constructor(private readonly o: VerifyOptions) {}

  private get now(): number {
    return (this.o.now ?? Date.now)();
  }

  /** 印を確かめ、相手を返す。method と path は、この要求のもの (path は query を除く) */
  async verify(token: string | undefined, request: { method: string; path: string }): Promise<Principal> {
    if (!token) throw new IdentityError('印がありません');
    const parts = token.split('.');
    if (parts.length !== 3) throw new IdentityError('印の形が違います');
    const header = parseJson(parts[0], '頭');
    if (header.alg !== 'EdDSA') throw new IdentityError('印の署名の方式が EdDSA ではありません');
    if (typeof header.kid !== 'string' || !header.kid) throw new IdentityError('印に鍵の名前 (kid) がありません');
    const key = await this.o.jwks.key(header.kid);
    if (!key) throw new IdentityError('印の鍵 (kid) が公開鍵の一覧にありません');
    if (!verifySignature(null, Buffer.from(`${parts[0]}.${parts[1]}`), key, b64url(parts[2]))) throw new IdentityError('印の署名が合いません');

    const c = parseJson(parts[1], '中身');
    const skew = this.o.skewMs ?? 30_000;
    const nowSec = this.now / 1000;
    const aud = c.aud;
    if (!(aud === this.o.audience || (Array.isArray(aud) && aud.includes(this.o.audience)))) throw new IdentityError('印の宛先 (aud) がこのアプリではありません');
    if (typeof c.exp !== 'number' || c.exp * 1000 + skew <= this.now) throw new IdentityError('印の期限が過ぎています');
    if (typeof c.iat === 'number' && c.iat * 1000 - skew > this.now) throw new IdentityError('印の発行の時刻が未来です');
    if (c.exp - (typeof c.iat === 'number' ? c.iat : nowSec) > (this.o.maxLifetimeSec ?? 300)) throw new IdentityError('印の寿命が長すぎます');
    if (typeof c.method !== 'string' || c.method.toUpperCase() !== request.method.toUpperCase()) throw new IdentityError('印の method が、この要求と違います');
    const path = request.path.split('?')[0];
    if (typeof c.path !== 'string' || c.path !== path) throw new IdentityError('印の path が、この要求と違います');
    if (typeof c.jti !== 'string' || !c.jti) throw new IdentityError('印に jti がありません');
    this.forgetExpired(nowSec);
    const until = this.seen.get(c.jti);
    if (until !== undefined && until > nowSec) throw new IdentityError('この印はもう使われています (jti)');
    this.seen.set(c.jti, c.exp + skew / 1000);

    if (typeof c.sub !== 'string' || !c.sub) throw new IdentityError('印に sub がありません');
    const scopes = Array.isArray(c.scopes) ? c.scopes.filter((s): s is string => typeof s === 'string') : [];
    const role = typeof c.app_role === 'string' && c.app_role ? c.app_role : undefined;
    const act = c.act as { sub?: unknown } | undefined;
    if (act !== undefined) {
      if (!act || typeof act.sub !== 'string' || !act.sub.startsWith('app:')) throw new IdentityError('印の act.sub がアプリ (app:) ではありません');
      if (c.sub.startsWith('app:')) throw new IdentityError('印の act があるのに、sub もアプリです');
      return { kind: 'human', sub: c.sub, role, scopes, via: act.sub, claims: c };
    }
    if (c.sub.startsWith('app:')) return { kind: 'app', sub: c.sub, scopes, claims: c };
    return { kind: 'human', sub: c.sub, role, scopes: [], claims: c };
  }

  /** 期限を過ぎた jti を消す。全件をなめるので、5 秒に 1 度まで */
  private forgetExpired(nowSec: number): void {
    if (nowSec - this.lastSweep < 5) return;
    this.lastSweep = nowSec;
    for (const [jti, until] of this.seen) if (until <= nowSec) this.seen.delete(jti);
  }
}

/** ブラウザからの横取りの守り (任意): Origin があれば、許した https の名前だけ。Host は、許した名前だけ */
export function checkOriginAndHost(headers: { origin?: string; host?: string }, allowed: { origins?: string[]; hosts?: string[] }): void {
  if (allowed.origins && headers.origin !== undefined && !allowed.origins.includes(headers.origin)) throw new IdentityError('この Origin からの要求は受けません');
  if (allowed.hosts && (!headers.host || !allowed.hosts.includes(headers.host))) throw new IdentityError('この Host への要求は受けません');
}
