import { describe, it, expect } from "vitest";
import { applyResponseRedaction, isSecretAssignLine, isSecretKeyName, redactStreamLine, responseRedactionProblems, SECRET_ASSIGN_SHAPE_PATTERNS, SECRET_LIKE_PATTERNS, type ResponseRedaction } from "./responseRedaction.js";
import { harborMaskSecretLines } from "./__fixtures__/harborMaskSecretLines.js";
import { PROBE_ASSIGN_KEEP, PROBE_ASSIGN_MASK, PROBE_FP, PROBE_FP_HARBOR_MASKS, PROBE_KNOWN_MISS, PROBE_MATCH, PROBE_SECRET, PROBE_STREAM } from "./__fixtures__/redactionProbe.js";

describe("外部システムの応答の伏せ字 (#1653)", () => {
  // harbor の画面の読み取り (session-peek の sessions.read) の応答の見本
  const screen = {
    screen: ["$ ls", "README.md", "export API_TOKEN=abc", "password: hunter2", "ok"].join("\n"),
    cols: 80,
    rows: 24,
    meta: { note: "secret note" },
  };

  it("preset secretLike は、秘密らしい語の行を伏せ、ほかの行と数は変えない", () => {
    const out = applyResponseRedaction(screen, { preset: "secretLike" }) as typeof screen;
    expect(out.screen.split("\n")).toEqual(["$ ls", "README.md", "[伏せた]", "[伏せた]", "ok"]);
    expect(out.cols).toBe(80);
    expect(out.meta.note).toBe("[伏せた]");
    // 元は変えない
    expect(screen.screen).toContain("hunter2");
  });

  it("鍵の形 (よく知られた頭・英字と数字が混ざった長い並び・PEM) を伏せる", () => {
    const text = ["ghp_abcdefghijklmnopqrstuvwxyz0123", "x AKIAABCDEFGHIJKLMNOP y", "Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFiY2RlZmdo", "-----BEGIN RSA PRIVATE KEY-----", "-----END RSA PRIVATE KEY-----", "hello world", "commit 3f786850e387550fdab836ed7e6dc881de23001b"].join("\n");
    // PEM は BEGIN から END まで伏せる (END が無ければ文字の終わりまで。4 回目のレビューの細かい 1)
    expect(String(applyResponseRedaction(text, { preset: "secretLike" })).split("\n")).toEqual(["[伏せた]", "[伏せた]", "[伏せた]", "[伏せた]", "[伏せた]", "hello world", "commit 3f786850e387550fdab836ed7e6dc881de23001b"]);
  });

  it("fields を書くと、その欄の下だけを見る (配列の要素もたどる)", () => {
    const out = applyResponseRedaction(screen, { preset: "secretLike", fields: ["screen"] }) as typeof screen;
    expect(out.screen.split("\n")[2]).toBe("[伏せた]");
    expect(out.meta.note).toBe("secret note");
    const rows = applyResponseRedaction({ items: [{ text: "token=1" }, { text: "fine" }] }, { patterns: ["token="], fields: ["items.text"] });
    expect(rows).toEqual({ items: [{ text: "[伏せた]" }, { text: "fine" }] });
    // 無い欄は何もしない
    expect(applyResponseRedaction({ a: "token" }, { patterns: ["token"], fields: ["b"] })).toEqual({ a: "token" });
  });

  it("自分の型・scope match・置き換える文字・大文字と小文字・\\r\\n", () => {
    expect(applyResponseRedaction("id ata_123 end\r\nok", { patterns: ["ata_\\w+"], scope: "match", replacement: "***" })).toBe("id *** end\r\nok");
    expect(applyResponseRedaction("KEY=1", { patterns: ["key="] })).toBe("[伏せた]");
    expect(applyResponseRedaction("KEY=1", { patterns: ["key="], ignoreCase: false })).toBe("KEY=1");
    expect(applyResponseRedaction(42, { preset: "secretLike" })).toBe(42);
    expect(applyResponseRedaction(screen, undefined)).toBe(screen);
  });

  it("点検: 正しい形は指摘なし。型も preset も無い・読めない正規表現・空に合う型・知らない欄・道の形を知らせる", () => {
    expect(responseRedactionProblems({ preset: "secretLike" })).toEqual([]);
    expect(responseRedactionProblems({ patterns: ["ata_", "atd_"], scope: "match", replacement: "x", fields: ["screen", "data.text"] })).toEqual([]);
    expect(responseRedactionProblems({})[0]).toContain("1 つ以上");
    expect(responseRedactionProblems({ patterns: ["(a"] })[0]).toContain("正規表現として読めません");
    expect(responseRedactionProblems({ patterns: ["x*"] })[0]).toContain("すべての行");
    expect(responseRedactionProblems({ preset: "secretLike", mode: "x" })[0]).toContain("知らない欄");
    expect(responseRedactionProblems({ preset: "secretLike", fields: ["a[0]"] })[0]).toContain("応答の本体からの道");
    expect(responseRedactionProblems({ preset: "all" })[0]).toContain("secretLike");
    expect(responseRedactionProblems("x")[0]).toContain("形が誤っています");
  });

  it("誤った型は当てるときに使わない (落ちない)", () => {
    expect(applyResponseRedaction("token", { patterns: ["(a", "tok"] })).toBe("[伏せた]");
  });
});

// harbor のコンソールの画面 (sessions.read の screen) に出うる行
const ESC = "\x1b";
const CORPUS = [
  "$ ls -la", "README.md  package.json", "", "  ok  ", "合格しました (12 件)",
  "export API_TOKEN=abcdefgh1234", "password: hunter2", "Password = <パスワード>", "my secret plan", "use key=abc", "KEY=VALUE",
  "ata_0123456789abcdefXYZ", "atd_xxxxxxxxxxxxxxxxxxxx", "harbor ata_",
  "load credentials.json", "Authorization: Basic", "enter passphrase", "private_key path",
  "monkey=banana", "Tokenizer loaded", "max_tokens: 1024", "Secretary of State", "mytoken=abc",
  // 再レビュー (55e9f11c) の M1: 大文字の続く名前・複数形・大文字小文字の混ざり・短い値の KEY=
  "PGPASSWORD=hunter2", "DBPASSWORD=hunter2", "AUTHTOKEN=abc123", "export SLACKTOKEN=xoxp", "GITHUB_TOKENS=abc", "PassWord: hunter2", "KEY=hunter2",
  "ghp_abcdefghijklmnopqrstuvwxyz0123", "github_pat_11ABCDEFG0123456789_abcdefghijklmnop", "sk-abcdefghijklmnopqrstuvwxyz", "AIzaSyA1234567890abcdefghijklmnopqrstu",
  "xoxb-1234567890-abcdef", "aws AKIAABCDEFGHIJKLMNOP", "ASIAABCDEFGHIJKLMNOP", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abcdefghijk",
  "Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345", "curl https://user:pa55word@example.com/x", "https://example.com/a@b",
  "-----BEGIN OPENSSH PRIVATE KEY-----", "--password=Secr3tValue", "--api-key Abcdefgh12345",
  "commit 3f786850e387550fdab836ed7e6dc881de23001b", "sha256 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
  "3F786850E387550FDAB836ED7E6DC881DE23001B", "3f786850e387550fdab836ed7e6dc881de23001b0",
  "Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFiY2RlZmdoaWpr", "Abc_def-123_Ghi-456_jkl-789_MNO-012_pqr-345", "550e8400-e29b-41d4-a716-446655440000",
  "very_long_identifier_name_without_any_digits_at_all_here", "ABCDEFGHIJKLMNOPQRSTUVWXYZ_0123456789_ABCDEF",
  `${ESC}[31mto${ESC}[0mken=abc`, `${ESC}[1m${ESC}[32mPASSED${ESC}[0m`, `${ESC}]8;;https://x.example/?token=1${ESC}\\link${ESC}]8;;${ESC}\\ text`, `${ESC}[33mpass${ESC}[0mword: x${ESC}[0m`,
  "line with cr\r", "tab\tseparated", "\x07bell",
];
// secretLike が harbor より多く伏せる行 (harbor の SECRET_LINE に無い語: credential・authorization・passphrase・private key)。安全の側の違いとして認める
const MORE_THAN_HARBOR = new Set(["load credentials.json", "Authorization: Basic", "enter passphrase", "private_key path"]);
// secretLike が harbor より伏せない行。方針 (再レビューの M1・harbor の決め): preset は harbor が伏せる行を 1 行も伏せ漏らさないので、空でなければならない
const LESS_THAN_HARBOR = new Set<string>();
const HARBOR_LIKE: ResponseRedaction = { preset: "secretLike", patterns: ["ata_", "atd_"], terminal: true };

describe("harbor の伏せ字 (fn.maskSecretLines) と照らす (#1653)", () => {
  it("方針: harbor が伏せる行は、preset secretLike + 型 ata_・atd_ + terminal も全部伏せる (harbor ⊆ preset。LESS_THAN_HARBOR は空)", () => {
    expect(LESS_THAN_HARBOR.size).toBe(0);
    const leaked = CORPUS.filter((l) => harborMaskSecretLines(l) !== l && applyResponseRedaction(l, HARBOR_LIKE) !== harborMaskSecretLines(l));
    expect(leaked).toEqual([]);
  });
  it("harbor が伏せる行は、語の中の一部に合っただけの行を除き、preset secretLike + 型 ata_・atd_ + terminal で同じに伏せる (色の指定の残し方も同じ)", () => {
    for (const line of CORPUS) {
      const h = harborMaskSecretLines(line);
      const m = applyResponseRedaction(line, HARBOR_LIKE);
      if (MORE_THAN_HARBOR.has(line)) { expect(m, line).toBe("[伏せた]"); expect(h, line).not.toBe("[伏せた]"); continue; }
      if (LESS_THAN_HARBOR.has(line)) { expect(m, line).toBe(line); expect(h, line).toBe("[伏せた]"); continue; }
      expect(m, JSON.stringify(line)).toBe(h);
    }
  });
  it("違う行は MORE_THAN_HARBOR と LESS_THAN_HARBOR だけ", () => {
    const diff = CORPUS.filter((l) => applyResponseRedaction(l, HARBOR_LIKE) !== harborMaskSecretLines(l));
    expect(diff.sort()).toEqual([...MORE_THAN_HARBOR, ...LESS_THAN_HARBOR].sort());
  });
  it("harbor の画面の値 (screen・cols・rows) を fields: [screen] で伏せると、harbor の maskSecretLines と同じ", () => {
    // BEGIN だけの PEM の行は除く: 行をまとめた値では、preset は END が無ければ文字の終わりまで伏せる (harbor より多く伏せる側の違い。4 回目のレビューの細かい 1)
    const value = { screen: CORPUS.filter((l) => !MORE_THAN_HARBOR.has(l) && !LESS_THAN_HARBOR.has(l) && !l.startsWith("-----BEGIN")).join("\n"), cols: 120, rows: 40 };
    expect(applyResponseRedaction(value, { ...HARBOR_LIKE, fields: ["screen"] })).toEqual(harborMaskSecretLines(value));
  });
  it("流しの data: の行 (JSON) に当てる: screen の欄だけ伏せ、ほかの欄・JSON でない行も扱う", () => {
    const line = JSON.stringify({ screen: "ok\ntoken=1", cols: 80, note: "token" });
    expect(JSON.parse(redactStreamLine(line, { ...HARBOR_LIKE, fields: ["screen"] }))).toEqual({ screen: "ok\n[伏せた]", cols: 80, note: "token" });
    expect(redactStreamLine("plain token", HARBOR_LIKE)).toBe("[伏せた]");
    expect(redactStreamLine(line, undefined)).toBe(line);
  });
});

describe("レビューの指摘 (PR #1676): 秘密が漏れる組み合わせ", () => {
  it("M1: preset と scope: match を合わせると、値と鍵の形だけを置き換える (語だけを置き換えて値を残さない。HM-321)", () => {
    const r: ResponseRedaction = { preset: "secretLike", scope: "match", patterns: ["ata_\\w+"], replacement: "***" };
    expect(applyResponseRedaction("password=hunter2hunter2", r)).toBe("password=***");
    expect(applyResponseRedaction("Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345", r)).toBe("Authorization: ***");
    expect(applyResponseRedaction("id ata_123 end", r)).toBe("id *** end");
    expect(responseRedactionProblems(r)).toEqual([]);
  });
  it("M2: JSON の欄の名前が秘密を表すなら、値 (文字・数) を伏せる (入れ子の中も。3 回目のレビューの細かい 2 で数も伏せる)", () => {
    const body = { access_token: "abc", refresh_token: "def", password: "hunter2", expires_in: 3600, token_type: "bearer", nested: { clientSecret: "x", pin: 1234, apiKey: 42 }, list: [{ secret: "s" }] };
    expect(applyResponseRedaction(body, { preset: "secretLike" })).toEqual({
      access_token: "[伏せた]", refresh_token: "[伏せた]", password: "[伏せた]", expires_in: 3600, token_type: "bearer",
      nested: { clientSecret: "[伏せた]", pin: 1234, apiKey: "[伏せた]" }, list: [{ secret: "[伏せた]" }],
    });
    // fields で欄を指しても、その欄の名前で伏せる
    expect(applyResponseRedaction({ data: { access_token: "abc", user: "u" } }, { preset: "secretLike", fields: ["data.access_token", "data.user"] })).toEqual({ data: { access_token: "[伏せた]", user: "u" } });
  });
  it("S2: 流しの行は、伏せる所が無ければ元のまま返す (大きな整数・空白・エスケープを変えない)", () => {
    const line = '{"id": 12345678901234567890, "html": "\\u003cb\\u003e", "screen": "ok"}';
    expect(redactStreamLine(line, { preset: "secretLike", fields: ["screen"] })).toBe(line);
  });
  it("S3 (再レビューで方針を変えた): 語の中の一部 (monkey=・hotkey=・Tokenizer・Secretary・max_tokens) は、harbor も伏せるので伏せる (限り: 誤検知)。語としての秘密も伏せる", () => {
    for (const fp of ["monkey=banana", "hotkey=F5", "Tokenizer loaded", "Secretary of State", "max_tokens: 1024"]) expect(applyResponseRedaction(fp, { preset: "secretLike" }), fp).toBe("[伏せた]");
    for (const ng of ["my_token=1", "API_TOKEN=x", "accessToken: x", "Secret: x", "ssh_key=abcdefgh12", "apiKey: x", "credentials.json"]) expect(applyResponseRedaction(ng, { preset: "secretLike" }), ng).toBe("[伏せた]");
  });
  it("細かい 7: よく知られた鍵 (sk_live_・xapp-・npm_) を伏せる", () => {
    for (const k of ["sk_live_abcdefghijklmnop1234", "rk_test_abcdefghijklmnop1234", "xapp-1-A01234567-1234567890-abcdef", "npm_abcdefghijklmnopqrstuvwxyz0123456789"]) expect(applyResponseRedaction(k, { preset: "secretLike" }), k).toBe("[伏せた]");
  });
  it("細かい 2: 道の名前がプロトタイプの名前 (toString) でも、無い欄として扱う", () => {
    expect(applyResponseRedaction({ a: "token" }, { patterns: ["token"], fields: ["toString"] })).toEqual({ a: "token" });
  });
});

describe("再現の台本 (PR #1676 のレビュー)", () => {
  for (const [label, input, r, want] of PROBE_SECRET) it(`秘密は伏せる: ${label}`, () => { expect(applyResponseRedaction(input, r)).toEqual(want); });
  for (const line of PROBE_FP) it(`誤検知の候補は伏せない (harbor も伏せない): ${line}`, () => { expect(harborMaskSecretLines(line)).toBe(line); expect(applyResponseRedaction(line, { preset: "secretLike" })).toBe(line); });
  for (const line of PROBE_FP_HARBOR_MASKS) it(`誤検知の候補でも、harbor が伏せるので伏せる: ${line}`, () => {
    expect(harborMaskSecretLines(line)).toBe("[伏せた]");
    expect(applyResponseRedaction(line, { preset: "secretLike" })).toBe("[伏せた]");
  });
  for (const line of PROBE_KNOWN_MISS) it(`知られている伏せ漏れ (仕様書の「限り」): ${line}`, () => { expect(applyResponseRedaction(line, { preset: "secretLike" })).toBe(line); });
  for (const [line, r] of PROBE_STREAM) it(`流しの行は伏せる所が無ければ元のまま: ${line}`, () => { expect(redactStreamLine(line, r)).toBe(line); });
});

describe("再レビュー (55e9f11c) の指摘", () => {
  it("S1: 欄の名前は、最後の語が秘密を表すときだけ値を伏せる (数も。3 回目の細かい 2)。真偽は伏せない", () => {
    const body = {
      authorization_endpoint: "https://idp/authorize", token_endpoint: "https://idp/oauth2/issue", tokenCount: 5, passwordPolicy: { minLength: 8 }, secretSanta: "bob", accessKeyId: "id-1", token_type: "Bearer", expires_at: "2026-12-11",
      access_token: "a1", refresh_token: "r1", password: "p", nested: { clientSecret: "x", apiKey: 42, api_key: "k", privateKey: "pk" }, tokens: ["t1", 3],
    };
    expect(applyResponseRedaction(body, { preset: "secretLike" })).toEqual({
      authorization_endpoint: "https://idp/authorize", token_endpoint: "https://idp/oauth2/issue", tokenCount: 5, passwordPolicy: { minLength: 8 }, secretSanta: "bob", accessKeyId: "id-1", token_type: "Bearer", expires_at: "2026-12-11",
      access_token: "[伏せた]", refresh_token: "[伏せた]", password: "[伏せた]", nested: { clientSecret: "[伏せた]", apiKey: "[伏せた]", api_key: "[伏せた]", privateKey: "[伏せた]" }, tokens: ["[伏せた]", 3],
    });
  });
  it("細かい 3: Cookie・Set-Cookie は値の全体を伏せる (名前も値も残さない)。改行の無い Authorization Basic も伏せる", () => {
    const P: ResponseRedaction = { preset: "secretLike" };
    for (const l of ["Cookie: sid=abc123; theme=dark", "Set-Cookie: sid=abc123; Path=/; HttpOnly", "set-cookie:sid=1", "> cookie: a=b", "Authorization Basic dXNlcjpwYXNzd29yZA=="]) expect(applyResponseRedaction(l, P), l).toBe("[伏せた]");
    // scope: match では、Cookie の値の全体を置き換える
    expect(applyResponseRedaction("Set-Cookie: sid=abc123; Path=/", { preset: "secretLike", scope: "match" })).toBe("Set-Cookie: [伏せた]");
    // JSON の欄の名前が Cookie・Set-Cookie なら値の全体
    expect(applyResponseRedaction({ headers: { Cookie: "sid=abc; theme=dark", "Set-Cookie": ["sid=abc; Path=/", "x=y"] } }, P)).toEqual({ headers: { Cookie: "[伏せた]", "Set-Cookie": ["[伏せた]", "[伏せた]"] } });
    // Cookie の語を含むだけの行は伏せない
    expect(applyResponseRedaction("cookie policy updated", P)).toBe("cookie policy updated");
  });
  it("細かい 1: 道の形でない欄だけのときは、何も伏せない (本体全体を見に行かない)", () => {
    expect(applyResponseRedaction({ a: "token=x" }, { preset: "secretLike", fields: ["a-b"] })).toEqual({ a: "token=x" });
  });
});

describe("3 回目のレビュー (48395384) の指摘", () => {
  const P: ResponseRedaction = { preset: "secretLike" };
  it("S1: 欄の名前で伏せなくても、値に token などがあれば行の型で伏せる (token_endpoint の URL)。読みたい欄は fields でほかの欄だけを指す", () => {
    const body = { token_endpoint: "https://oauth2.googleapis.com/token", issuer: "https://accounts.example.com", tokenCount: 5 };
    expect(applyResponseRedaction(body, P)).toEqual({ token_endpoint: "[伏せた]", issuer: "https://accounts.example.com", tokenCount: 5 });
    expect(applyResponseRedaction(body, { preset: "secretLike", fields: ["issuer"] })).toEqual(body);
  });
  it("S2: Basic の型は base64 らしい値 (数字か + / = を含む) か Authorization の後だけ。言葉の Basic は伏せない", () => {
    for (const ok of ["Basic configuration settings", "Basic authentication is disabled", "Basic usage of the API is free"]) expect(applyResponseRedaction(ok, P), ok).toBe(ok);
    for (const ng of ["Basic dXNlcjpwYXNzd29yZA==", "Basic dXNlcjE6cGFzczEyMw", "Authorization Basic abcdefghijklmnop", "authorization: Basic abc"]) expect(applyResponseRedaction(ng, P), ng).toBe("[伏せた]");
    // 性質の試験 (responseRedaction.property.test.ts) で見つかった: 区切りが全角のコロン (：) でも、Authorization・Cookie・pass の行を伏せる (secretAssign は元から全角を見ていた)
    for (const ng of ["Authorization：ZQabcvalue1", "Cookie：sid=ZQabcvalue2", "Set-Cookie：sid=ZQabcvalue3", "pass：ZQabcvalue4"]) expect(applyResponseRedaction(ng, P), ng).toBe("[伏せた]");
    // 限り (誤検知): cookie の後に : が続く言葉は伏せる
    expect(applyResponseRedaction("Fortune cookie: yum", P)).toBe("[伏せた]");
  });
  it("細かい 1: 欄の名前の語を広げる (key は前の語が秘密を表す語のときと、ちょうど key・password に数字や _confirmation・passcode・otp)", () => {
    for (const k of ["ssh_key", "master_key", "hmacKey", "sharedKey", "storage_account_key", "webhook_key", "sessionKey", "key", "KEY", "password2", "password_confirmation", "passwordConfirmation", "passcode", "otp", "totpOtp"]) expect(isSecretKeyName(k), k).toBe(true);
    // 秘密でない key の欄 (DB・保存の場所・冪等の印)・pin (端子の番号などと紛れる: 限りの伏せ漏れ)
    for (const k of ["primary_key", "foreign_key", "sort_key", "partition_key", "cache_key", "idempotency_key", "object_key", "sortKey", "keyId", "key_id", "keyName", "pin", "user_pin", "token_count", "otp_sent_at", "password_policy"]) expect(isSecretKeyName(k), k).toBe(false);
  });
  it("細かい 2: 秘密を表す名前の欄は、数も伏せる。真偽・null と件数の欄は伏せない", () => {
    expect(applyResponseRedaction({ password: 123456, passcode: 1234, otp: [12, 34], token_count: 3, tokens: 7, password_set: true, secret: null, nested: { api_key: 42 }, big: { key: 123n } }, P))
      .toEqual({ password: "[伏せた]", passcode: "[伏せた]", otp: ["[伏せた]", "[伏せた]"], token_count: 3, tokens: 7, password_set: true, secret: null, nested: { api_key: "[伏せた]" }, big: { key: "[伏せた]" } });
  });
  it("細かい 3: 文字の値の中の PEM の秘密鍵は、BEGIN から END までの行をすべて伏せる (本体の短い行も残さない)", () => {
    const pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIBOgIBAAJBAK\nabc\n-----END RSA PRIVATE KEY-----";
    // 行の数は変えない (4 回目のレビューの S1)
    expect(applyResponseRedaction({ note: `before\n${pem}\nafter` }, P)).toEqual({ note: "before\n[伏せた]\n[伏せた]\n[伏せた]\n[伏せた]\nafter" });
    // 流しの JSON の行の文字の中も同じ
    expect(redactStreamLine(JSON.stringify({ screen: `ok\n${pem}` }), P)).toBe(JSON.stringify({ screen: "ok\n[伏せた]\n[伏せた]\n[伏せた]\n[伏せた]" }));
  });
});

describe("4 回目のレビュー (e59ec5fc) の指摘", () => {
  const P: ResponseRedaction = { preset: "secretLike" };
  const pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIBOgIBAAJBAK\nabc\n-----END RSA PRIVATE KEY-----";
  it("M1: 件数の欄 (*_tokens・tokens・max_tokens) の数は伏せない (LLM の使用量・料金の計算を壊さない)。文字の秘密は値の行の型で伏せる", () => {
    const body = { usage: { input_tokens: 50, output_tokens: 12, total_tokens: 62 }, tokens: 5, max_tokens: 100, token: "abc", list: { tokens: ["ghp_abcdefghijklmnopqrstuvwxyz0123"] } };
    expect(applyResponseRedaction(body, P)).toEqual({ usage: { input_tokens: 50, output_tokens: 12, total_tokens: 62 }, tokens: 5, max_tokens: 100, token: "[伏せた]", list: { tokens: ["[伏せた]"] } });
    for (const k of ["tokens", "input_tokens", "max_tokens", "totalTokens"]) expect(isSecretKeyName(k), k).toBe(false);
  });
  it("S1: PEM をまとめて伏せても行の数は変えない。terminal のときは各行の色の指定を残す", () => {
    expect(applyResponseRedaction({ note: `before\n${pem}\nafter` }, P)).toEqual({ note: "before\n[伏せた]\n[伏せた]\n[伏せた]\n[伏せた]\nafter" });
    expect(applyResponseRedaction(`x\r\n${pem.replace(/\n/g, "\r\n")}\r\ny`, P)).toBe("x\r\n[伏せた]\r\n[伏せた]\r\n[伏せた]\r\n[伏せた]\r\ny");
    const colored = "\x1b[31m-----BEGIN RSA PRIVATE KEY-----\nMIIB\x1b[0m\n\x1b[32m-----END RSA PRIVATE KEY-----\x1b[0m";
    expect(applyResponseRedaction(colored, { preset: "secretLike", terminal: true })).toBe("[伏せた]\x1b[31m\n[伏せた]\x1b[0m\n[伏せた]\x1b[32m\x1b[0m");
  });
  it("S2: END の無い BEGIN が多い大きな文字でも、2 乗に遅くならない (3MB で 1.5 秒未満。直す前は 10 秒ほど。ふだんは 10ms 前後だが、ほかの試験と並べて流す負荷で 200ms を超えたので、2 乗との差が分かる範囲で余裕を持たせる)", () => {
    for (const big of ["-----BEGIN RSA PRIVATE KEY-----x".repeat(100_000), "-----BEGIN ".repeat(300_000), "-----END AAAA".repeat(250_000)]) {
      const t0 = performance.now();
      applyResponseRedaction({ a: big }, P);
      expect(performance.now() - t0, big.slice(0, 15)).toBeLessThan(1500);
    }
  });
  it("細かい 2 (限り: 伏せ漏れ): 単独の行の短い Basic の値で、数字も + / = も含まないものは伏せない。Authorization の後なら伏せる", () => {
    expect(applyResponseRedaction("Basic dXNlcjpwYXNz", P)).toBe("Basic dXNlcjpwYXNz");
    expect(applyResponseRedaction("Authorization: Basic dXNlcjpwYXNz", P)).toBe("[伏せた]");
  });
  it("細かい 1: END が無ければ、BEGIN から文字の終わりまで伏せる", () => {
    expect(applyResponseRedaction("ok\n-----BEGIN PRIVATE KEY-----\nMIIB\nabc", P)).toBe("ok\n[伏せた]\n[伏せた]\n[伏せた]");
    // END のあとの行は伏せない
    expect(applyResponseRedaction(`${pem}\nafter`, P)).toBe("[伏せた]\n[伏せた]\n[伏せた]\n[伏せた]\nafter");
  });
});

describe("5 回目のレビュー (c97abc88) の Nit", () => {
  const P: ResponseRedaction = { preset: "secretLike" };
  it("Nit 1 (限り: 誤検知): 説明の文の中の BEGIN からも、文字の終わりまで伏せる (END が無ければ終わりまでの方針どおり)", () => {
    expect(applyResponseRedaction("Paste a key like -----BEGIN RSA PRIVATE KEY----- here\nline2\nline3", P)).toBe("[伏せた]\n[伏せた]\n[伏せた]");
  });
  it("Nit 2: PGP の秘密鍵 (PRIVATE KEY BLOCK) も BEGIN から END までまとめて伏せる", () => {
    const pgp = "-----BEGIN PGP PRIVATE KEY BLOCK-----\n\nlQOYBGXabc\n=abcd\n-----END PGP PRIVATE KEY BLOCK-----";
    expect(applyResponseRedaction(`a\n${pgp}\nb`, P)).toBe("a\n[伏せた]\n[伏せた]\n[伏せた]\n[伏せた]\n[伏せた]\nb");
    expect(applyResponseRedaction("-----BEGIN PGP PRIVATE KEY BLOCK-----", P)).toBe("[伏せた]");
    // 公開鍵は伏せない
    expect(applyResponseRedaction("-----BEGIN PGP PUBLIC KEY BLOCK-----\nmQENBGX\n-----END PGP PUBLIC KEY BLOCK-----", P)).toBe("-----BEGIN PGP PUBLIC KEY BLOCK-----\nmQENBGX\n-----END PGP PUBLIC KEY BLOCK-----");
  });
  it("Nit 3: 最後の語が tokens の欄は、数を残し、文字だけを伏せる (件数の欄の数は残る)", () => {
    expect(applyResponseRedaction({ tokens: ["shortsecret1", 3], input_tokens: 50, max_tokens: 100, refresh_tokens: { a: "x", n: 2 }, usage: { total_tokens: 62 } }, P))
      .toEqual({ tokens: ["[伏せた]", 3], input_tokens: 50, max_tokens: 100, refresh_tokens: { a: "[伏せた]", n: 2 }, usage: { total_tokens: 62 } });
    expect(applyResponseRedaction({ data: { tokens: ["shortsecret1"] } }, { preset: "secretLike", fields: ["data.tokens"] })).toEqual({ data: { tokens: ["[伏せた]"] } });
  });
});

describe("preset secretAssign: 行ごとのまま、値の代入がある行と鍵の形の行だけを伏せる (#1710 の 2 つ目の頼み)", () => {
  const A: ResponseRedaction = { preset: "secretAssign" };
  it("秘密の代入・鍵の形の行は伏せる (伏せ漏れが無い)", () => {
    for (const line of PROBE_ASSIGN_MASK) expect(applyResponseRedaction(line, A), line).toBe("[伏せた]");
  });
  it("語があるだけの説明・条件文・パイプ・使用量の行は、そのまま残す", () => {
    for (const line of PROBE_ASSIGN_KEEP) expect(applyResponseRedaction(line, A), line).toBe(line);
  });
  it("受け入れの条件: 伏せる 3 つ・伏せない 5 つ", () => {
    for (const l of ["password=値", "this.apiToken = \"値\"", "{\"api_token\":\"値\"}"]) expect(applyResponseRedaction(l, A), l).toBe("[伏せた]");
    for (const l of ["if (!token || expired) return", "cat log | grep token", "max_tokens: 12,345", "{\"input_tokens\":12345}", "token の数を数える"]) expect(applyResponseRedaction(l, A), l).toBe(l);
  });
  it("コマンドの引数 (二つのハイフンで始まる秘密らしい名前 + 空白か = + 空でない値) は伏せる。数の名前・値の無い引数・grep は伏せない", () => {
    for (const l of ["--password hunter2", "--api-token abc123", "--token=abc", "curl --user x --client-secret s3 https://x", "--key abc"]) expect(applyResponseRedaction(l, A), l).toBe("[伏せた]");
    for (const l of ["ps aux | grep token", "--token-count 5", "--max-tokens 12,345", "--password", "--token --verbose", "--sort-key name"]) expect(applyResponseRedaction(l, A), l).toBe(l);
    expect(applyResponseRedaction("--token-count abc", A)).toBe("[伏せた]");
  });
  it("トークンの数の名前でも、値が数でなければ伏せる。数の秘密 (api_token: 12345678) は伏せる", () => {
    expect(isSecretAssignLine("input_tokens: sk")).toBe(true);
    expect(isSecretAssignLine("api_token: 12345678")).toBe(true);
    expect(isSecretAssignLine("max_tokens: 1,024.5")).toBe(false);
    // 数の行の次に、秘密の代入がある行は伏せる
    expect(isSecretAssignLine("max_tokens: 12, password: hunter2")).toBe(true);
  });
  it("複数行は行ごとに見る。行の数は変えない", () => {
    const text = ["使い方の説明: token を渡す", "export API_TOKEN=abc", "max_tokens: 4,096", "ok"].join("\n");
    expect(applyResponseRedaction(text, A)).toBe(["使い方の説明: token を渡す", "[伏せた]", "max_tokens: 4,096", "ok"].join("\n"));
  });
  it("PEM・PGP の秘密鍵は BEGIN から END まで伏せる。公開鍵は伏せない", () => {
    const pem = ["x", "-----BEGIN RSA PRIVATE KEY-----", "MIIBabc", "-----END RSA PRIVATE KEY-----", "y"].join("\n");
    expect(applyResponseRedaction(pem, A)).toBe(["x", "[伏せた]", "[伏せた]", "[伏せた]", "y"].join("\n"));
    const pgp = ["-----BEGIN PGP PRIVATE KEY BLOCK-----", "abc", "-----END PGP PRIVATE KEY BLOCK-----"].join("\n");
    expect(applyResponseRedaction(pgp, A)).toBe(["[伏せた]", "[伏せた]", "[伏せた]"].join("\n"));
    expect(applyResponseRedaction("-----BEGIN PUBLIC KEY-----", A)).toBe("-----BEGIN PUBLIC KEY-----");
  });
  it("terminal: 色の指定を除いた文字で見分け、伏せた行には色の指定を残す。色の切れ目で語が分かれても当たる", () => {
    const t: ResponseRedaction = { ...A, terminal: true };
    expect(applyResponseRedaction("\x1b[31mpass\x1b[0mword=abc", t)).toBe("[伏せた]\x1b[31m\x1b[0m");
    expect(applyResponseRedaction("\x1b[32mmax_tokens: 12,345\x1b[0m", t)).toBe("\x1b[32mmax_tokens: 12,345\x1b[0m");
    expect(applyResponseRedaction("\x1b]0;sk-abcdefghijklmnopqrstu\x07 hello", t)).toBe(" hello");
  });
  it("JSON の欄の名前で伏せる値は secretLike と同じ (件数の欄の数は残す)", () => {
    const body = { access_token: "abc", password: "hunter2", input_tokens: 123, token_type: "bearer", note: "token を数える" };
    expect(applyResponseRedaction(body, A)).toEqual({ access_token: "[伏せた]", password: "[伏せた]", input_tokens: 123, token_type: "bearer", note: "token を数える" });
    expect(applyResponseRedaction(body, { ...A, fields: ["access_token"] })).toEqual({ ...body, access_token: "[伏せた]" });
  });
  it("流しの data: の行 (JSON) でも伏せる・残す", () => {
    expect(redactStreamLine("password=abc", A)).toBe("[伏せた]");
    expect(redactStreamLine("max_tokens: 12,345", A)).toBe("max_tokens: 12,345");
  });
  it("secretAssign が伏せる語の行は、secretLike も伏せる (key の名前を除く。secretLike の方が多く伏せる)", () => {
    const L: ResponseRedaction = { preset: "secretLike" };
    for (const line of [...PROBE_ASSIGN_MASK, ...PROBE_ASSIGN_KEEP, ...PROBE_FP, ...PROBE_FP_HARBOR_MASKS]) {
      // key の名前 (ssh_key = abc など。secretLike は key= の続きしか見ない) は、secretAssign の方が多く伏せる
      if (!/key/i.test(line) && applyResponseRedaction(line, A) === "[伏せた]") expect(applyResponseRedaction(line, L), line).toBe("[伏せた]");
    }
  });
  it("secretLike と、preset を省いたときの結果は変わらない (secretLike の型は増えない)", () => {
    expect(SECRET_LIKE_PATTERNS).toHaveLength(7);
    expect(applyResponseRedaction("max_tokens: 12,345", L0())).toBe("[伏せた]");
    expect(applyResponseRedaction("max_tokens: 12,345", { patterns: ["zzz"] })).toBe("max_tokens: 12,345");
    expect(SECRET_ASSIGN_SHAPE_PATTERNS.slice(0, 5)).toEqual([...SECRET_LIKE_PATTERNS.slice(2)]);
  });
  it("宣言の点検: secretAssign は正しい (scope: match も書ける)。知らない名前は誤り", () => {
    expect(responseRedactionProblems(A)).toEqual([]);
    expect(responseRedactionProblems({ preset: "secretNone" }).join("\n")).toContain("secretLike か secretAssign");
    expect(responseRedactionProblems({ ...A, scope: "match" })).toEqual([]);
  });
  it("長い 1 行でも遅くならない", () => {
    const t0 = Date.now();
    applyResponseRedaction(["token".repeat(40000), "a".repeat(200000), "key ".repeat(20000)].join("\n"), A);
    expect(Date.now() - t0).toBeLessThan(1500);
  });
});
const L0 = (): ResponseRedaction => ({ preset: "secretLike" });

describe("preset の scope: match (HM-321)", () => {
  for (const [line, preset, want, secrets] of PROBE_MATCH) {
    it(`${preset}: ${line}`, () => {
      const out = applyResponseRedaction(line, { preset, scope: "match" }) as string;
      expect(out).toBe(want);
      for (const v of secrets) expect(out).not.toContain(v);
    });
  }
  it("terminal: true では色の指定を除いた文字で当て、色の指定は残す", () => {
    expect(applyResponseRedaction("\x1b[31mpass\x1b[0mword=\x1b[32mhun\x1b[0mter2 ok", { preset: "secretAssign", scope: "match", terminal: true })).toBe("\x1b[31mpass\x1b[0mword=\x1b[32m[伏せた]\x1b[0m");
  });
  it("置き換える文字・PEM の秘密鍵 (行の数を変えずに伏せる)・JSON の秘密の欄は、行ごとのときと同じ", () => {
    expect(applyResponseRedaction("password=x1", { preset: "secretAssign", scope: "match", replacement: "***" })).toBe("password=***");
    const pem = "a\n-----BEGIN PRIVATE KEY-----\nMIIEv\n-----END PRIVATE KEY-----\nb";
    for (const preset of ["secretLike", "secretAssign"] as const) {
      expect(applyResponseRedaction(pem, { preset, scope: "match" })).toBe(applyResponseRedaction(pem, { preset }));
      expect(applyResponseRedaction({ password: "x", n: 1 }, { preset, scope: "match" })).toEqual({ password: "[伏せた]", n: 1 });
    }
  });
  it("行ごとで伏せる行は、match でも値が消える (どの行も、元の行のままでは返らない)。scope を省いた結果は変わらない", () => {
    for (const preset of ["secretLike", "secretAssign"] as const) {
      for (const line of [...PROBE_ASSIGN_MASK, ...PROBE_SECRET.filter(([, i]) => typeof i === "string").map(([, i]) => i as string)]) {
        if (applyResponseRedaction(line, { preset }) !== "[伏せた]") continue;
        expect(applyResponseRedaction(line, { preset, scope: "match" }), `${preset}: ${line}`).not.toBe(line);
        expect(applyResponseRedaction(line, { preset, scope: "line" })).toBe("[伏せた]");
      }
    }
  });
  it("secretLike の match: 語が名前として使われていない行は、値を見分けられないので行ごと伏せる (漏らさない)", () => {
    for (const line of ["max_tokens: 1024", "Tokenizer loaded", "monkey=banana", "the secret is hunter2"]) expect(applyResponseRedaction(line, { preset: "secretLike", scope: "match" }), line).toBe("[伏せた]");
  });
});

// 生成するアプリの伏せ字の土台 (golden の redact.ts) は、正本 (この ts) の写し。型を片方だけ直すと、生成するアプリが正本より漏らす・伏せすぎる形になる。
// golden 自身の試験 (test/redact.test.ts) も同じことを確かめるが、npm run check では流れないので、ここでも確かめる (性質の試験で全角のコロンが見つかった #1745)
/** 生成するアプリの土台 (shared の rootDir の外)。型検査 (rootDir) に入れないよう、変数の道で読む */
const GOLDEN_REDACT = new URL("../../ai-skills/generate-code/golden-examples/retail-external-nestjs/src/external/redact.ts", import.meta.url).pathname;
const loadGolden = async (): Promise<{ SECRET_LIKE_PATTERNS: ReadonlyArray<unknown>; SECRET_ASSIGN_SHAPE_PATTERNS: ReadonlyArray<unknown>; makeRedactor: (r: ResponseRedaction) => (body: unknown) => unknown }> => await import(/* @vite-ignore */ GOLDEN_REDACT);

describe("golden の redact.ts と、型の組が一致する (片方だけ直したら落ちる)", () => {
  it("SECRET_LIKE_PATTERNS・SECRET_ASSIGN_SHAPE_PATTERNS が同じ", async () => {
    const golden = await loadGolden();
    expect([...golden.SECRET_LIKE_PATTERNS]).toEqual([...SECRET_LIKE_PATTERNS]);
    expect([...golden.SECRET_ASSIGN_SHAPE_PATTERNS]).toEqual([...SECRET_ASSIGN_SHAPE_PATTERNS]);
  });
  it("全角のコロンの Authorization・Cookie・pass の行を、正本も golden も同じに伏せる", async () => {
    const golden = await loadGolden();
    const lines = ["Authorization：ZQabcvalue1", "Cookie：sid=ZQabcvalue2", "Set-Cookie：sid=ZQabcvalue3", "pass：ZQabcvalue4"];
    for (const l of lines) {
      expect(applyResponseRedaction(l, { preset: "secretLike" }), l).toBe("[伏せた]");
      expect(golden.makeRedactor({ preset: "secretLike" })(l), l).toBe("[伏せた]");
    }
  });
});

// ── HM-336: Cookie の =・全角の ＝・引用符の後ろの全角の ：・JSON の Cookie・日本語の名前・「」の中の値 ──
// 値は、秘密らしい語 (secret・token・password) を含まない作り物 (行ごとに伏せる型が語で伏せて、直しを確かめない形にならないように)
const V = "ZQabc1234";
const LEAKS: Array<[string, string]> = [
  ["Cookie の =", `Cookie=${V}`], ["Set-Cookie の ＝", `Set-Cookie＝${V}`], ["Cookie の ＝", `Cookie＝${V}`],
  ["pass の ＝", `pass＝${V}`], ["Authorization の ＝", `Authorization＝${V}`],
  ["引用符の後ろの全角の ：", `"pass"：${V}`], ["引用符の後ろの全角の ： (Authorization)", `"Authorization"：${V}`],
  ["JSON の Cookie", `{"Cookie": "${V}"}`], ["JSON の Cookie (行)", `"Cookie": "${V}",`], ["JSON の Set-Cookie", `"Set-Cookie": "${V}"`],
  ["日本語の名前 : ", `パスワード: ${V}`], ["日本語の名前 ：", `暗証番号：1234abcd`], ["日本語の名前 ＝", `パスワード＝${V}`], ["日本語の名前 =", `パスコード=${V}`],
  ["日本語の名前を引用符で囲む", `"パスワード": "${V}"`],
  ["「」の中 (日本語の名前)", `パスワード「${V}」`], ["「」の中 (は)", `パスワードは「${V}」です`], ["「」の中 (英語の名前)", `password「${V}」`], ["「」の中 (token)", `token「${V}」`], ["「」の中 (区切り)", `パスワード：「${V}」`],
];
const KEEPS = ["compass: north 1234", "bypass=ZQabc1234", "パスワードを忘れた場合は、再設定してください", "「パスワード」を忘れた方は、こちら", "パスワード「パスワード」を入力してください", "パスワード: 忘れた場合は", "パスワード: 未設定", "パスワード「入力」ボタン", "トークン: ZQabc1234", "鍵：ZQabc1234", "暗証番号は、4 桁の数字です", "合言葉を決める"];
const COMBOS: ResponseRedaction[] = (["secretLike", "secretAssign"] as const).flatMap((preset) => ([undefined, "line", "match"] as const).map((scope) => ({ preset, ...(scope ? { scope } : {}) })));

describe("HM-336: 伏せ漏れの直し (Cookie の =・全角・引用符・JSON の Cookie・日本語の名前・「」)", () => {
  for (const r of COMBOS) {
    it(`${r.preset} / scope ${r.scope ?? "省略"}: 1〜5 と「」の行の値が、出力に残らない`, () => {
      for (const [label, line] of LEAKS) {
        const out = applyResponseRedaction(`前の行\n${line}\n後ろの行`, r) as string;
        expect(out, `${label}: ${line}`).not.toContain(V);
        expect(out, label).not.toContain("1234abcd");
        expect(out, label).toContain("前の行");
        expect(out, label).toContain("後ろの行");
      }
    });
    it(`${r.preset} / scope ${r.scope ?? "省略"}: 普通の文 (compass・bypass・日本語の文・「名前そのもの」・トークン・鍵) は伏せない`, () => {
      for (const line of KEEPS) expect(applyResponseRedaction(line, r), line).toBe(line);
    });
  }
  it("scope: match は、値だけを置き換え、名前と区切りは残す (どちらの preset も)", () => {
    for (const preset of ["secretLike", "secretAssign"] as const) {
      const r: ResponseRedaction = { preset, scope: "match" };
      expect(applyResponseRedaction(`Cookie=${V}`, r)).toBe("Cookie=[伏せた]");
      expect(applyResponseRedaction(`pass＝${V}`, r)).toBe("pass＝[伏せた]");
      expect(applyResponseRedaction(`"pass"：${V}`, r)).toBe('"pass"：[伏せた]');
      expect(applyResponseRedaction(`パスワード: ${V} を入力`, r)).toBe("パスワード: [伏せた] を入力");
      expect(applyResponseRedaction(`パスワードは「${V}」です`, r)).toBe("パスワードは「[伏せた]」です");
      expect(applyResponseRedaction(`password「${V}」と token「${V}2」`, r)).toBe("password「[伏せた]」と token「[伏せた]」");
    }
  });
  it("今まで伏せていた行は、今も伏せる (pass: 12/12・Authorization: ・Cookie: ・パスワードの英語)", () => {
    for (const line of ["pass: 12/12", "Authorization: Bearer abcdefgh", "Cookie: sid=1", "Set-Cookie: a=b", "password=hunter2", "authorization：x"]) {
      expect(applyResponseRedaction(line, { preset: "secretLike" }), line).toBe("[伏せた]");
    }
  });
  it("長い行 (1MB の 1 行・同じ語の繰り返し) でも遅くならない (正規表現が爆発しない)", () => {
    const unit = ["パスワード", "パスワード「", "password「", "tokentoken", "Cookie=", "pass＝", "「「「", "暗証番号：1", "\"pass\"", "合言葉は", "Authorization", "ZQabc1234 "];
    for (const r of COMBOS) {
      for (const u of unit) {
        const big = u.repeat(Math.ceil(1_000_000 / u.length));
        const t0 = performance.now();
        applyResponseRedaction(big, r);
        expect(performance.now() - t0, `${r.preset}/${r.scope ?? "省略"} ${JSON.stringify(u)} × ${big.length}`).toBeLessThan(4000);
      }
    }
    // 名前のすぐあとに、閉じない「 が長く続く行
    const open = `パスワード「${"a".repeat(1_000_000)}`;
    const t1 = performance.now();
    expect(applyResponseRedaction(open, { preset: "secretLike", scope: "match" })).toBeTypeOf("string");
    expect(performance.now() - t1).toBeLessThan(4000);
  }, 120_000);
});

// ── HM-338: 括弧・太字で囲んだ名前・『』（）の値・全角の空白 (型を足さず、見る前に形をそろえる) ──
const V2 = "ZQabc1234";
const LEAKS2: Array<[string, string]> = [
  ["Authorization『』", `Authorization『${V2}』`], ["Cookie（）", `Cookie（${V2}）`], ["パスワード『』", `パスワード『${V2}』`], ["パスワードは（）", `パスワードは（${V2}）`], ["pass『』", `pass『${V2}』`],
  ["**Cookie**", `**Cookie**: ${V2}`], ["**Authorization**", `**Authorization**: ${V2}`], ["**pass**", `**pass**: ${V2}`], ["「パスワード」：", `「パスワード」：${V2}`], ["「Cookie」=", `「Cookie」=${V2}`],
  ["全角の空白", `パスワード　：　${V2}`], ["**パスワード：**", `**パスワード：** ${V2}`], ["『 』の内側の空白", `パスワード：『 ${V2} 』`], ["（ ）の内側の空白", `暗証番号：（ ${V2} ）`],
  ["__ で囲む", `__Cookie__: ${V2}`], ["` で囲む", `\`pass\`: ${V2}`], ["『』で囲む名前", `『パスワード』：${V2}`], ["全角の空白と **", `**Authorization**　：　${V2}`],
];
const KEEPS2 = ["compass: north 1234", "bypass=ZQabc1234", "「パスワード」を忘れた方は、こちら", "**パスワード**の決まり", "トークンの数: 345", "これは **大事な** 文です。`code` も __強調__ します", "パスワード（英数字8文字以上）を入力", "Cookie（クッキー）とは", "Cookie（HTTP only）", "パスワード「入力」ボタン", "**注意**: 値の無い見出し", "『パスワード』を忘れた場合", "**Cookie** の説明"];

describe("HM-338: 見る前に形をそろえる段 (強調・名前を囲む括弧・全角の空白・括弧の内側の空白)", () => {
  for (const r of COMBOS) {
    it(`${r.preset} / scope ${r.scope ?? "省略"}: 14 の形ほかの値が、元の値の一部も残らない`, () => {
      for (const [label, line] of LEAKS2) {
        const out = applyResponseRedaction(`前の行\n${line}\n後ろの行`, r) as string;
        expect(out, `${label}: ${line}`).not.toContain(V2);
        expect(out, `${label}: ${line}`).not.toContain("abc1234");
        expect(out, label).toContain("前の行");
        expect(out, label).toContain("後ろの行");
      }
    });
    it(`${r.preset} / scope ${r.scope ?? "省略"}: 普通の文 (見出し・太字の文・括弧の説明) は伏せない`, () => {
      for (const line of KEEPS2) expect(applyResponseRedaction(line, r), line).toBe(line);
    });
  }
  it("scope: match は、元の行の値の範囲だけを置き換える (強調・括弧・空白は残る)", () => {
    for (const preset of ["secretLike", "secretAssign"] as const) {
      const r: ResponseRedaction = { preset, scope: "match" };
      expect(applyResponseRedaction(`**Cookie**: ${V2}`, r)).toBe("**Cookie**: [伏せた]");
      expect(applyResponseRedaction(`パスワード　：　${V2}`, r)).toBe("パスワード　：　[伏せた]");
      expect(applyResponseRedaction(`パスワード：『 ${V2} 』です`, r)).toBe("パスワード：『 [伏せた] 』です");
      expect(applyResponseRedaction(`「パスワード」：${V2} を使う`, r)).toBe("「パスワード」：[伏せた] を使う");
      expect(applyResponseRedaction(`pass『${V2}』と Cookie（${V2}2）`, r)).toBe("pass『[伏せた]』と Cookie（[伏せた]）");
    }
  });
  it("今まで伏せていた行・HM-336 の形は、今も伏せる", () => {
    for (const line of ["pass: 12/12", "Authorization: Bearer abcdefgh", "Cookie=ZQabc1234", "パスワード「ZQabc1234」", "**token**: ZQabc1234"]) {
      expect(applyResponseRedaction(line, { preset: "secretLike" }), line).toBe("[伏せた]");
    }
  });
  it("長い行 (1MB の 1 行・括弧・** ・全角の空白の繰り返し) でも遅くならない", () => {
    const unit = ["**", "__", "「", "『 ", " 』", "\u3000", "「Cookie」", "**Cookie**: ", "パスワード：『 ", "Cookie（", "**パスワード：** 1"];
    for (const r of COMBOS.filter((c) => c.scope !== "line")) { // scope 省略 (行ごと) と line は同じ道
      for (const u of unit) {
        const big = u.repeat(Math.ceil(1_000_000 / u.length));
        const t0 = performance.now();
        applyResponseRedaction(big, r);
        expect(performance.now() - t0, `${r.preset}/${r.scope ?? "省略"} ${JSON.stringify(u)} × ${big.length}`).toBeLessThan(4000);
      }
    }
  }, 180_000);
});


describe("形をそろえる段の遅さと、前の版 (818445f9) からの後退 (b1bcdb78 のあとの直し)", () => {
  it("長い空白の並び (全角・半角・タブ) と括弧の繰り返しで、行の長さの 2 乗にならない (20 万字でも速い)", () => {
    const n = 200_000;
    const lines = ["パスワード" + "　".repeat(n) + "x", "「a" + " ".repeat(n) + "b", "Cookie" + "\t".repeat(n), "（ ".repeat(n / 2), "「 ".repeat(n / 2)];
    for (const preset of ["secretLike", "secretAssign"] as const) for (const scope of [undefined, "match"] as const) for (const line of lines) {
      const t = performance.now();
      applyResponseRedaction(line, { preset, ...(scope ? { scope } : {}) });
      expect(performance.now() - t, `${preset}/${scope ?? "line"} ${line.slice(0, 12)}…`).toBeLessThan(1000);
    }
  });
  it("前の版で伏せていた形は、今も値を残さない (括弧の補足のあとの値・日本語が混じり数字か記号のある値)", () => {
    const v = "Zq7xK2pW9m";
    for (const preset of ["secretLike", "secretAssign"] as const) for (const scope of [undefined, "match"] as const) {
      const r: ResponseRedaction = { preset, ...(scope ? { scope } : {}) };
      expect(applyResponseRedaction(`パスワード：（本番環境）${v}`, r), `${preset}/${scope}`).not.toContain(v);
      for (const line of ["パスワード「本番Zq7-9x」", "パスワード：「本番用 Zq7-9x」", "パスワード「あ1234」"]) {
        const out = applyResponseRedaction(line, r) as string;
        expect(out, `${preset}/${scope} ${line}`).not.toContain("Zq7-9x");
        expect(out, `${preset}/${scope} ${line}`).not.toContain("あ1234");
      }
    }
  });
  it("括弧の中が補足で、あとに値の無い文は伏せない", () => {
    for (const line of ["パスワード（大文字と小文字を区別します）", "パスワード：（本番環境）", "パスワード：（本番環境）を入れてください"]) expect(applyResponseRedaction(line, { preset: "secretLike" }), line).toBe(line);
  });
});

describe("独立レビュー (PR #1753) の指摘: ほかの 2 乗の遅さ・括弧のあとの空白・案内の文", () => {
  it("末尾を詰める所・値ごとの行の末尾の数え直しで、2 乗にならない (20 万字)", () => {
    const n = 200_000;
    const lines = ["password=a" + " ".repeat(n) + "b", "password=a" + ";".repeat(n) + "b", "--password=a" + ",".repeat(n) + "b", "--password=a" + ")".repeat(n) + "b", "--password a" + ",".repeat(n) + "b", "password=a ".repeat(9000) + " ".repeat(n)];
    for (const preset of ["secretLike", "secretAssign"] as const) for (const scope of [undefined, "match"] as const) for (const line of lines) {
      const t = performance.now();
      applyResponseRedaction(line, { preset, ...(scope ? { scope } : {}) });
      expect(performance.now() - t, `${preset}/${scope ?? "line"} ${line.slice(0, 14)}…`).toBeLessThan(1000);
    }
  });
  it("括弧の補足のあとに空白をはさんで値が来る形も、値を残さない (前の版で伏せていた)", () => {
    for (const preset of ["secretLike", "secretAssign"] as const) for (const scope of [undefined, "match"] as const) {
      expect(applyResponseRedaction("パスワード：（本番） Ab12cd", { preset, ...(scope ? { scope } : {}) }), `${preset}/${scope}`).not.toContain("Ab12cd");
    }
  });
  it("「」の中や括弧のあとの、案内の文は伏せない (半角の並びが短い)", () => {
    const keeps = ["パスワードは「半角英数字8文字以上」で設定してください", "パスワード「8文字以上」を入力", "新しいパスワード「2回入力」してください", "パスワード：（必須）8文字以上で入力", "パスワード：（任意）半角英数字12文字"];
    for (const preset of ["secretLike", "secretAssign"] as const) for (const scope of [undefined, "match"] as const) for (const line of keeps) {
      expect(applyResponseRedaction(line, { preset, ...(scope ? { scope } : {}) }), `${preset}/${scope} ${line}`).toBe(line);
    }
  });
});

describe("独立レビューの再確認 (S1\'): 「」の中の、半角の並びが短い値", () => {
  it("数字か記号を含み、案内の語が無ければ値とみなす (さくら12桜・本番Zq7・本番-Zq)", () => {
    for (const preset of ["secretLike", "secretAssign"] as const) for (const scope of [undefined, "match"] as const) for (const line of ["パスワード「さくら12桜」", "パスワード「本番Zq7」", "パスワード「本番-Zq」"]) {
      expect(applyResponseRedaction(line, { preset, ...(scope ? { scope } : {}) }), `${preset}/${scope} ${line}`).not.toBe(line);
    }
  });
});
