/**
 * 試験の見本: PR #1676 のレビューの再現の台本 (Harmony-Dev) の例。shared の試験と、生成の見本 (golden) の redact の試験が使う。
 */
import type { ResponseRedaction } from "../responseRedaction.js";

// 秘密は伏せる・誤検知の候補は伏せない・流しの行は元のまま
export const PROBE_SECRET: Array<[string, unknown, ResponseRedaction, unknown]> = [
  ["oauth", { access_token: "a1b2c3d4e5f6g7h8i9j0", token_type: "Bearer", refresh_token: "zzz111yyy222" }, { preset: "secretLike" }, { access_token: "[伏せた]", token_type: "[伏せた]", refresh_token: "[伏せた]" }],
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
export const PROBE_FP = ["max_tokens: 1024", "Tokenizer loaded", "Secretary of State", "Authorization required", "keyboard key=Enter", "monkey=banana", "uuid 123e4567-e89b-12d3-a456-426614174000", "sha 3F786850E387550FDAB836ED7E6DC881DE23001B"];
// 32 桁の 16 進は、ハッシュと見分けられないので伏せない (仕様書の「限り」)
export const PROBE_KNOWN_MISS = ["f3a9c2b1d4e5f60718293a4b5c6d7e8f"];
export const PROBE_STREAM: Array<[string, ResponseRedaction]> = [
  ['{"id": 12345678901234567890, "t":"\\u003cb\\u003e"}', { patterns: ["zzz"] }],
  ['{"a":1}', { patterns: ["x"], fields: ["constructor"] }],
];

