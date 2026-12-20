// 応答の伏せ字の土台 (redact.ts) と、呼び出しの土台に redact を渡したとき (#1653)。
// 流し方: npx tsx --test ai-skills/generate-code/golden-examples/retail-external-nestjs/test/redact.test.ts
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { isSecretAssignLine, isSecretKeyName, makeRedactor, makeStreamLineRedactor, SECRET_ASSIGN_SHAPE_PATTERNS, SECRET_LIKE_PATTERNS, type ResponseRedaction } from '../src/external/redact';
import { callExternal } from '../src/external/external-call';
// 意味の正本 (Harmony の shared)。土台が正本とずれていないかを、同じ入力で比べる
import { applyResponseRedaction, isSecretAssignLine as sharedIsSecretAssignLine, isSecretKeyName as sharedIsSecretKeyName, redactStreamLine, SECRET_ASSIGN_SHAPE_PATTERNS as SHARED_ASSIGN_PATTERNS, SECRET_LIKE_PATTERNS as SHARED_PATTERNS } from '../../../../../shared/src/responseRedaction';
// PR #1676 のレビューの再現の台本の例 (shared の試験と同じ)
import { PROBE_ASSIGN_KEEP, PROBE_ASSIGN_MASK, PROBE_FP, PROBE_FP_HARBOR_MASKS, PROBE_KNOWN_MISS, PROBE_MATCH, PROBE_SECRET, PROBE_STREAM } from '../../../../../shared/src/__fixtures__/redactionProbe';

const screen = { screen: ['$ ls', 'export API_TOKEN=abc', 'id ata_123 end\r', 'Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFiY2RlZmdo', 'commit 3f786850e387550fdab836ed7e6dc881de23001b', '\x1b[31mto\x1b[0mken=1', '\x1b]8;;https://x/\x1b\\link\x1b]8;;\x1b\\', 'ok'].join('\n'), cols: 80, items: [{ text: 'password: x' }, { text: 'fine' }] };
const tokenBody = { access_token: 'abc', refresh_token: 'def', password: 'hunter2', expires_in: 3600, nested: { clientSecret: 'x', apiKey: 42 }, note: 'password=hunter2hunter2', id: 12345678901234567890 };
const decls: ResponseRedaction[] = [
  { preset: 'secretLike' },
  { preset: 'secretLike', fields: ['screen'] },
  { patterns: ['ata_\\w+'], scope: 'match', replacement: '***' },
  { patterns: ['PASSWORD'], ignoreCase: false, fields: ['items.text'] },
  { patterns: ['password'], fields: ['items.text', 'nothing.here'] },
  { preset: 'secretLike', patterns: ['ata_', 'atd_'], fields: ['screen'], terminal: true },
  { preset: 'secretLike', scope: 'match', terminal: true },
  { preset: 'secretLike', scope: 'match', patterns: ['ata_\\w+'], replacement: '***' },
  { preset: 'secretLike', fields: ['nested.apiKey', 'access_token'] },
  { preset: 'secretAssign' },
  { preset: 'secretAssign', fields: ['screen'] },
  { preset: 'secretAssign', patterns: ['ata_', 'atd_'], fields: ['screen'], terminal: true },
  { preset: 'secretAssign', fields: ['nested.apiKey', 'access_token'] },
];

describe('redact.ts は正本 (shared の applyResponseRedaction) と同じ結果', () => {
  it('決まった型の組が同じ', () => { assert.deepEqual([...SECRET_LIKE_PATTERNS], [...SHARED_PATTERNS]); assert.deepEqual([...SECRET_ASSIGN_SHAPE_PATTERNS], [...SHARED_ASSIGN_PATTERNS]); });
  it('Cookie の =・全角の ＝・引用符の後ろの全角の ：・JSON の Cookie・日本語の名前・「」の中の値を、どの preset・scope でも残さない (正本と同じ結果。HM-336)', () => {
    const V = 'ZQabc1234';
    const leaks = [`Cookie=${V}`, `Set-Cookie＝${V}`, `pass＝${V}`, `Authorization＝${V}`, `"pass"：${V}`, `{"Cookie": "${V}"}`, `パスワード: ${V}`, '暗証番号：1234abcd', `パスワード＝${V}`, `パスワード「${V}」`, `パスワードは「${V}」です`, `password「${V}」`, `token「${V}」`];
    const keeps = ['compass: north 1234', 'bypass=ZQabc1234', 'パスワードを忘れた場合は、再設定してください', '「パスワード」を忘れた方は、こちら', 'パスワード「パスワード」を入力してください', 'トークン: ZQabc1234', '鍵：ZQabc1234'];
    for (const preset of ['secretLike', 'secretAssign'] as const) {
      for (const scope of [undefined, 'line', 'match'] as const) {
        const d: ResponseRedaction = { preset, ...(scope ? { scope } : {}) };
        for (const l of leaks) {
          const out = makeRedactor(d)(l) as string;
          assert.ok(!out.includes(V) && !out.includes('1234abcd'), `${preset}/${scope}: ${l} → ${out}`);
          assert.equal(out, applyResponseRedaction(l, d), `${preset}/${scope}: ${l}`);
        }
        for (const l of keeps) assert.equal(makeRedactor(d)(l), l, `${preset}/${scope}: ${l}`);
      }
    }
  });
  it('括弧・太字で囲んだ名前・『』（）の値・全角の空白を、どの preset・scope でも残さない (正本と同じ結果。HM-338)', () => {
    const V = 'ZQabc1234';
    const leaks = [`Authorization『${V}』`, `Cookie（${V}）`, `パスワード『${V}』`, `パスワードは（${V}）`, `pass『${V}』`, `**Cookie**: ${V}`, `**Authorization**: ${V}`, `**pass**: ${V}`, `「パスワード」：${V}`, `「Cookie」=${V}`, `パスワード　：　${V}`, `**パスワード：** ${V}`, `パスワード：『 ${V} 』`, `暗証番号：（ ${V} ）`, `『Set-Cookie』　=　${V}`];
    const keeps = ['compass: north 1234', 'bypass=ZQabc1234', '「パスワード」を忘れた方は、こちら', '**パスワード**の決まり', 'トークンの数: 345', 'これは **大事な** 文です。`code` も __強調__ します', 'パスワード（英数字8文字以上）を入力', 'Cookie（クッキー）とは', 'パスワード「入力」ボタン'];
    for (const preset of ['secretLike', 'secretAssign'] as const) {
      for (const scope of [undefined, 'line', 'match'] as const) {
        const d: ResponseRedaction = { preset, ...(scope ? { scope } : {}) };
        for (const l of leaks) {
          const out = makeRedactor(d)(l) as string;
          assert.ok(!out.includes('abc1234'), `${preset}/${scope}: ${l} → ${out}`);
          assert.equal(out, applyResponseRedaction(l, d), `${preset}/${scope}: ${l}`);
        }
        for (const l of keeps) assert.equal(makeRedactor(d)(l), l, `${preset}/${scope}: ${l}`);
      }
    }
  });
  it('長い行 (括弧・** ・全角の空白の繰り返し) で遅くならない (HM-338)', () => {
    for (const preset of ['secretLike', 'secretAssign'] as const) {
      for (const scope of [undefined, 'match'] as const) {
        for (const u of ['**', '「', '『 ', ' 』', '\u3000', '「Cookie」', '**Cookie**: ', 'パスワード：『 ', 'Cookie（', 'pass『']) {
          const t0 = Date.now();
          makeRedactor({ preset, ...(scope ? { scope } : {}) })(u.repeat(Math.ceil(1_000_000 / u.length)));
          assert.ok(Date.now() - t0 < 4000, `${preset}/${scope} ${JSON.stringify(u)}: ${Date.now() - t0} ms`);
        }
      }
    }
  });
  it('長い行 (1MB の 1 行・同じ語の繰り返し) で遅くならない (HM-336)', () => {
    for (const preset of ['secretLike', 'secretAssign'] as const) {
      for (const scope of [undefined, 'match'] as const) {
        for (const u of ['パスワード「', 'password「', 'Cookie=', 'pass＝', '暗証番号：1', 'パスワード']) {
          const t0 = Date.now();
          makeRedactor({ preset, ...(scope ? { scope } : {}) })(u.repeat(Math.ceil(1_000_000 / u.length)));
          assert.ok(Date.now() - t0 < 4000, `${preset}/${scope} ${u}: ${Date.now() - t0} ms`);
        }
      }
    }
  });
  it('区切りが全角のコロン (：) の Authorization・Cookie・Set-Cookie・pass の行を伏せる (正本と同じ。性質の試験で見つかった #1745)', () => {
    for (const l of ['Authorization：ZQabcvalue1', 'Cookie：sid=ZQabcvalue2', 'Set-Cookie：sid=ZQabcvalue3', 'pass：ZQabcvalue4']) {
      assert.equal(makeRedactor({ preset: 'secretLike' })(l), '[伏せた]', l);
      assert.equal(makeRedactor({ preset: 'secretLike' })(l), applyResponseRedaction(l, { preset: 'secretLike' }), l);
    }
  });
  for (const d of decls) {
    it(JSON.stringify(d), () => {
      assert.deepEqual(makeRedactor(d)(screen), applyResponseRedaction(screen, d));
      assert.deepEqual(makeRedactor(d)(screen.screen), applyResponseRedaction(screen.screen, d));
      assert.equal(makeStreamLineRedactor(d)(JSON.stringify(screen)), redactStreamLine(JSON.stringify(screen), d));
      assert.equal(makeStreamLineRedactor(d)('plain token line'), redactStreamLine('plain token line', d));
      assert.deepEqual(makeRedactor(d)(tokenBody), applyResponseRedaction(tokenBody, d));
      const raw = '{"id": 12345678901234567890, "screen": "ok"}';
      assert.equal(makeStreamLineRedactor(d)(raw), redactStreamLine(raw, d));
    });
  }
});

describe('preset secretAssign (#1710 の 2 つ目の頼み) を、土台でも正本と同じに扱う', () => {
  const A: ResponseRedaction = { preset: 'secretAssign' };
  it('秘密の代入・鍵の形は伏せる', () => { for (const line of PROBE_ASSIGN_MASK) assert.equal(makeRedactor(A)(line), '[伏せた]', line); });
  it('語があるだけの説明・条件文・パイプ・使用量は残す', () => { for (const line of PROBE_ASSIGN_KEEP) assert.equal(makeRedactor(A)(line), line, line); });
  it('行の判定が正本と同じ', () => { for (const line of [...PROBE_ASSIGN_MASK, ...PROBE_ASSIGN_KEEP, ...PROBE_FP, ...PROBE_FP_HARBOR_MASKS, ...PROBE_KNOWN_MISS]) assert.equal(isSecretAssignLine(line), sharedIsSecretAssignLine(line), line); });
  it('受け入れの条件の 8 行', () => {
    for (const l of ['password=値', 'this.apiToken = "値"', '{"api_token":"値"}']) assert.equal(makeRedactor(A)(l), '[伏せた]', l);
    for (const l of ['if (!token || expired) return', 'cat log | grep token', 'max_tokens: 12,345', '{"input_tokens":12345}', 'token の数を数える']) assert.equal(makeRedactor(A)(l), l, l);
  });
});

describe('再現の台本 (PR #1676 のレビュー) の例を、土台でも同じに扱う', () => {
  it('秘密は伏せる', () => { for (const [label, input, r, want] of PROBE_SECRET) assert.deepEqual(makeRedactor(r)(input), want, label); });
  it('誤検知の候補は伏せない・知られている伏せ漏れも正本と同じ', () => { for (const line of [...PROBE_FP, ...PROBE_KNOWN_MISS]) assert.equal(makeRedactor({ preset: 'secretLike' })(line), line, line); });
  it('harbor が伏せる誤検知の候補は伏せる (harbor ⊆ preset)', () => { for (const line of PROBE_FP_HARBOR_MASKS) assert.equal(makeRedactor({ preset: 'secretLike' })(line), '[伏せた]', line); });
  it('欄の名前の見分けが正本と同じ', () => {
    for (const k of ['access_token', 'token_endpoint', 'tokenCount', 'passwordPolicy', 'secretSanta', 'accessKeyId', 'token_type', 'apiKey', 'api_key', 'x-api-key', 'Set-Cookie', 'clientSecret', 'authorization_endpoint', 'Authorization', 'tokens', 'sort_key', 'ssh_key', 'master_key', 'hmacKey', 'storage_account_key', 'key', 'password2', 'password_confirmation', 'passcode', 'otp', 'primary_key', 'cache_key', 'idempotency_key', 'object_key', 'sortKey', 'pin', 'keyId', 'tokens', 'input_tokens', 'max_tokens']) assert.equal(isSecretKeyName(k), sharedIsSecretKeyName(k), k);
  });
  it('道の形でない欄だけのときは、何も伏せない (正本と同じ。細かい 1)', () => {
    const d: ResponseRedaction = { preset: 'secretLike', fields: ['a-b'] };
    assert.deepEqual(makeRedactor(d)({ a: 'token=x' }), { a: 'token=x' });
    assert.deepEqual(makeRedactor(d)({ a: 'token=x' }), applyResponseRedaction({ a: 'token=x' }, d));
  });
  it('流しの行は伏せる所が無ければ元のまま', () => { for (const [line, r] of PROBE_STREAM) assert.equal(makeStreamLineRedactor(r)(line), line, line); });
});

describe('3 回目のレビュー (48395384) の直しも、正本と同じ', () => {
  const P: ResponseRedaction = { preset: 'secretLike' };
  const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIBOgIBAAJBAK\nabc\n-----END RSA PRIVATE KEY-----';
  const inputs: unknown[] = [
    'Basic configuration settings', 'Basic authentication is disabled', 'Basic dXNlcjpwYXNzd29yZA==', 'Fortune cookie: yum',
    { token_endpoint: 'https://oauth2.googleapis.com/token', issuer: 'https://accounts.example.com', tokenCount: 5 },
    { password: 123456, passcode: 1234, otp: [12, 34], token_count: 3, password_set: true, secret: null, sort_key: 'a', key: 'k' },
    { note: `before\n${pem}\nafter` }, `x\r\n${pem.replace(/\n/g, '\r\n')}\r\ny`,
  ];
  it('Basic・欄の名前・数・PEM', () => { for (const v of inputs) assert.deepEqual(makeRedactor(P)(v), applyResponseRedaction(v, P), JSON.stringify(v)); });
  it('流しの行の PEM', () => { const l = JSON.stringify({ screen: `ok\n${pem}` }); assert.equal(makeStreamLineRedactor(P)(l), redactStreamLine(l, P)); assert.equal(makeStreamLineRedactor(P)(l), JSON.stringify({ screen: 'ok\n[伏せた]\n[伏せた]\n[伏せた]\n[伏せた]' })); });
});

describe('4 回目のレビュー (e59ec5fc) の直しも、正本と同じ', () => {
  const P: ResponseRedaction = { preset: 'secretLike' };
  const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIBOgIBAAJBAK\nabc\n-----END RSA PRIVATE KEY-----';
  it('件数の欄の数は伏せない・PEM は行の数を変えない・END が無ければ終わりまで・terminal の色の指定', () => {
    const inputs: Array<[unknown, ResponseRedaction]> = [
      [{ usage: { input_tokens: 50, output_tokens: 12, total_tokens: 62 }, tokens: 5, max_tokens: 100, token: 'abc' }, P],
      [{ note: `before\n${pem}\nafter` }, P],
      ['ok\n-----BEGIN PRIVATE KEY-----\nMIIB\nabc', P],
      ['\x1b[31m-----BEGIN RSA PRIVATE KEY-----\nMIIB\x1b[0m\n\x1b[32m-----END RSA PRIVATE KEY-----\x1b[0m', { preset: 'secretLike', terminal: true }],
    ];
    for (const [v, d] of inputs) assert.deepEqual(makeRedactor(d)(v), applyResponseRedaction(v, d), JSON.stringify(v));
    assert.deepEqual(makeRedactor(P)({ usage: { input_tokens: 50 }, tokens: 5 }), { usage: { input_tokens: 50 }, tokens: 5 });
  });
  it('END の無い BEGIN が多い大きな文字でも 2 乗に遅くならない', () => {
    const t0 = performance.now();
    makeRedactor(P)({ a: '-----BEGIN RSA PRIVATE KEY-----x'.repeat(100_000) });
    assert.ok(performance.now() - t0 < 200);
  });
});

describe('5 回目のレビュー (c97abc88) の Nit も、正本と同じ', () => {
  const P: ResponseRedaction = { preset: 'secretLike' };
  it('PGP の秘密鍵・tokens の欄の文字・説明の文の中の BEGIN', () => {
    const inputs: Array<[unknown, ResponseRedaction]> = [
      ['a\n-----BEGIN PGP PRIVATE KEY BLOCK-----\n\nlQOYBGXabc\n-----END PGP PRIVATE KEY BLOCK-----\nb', P],
      ['-----BEGIN PGP PUBLIC KEY BLOCK-----\nmQENBGX\n-----END PGP PUBLIC KEY BLOCK-----', P],
      [{ tokens: ['shortsecret1', 3], input_tokens: 50, refresh_tokens: { a: 'x', n: 2 } }, P],
      [{ data: { tokens: ['shortsecret1'] } }, { preset: 'secretLike', fields: ['data.tokens'] }],
      ['Paste a key like -----BEGIN RSA PRIVATE KEY----- here\nline2\nline3', P],
    ];
    for (const [v, d] of inputs) assert.deepEqual(makeRedactor(d)(v), applyResponseRedaction(v, d), JSON.stringify(v));
    assert.deepEqual(makeRedactor(P)({ tokens: ['shortsecret1', 3] }), { tokens: ['[伏せた]', 3] });
  });
});

describe('呼び出しの土台に redact を渡す', () => {
  let server: http.Server;
  let base = '';
  before(async () => {
    server = http.createServer((req, res) => {
      res.writeHead(req.url === '/bad' ? 500 : 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ screen: 'hello\ntoken=abc', status: 'ok' }));
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => new Promise<void>((ok) => { server.closeAllConnections(); server.close(() => ok()); }));

  it('成功の判定の前に伏せ、結果の body は伏せたもの。失敗の body も伏せる', async () => {
    const redact = makeRedactor({ preset: 'secretLike', fields: ['screen'] });
    let seen: unknown;
    const ok = await callExternal({ method: 'POST', url: `${base}/ok`, timeoutMs: 500, redact, isSuccess: (s, b) => { seen = b; return s === 200; } });
    assert.equal(ok.kind, 'success');
    assert.deepEqual(ok.kind === 'success' && ok.body, { screen: 'hello\n[伏せた]', status: 'ok' });
    assert.deepEqual(seen, { screen: 'hello\n[伏せた]', status: 'ok' });
    const bad = await callExternal({ method: 'POST', url: `${base}/bad`, timeoutMs: 500, redact });
    assert.deepEqual(bad.kind === 'failure' && bad.body, { screen: 'hello\n[伏せた]', status: 'ok' });
  });
});

describe('preset の scope: match (HM-321) を、土台でも正本と同じに扱う', () => {
  it('値と鍵の形だけを置き換え、名前は残す。元の値は残らない', () => {
    for (const [line, preset, want, secrets] of PROBE_MATCH) {
      const out = makeRedactor({ preset, scope: 'match' })(line) as string;
      assert.equal(out, want, line);
      for (const v of secrets) assert.ok(!out.includes(v), `${line}: ${v}`);
    }
  });
  it('正本と同じ結果 (行・色の指定つき・置き換える文字・PEM)', () => {
    const pem = 'a\n-----BEGIN PRIVATE KEY-----\nMIIEv\n-----END PRIVATE KEY-----\nb';
    const cases = [...PROBE_ASSIGN_MASK, ...PROBE_ASSIGN_KEEP, ...PROBE_FP, ...PROBE_FP_HARBOR_MASKS, ...PROBE_KNOWN_MISS, '\x1b[31mpass\x1b[0mword=\x1b[32mhun\x1b[0mter2 ok', pem];
    for (const preset of ['secretLike', 'secretAssign'] as const) {
      for (const extra of [{}, { terminal: true }, { replacement: '***' }]) {
        const d: ResponseRedaction = { preset, scope: 'match', ...extra };
        for (const line of cases) assert.deepEqual(makeRedactor(d)(line), applyResponseRedaction(line, d), `${preset} ${JSON.stringify(extra)} ${line}`);
      }
    }
  });
});

describe('形をそろえる段の遅さと、前の版からの後退 (正本と同じ)', () => {
  it('長い空白の並びで、行の長さの 2 乗にならない', () => {
    for (const line of ['パスワード' + '　'.repeat(200_000) + 'x', '「a' + ' '.repeat(200_000) + 'b']) {
      const t = performance.now();
      makeRedactor({ preset: 'secretLike' })(line);
      assert.ok(performance.now() - t < 1000);
    }
  });
  it('括弧の補足のあとの値・日本語が混じり数字か記号のある値を残さない', () => {
    const red = makeRedactor({ preset: 'secretLike' });
    assert.ok(!String(red('パスワード：（本番環境）Zq7xK2pW9m')).includes('Zq7xK2pW9m'));
    assert.ok(!String(red('パスワード「本番Zq7-9x」')).includes('Zq7-9x'));
  });
});

describe('独立レビューの指摘 (正本と同じ)', () => {
  it('末尾を詰める所で 2 乗にならない・括弧のあとの空白の値を残さない・案内の文は伏せない', () => {
    const red = makeRedactor({ preset: 'secretLike', scope: 'match' });
    const t = performance.now();
    red('--password=a' + ','.repeat(200_000) + 'b');
    assert.ok(performance.now() - t < 1000);
    assert.ok(!String(red('パスワード：（本番） Ab12cd')).includes('Ab12cd'));
    assert.equal(red('パスワード「8文字以上」を入力'), 'パスワード「8文字以上」を入力');
  });
});
