const PRICING_VERSION = "gpt-5.6-standard-2026-07-09";
const LUNA_6_PRICING_VERSION = "gpt-6-luna-standard-2026-12-03";
const LONG_CONTEXT_INPUT_THRESHOLD = 272_000;

// Rates are USD nano-units per token. Keeping the table in nano-units makes
// every calculation exact and avoids rounding provider spend through floats.
const MODEL_RATES = Object.freeze({
  "gpt-6-luna": Object.freeze({ input: 100n, cachedInput: 10n, cacheWrite: 125n, output: 500n, version: LUNA_6_PRICING_VERSION }),
  "gpt-5.6-luna": Object.freeze({ input: 1_000n, cachedInput: 100n, cacheWrite: 1_250n, output: 6_000n }),
  "gpt-5.6-terra": Object.freeze({ input: 2_500n, cachedInput: 250n, cacheWrite: 3_125n, output: 15_000n })
});

function estimateOpenAiUsage(model, usage) {
  const rates = MODEL_RATES[model];
  const inputTokens = validInteger(usage?.input_tokens);
  const outputTokens = validInteger(usage?.output_tokens);
  if (!rates || inputTokens == null || outputTokens == null) return null;

  const details = usage?.input_tokens_details;
  let cachedTokens = validInteger(details?.cached_tokens) ?? 0;
  let cacheWriteTokens = validInteger(details?.cache_write_tokens) ?? 0;
  cachedTokens = Math.min(cachedTokens, inputTokens);
  cacheWriteTokens = Math.min(cacheWriteTokens, inputTokens - cachedTokens);
  const ordinaryTokens = inputTokens - cachedTokens - cacheWriteTokens;
  const longContext = inputTokens > LONG_CONTEXT_INPUT_THRESHOLD;
  const inputMultiplier = longContext ? 2n : 1n;
  const outputNumerator = longContext ? 3n : 2n;

  const inputCost = (
    BigInt(ordinaryTokens) * rates.input
    + BigInt(cachedTokens) * rates.cachedInput
    + BigInt(cacheWriteTokens) * rates.cacheWrite
  ) * inputMultiplier;
  const outputCost = BigInt(outputTokens) * rates.output * outputNumerator / 2n;
  const costAmountNanos = inputCost + outputCost;
  if (costAmountNanos > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return {
    costAmountNanos: Number(costAmountNanos),
    cost: nanosToDecimal(costAmountNanos),
    costIsEstimated: true,
    costPricingVersion: rates.version || PRICING_VERSION
  };
}

function estimateStoredOpenAiUsage(model, usage) {
  const direct = estimateOpenAiUsage(model, usage);
  if (direct) return direct;
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return null;
  const attempts = [usage.first, usage.repair].filter((item) => item && typeof item === "object");
  if (!attempts.length) return null;
  const estimates = attempts.map((item) => estimateOpenAiUsage(model, item));
  if (estimates.some((item) => !item)) return null;
  const costAmountNanos = estimates.reduce((total, item) => total + item.costAmountNanos, 0);
  if (!Number.isSafeInteger(costAmountNanos)) return null;
  return { costAmountNanos, cost: nanosToDecimal(BigInt(costAmountNanos)), costIsEstimated: true, costPricingVersion: estimates[0].costPricingVersion };
}

function validInteger(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function nanosToDecimal(value) {
  const nanos = BigInt(value || 0);
  const whole = nanos / 1_000_000_000n;
  const fraction = (nanos % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

module.exports = {
  LONG_CONTEXT_INPUT_THRESHOLD,
  MODEL_RATES,
  PRICING_VERSION,
  estimateOpenAiUsage,
  estimateStoredOpenAiUsage
};
