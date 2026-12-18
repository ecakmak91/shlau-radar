import type { FetchedPage } from "@/lib/analysis/website-fetcher"

import type { ResearchInput } from "./extract"
import type { Enrichment } from "./schema"

export type EnrichmentProviderId = "mock" | "website"

/** What researching one lead needs. Nothing typed by hand. */
export type LeadEnrichmentInput = ResearchInput & {
  lead: ResearchInput["lead"] & { website: string | null; isSimulated: boolean }
}

/**
 * Researches one lead on demand (never every candidate of a scan).
 *
 * Server-side only. Whatever a provider returns, the caller stores it only
 * after parseEnrichment, so a provider (or a model behind it) can't write
 * anything outside the known fields.
 */
export interface LeadEnrichmentProvider {
  readonly id: EnrichmentProviderId
  /** True when findings are invented and must be labelled as simulated. */
  readonly simulated: boolean
  enrich(input: LeadEnrichmentInput, options?: { signal?: AbortSignal }): Promise<Enrichment>
}

/**
 * The step that turns pages into findings. The rule-based one (extract.ts)
 * runs today. A future Nova 2 Lite analyzer implements the same contract:
 * it gets the same pages (to wrap with toUntrustedBlock), returns the same
 * Enrichment, and its quotes are checked against the page text before
 * anything is kept (see keepQuotedEvidence).
 */
export interface SiteAnalyzer {
  readonly id: string
  analyze(pages: FetchedPage[], input: ResearchInput, options?: { signal?: AbortSignal }): Promise<Enrichment>
}
