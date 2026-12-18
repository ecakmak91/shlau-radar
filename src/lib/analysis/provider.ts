import type { BusinessAnalysis } from "./schema"

/** What a provider gets: only what the rep entered during onboarding. */
export type BusinessAnalysisInput = {
  /** Normalized https URL from the profile. */
  website: string
  companyName: string
  /** City or street address, as typed. */
  location: string
  countryCode: string
  /** 1 for the first analysis, then one more per regeneration. */
  attempt: number
}

export type ProviderId = "mock" | "bedrock"

/**
 * Turns a rep's website and territory into a business analysis.
 *
 * Runs on the server only. Implementations return raw findings; the caller
 * validates them with `parseBusinessAnalysis` before anything is stored, so a
 * provider (or a model behind it) can never write an unchecked shape.
 */
export interface BusinessAnalysisProvider {
  readonly id: ProviderId
  /** Model or version identifier, stored with the result. */
  readonly model: string
  /** True when results are simulated and must be labelled as such. */
  readonly simulated: boolean
  analyze(input: BusinessAnalysisInput, options?: { signal?: AbortSignal }): Promise<BusinessAnalysis>
}

export class ProviderNotConfiguredError extends Error {
  constructor(provider: string) {
    super(`The ${provider} business analysis provider is not configured.`)
    this.name = "ProviderNotConfiguredError"
  }
}
