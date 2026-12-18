import { checkWebsiteUrl } from "@/lib/analysis/url-guard"
import { type FetchedPage, type FetchSiteOptions, type SiteSnapshot, WebsiteFetchError } from "@/lib/analysis/website-fetcher"

import { analyzeSite } from "./extract"
import type { LeadEnrichmentInput, LeadEnrichmentProvider, SiteAnalyzer } from "./provider"
import { emptyEnrichment, type Enrichment, parseEnrichment } from "./schema"

/**
 * Reads the lead's own website with the existing secure fetcher (SSRF
 * checks, pinned DNS, redirect and size limits, hidden-text stripping) and
 * turns at most four pages into findings: the home page, then about,
 * services and contact.
 */
export class WebsiteLeadEnrichmentProvider implements LeadEnrichmentProvider {
  readonly id = "website" as const
  readonly simulated = false
  private readonly fetchSite: (website: string, options: FetchSiteOptions) => Promise<SiteSnapshot>
  private readonly analyzer: SiteAnalyzer

  constructor(fetchSite: (website: string, options: FetchSiteOptions) => Promise<SiteSnapshot>, analyzer: SiteAnalyzer = ruleBasedAnalyzer) {
    this.fetchSite = fetchSite
    this.analyzer = analyzer
  }

  async enrich(input: LeadEnrichmentInput, options?: { signal?: AbortSignal }): Promise<Enrichment> {
    const website = input.lead.website?.trim() || null
    if (!website) return emptyEnrichment("no-website", null)
    if (!checkWebsiteUrl(website).ok) return emptyEnrichment("failed", website, "blocked")
    let snapshot: SiteSnapshot
    try {
      snapshot = await this.fetchSite(website, {
        signal: options?.signal,
        keepHtml: true,
        linkKinds: ["about", "services", "contact"],
        maxLinkedPages: 3,
      })
    } catch (error) {
      if (error instanceof WebsiteFetchError) return emptyEnrichment("failed", website, error.reason)
      throw error
    }
    const result = parseEnrichment(await this.analyzer.analyze(snapshot.pages, input, options))
    if (!result) return emptyEnrichment("failed", website, "empty")
    return keepQuotedEvidence(result, snapshot.pages)
  }
}

export const ruleBasedAnalyzer: SiteAnalyzer = {
  id: "rules-v1",
  analyze: async (pages, input) => analyzeSite(pages, input),
}

const squash = (s: string) => s.replace(/…$/, "").replace(/\s+/g, " ").trim().toLowerCase()

/**
 * Drops any buying signal whose quote isn't on the page it cites, and any
 * opportunity that then has nothing left to rest on. Rules always pass; a
 * model's answer has to.
 */
export function keepQuotedEvidence(result: Enrichment, pages: FetchedPage[]): Enrichment {
  const text = new Map(pages.map((p) => [p.url, squash(p.text)]))
  const signals = result.signals.filter((s) => text.get(s.source)?.includes(squash(s.evidence)))
  const kinds = new Set(signals.map((s) => s.kind))
  return {
    ...result,
    signals,
    inferred: { ...result.inferred, opportunities: result.inferred.opportunities.filter((o) => o.basedOn.every((k) => kinds.has(k))) },
  }
}
