import { checkWebsiteUrl } from "@/lib/analysis/url-guard"
import { type FetchSiteOptions, type SiteSnapshot, WebsiteFetchError } from "@/lib/analysis/website-fetcher"
import { analyzeSite } from "@/lib/enrichment/extract"
import { keepQuotedEvidence } from "@/lib/enrichment/website-provider"

import { dedupeKeyOf, LIMITS, type LeadCandidate } from "./core"

/**
 * Turns live scan candidates into verified leads while Amazon Location
 * results may not be stored (see storage-policy.ts and amazon-location.md).
 *
 * The listing is used once, to know which business to look at and where its
 * website is (IntendedUse=SingleUse). Then each candidate's own website is
 * read with the secure fetcher, and only what that website says is kept:
 * - name: the listed name, kept only if the website shows it too
 * - address, phone, email, description, buying signal: from the website
 * - website: the address the site was actually read from (https only)
 * - sources: the pages read
 * Nothing else from the listing is kept: no coordinates, place id, listing
 * category, distance, bearing, listed address, listed phone or chain notes.
 * The category is the customer industry from the rep's own analysis that the
 * search was for, and the score is our own ranking.
 *
 * A candidate without a website, whose site can't be read, isn't https, or
 * doesn't show the business's name is dropped.
 */

export type VerifiedScanLead = {
  lead: {
    business_name: string
    category: string
    address: string | null
    website: string
    phone: string | null
    email: string | null
    opportunity_score: number
    opportunity_reason: string
    buying_signal: string | null
    matched_services: string[]
    sales_approach: string
  }
  sources: { url: string; title: string; source_type: "website" }[]
}

export type VerifyStats = {
  /** Websites read (or tried). */
  checked: number
  noWebsite: number
  known: number
  unreadable: number
  notHttps: number
  nameMissing: number
  verified: number
}

export type VerifyDeps = {
  fetchSite: (website: string, options: FetchSiteOptions) => Promise<SiteSnapshot>
  /** The rep's services, best first, from their business analysis. */
  sellerServices: string[]
  /** Keys of leads the rep already has (see knownLeadKeys). */
  existingKeys: ReadonlySet<string>
}

export type VerifyOptions = {
  /** Verified leads wanted. */
  limit: number
  /** Websites read at most, whatever happens. */
  maxSites: number
  /** Websites read at the same time. */
  concurrency?: number
  signal?: AbortSignal
}

const fold = (s: string) =>
  s.toLocaleLowerCase("en").replaceAll("ı", "i").replaceAll("İ", "i").normalize("NFKD").replace(/\p{M}/gu, "").replace(/ß/g, "ss")

const LEGAL_FORMS = /\b(ltd\.?\s?sti|gmbh|mbh|ug|ag|kg|ohg|gbr|e\.?\s?k|e\.?\s?v|ltd|limited|llc|inc|plc|sarl|sas|srl|bv|nv|a\.?s|sti|san|tic|co)\b\.?/g

/** The name's words, without legal forms and punctuation. */
export function nameWords(name: string): string[] {
  return fold(name)
    .replace(/&/g, " ")
    .replace(LEGAL_FORMS, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(" ")
    .filter((w) => w.length >= 2)
}

/** Whether the website shows the business's name: all of its words, in order, close together. */
export function siteShowsName(name: string, snapshot: SiteSnapshot): boolean {
  const words = nameWords(name)
  if (!words.length) return false
  const text = ` ${fold(snapshot.pages.map((p) => `${p.title} ${p.text}`).join(" ")).replace(/[^\p{L}\p{N}]+/gu, " ")} `
  const escaped = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  // Each next word within 3 words of the previous one ("Birke Personal Training" matches "Birke Training").
  return new RegExp(` ${escaped.join("(?: \\S+){0,3} ")} `).test(text)
}

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s)

function originOf(url: string): string | null {
  try {
    const u = new URL(url)
    return u.protocol === "https:" ? u.origin : null
  } catch {
    return null
  }
}

/** The key a verified lead for this website gets, to skip businesses the rep already has. */
const websiteKey = (website: string) => dedupeKeyOf({ website, businessName: "", address: "" })

export function buildVerifiedLead(candidate: LeadCandidate, snapshot: SiteSnapshot, sellerServices: string[]): VerifiedScanLead | null {
  const website = originOf(snapshot.pages[0]?.url ?? "")
  if (!website) return null
  const found = keepQuotedEvidence(
    analyzeSite(snapshot.pages, { lead: { businessName: candidate.businessName, industry: candidate.industry }, sellerServices }),
    snapshot.pages,
  )
  const host = new URL(website).hostname.replace(/^www\./, "")
  const address = found.verified.address?.text ?? null
  const phone = found.verified.phones[0]?.value ?? null
  const email = found.verified.emails[0]?.value ?? null
  const signal = found.signals[0]
  const description = found.verified.description?.text
  const services = candidate.matchedServices.slice(0, LIMITS.services)

  const reason = [
    `Found by a territory search for “${candidate.industry}”, one of the customer industries in your business analysis.`,
    `Its own website, ${host}, shows the name${address ? " and the address" : ""}.`,
    description ? `On its website: “${cut(description, 300)}”` : "",
    services[0] ? `Your ${services.length > 1 ? "services that fit" : "service that fits"}: ${services.join(", ")}.` : "",
  ].filter(Boolean).join(" ")

  const approach = [
    email ? "Email first, using the address on its website." : phone ? "Call the number on its website first." : "Use the contact page on its website.",
    services[0] ? `Lead with ${services[0]}.` : "",
  ].filter(Boolean).join(" ")

  const sources = snapshot.pages
    .filter((p) => originOf(p.url) === website)
    .slice(0, LIMITS.sources)
    .map((p) => ({ url: cut(p.url, LIMITS.url), title: cut(p.title.trim() || host, LIMITS.sourceTitle), source_type: "website" as const }))
  if (!sources.length) return null

  return {
    lead: {
      business_name: cut(candidate.businessName, LIMITS.name),
      category: cut(candidate.industry, LIMITS.industry),
      address: address ? cut(address, LIMITS.address) : null,
      website,
      phone,
      email,
      opportunity_score: Math.min(Math.max(Math.round(candidate.opportunityScore), 0), 100),
      opportunity_reason: cut(reason, LIMITS.why),
      buying_signal: signal ? cut(signal.evidence, LIMITS.signal) : null,
      matched_services: services,
      sales_approach: cut(approach, LIMITS.approach),
    },
    sources,
  }
}

/**
 * Reads candidates' websites best first, a few at a time, until `limit`
 * leads are verified or `maxSites` websites were tried. Keeps the
 * candidates' order in the result.
 */
export async function verifyCandidates(candidates: LeadCandidate[], deps: VerifyDeps, options: VerifyOptions): Promise<{ leads: VerifiedScanLead[]; stats: VerifyStats }> {
  const stats: VerifyStats = { checked: 0, noWebsite: 0, known: 0, unreadable: 0, notHttps: 0, nameMissing: 0, verified: 0 }
  const limit = Math.max(0, Math.floor(options.limit))
  const maxSites = Math.max(0, Math.floor(options.maxSites))
  const concurrency = Math.min(Math.max(Math.floor(options.concurrency ?? 3), 1), 5)

  // One try per website, none for businesses the rep already has.
  const queue: LeadCandidate[] = []
  const seen = new Set<string>()
  for (const c of candidates) {
    const website = c.website?.trim()
    if (!website || !checkWebsiteUrl(website).ok) {
      stats.noWebsite++
      continue
    }
    const key = websiteKey(website)
    if (deps.existingKeys.has(key)) {
      stats.known++
      continue
    }
    if (seen.has(key)) continue
    seen.add(key)
    queue.push(c)
  }

  const results = new Map<number, VerifiedScanLead>()
  let next = 0
  const enough = () => results.size >= limit || stats.checked >= maxSites || options.signal?.aborted

  async function worker() {
    while (!enough() && next < queue.length) {
      const index = next++
      const candidate = queue[index]
      stats.checked++
      let snapshot: SiteSnapshot
      try {
        snapshot = await deps.fetchSite(candidate.website!.trim(), {
          signal: options.signal,
          keepHtml: true,
          linkKinds: ["about", "contact", "services"],
          maxLinkedPages: 2,
        })
      } catch (error) {
        if (error instanceof WebsiteFetchError || (error as Error)?.name === "AbortError" || (error as Error)?.name === "TimeoutError") {
          stats.unreadable++
          continue
        }
        throw error
      }
      if (!originOf(snapshot.pages[0]?.url ?? "")) {
        stats.notHttps++
        continue
      }
      if (!siteShowsName(candidate.businessName, snapshot)) {
        stats.nameMissing++
        continue
      }
      // Several sites can redirect to one: the final website counts once.
      const final = websiteKey(originOf(snapshot.pages[0].url)!)
      if (deps.existingKeys.has(final) || [...results.values()].some((r) => websiteKey(r.lead.website) === final)) {
        stats.known++
        continue
      }
      const lead = buildVerifiedLead(candidate, snapshot, deps.sellerServices)
      if (!lead) {
        stats.notHttps++
        continue
      }
      if (results.size < limit) results.set(index, lead)
    }
  }

  await Promise.all(Array.from({ length: concurrency }, worker))
  const leads = [...results.entries()].sort((a, b) => a[0] - b[0]).map(([, l]) => l)
  stats.verified = leads.length
  return { leads, stats }
}
