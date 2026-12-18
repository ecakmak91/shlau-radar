import type { StrategyContext } from "./facts"
import type { Fact } from "./schema"

export type SalesStrategyProviderId = "mock" | "bedrock"

export type StrategyInput = {
  context: StrategyContext
  /** Built by the server (facts.ts); the only facts a draft may cite. */
  facts: Fact[]
}

/** What a provider hands back: a draft (checked by checkStrategy before use) and what it cost. */
export type StrategyGeneration = {
  draft: unknown
  usage: { inputTokens: number; outputTokens: number }
}

/**
 * Writes a sales strategy draft for one lead. Implementations: the mock
 * (default, no network) and Amazon Bedrock (Nova 2 Lite). Whatever a
 * provider returns, the caller runs it through checkStrategy, so a provider
 * can't add facts, contacts or buying intent.
 */
export interface SalesStrategyProvider {
  readonly id: SalesStrategyProviderId
  readonly model: string
  readonly simulated: boolean
  generate(input: StrategyInput, options?: { signal?: AbortSignal }): Promise<StrategyGeneration>
}
