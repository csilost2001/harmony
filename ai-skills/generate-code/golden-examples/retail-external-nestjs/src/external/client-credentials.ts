// 鍵を取ってから呼ぶ (OAuth 2.0 client credentials) の鍵を持つ部品 (外部システムの目録 1 件につき 1 つ。#1631)。
// 生成元: 外部システムの目録の auth (kind=oauth2・tokenUrl・audience・scope・clientIdRef・clientSecretRef)
// 写し方: ai-skills/generate-code/templates/backend/typescript-nestjs/EXTERNAL_SYSTEM.md の「鍵を取ってから呼ぶ」
//
// - 鍵 (アクセストークン) はメモリだけに持つ。ファイルにもログにも出さない
// - 期限 (expires_in) の少し前 (既定 60 秒前) まで使い回す。期限が短いときは、期限の 1 割前
// - 同時に何本呼ばれても、取りに行くのは 1 本だけ (取り終わるのを皆で待つ)
// - 相手が 401 を返したら、呼ぶ側が invalidate(拒まれた鍵) して 1 度だけ取り直す (external-call.ts の onUnauthorized)。
//   拒まれた鍵がいまの鍵と同じときだけ捨てる (並んだ呼び出しの 401 が、取り直したばかりの新しい鍵を捨てないように)
// - 時間切れは、本文を読み終えるまで効く (取り先が本文の途中で止まっても、取得を終わらせる)
// - client の id と secret は HTTP Basic で送る (RFC 6749 2.3.1。鍵の取り先が必ず受ける形)
// フレームワークに依存しない (Node 18 以降の fetch)。

export interface ClientCredentialsConfig {
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  audience?: string;
  scope?: string;
  /** 期限の何ミリ秒前に取り直すか。既定 60000 */
  refreshSkewMs?: number;
  /** 鍵を取りに行くときの時間切れ。既定 10000 */
  timeoutMs?: number;
}

export class TokenError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'TokenError';
  }
}

export class ClientCredentialsTokens {
  private token: string | null = null;
  private expiresAt = 0;
  private inFlight: Promise<string> | null = null;

  constructor(private readonly c: ClientCredentialsConfig, private readonly now: () => number = Date.now) {}

  /** 使える鍵を返す (無いか、期限が近ければ取りに行く) */
  async get(): Promise<string> {
    if (this.token && this.now() < this.expiresAt) return this.token;
    this.inFlight ??= this.fetchToken().finally(() => { this.inFlight = null; });
    return this.inFlight;
  }

  /** 相手が 401 を返したとき。rejected (拒まれた鍵) がいまの鍵と同じなら捨て、次の get() で取り直す。省くと必ず捨てる */
  invalidate(rejected?: string): void {
    if (rejected !== undefined && rejected !== this.token) return; // もう新しい鍵に替わっている
    this.token = null;
    this.expiresAt = 0;
  }

  private async fetchToken(): Promise<string> {
    const body = new URLSearchParams({ grant_type: 'client_credentials' });
    if (this.c.audience) body.set('audience', this.c.audience);
    if (this.c.scope) body.set('scope', this.c.scope);
    const basic = Buffer.from(`${encodeURIComponent(this.c.clientId)}:${encodeURIComponent(this.c.clientSecret)}`).toString('base64');
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), this.c.timeoutMs ?? 10000);
    let json: { access_token?: unknown; expires_in?: unknown; token_type?: unknown } | null;
    try {
      const res = await fetch(this.c.tokenUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', authorization: `Basic ${basic}` },
        body: body.toString(),
        signal: ac.signal,
        redirect: 'manual', // 転送は追わない (呼び出しの土台とそろえる)
      });
      // 応答の本文は、誤りのときも載せない (秘密情報が混じることがある)
      if (!res.ok) { await res.body?.cancel(); throw new TokenError(`鍵を取れませんでした (状態 ${res.status})`, res.status); }
      // 本文を読み終えるまで時間切れを効かせる
      json = (await res.json().catch((e: unknown) => { if (ac.signal.aborted) throw e; return null; })) as typeof json;
    } catch (e) {
      if (e instanceof TokenError) throw e;
      throw new TokenError(ac.signal.aborted ? '鍵の取り先が時間内に答えませんでした' : `鍵の取り先につながりません (${e instanceof Error ? e.message : String(e)})`);
    } finally {
      clearTimeout(timer);
    }
    if (!json || typeof json.access_token !== 'string' || !json.access_token) throw new TokenError('鍵の取り先の応答に access_token がありません');
    if (typeof json.token_type === 'string' && json.token_type.toLowerCase() !== 'bearer') throw new TokenError(`鍵の種類が bearer ではありません (${json.token_type})`);
    // expires_in は数か、数字の文字 (古い取り先は "3599" のように文字で返す)
    const exp = typeof json.expires_in === 'number' ? json.expires_in : typeof json.expires_in === 'string' && /^\d+$/.test(json.expires_in) ? Number(json.expires_in) : 0;
    const lifetimeMs = exp > 0 ? exp * 1000 : 0;
    const skew = Math.min(this.c.refreshSkewMs ?? 60000, lifetimeMs / 10);
    this.token = json.access_token;
    // expires_in が無ければ、使い回さない (毎回取る)
    this.expiresAt = lifetimeMs ? this.now() + lifetimeMs - skew : 0;
    return this.token;
  }
}
