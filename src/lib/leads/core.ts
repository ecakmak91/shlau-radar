/**
 * Lead discovery's shared rules: the lead shape, how duplicates are
 * recognised, how provider output is checked, whether a rep is ready to
 * scan, and how the list sorts and filters.
 *
 * Pure: no server or browser APIs, so the server, the client list and the
 * Node test runner all use the same code.
 */

import type { BusinessAnalysis } from "@/lib/analysis/schema"
import { isLatLng } from "./geo"

export const LEAD_STATUSES = ["new", "qualified", "contacted", "replied", "disqualified", "archived"] as const
export type LeadStatus = (typeof LEAD_STATUSES)[number]
export const isLeadStatus = (v: unknown): v is LeadStatus => LEAD_STATUSES.includes(v as LeadStatus)
export const STATUS_LABELS: Record<LeadStatus, string> = {
  new: "New",
  qualified: "Qualified",
  contacted: "Contacted",
  replied: "Replied",
  disqualified: "Not a fit",
  archived: "Archived",
}

export const SOURCE_TYPES = ["website", "maps", "reviews", "social", "news", "directory", "other"] as const
export type SourceType = (typeof SOURCE_TYPES)[number]

export type LeadSourceCandidate = {
  url: string
  title: string
  sourceType: SourceType
  excerpt?: string
  isSimulated: boolean
}

/** Where a lead's business details came from. "mock" details are invented. */
/** "verified": added by the rep from the business's own website and other permitted sources, with no map listing data. */
export const DATA_PROVIDERS = ["mock", "amazon-location", "verified"] as const
export type DataProvider = (typeof DATA_PROVIDERS)[number]
export const DATA_PROVIDER_LABELS: Record<DataProvider, string> = {
  mock: "Simulated data",
  "amazon-location": "Amazon Location Service",
  verified: "Verified on its website",
}

/**
 * One business a provider found, before it is stored.
 *
 * Two kinds of fields. Business details (name, address, position, listing
 * category, website, phone, email) come from the provider: real for Amazon
 * Location, invented for the mock. The opportunity (industry match, score,
 * why it fits, approach, matched services, buying signal) is inferred from
 * the rep's business analysis and is never presented as verified.
 */
export type LeadCandidate = {
  businessName: string
  /** The customer industry from the rep's analysis this business matched. */
  industry: string
  website: string | null
  address: string
  /** The provider's own place id (Amazon Location PlaceId). */
  externalPlaceId?: string
  distanceKm: number
  /** Real position and bearing from the territory centre; absent in mock mode. */
  latitude?: number
  longitude?: number
  bearingDeg?: number
  /** The listing's own category name, as the provider returned it. */
  placeCategory?: string
  phone?: string
  email?: string
  opportunityScore: number
  /** Empty when no evidence of a buying signal was found. Never invented for real leads. */
  buyingSignal: string
  whyFit: string
  matchedServices: string[]
  salesApproach: string
  dataProvider: DataProvider
  isSimulated: boolean
  sources: LeadSourceCandidate[]
}

export const LIMITS = {
  name: 300,
  industry: 200,
  address: 500,
  url: 2000,
  signal: 500,
  why: 4000,
  approach: 2000,
  service: 120,
  services: 10,
  sources: 5,
  sourceTitle: 500,
  excerpt: 4000,
  category: 200,
  phone: 50,
  email: 254,
} as const

/* ------------------------------------------------------------ duplicates */

const ws = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase()

/**
 * The key the database uses to spot a business the rep already has. Mirrors
 * the generated column leads.dedupe_key: provider place id, else the
 * website's host without www, else name + address.
 */
export function dedupeKeyOf(lead: Pick<LeadCandidate, "externalPlaceId" | "website" | "businessName" | "address">): string {
  const place = lead.externalPlaceId?.trim()
  if (place) return `place:${place}`
  const host = lead.website
    ?.trim()
    .toLowerCase()
    .replace(/^(https?:\/\/)?(www\.)?([^/?#:]+).*$/, "$3")
  if (host) return `web:${host}`
  return `name:${ws(lead.businessName)}|${ws(lead.address ?? "")}`
}

/** Lower case, no accents, no punctuation or legal-form noise. "Café Nero Ltd." -> "cafe nero". */
export function normalizeBusinessText(text: string): string {
  return text
    .toLocaleLowerCase("en")
    .replaceAll("ı", "i")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\b(ltd|limited|llc|inc|gmbh|ug|ag|kg|sarl|sas|srl|spa|bv|plc|as|sti|ve|co)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

/**
 * A second key for spotting the same business under another place id or
 * after a provider change: normalized name + normalized address.
 */
export function businessKeyOf(lead: { businessName: string; address: string | null }): string | null {
  const name = normalizeBusinessText(lead.businessName)
  const address = normalizeBusinessText(lead.address ?? "")
  return name && address ? `biz:${name}|${address}` : null
}

/** Every key a known lead should block: its database dedupe key and its business key. */
export function knownLeadKeys(lead: { dedupeKey: string | null; businessName: string; address: string | null }): string[] {
  const keys = lead.dedupeKey ? [lead.dedupeKey] : []
  const biz = businessKeyOf(lead)
  return biz ? [...keys, biz] : keys
}

/* ------------------------------------------------------------ validation */

function text(value: unknown, max: number): string {
  if (typeof value !== "string") return ""
  const t = value.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]+/g, " ").replace(/\s+/g, " ").trim()
  return t.length <= max ? t : t.slice(0, max - 1).trimEnd() + "…"
}

/** A phone number as listed, or undefined if it isn't one. */
export function cleanPhone(value: unknown): string | undefined {
  const t = text(value, LIMITS.phone)
  // Digits with the usual separators only; at least 6 digits.
  return /^\+?[\d\s().\-\/]+$/.test(t) && (t.match(/\d/g)?.length ?? 0) >= 6 ? t : undefined
}

/** An email address as listed, or undefined if it isn't one. */
export function cleanEmail(value: unknown): string | undefined {
  const t = text(value, LIMITS.email)
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(t) && !t.endsWith("…") ? t : undefined
}

function url(value: unknown): string | null {
  if (typeof value !== "string" || value.length > LIMITS.url) return null
  try {
    const u = new URL(value)
    if ((u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password) return null
    return u.href
  } catch {
    return null
  }
}

/**
 * Provider output, cleaned: required fields present, text trimmed and capped,
 * URLs http(s) only, score 0 to 100. Null if the lead is unusable.
 */
export function parseLeadCandidate(value: unknown): LeadCandidate | null {
  if (!value || typeof value !== "object") return null
  const v = value as Record<string, unknown>
  const businessName = text(v.businessName, LIMITS.name)
  const address = text(v.address, LIMITS.address)
  const distanceKm = Number(v.distanceKm)
  const score = Number(v.opportunityScore)
  if (!businessName || !address || !Number.isFinite(distanceKm) || distanceKm < 0 || distanceKm > 250) return null
  if (!Number.isFinite(score)) return null

  const sources: LeadSourceCandidate[] = []
  for (const raw of Array.isArray(v.sources) ? v.sources : []) {
    if (!raw || typeof raw !== "object") continue
    const s = raw as Record<string, unknown>
    const href = url(s.url)
    if (!href || sources.some((x) => x.url === href)) continue
    sources.push({
      url: href,
      title: text(s.title, LIMITS.sourceTitle) || new URL(href).hostname,
      sourceType: SOURCE_TYPES.includes(s.sourceType as SourceType) ? (s.sourceType as SourceType) : "other",
      ...(text(s.excerpt, LIMITS.excerpt) ? { excerpt: text(s.excerpt, LIMITS.excerpt) } : {}),
      isSimulated: s.isSimulated !== false,
    })
    if (sources.length >= LIMITS.sources) break
  }

  const matched = Array.isArray(v.matchedServices)
    ? [...new Set(v.matchedServices.map((s) => text(s, LIMITS.service)).filter(Boolean))].slice(0, LIMITS.services)
    : []
  const place = text(v.externalPlaceId, 300)
  // Real only when a real provider says so; anything else is simulated.
  const dataProvider: DataProvider = v.dataProvider === "amazon-location" && v.isSimulated === false ? "amazon-location" : "mock"
  const isSimulated = dataProvider === "mock"
  const position = { lat: Number(v.latitude), lng: Number(v.longitude) }
  const hasPosition = v.latitude !== undefined && v.longitude !== undefined && isLatLng(position)
  const bearing = Number(v.bearingDeg)
  const category = text(v.placeCategory, LIMITS.category)
  const tel = cleanPhone(v.phone)
  const mail = cleanEmail(v.email)

  return {
    businessName,
    industry: text(v.industry, LIMITS.industry) || "Other",
    website: url(v.website),
    address,
    ...(place ? { externalPlaceId: place } : {}),
    // Stored with two decimals, so "<0.1 km" can be shown for very close businesses.
    distanceKm: Math.round(distanceKm * 100) / 100,
    ...(hasPosition ? { latitude: position.lat, longitude: position.lng } : {}),
    ...(v.bearingDeg !== undefined && Number.isFinite(bearing) && bearing >= 0 && bearing < 360 ? { bearingDeg: Math.round(bearing * 10) / 10 } : {}),
    ...(category ? { placeCategory: category } : {}),
    ...(tel ? { phone: tel } : {}),
    ...(mail ? { email: mail } : {}),
    opportunityScore: Math.min(100, Math.max(0, Math.round(score))),
    buyingSignal: text(v.buyingSignal, LIMITS.signal),
    whyFit: text(v.whyFit, LIMITS.why),
    matchedServices: matched,
    salesApproach: text(v.salesApproach, LIMITS.approach),
    dataProvider,
    isSimulated,
    // A simulated lead's sources are simulated too.
    sources: isSimulated ? sources.map((s) => ({ ...s, isSimulated: true })) : sources,
  }
}

/**
 * The leads to store from a provider's answer: valid, not already in the
 * rep's account, not repeated within the answer, best first, at most `limit`.
 */
export function selectNewLeads(
  candidates: unknown[],
  existingKeys: ReadonlySet<string>,
  limit: number,
  options: { order?: "score" | "given" } = {},
): LeadCandidate[] {
  const seen = new Set(existingKeys)
  const out: LeadCandidate[] = []
  if (limit <= 0) return out
  const parsed = candidates.map(parseLeadCandidate).filter((c): c is LeadCandidate => c !== null)
  // "given" keeps a provider's own ranking (Amazon Location spreads its picks across the territory).
  if (options.order !== "given") parsed.sort((a, b) => b.opportunityScore - a.opportunityScore || a.distanceKm - b.distanceKm)
  for (const lead of parsed) {
    const key = dedupeKeyOf(lead)
    const biz = businessKeyOf(lead)
    if (seen.has(key) || (biz && seen.has(biz))) continue
    seen.add(key)
    if (biz) seen.add(biz)
    out.push(lead)
    if (out.length >= limit) break
  }
  return out
}

/* ------------------------------------------------------------ readiness */

export type ScanReadiness =
  | { ready: true; industries: string[]; services: string[] }
  | { ready: false; reason: "no-analysis" | "stale-analysis" | "no-industries" | "no-services" | "no-territory" }

/**
 * Whether the rep can scan: a territory, and a business analysis of their
 * current website that names at least one customer industry and one service.
 */
export function scanReadiness(
  profile: { website: string | null; location: string | null; countryCode: string | null },
  analysis: { website: string; analysis: Pick<BusinessAnalysis, "customerIndustries" | "services"> } | null,
): ScanReadiness {
  if (!profile.location || !profile.countryCode || !profile.website) return { ready: false, reason: "no-territory" }
  if (!analysis) return { ready: false, reason: "no-analysis" }
  if (analysis.website !== profile.website) return { ready: false, reason: "stale-analysis" }
  const industries = analysis.analysis.customerIndustries.map((i) => i.text)
  const services = analysis.analysis.services.map((i) => i.text)
  if (industries.length === 0) return { ready: false, reason: "no-industries" }
  if (services.length === 0) return { ready: false, reason: "no-services" }
  return { ready: true, industries, services }
}

/* ------------------------------------------------------ sort and filter */

export type LeadRow = {
  id: string
  businessName: string
  industry: string
  website: string | null
  address: string | null
  distanceKm: number | null
  opportunityScore: number | null
  buyingSignal: string | null
  whyFit: string | null
  matchedServices: string[]
  salesApproach: string | null
  status: LeadStatus
  isSimulated: boolean
  dataProvider: DataProvider
  /** Real bearing from the territory centre; null for simulated leads. */
  bearingDeg: number | null
  placeCategory: string | null
  phone: string | null
  email: string | null
  campaignId: string
  createdAt: string
  sources: { url: string; title: string | null; sourceType: string; excerpt: string | null; isSimulated: boolean }[]
}

export const SORT_KEYS = ["score", "distance", "name", "newest"] as const
export type SortKey = (typeof SORT_KEYS)[number]
export const SORT_LABELS: Record<SortKey, string> = {
  score: "Opportunity score",
  distance: "Distance",
  name: "Business name",
  newest: "Newest",
}

export const SCORE_FILTERS = [0, 50, 70, 85] as const
export type ScoreFilter = (typeof SCORE_FILTERS)[number]

export type LeadFilters = { minScore: ScoreFilter; industry: string | "all"; status: LeadStatus | "all" | "open" }

/** "open": everything not set aside (not a fit, archived). The default view. */
const CLOSED: LeadStatus[] = ["disqualified", "archived"]

export function filterAndSortLeads(rows: LeadRow[], filters: LeadFilters, sort: SortKey): LeadRow[] {
  const out = rows.filter(
    (r) =>
      (r.opportunityScore ?? 0) >= filters.minScore &&
      (filters.industry === "all" || r.industry === filters.industry) &&
      (filters.status === "all" || (filters.status === "open" ? !CLOSED.includes(r.status) : r.status === filters.status)),
  )
  const byName = (a: LeadRow, b: LeadRow) => a.businessName.localeCompare(b.businessName, "en")
  const compare: Record<SortKey, (a: LeadRow, b: LeadRow) => number> = {
    score: (a, b) => (b.opportunityScore ?? -1) - (a.opportunityScore ?? -1) || byName(a, b),
    distance: (a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity) || byName(a, b),
    name: byName,
    newest: (a, b) => b.createdAt.localeCompare(a.createdAt) || (b.opportunityScore ?? -1) - (a.opportunityScore ?? -1),
  }
  return out.sort(compare[sort])
}

export type ScoreBand = "strong" | "good" | "fair"
export const scoreBand = (score: number): ScoreBand => (score >= 80 ? "strong" : score >= 60 ? "good" : "fair")
export const SCORE_BAND_LABELS: Record<ScoreBand, string> = { strong: "Strong", good: "Good", fair: "Fair" }
