import "server-only"

import { createConverse } from "@/lib/analysis/bedrock-client"
import { chooseBedrockModel } from "@/lib/analysis/bedrock-models"
import { randomBoundary } from "@/lib/analysis/bedrock-provider"
import { ProviderNotConfiguredError } from "@/lib/analysis/provider"
import { liveChoice } from "@/lib/live"

import { BedrockSalesStrategyProvider } from "./bedrock-provider"
import { MockSalesStrategyProvider } from "./mock-provider"
import type { SalesStrategyProvider } from "./provider"

/**
 * The configured provider, chosen on the server by SALES_STRATEGY_PROVIDER:
 * "mock" (the default) or "bedrock".
 *
 * Bedrock reuses the business analysis setup: the model is
 * SALES_STRATEGY_MODEL, else BEDROCK_MODEL_ID, else Amazon Nova 2 Lite, and
 * the Region BEDROCK_REGION, else eu-west-1. Only models on the allowed list
 * (analysis/bedrock-models.ts, EU inference profiles only) are used.
 * MOCK_STRATEGY_DELAY_MS slows the mock so the progress state shows.
 * Bedrock is used only for reps in LIVE_TEST_EMAILS.
 */
export function getSalesStrategyProvider(email: string | null): SalesStrategyProvider {
  if (!strategySimulated(email)) {
    const picked = chooseBedrockModel(process.env.SALES_STRATEGY_MODEL || process.env.BEDROCK_MODEL_ID || undefined, process.env.BEDROCK_REGION || undefined)
    if (!picked.ok) {
      console.error("[strategy] bedrock not configured:", picked.reason)
      return new UnconfiguredProvider()
    }
    return new BedrockSalesStrategyProvider({ model: picked.model, converse: createConverse(picked.region), boundary: randomBoundary })
  }
  const delay = Number(process.env.MOCK_STRATEGY_DELAY_MS ?? 1500)
  return new MockSalesStrategyProvider(Number.isFinite(delay) ? Math.min(Math.max(delay, 0), 10_000) : 1500)
}

export const strategySimulated = (email: string | null) => !liveChoice(process.env.SALES_STRATEGY_PROVIDER, "bedrock", email)

/** Per rep per UTC day; the database enforces both (begin_sales_strategy). */
export const DAILY_STRATEGY_LIMIT = 20
export const DAILY_STRATEGY_TOKEN_BUDGET = 100_000

class UnconfiguredProvider implements SalesStrategyProvider {
  readonly id = "bedrock" as const
  readonly model = "unconfigured"
  readonly simulated = false
  async generate(): Promise<never> {
    throw new ProviderNotConfiguredError("Amazon Bedrock")
  }
}
