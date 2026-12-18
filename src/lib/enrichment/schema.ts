/**
 * What researching one lead produces, and the only shape that is stored.
 *
 * Two kinds of finding, kept apart everywhere:
 * - verified: copied from the business's own website, each with the page it
 *   came from (contact details, description, services, structured-data
 *   industry, and the quoted sentence behind each buying signal);
 * - inferred: what that could mean for the rep (an industry guessed from
 *   keywords, sales opportunities). Never presented as fact.
 *
 * Every provider's output (rules today, Nova 2 Lite later) goes through
 * parseEnrichment before it is stored or shown, so nothing outside these
 * fields and limits can get through.
 */

export const ENRICHMENT_VERSION = 1

export type Sourced = { text: string; source: string }

export type SignalKind = "hiring" | "expansion" | "renovation" | "new-offering" | "recently-founded"

export const SIGNAL_LABELS: Record<SignalKind, string> = {
  hiring: "Hiring",
  expansion: "Opening a new location",
  renovation: "Renovated or renovating",
  "new-offering": "New product or service",
  "recently-founded": "Recently founded",
}

export type BuyingSignal = {
  kind: SignalKind
  /** The sentence on the page that shows it, as written there. */
  evidence: string
  source: string
}

export type Opportunity = {
  text: string
  /** The signals it is based on. */
  basedOn: SignalKind[]
  /** The rep's service it points to, from their business analysis. */
  service?: string
}

export type EnrichmentStatus = "complete" | "no-website" | "failed"

export type EnrichmentFailure = "blocked" | "unreachable" | "timeout" | "not-html" | "http-error" | "too-many-redirects" | "empty"

export type Enrichment = {
  version: typeof ENRICHMENT_VERSION
  status: EnrichmentStatus
  failure?: EnrichmentFailure
  /** The website that was read (its final address), or null. */
  website: string | null
  /** Pages read, in order. */
  pages: { url: string; title: string }[]
  verified: {
    description?: Sourced
    /** Only from the site's own structured data. */
    industry?: Sourced
    services: Sourced[]
    phones: { value: string; source: string }[]
    emails: { value: string; source: string }[]
    address?: Sourced
    contactPage?: string
  }
  inferred: {
    /** Guessed from words on the site when it doesn't state one. */
    industry?: Sourced
    opportunities: Opportunity[]
  }
  /** Evidence-backed: the quote is verified, what it means for the rep is not. */
  signals: BuyingSignal[]
  /** What was left out and why, in plain words. */
  notes: string[]
}

export const ENRICHMENT_LIMITS = {
  pages: 4,
  text: 400,
  description: 600,
  services: 8,
  service: 120,
  phones: 3,
  emails: 3,
  signals: 5,
  evidence: 280,
  opportunities: 5,
  notes: 6,
  url: 2000,
} as const

const SIGNAL_KINDS = Object.keys(SIGNAL_LABELS) as SignalKind[]
const FAILURES: EnrichmentFailure[] = ["blocked", "unreachable", "timeout", "not-html", "http-error", "too-many-redirects", "empty"]

const str = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "")

/** An http(s) URL, or null. */
export function safeUrl(v: unknown): string | null {
  if (typeof v !== "string" || v.length > ENRICHMENT_LIMITS.url) return null
  try {
    const u = new URL(v)
    return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password ? u.href : null
  } catch {
    return null
  }
}

/**
 * Validates and trims an enrichment from any provider or from the database.
 * Every source must be one of the pages that were read; anything else is
 * dropped. Returns null if the shape is unusable.
 */
export function parseEnrichment(value: unknown): Enrichment | null {
  if (!value || typeof value !== "object") return null
  const v = value as Record<string, unknown>
  const status = v.status
  if (status !== "complete" && status !== "no-website" && status !== "failed") return null
  const pages = (Array.isArray(v.pages) ? v.pages : [])
    .map((p) => {
      const o = (p ?? {}) as Record<string, unknown>
      const url = safeUrl(o.url)
      return url ? { url, title: str(o.title, 200) || new URL(url).pathname } : null
    })
    .filter((p): p is { url: string; title: string } => p !== null)
    .slice(0, ENRICHMENT_LIMITS.pages + 1)
  const read = new Set(pages.map((p) => p.url))
  const source = (s: unknown) => {
    const u = safeUrl(s)
    return u && read.has(u) ? u : null
  }
  const sourced = (x: unknown, max: number): Sourced | undefined => {
    const o = (x ?? {}) as Record<string, unknown>
    const text = str(o.text, max)
    const src = source(o.source)
    return text && src ? { text, source: src } : undefined
  }
  const list = <T,>(x: unknown, max: number, map: (o: Record<string, unknown>) => T | null | undefined) =>
    (Array.isArray(x) ? x : []).map((o) => map((o ?? {}) as Record<string, unknown>)).filter((o): o is T => Boolean(o)).slice(0, max)

  const ver = (v.verified ?? {}) as Record<string, unknown>
  const inf = (v.inferred ?? {}) as Record<string, unknown>
  const contact = (o: Record<string, unknown>, re: RegExp, max: number) => {
    const value = str(o.value, max)
    const src = source(o.source)
    return value && re.test(value) && src ? { value, source: src } : null
  }

  const signals = list(v.signals, ENRICHMENT_LIMITS.signals, (o) => {
    const kind = o.kind as SignalKind
    const evidence = str(o.evidence, ENRICHMENT_LIMITS.evidence)
    const src = source(o.source)
    return SIGNAL_KINDS.includes(kind) && evidence && src ? { kind, evidence, source: src } : null
  })
  const kinds = new Set(signals.map((s) => s.kind))

  return {
    version: ENRICHMENT_VERSION,
    status,
    ...(status === "failed" && FAILURES.includes(v.failure as EnrichmentFailure) ? { failure: v.failure as EnrichmentFailure } : {}),
    website: safeUrl(v.website),
    pages,
    verified: {
      ...(sourced(ver.description, ENRICHMENT_LIMITS.description) ? { description: sourced(ver.description, ENRICHMENT_LIMITS.description) } : {}),
      ...(sourced(ver.industry, 120) ? { industry: sourced(ver.industry, 120) } : {}),
      services: list(ver.services, ENRICHMENT_LIMITS.services, (o) => sourced(o, ENRICHMENT_LIMITS.service)),
      phones: list(ver.phones, ENRICHMENT_LIMITS.phones, (o) => contact(o, /^\+?[\d\s().-]{6,40}$/, 40)),
      emails: list(ver.emails, ENRICHMENT_LIMITS.emails, (o) => contact(o, /^[^@\s<>"']+@[^@\s<>"']+\.[^@\s<>"']+$/, 254)),
      ...(sourced(ver.address, 300) ? { address: sourced(ver.address, 300) } : {}),
      ...(source(ver.contactPage) ? { contactPage: source(ver.contactPage)! } : {}),
    },
    inferred: {
      ...(sourced(inf.industry, 120) ? { industry: sourced(inf.industry, 120) } : {}),
      opportunities: list(inf.opportunities, ENRICHMENT_LIMITS.opportunities, (o) => {
        const text = str(o.text, ENRICHMENT_LIMITS.text)
        // An opportunity must rest on a signal that was actually found.
        const basedOn = (Array.isArray(o.basedOn) ? o.basedOn : []).filter((k): k is SignalKind => kinds.has(k as SignalKind))
        const service = str(o.service, ENRICHMENT_LIMITS.service)
        return text && basedOn.length ? { text, basedOn, ...(service ? { service } : {}) } : null
      }),
    },
    signals,
    notes: list(v.notes, ENRICHMENT_LIMITS.notes, (o) => str(o as unknown, 300) || null),
  }
}

/** A result with nothing in it, for "no website" and failures. */
export function emptyEnrichment(status: EnrichmentStatus, website: string | null, failure?: EnrichmentFailure, notes: string[] = []): Enrichment {
  return {
    version: ENRICHMENT_VERSION,
    status,
    ...(failure ? { failure } : {}),
    website,
    pages: [],
    verified: { services: [], phones: [], emails: [] },
    inferred: { opportunities: [] },
    signals: [],
    notes,
  }
}
