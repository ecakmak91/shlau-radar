import type { LeadEnrichmentInput, LeadEnrichmentProvider } from "./provider"
import { emptyEnrichment, type Enrichment, ENRICHMENT_VERSION, parseEnrichment, SIGNAL_LABELS, type SignalKind } from "./schema"

/**
 * Mock mode: reads nothing and invents a plausible result so the screen can
 * be tried. Every finding is labelled simulated in the interface. It never
 * makes up contact details, not even fake ones: those stay empty.
 */
export class MockLeadEnrichmentProvider implements LeadEnrichmentProvider {
  readonly id = "mock" as const
  readonly simulated = true
  private readonly delayMs: number

  constructor(delayMs = 0) {
    this.delayMs = delayMs
  }

  async enrich(input: LeadEnrichmentInput, options?: { signal?: AbortSignal }): Promise<Enrichment> {
    if (this.delayMs) await sleep(this.delayMs, options?.signal)
    const website = input.lead.website?.trim() || null
    if (!website) return emptyEnrichment("no-website", null)
    let home: URL
    try {
      home = new URL(website)
    } catch {
      return emptyEnrichment("failed", null, "blocked")
    }
    const page = (path: string, title: string) => ({ url: new URL(path, home).href, title })
    const pages = [page("/", input.lead.businessName), page("/about", "About"), page("/services", "Services")]
    const kinds: SignalKind[] = ["hiring", "expansion", "renovation", "new-offering"]
    const kind = kinds[hash(input.lead.businessName) % kinds.length]
    const service = input.sellerServices[0]
    const evidence: Record<SignalKind, string> = {
      hiring: "We are hiring: join our team this season.",
      expansion: "Our second location opens next month.",
      renovation: "Our dining room was renovated this spring.",
      "new-offering": "We now offer catering for events.",
      "recently-founded": "Founded last year.",
    }
    return parseEnrichment({
      version: ENRICHMENT_VERSION,
      status: "complete",
      website: home.href,
      pages,
      verified: {
        description: { text: `Simulated: a short description of what ${input.lead.businessName} does would appear here, copied from its website.`, source: pages[0].url },
        services: [
          { text: `${input.lead.industry} services`, source: pages[2].url },
          { text: "Private bookings", source: pages[2].url },
        ],
        phones: [],
        emails: [],
      },
      inferred: {
        industry: { text: input.lead.industry, source: pages[0].url },
        opportunities: service ? [{ text: `${SIGNAL_LABELS[kind]}: a reason to bring up ${service}.`, basedOn: [kind], service }] : [],
      },
      signals: [{ kind, evidence: evidence[kind], source: pages[1].url }],
      notes: ["Mock mode: no website was read. Contact details are never invented, so none are shown."],
    })!
  }
}

function hash(s: string) {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193)
  return h >>> 0
}

function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms)
    signal?.addEventListener("abort", () => (clearTimeout(t), reject(signal.reason)), { once: true })
  })
}
