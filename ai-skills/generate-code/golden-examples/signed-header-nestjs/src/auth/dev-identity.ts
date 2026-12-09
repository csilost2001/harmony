// 開発と試験のときだけ使う、偽の前段 (#1634)。本番の生成物では使わない (読み込まれたら起動を止める)。
// Ed25519 の鍵を作り、JWKS (ファイルに書ける) と、署名つきの印を出す。手元で画面を作るとき・試験で Guard を通すときに使う。
// 写し方: ai-skills/generate-code/templates/backend/typescript-nestjs/AUTH_SIGNED_HEADER.md の「開発と試験」

import { generateKeyPairSync, randomUUID, sign, type KeyObject } from 'node:crypto';
import { writeFileSync } from 'node:fs';

if (process.env.NODE_ENV === 'production') throw new Error('dev-identity は開発と試験のときだけ使います (NODE_ENV=production では使えません)');

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export interface DevClaims {
  aud: string | string[];
  sub: string;
  method: string;
  path: string;
  app_role?: string;
  scopes?: string[];
  act?: { sub: string; device?: string };
  /** 既定は今 */
  iat?: number;
  /** 既定は iat + 60 */
  exp?: number;
  /** 既定は新しい UUID */
  jti?: string;
  [k: string]: unknown;
}

export class DevIdentity {
  private readonly privateKey: KeyObject;
  readonly publicJwk: Record<string, unknown>;

  constructor(readonly kid = `dev-${randomUUID().slice(0, 8)}`) {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    this.privateKey = privateKey;
    this.publicJwk = { ...publicKey.export({ format: 'jwk' }), kid, alg: 'EdDSA', use: 'sig' };
  }

  /** JWKS の中身 */
  jwks(): { keys: Record<string, unknown>[] } {
    return { keys: [this.publicJwk] };
  }

  /** JWKS をファイルに書く (techStack.auth.jwks にこの道を入れて使う) */
  writeJwks(path: string): void {
    writeFileSync(path, JSON.stringify(this.jwks(), null, 2), { mode: 0o644 });
  }

  /** 印を出す (前段が付けるのと同じ形: 頭 {alg: EdDSA, typ: JWT, kid}) */
  issue(claims: DevClaims, header: Record<string, unknown> = {}): string {
    const iat = claims.iat ?? Math.floor(Date.now() / 1000);
    const body = { iss: 'dev-identity', ...claims, iat, exp: claims.exp ?? iat + 60, jti: claims.jti ?? randomUUID() };
    const head = b64url(JSON.stringify({ alg: 'EdDSA', typ: 'JWT', kid: this.kid, ...header }));
    const payload = b64url(JSON.stringify(body));
    return `${head}.${payload}.${b64url(sign(null, Buffer.from(`${head}.${payload}`), this.privateKey))}`;
  }
}
