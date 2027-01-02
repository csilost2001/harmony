/**
 * 費用の見積もり (100 万トークンあたりの米ドル)。
 * 表に無いモデルは推測しない (unknown)。確かめた日から maxPriceAgeDays を過ぎたら stale。
 * Release の台本 (scripts/release/ai-client.mjs) は、checkedOn が 30 日より古いと版を出さない。
 */
import type { AiCost, AiUsage, ModelPrice } from "./types";

const PRICING_URL = "https://platform.claude.com/docs/en/about-claude/pricing";

/** キャッシュの読みは入力の 0.1 倍、書き (5 分) は 1.25 倍 */
export const BUILTIN_PRICES: readonly ModelPrice[] = Object.freeze([
  {
    provider: "anthropic",
    model: "claude-opus-5-6",
    inputPerMTok: 4,
    outputPerMTok: 20,
    cacheReadPerMTok: 0.4,
    cacheWritePerMTok: 5,
    checkedOn: "2027-01-03",
    sourceUrl: PRICING_URL,
  },
  {
    provider: "anthropic",
    model: "claude-sonnet-5-6",
    inputPerMTok: 2,
    outputPerMTok: 10,
    cacheReadPerMTok: 0.2,
    cacheWritePerMTok: 2.5,
    checkedOn: "2027-01-03",
    sourceUrl: PRICING_URL,
  },
  {
    provider: "anthropic",
    model: "claude-haiku-5-5",
    inputPerMTok: 0.1,
    outputPerMTok: 0.5,
    cacheReadPerMTok: 0.01,
    cacheWritePerMTok: 0.125,
    longPrompt: {
      overInputTokens: 100_000,
      inputPerMTok: 0.5,
      outputPerMTok: 2.5,
      cacheReadPerMTok: 0.05,
      cacheWritePerMTok: 0.625,
    },
    checkedOn: "2027-01-03",
    sourceUrl: PRICING_URL,
  },
].map((p) => Object.freeze(p)));

const DAY_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_MAX_PRICE_AGE_DAYS = 90;
const UNKNOWN: AiCost = { status: "unknown", usd: null, price: null };

/** "ollama" は OpenAI 互換の別名だが、単価は書かれた provider の名前で引く (似た名前を当てない) */
export function findPrice(provider: string, model: string, prices?: readonly ModelPrice[]): ModelPrice | null {
  for (const table of [prices ?? [], BUILTIN_PRICES]) {
    const hit = table.find((p) => p.provider === provider && p.model === model);
    if (hit) return hit;
  }
  return null;
}

export function isStale(price: ModelPrice, now: Date, maxPriceAgeDays = DEFAULT_MAX_PRICE_AGE_DAYS): boolean {
  const checked = Date.parse(`${price.checkedOn}T00:00:00Z`);
  if (Number.isNaN(checked)) return true;
  return now.getTime() - checked > maxPriceAgeDays * DAY_MS;
}

function usdOf(price: ModelPrice, usage: AiUsage): number {
  const totalInput = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
  const rate = price.longPrompt && totalInput > price.longPrompt.overInputTokens ? price.longPrompt : price;
  const cacheRead = rate.cacheReadPerMTok ?? rate.inputPerMTok;
  const cacheWrite = rate.cacheWritePerMTok ?? rate.inputPerMTok;
  const usd =
    (usage.inputTokens * rate.inputPerMTok +
      usage.outputTokens * rate.outputPerMTok +
      usage.cacheReadTokens * cacheRead +
      usage.cacheWriteTokens * cacheWrite) /
    1_000_000;
  return Math.round(usd * 1e8) / 1e8;
}

export function estimateCost(
  input: { provider: string; model: string; usage: AiUsage | null },
  options?: { prices?: readonly ModelPrice[]; maxPriceAgeDays?: number; now?: Date },
): AiCost {
  const price = findPrice(input.provider, input.model, options?.prices);
  // 使った量が分からなければ額も分からない (料金はかかったかもしれない。上限の計算は estimatedMaxCost を使う)
  if (!price || !input.usage) return UNKNOWN;
  const usd = usdOf(price, input.usage);
  const status = isStale(price, options?.now ?? new Date(), options?.maxPriceAgeDays) ? "stale" : "known";
  return { status, usd, price };
}
