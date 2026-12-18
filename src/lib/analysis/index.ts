import "server-only"

import { createConverse } from "./bedrock-client"
import { chooseBedrockModel } from "./bedrock-models"
import { BedrockBusinessAnalysisProvider } from "./bedrock-provider"
import { MockBusinessAnalysisProvider } from "./mock-provider"
import { type BusinessAnalysisProvider, ProviderNotConfiguredError } from "./provider"
import { fetchSite } from "./website-fetcher"
import { nodeTransport } from "./website-transport"
import { liveChoice } from "@/lib/live"

/**
 * The configured provider. `BUSINESS_ANALYSIS_PROVIDER` picks it on the server:
 * "mock" (the default) or "bedrock".
 *
 * Bedrock reads the model from `BEDROCK_MODEL_ID` (set by an Amplify Gen 3
 * Bedrock integration created with --arn), else `BUSINESS_ANALYSIS_MODEL`,
 * else Amazon Nova 2 Lite; and the Region from `BEDROCK_REGION`, else eu-west-1.
 * Only models on the allowed list in bedrock-models.ts are used; anything else
 * leaves the provider unconfigured rather than calling an unknown model.
 *
 * `MOCK_ANALYSIS_DELAY_MS` slows the mock down so the progress state shows.
 *
 * Bedrock is used only for reps in LIVE_TEST_EMAILS (src/lib/live.ts);
 * everyone else gets the mock.
 */
export function getBusinessAnalysisProvider(email: string | null): BusinessAnalysisProvider {
  if (!analysisSimulated(email)) {
    const picked = chooseBedrockModel(
      process.env.BEDROCK_MODEL_ID || process.env.BUSINESS_ANALYSIS_MODEL || undefined,
      process.env.BEDROCK_REGION || undefined,
    )
    if (!picked.ok) {
      console.error("[analysis] bedrock not configured:", picked.reason)
      return new UnconfiguredProvider()
    }
    return new BedrockBusinessAnalysisProvider({
      model: picked.model,
      converse: createConverse(picked.region),
      fetchSite: (website, signal) => fetchSite(website, nodeTransport, signal),
    })
  }
  const delay = Number(process.env.MOCK_ANALYSIS_DELAY_MS ?? 2400)
  return new MockBusinessAnalysisProvider(Number.isFinite(delay) ? Math.min(Math.max(delay, 0), 10_000) : 2400)
}

/** Whether this rep's provider simulates its results. */
export function analysisSimulated(email: string | null): boolean {
  return !liveChoice(process.env.BUSINESS_ANALYSIS_PROVIDER, "bedrock", email)
}

class UnconfiguredProvider implements BusinessAnalysisProvider {
  readonly id = "bedrock" as const
  readonly model = "unconfigured"
  readonly simulated = false
  async analyze(): Promise<never> {
    throw new ProviderNotConfiguredError("Amazon Bedrock")
  }
}
