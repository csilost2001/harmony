/**
 * 試験の見本: PR #1676 のレビューの再現の台本 (Harmony-Dev) の例。shared の試験と、生成の見本 (golden) の redact の試験が使う。
 */
import type { ResponseRedaction } from "../responseRedaction.js";

// 秘密は伏せる・誤検知の候補は伏せない・流しの行は元のまま
export const PROBE_SECRET: Array<[string, unknown, ResponseRedaction, unknown]> = [
  ["oauth", { access_token: "a1b2c3d4e5f6g7h8i9j0", token_type: "Bearer", refresh_token: "zzz111yyy222" }, { preset: "secretLike" }, { access_token: "[伏せた]", token_type: "Bearer", refresh_token: "[伏せた]" }],
  // 再レビュー (55e9f11c) の M1: harbor が伏せる大文字の続く名前など
  ["PGPASSWORD", "PGPASSWORD=hunter2", { preset: "secretLike" }, "[伏せた]"],
  ["DBPASSWORD", "DBPASSWORD=hunter2", { preset: "secretLike" }, "[伏せた]"],
  ["AUTHTOKEN", "AUTHTOKEN=abc123", { preset: "secretLike" }, "[伏せた]"],
  ["SLACKTOKEN", "export SLACKTOKEN=xoxp", { preset: "secretLike" }, "[伏せた]"],
  ["GITHUB_TOKENS", "GITHUB_TOKENS=abc", { preset: "secretLike" }, "[伏せた]"],
  ["PassWord", "PassWord: hunter2", { preset: "secretLike" }, "[伏せた]"],
  ["KEY= short", "KEY=hunter2", { preset: "secretLike" }, "[伏せた]"],
  // 再レビューの細かい 3: Cookie・Set-Cookie は値の全体
  ["cookie", "Cookie: sid=abc123; theme=dark", { preset: "secretLike" }, "[伏せた]"],
  ["set-cookie", "Set-Cookie: sid=abc123; Path=/", { preset: "secretLike" }, "[伏せた]"],
  ["pwd", { password: "hunter2hunter2" }, { preset: "secretLike" }, { password: "[伏せた]" }],
  ["match-preset", "password=hunter2hunter2", { preset: "secretLike", scope: "match" }, "[伏せた]"],
  ["match-bearer", "Authorization: Bearer abcdefghijklmn123", { preset: "secretLike", scope: "match" }, "[伏せた]"],
  ["sk-short", "sk-abcdefghijkl", { preset: "secretLike" }, "[伏せた]"],
  ["stripe sk_live", "sk_live_51HxxxxABCDEFGHIJKL", { preset: "secretLike" }, "[伏せた]"],
  ["slack xapp", "xapp-1-A0123-4567-abcdef", { preset: "secretLike" }, "[伏せた]"],
  ["npm", "npm_abcdefghijklmnopqrstuvwxyz0123456789", { preset: "secretLike" }, "[伏せた]"],
  ["pass: x", "pass: s3cr3tValue", { preset: "secretLike" }, "[伏せた]"],
  ["term-match", "pass\x1b[31mword=abc", { preset: "secretLike", scope: "match", terminal: true }, "[伏せた]\x1b[31m"],
  ["osc term", "\x1b]0;sk-abcdefghijklmnopqrstu\x07 hello", { preset: "secretLike", terminal: true }, " hello"],
  ["CR mid", "progress 10%\rtoken=abc", { preset: "secretLike" }, "[伏せた]"],
];
// 誤検知の候補のうち、伏せないもの
export const PROBE_FP = ["Authorization required", "uuid 123e4567-e89b-12d3-a456-426614174000", "cookie policy updated"];
// 誤検知の候補のうち、harbor の maskSecretLines が伏せるので preset も伏せるもの (harbor ⊆ preset を守るため。仕様書の「限り (誤検知)」)
export const PROBE_FP_HARBOR_MASKS = ["max_tokens: 1024", "Tokenizer loaded", "Secretary of State", "keyboard key=Enter", "monkey=banana", "sha 3F786850E387550FDAB836ED7E6DC881DE23001B"];
// 32 桁の 16 進は、ハッシュと見分けられないので伏せない (仕様書の「限り」)
export const PROBE_KNOWN_MISS = ["f3a9c2b1d4e5f60718293a4b5c6d7e8f"];
export const PROBE_STREAM: Array<[string, ResponseRedaction]> = [
  ['{"id": 12345678901234567890, "t":"\\u003cb\\u003e"}', { patterns: ["zzz"] }],
  ['{"a":1}', { patterns: ["x"], fields: ["constructor"] }],
];

// preset "secretAssign" (#1710 の 2 つ目の頼み): 伏せる行 (秘密の代入・鍵の形) と、伏せない行 (語があるだけの説明・条件・パイプ・使用量)。shared の試験と golden の redact の試験が使う
export const PROBE_ASSIGN_MASK = [
  "password=hunter2", "PASSWORD: hunter2", "this.apiToken = \"abc123\"", "{\"api_token\":\"abc123\"}", "export SLACKTOKEN=xoxp", "TOKEN_BASE=abc",
  "$password = 'x'", "--token=abc", "--password \"hunter2\"", "--password 'p@ss word'", "--api-token \"abc\"", "const secret: string = \"abc\"", "config.token ||= fetchToken()", "'password' => 'p'", "client_secret：abc", "api_token: 12345678", "tokens_secret: abc",
  "Authorization: Bearer abcdefghijklmnop", "Cookie: sid=abc123; theme=dark", "Set-Cookie: sid=abc123; Path=/", "key=hunter2", "ssh_key = abc", "pass: s3cr3tValue",
  "max_tokens: abc.def", "docker login -p x # password: x",
  "ghp_" + "abcdefghijklmnopqrstuvwxyz0123456789", "sk-abcdefghijkl", "--password hunter2", "--api-token abc123", "--token=abc", "run --client-secret s3cr3t now", "postgres://user:pw123@db:5432/x", "Bearer abcdefghijklmnop", "Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFiY2RlZmdo",
];
export const PROBE_ASSIGN_KEEP = [
  "if (!token || expired) return", "ps aux | grep token", "max_tokens: 12,345", "{\"input_tokens\":12345}", "token の数を数える", "the token is required", "password:", "password: \"\"", "if (token == x) y", "if (token === x) y", "token != null",
  "token_count: 42", "tokenCount = 1,024", "Secretary of State", "Tokenizer loaded", "sort_key is the order", "cookie policy updated", "Authorization required", "uuid 123e4567-e89b-12d3-a456-426614174000",
  "commit 3f786850e387550fdab836ed7e6dc881de23001b", "hotkey F5", "monkey business", "--token-count 5", "--max-tokens 1,024", "--token-count 5)", "--max-tokens 1,024;", "--password", "--token --verbose", "--sort-key name", "ps aux | grep --color token", "keyboard key", "reset your password at the settings page",
];
