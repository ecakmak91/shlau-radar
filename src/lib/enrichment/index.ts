import "server-only"

import { fetchSite } from "@/lib/analysis/website-fetcher"
import { nodeTransport } from "@/lib/analysis/website-transport"
import { liveChoice } from "@/lib/live"

import { MockLeadEnrichmentProvider } from "./mock-provider"
import type { LeadEnrichmentProvider } from "./provider"
import { WebsiteLeadEnrichmentProvider } from "./website-provider"

/**
 * The configured provider, chosen on the server by LEAD_ENRICHMENT_PROVIDER:
 * "mock" (the default) or "website" (reads the lead's own site through the
 * secure fetcher). MOCK_ENRICHMENT_DELAY_MS slows the mock so the progress
 * state shows. The website reader is used only for reps in LIVE_TEST_EMAILS.
 */
export function getLeadEnrichmentProvider(email: string | null): LeadEnrichmentProvider {
  if (!enrichmentSimulated(email)) return new WebsiteLeadEnrichmentProvider((website, options) => fetchSite(website, nodeTransport, options))
  const delay = Number(process.env.MOCK_ENRICHMENT_DELAY_MS ?? 1800)
  return new MockLeadEnrichmentProvider(Number.isFinite(delay) ? Math.min(Math.max(delay, 0), 10_000) : 1800)
}

export const enrichmentSimulated = (email: string | null) => !liveChoice(process.env.LEAD_ENRICHMENT_PROVIDER, "website", email)

/** Research runs per rep per UTC day; the database enforces it. */
export const DAILY_RESEARCH_LIMIT = 30
