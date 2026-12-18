/**
 * The Amazon Bedrock models the business analysis may use, and the token budget
 * every call is held to. Pure: no imports, no network.
 *
 * Availability, checked 2026-12-17 with `aws bedrock list-inference-profiles`
 * and `list-foundation-models` in eu-west-1: every model here is ACTIVE and
 * served only through inference profiles (no in-Region on-demand ids). An
 * `eu.` profile keeps requests inside EU Regions; a `global.` one may route
 * anywhere, so only `eu.` profiles are allowed here.
 *
 * Prices: standard on-demand, Europe (Ireland), USD per million tokens, from
 * the AWS Price List API (`aws pricing get-products`, 2026-12-17). Claude
 * Haiku 4.5 is the EU (regional) price; its global profile is about 10% less.
 *
 * Model behaviour that matters here (Bedrock model cards):
 *  - All support Converse with tool calling. Native "structured outputs" are
 *    not supported by Nova 2 Lite, which is why the analysis uses a tool.
 *  - Nova 2 Lite can reason ("extended thinking"), but it's off by default and
 *    only turned on with reasoningConfig in additionalModelRequestFields. The
 *    request never sends that, so no reasoning tokens are generated or billed,
 *    and maxTokens stays the whole output budget.
 *  - Forcing one tool (toolChoice "tool") isn't documented per model. If a
 *    model refuses it, the provider retries once with "auto" (see
 *    bedrock-provider.ts); a refused request never ran, so it isn't billed.
 */

export type BedrockModelSpec = {
  id: string
  label: string
  /** USD per 1M input tokens. */
  inputPrice: number
  /** USD per 1M output tokens. */
  outputPrice: number
  /** The model's own output ceiling; our budget stays well below it. */
  maxOutputTokens: number
  contextTokens: number
  /** Whether the model can reason before answering; when it can, it's off unless asked for. */
  reasoning: "none" | "off-by-default"
}

export const BEDROCK_MODELS: Record<string, BedrockModelSpec> = {
  "eu.amazon.nova-lite-v1:0": {
    id: "eu.amazon.nova-lite-v1:0",
    label: "Amazon Nova Lite",
    inputPrice: 0.069,
    outputPrice: 0.276,
    maxOutputTokens: 10_000,
    contextTokens: 300_000,
    reasoning: "none",
  },
  "eu.amazon.nova-micro-v1:0": {
    id: "eu.amazon.nova-micro-v1:0",
    label: "Amazon Nova Micro",
    inputPrice: 0.04,
    outputPrice: 0.16,
    maxOutputTokens: 10_000,
    contextTokens: 128_000,
    reasoning: "none",
  },
  "eu.amazon.nova-2-lite-v1:0": {
    id: "eu.amazon.nova-2-lite-v1:0",
    label: "Amazon Nova 2 Lite",
    inputPrice: 0.374,
    outputPrice: 3.157,
    maxOutputTokens: 64_000,
    contextTokens: 1_000_000,
    reasoning: "off-by-default",
  },
  "eu.anthropic.claude-haiku-4-5-20251001-v1:0": {
    id: "eu.anthropic.claude-haiku-4-5-20251001-v1:0",
    label: "Claude Haiku 4.5",
    inputPrice: 1.1,
    outputPrice: 5.5,
    maxOutputTokens: 64_000,
    contextTokens: 200_000,
    reasoning: "off-by-default",
  },
}

/**
 * Nova 2 Lite: the newest of the four (released 2025-12-02), so the furthest
 * from retirement, and stronger than Nova Lite on Turkish and German pages,
 * at about $0.007 per analysis. Nova Lite stays allowed as the low-cost option.
 */
export const DEFAULT_BEDROCK_MODEL = "eu.amazon.nova-2-lite-v1:0"
export const DEFAULT_BEDROCK_REGION = "eu-west-1"

/**
 * Hard limits per analysis. Input is checked before the call (estimated
 * conservatively) and the call itself is capped with maxTokens; there is no
 * automatic retry, so one analysis is at most one model call.
 */
export const BUDGET = {
  /** Estimated input tokens: system prompt, tool schema and page text together. */
  maxInputTokens: 12_000,
  /** Output cap sent as inferenceConfig.maxTokens. */
  maxOutputTokens: 3_000,
  /** Characters of page text the prompt may carry in total. */
  pageTextChars: 24_000,
  /** Characters of the home page; the rest is shared by the other pages. */
  homeTextChars: 8_000,
  temperature: 0.2,
} as const

/**
 * Upper estimate of the tokens in a text: about 3 characters a token, which
 * over-counts English (about 4) and allows for Turkish and German, which
 * tokenize worse.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3)
}

export function estimateCostUsd(model: BedrockModelSpec, inputTokens: number, outputTokens: number): number {
  return (inputTokens * model.inputPrice + outputTokens * model.outputPrice) / 1_000_000
}

export type ModelChoice = { ok: true; model: BedrockModelSpec; region: string } | { ok: false; reason: string }

/** The configured model and Region, if they're on the list and fit together. */
export function chooseBedrockModel(modelId: string | undefined, region: string | undefined): ModelChoice {
  const id = (modelId ?? DEFAULT_BEDROCK_MODEL).trim()
  const model = BEDROCK_MODELS[id]
  if (!model) return { ok: false, reason: `model ${id} is not on the allowed list` }
  const where = (region ?? DEFAULT_BEDROCK_REGION).trim()
  if (!/^eu-[a-z]+-\d$/.test(where)) return { ok: false, reason: `an eu. inference profile can't be called from ${where}` }
  return { ok: true, model, region: where }
}
