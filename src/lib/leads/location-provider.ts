import type { AnalysisItem } from "@/lib/analysis/schema"
import { businessKeyOf, cleanEmail, cleanPhone, type LeadCandidate, type LeadSourceCandidate } from "./core"
import { bearingDeg, compassWord, destination, distanceKm, fromLngLat, kmText, type LatLng, toLngLat } from "./geo"
import { type LeadDiscoveryInput, type LeadDiscoveryProvider, LeadProviderNotConfiguredError, TerritoryNotFoundError } from "./provider"

/**
 * Real lead discovery with Amazon Location Service Places (API v2,
 * geo-places, eu-west-1).
 *
 * 1. locate: Geocode the rep's territory once (the caller caches it on the
 *    profile).
 * 2. discover: SearchNearby around several points spread over the territory
 *    (the centre and a ring), so results aren't all the businesses nearest
 *    the centre. All customer industries that map to Amazon Location
 *    categories share those searches; an industry without a category is
 *    searched by name (SearchText). At most maxSearchRequests requests and
 *    maxCandidates businesses per scan.
 * 3. Each result gets its real distance and bearing from the centre, is kept
 *    only inside the territory radius, and is deduplicated by PlaceId and by
 *    normalized name + address.
 * 4. Ranking: relevant primary category, independent businesses (chain
 *    metadata, branch-like names, repeated names and shared addresses lower
 *    the score; none of these is treated as proof), usable contact details.
 *    The final order also spreads picks across the territory.
 *
 * What is verified and what is inferred:
 * - Name, address, position, listing category, website, phone and email are
 *   exactly what Amazon Location returned. Missing contact details stay
 *   missing; nothing is filled in.
 * - The industry match, score, "why it fits", matched services and approach
 *   are derived from the rep's business analysis by fixed rules. No model is
 *   called here. The buying signal stays empty: business listings carry no
 *   evidence of one, and none is invented.
 *
 * Storage: when results are stored in the database, every search asks for
 * IntendedUse "Storage" (the service terms only allow storing results
 * requested that way), billed at the Stored tier. While storing isn't
 * confirmed, searches ask for "SingleUse" instead (searchUse) and the scan
 * keeps only what each business's own website says (verify-scan.ts).
 *
 * Cost and safety limits: a fixed request budget per scan (spent on search
 * points, never on extra pages), MaxResults per request, a timeout per
 * request on top of the scan's own deadline, at most 10 categories per
 * request, and no retries beyond the SDK's single retry. The first request
 * goes alone, so a setup error (missing permission) costs one request.
 *
 * This file has no server-only imports so tests can run it with a fake
 * PlacesApi; the real one (location-client.ts) is server-only.
 */

/* ------------------------------------------------------------- API shapes */

/** The subset of the geo-places request and response shapes this provider uses. */
export type PlaceCategory = { Id?: string; Name?: string; LocalizedName?: string; Primary?: boolean }
export type PlaceContact = { Value?: string; Label?: string }
export type PlaceAddress = {
  Label?: string
  Country?: { Code2?: string; Name?: string }
  Locality?: string
  District?: string
  Street?: string
  AddressNumber?: string
  PostalCode?: string
}
export type PlaceItem = {
  PlaceId?: string
  PlaceType?: string
  Title?: string
  Address?: PlaceAddress
  Position?: number[]
  Distance?: number
  Categories?: PlaceCategory[]
  BusinessChains?: { Name?: string; Id?: string }[]
  Contacts?: { Phones?: PlaceContact[]; Websites?: PlaceContact[]; Emails?: PlaceContact[] }
}
export type PlacesSearchResponse = { PricingBucket?: string; ResultItems?: PlaceItem[]; NextToken?: string }
export type GeocodeItem = PlaceItem & { MatchScores?: { Overall?: number } }

export type IntendedUse = "SingleUse" | "Storage"
export type GeocodeRequest = {
  QueryText: string
  MaxResults: number
  Filter?: { IncludeCountries?: string[] }
  IntendedUse: IntendedUse
  Language?: string
}
export type SearchNearbyRequest = {
  QueryPosition: [number, number]
  QueryRadius: number
  MaxResults: number
  Filter: { IncludeCategories: string[]; IncludeCountries?: string[]; ExcludeBusinessChains?: string[] }
  AdditionalFeatures?: "Contact"[]
  IntendedUse: IntendedUse
  Language?: string
  NextToken?: string
}
export type SearchTextRequest = {
  QueryText: string
  MaxResults: number
  Filter: { Circle: { Center: [number, number]; Radius: number }; IncludeCountries?: string[] }
  AdditionalFeatures?: "Contact"[]
  IntendedUse: IntendedUse
  Language?: string
  NextToken?: string
}

/** The three Places operations, so tests can supply recorded responses. */
export type PlacesApi = {
  geocode(request: GeocodeRequest, signal?: AbortSignal): Promise<{ PricingBucket?: string; ResultItems?: GeocodeItem[] }>
  searchNearby(request: SearchNearbyRequest, signal?: AbortSignal): Promise<PlacesSearchResponse>
  searchText(request: SearchTextRequest, signal?: AbortSignal): Promise<PlacesSearchResponse>
}

/* ----------------------------------------------------------------- config */

export type LocationConfig = {
  /** Ask for phone, website and email (the Contact feature). */
  includeContacts: boolean
  /** Search requests per scan, geocoding excluded. 1 to 10. */
  maxSearchRequests: number
  /** Businesses collected per scan before ranking. 1 to 100. */
  maxCandidates: number
  /** Upper bound on results per request. 1 to 100; pricing is per request, not per result. */
  maxResultsPerRequest: number
  /** Customer industries searched per scan, best first. */
  maxIndustries: number
  /** Deadline for one request, on top of the scan's own deadline. */
  requestTimeoutMs: number
  /** BCP 47 code for names and addresses; unset gives the local language. */
  language?: string
  /** Businesses Amazon Location lists as part of a chain: rank them lower, or leave them out. */
  chainPolicy: "penalize" | "exclude"
  /** Amazon Location business chain ids to leave out (sent as a filter, at most 10). */
  excludeChainIds: string[]
  /**
   * How search results are used. "Storage" when they are stored as leads.
   * "SingleUse" when they are only used to find each business's own website
   * and dropped (see verify-scan.ts); billed at the Advanced tier, not Stored.
   */
  searchUse: IntendedUse
  /** Chain names to leave out, matched on the listed chain or the start of the business name. */
  excludeChainNames: string[]
}

export const DEFAULT_LOCATION_CONFIG: LocationConfig = {
  includeContacts: true,
  maxSearchRequests: 6,
  maxCandidates: 100,
  maxResultsPerRequest: 50,
  maxIndustries: 5,
  requestTimeoutMs: 8_000,
  chainPolicy: "penalize",
  excludeChainIds: [],
  excludeChainNames: [],
  searchUse: "Storage",
}

const HARD_LIMITS = { maxSearchRequests: 10, maxCandidates: 100, maxResultsPerRequest: 100, maxIndustries: 8, requestTimeoutMs: 20_000 } as const

/**
 * Public list prices, eu-west-1 (Ireland), USD per request, from the AWS
 * price list (publication 2026-09-11). Used only to log an estimate.
 */
export const PLACES_PRICE_USD: Record<string, number> = {
  Core: 0.0005,
  Advanced: 0.0015,
  Stored: 0.004,
}

/* --------------------------------------------------------- category plan */

/**
 * Customer-industry words mapped to Amazon Location category ids. Only ids
 * from the published category list are used; anything that doesn't match
 * is searched by name instead (SearchText).
 */
const CATEGORY_RULES: { keys: string[]; ids: string[]; generic?: true }[] = [
  { keys: ["café", "cafe", "coffee"], ids: ["coffee_shop", "cafeteria"] },
  { keys: ["restaurant", "bistro", "dining", "eatery", "catering", "food service"], ids: ["restaurant"] },
  { keys: ["bakery", "bakeries", "patisserie"], ids: ["bakery_and_baked_goods_store"] },
  { keys: ["hotel", "hostel", "guest house", "guesthouse", "lodging", "hospitality", "motel"], ids: ["hotel", "hotel_or_motel"] },
  { keys: ["hair", "barber", "salon", "beauty"], ids: ["hair_salon", "hair_and_beauty"] },
  { keys: ["nail"], ids: ["nail_salon"] },
  { keys: ["gym", "fitness", "health club", "yoga", "pilates"], ids: ["fitness-health_club"] },
  { keys: ["dental", "dentist"], ids: ["dentist-dental_office"] },
  { keys: ["clinic", "medical", "doctor", "physio"], ids: ["medical_services-clinics"] },
  { keys: ["real estate", "property", "properties", "estate agent", "realtor", "letting"], ids: ["real_estate_services"] },
  { keys: ["law", "legal", "lawyer", "attorney", "solicitor"], ids: ["legal_services", "attorney"] },
  { keys: ["accountant", "accounting", "tax", "bookkeep"], ids: ["tax_service"] },
  { keys: ["marketing", "advertising", "market research"], ids: ["advertising-marketing,_pr_and_market_research"] },
  { keys: ["car dealer", "dealership", "auto dealer", "car sales", "automotive"], ids: ["automobile_dealership-new_cars", "automobile_dealership-used_cars"] },
  { keys: ["car repair", "garage", "mechanic", "auto repair"], ids: ["car_repair", "car_repair-service"] },
  // Only when nothing more specific matched: "coffee shops" are cafés, not retail.
  { keys: ["retail", "shop", "store", "boutique"], ids: ["specialty_store", "general_merchandise"], generic: true },
  { keys: ["school", "academy", "education", "tutor", "nursery", "nurseries", "kindergarten"], ids: ["school", "education_facility"] },
  { keys: ["event", "venue", "wedding", "conference"], ids: ["event_spaces"] },
]

const fold = (s: string) =>
  s.toLocaleLowerCase("en").replaceAll("ı", "i").normalize("NFKD").replace(/[̀-ͯ]/g, "")

const hasWord = (text: string, key: string) => new RegExp(`(^|[^\\p{L}])${fold(key).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "u").test(text)

/** Amazon Location category ids for a customer industry; [] when none is known. */
export function categoriesFor(industry: string): string[] {
  const t = fold(industry)
  const matched = CATEGORY_RULES.filter((r) => r.keys.some((k) => hasWord(t, k)))
  const specific = matched.filter((r) => !r.generic)
  const ids = (specific.length ? specific : matched).flatMap((r) => r.ids)
  return [...new Set(ids)].slice(0, 10) // the API takes at most 10 categories
}

export type SearchPlan = { industry: string; priority: number; categoryIds: string[] }

/** One search per customer industry, best first; industries with the same categories share one. */
export function planSearches(industries: string[], max: number): SearchPlan[] {
  const plans: SearchPlan[] = []
  const seen = new Set<string>()
  for (const raw of industries) {
    const industry = raw.replace(/\s+/g, " ").trim().slice(0, 120)
    if (!industry) continue
    const categoryIds = categoriesFor(industry)
    const key = categoryIds.length ? `cat:${[...categoryIds].sort().join(",")}` : `text:${fold(industry)}`
    if (seen.has(key)) continue
    seen.add(key)
    plans.push({ industry, priority: plans.length, categoryIds })
    if (plans.length >= max) break
  }
  return plans
}

/* -------------------------------------------------------------- results */

/** http(s) URL from a listing's website value, or null. Listings often leave out the scheme. */
export function websiteFrom(value: string | undefined): string | null {
  const raw = value?.trim()
  if (!raw || raw.length > 2000 || /\s/.test(raw)) return null
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`
  try {
    const u = new URL(withScheme)
    if ((u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password || !u.hostname.includes(".")) return null
    return u.href
  } catch {
    return null
  }
}

function addressOf(a: PlaceAddress | undefined): string | null {
  const label = a?.Label?.replace(/\s+/g, " ").trim()
  if (label) return label
  const street = [a?.Street, a?.AddressNumber].filter(Boolean).join(" ")
  const parts = [street, a?.District, a?.Locality, a?.Country?.Name].map((p) => p?.trim()).filter(Boolean)
  // A country alone doesn't say where the business is.
  return parts.length >= 2 ? parts.join(", ") : null
}

/* ------------------------------------------------- independence signals */

/** Words in a name that usually mark one branch of a larger business. */
const BRANCH_WORDS = /(^|[^\p{L}])(sube|subesi|branch|filiale|filial|sucursal|succursale|outlet)([^\p{L}]|$)/u

/** True when a business name reads like a branch ("… Bakanlık Şubesi"). A hint, not proof. */
export const looksLikeBranch = (name: string) => BRANCH_WORDS.test(fold(name))

/**
 * A rough brand key: the first two words of the name, without branch words.
 * Several nearby listings with the same key may be one chain. A hint, not proof.
 */
export function brandKeyOf(name: string): string | null {
  const words = fold(name)
    .replace(new RegExp(BRANCH_WORDS.source, "gu"), " ")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 1)
  return words.length ? words.slice(0, 2).join(" ") : null
}

/** Street, number and postcode: listings that share one may be in a shopping centre or food court. */
export function siteKeyOf(a: PlaceAddress | undefined): string | null {
  const number = a?.AddressNumber?.trim()
  const street = a?.Street?.trim()
  if (!number || !street) return null // a street alone is too broad to say two places share a site
  return [street, number, a?.PostalCode ?? "", a?.Locality ?? ""].map((p) => fold(p).replace(/\s+/g, " ").trim()).join("|")
}

export type ChainInfo = { name?: string; id?: string }

const chainOf = (item: PlaceItem): ChainInfo | null => {
  const c = item.BusinessChains?.find((b) => b.Name?.trim() || b.Id?.trim())
  return c ? { ...(c.Name?.trim() ? { name: c.Name.trim() } : {}), ...(c.Id?.trim() ? { id: c.Id.trim() } : {}) } : null
}

/** Whether the rep's settings leave this listing out as a chain. */
export function excludedAsChain(item: PlaceItem, config: Pick<LocationConfig, "chainPolicy" | "excludeChainIds" | "excludeChainNames">): boolean {
  const chain = chainOf(item)
  if (chain && config.chainPolicy === "exclude") return true
  if (chain?.id && config.excludeChainIds.includes(chain.id)) return true
  const names = config.excludeChainNames.map((n) => fold(n).trim()).filter(Boolean)
  if (!names.length) return false
  const chainName = chain?.name ? fold(chain.name).trim() : null
  const title = fold(item.Title ?? "").trim()
  return names.some((n) => n === chainName || title === n || title.startsWith(`${n} `))
}

/** What the other collected listings say about this one. */
export type CandidateSignals = {
  /** Other listings at the same street address. */
  sharedSite?: number
  /** Other listings whose name starts the same way. */
  sameBrand?: number
}

/* ------------------------------------------------------------- candidate */

const confidenceWeight = (item?: AnalysisItem) => (item ? ({ confirmed: 1, high: 1, medium: 0.7, low: 0.4 } as const)[item.confidence] : 0.5)

function channelFor(km: number, phone: boolean, website: boolean) {
  if (km <= 3) return "Drop by in person; it’s close enough for a short visit."
  if (phone) return "Call the listed number to book a 15-minute visit."
  if (website) return "Use the contact options on its website, then follow up in person."
  return "No phone or website is listed, so plan an in-person visit."
}

type Context = {
  center: LatLng
  radiusKm: number
  place: string
  analysis: LeadDiscoveryInput["analysis"]
}

/** One Amazon Location result as a lead candidate, or null if it isn't a usable business inside the radius. */
export function toCandidate(item: PlaceItem, plan: SearchPlan, ctx: Context, signals: CandidateSignals = {}): LeadCandidate | null {
  if (item.PlaceType && item.PlaceType !== "PointOfInterest") return null
  const name = item.Title?.replace(/\s+/g, " ").trim()
  const position = fromLngLat(item.Position)
  const address = addressOf(item.Address)
  if (!name || !position || !address) return null

  // Our own distance from the centre, not the API's, and only inside the radius.
  const km = distanceKm(ctx.center, position)
  if (km > ctx.radiusKm) return null
  const bearing = bearingDeg(ctx.center, position)

  const categories = (item.Categories ?? []).filter((c) => c.Id || c.Name)
  const primary = categories.find((c) => c.Primary) ?? categories[0]
  const listedAs = (primary?.LocalizedName ?? primary?.Name)?.trim() || undefined
  const matchesPrimary = Boolean(primary?.Id && plan.categoryIds.includes(primary.Id))
  const matchesAny = categories.some((c) => c.Id && plan.categoryIds.includes(c.Id))

  const website = websiteFrom(item.Contacts?.Websites?.find((w) => w.Value)?.Value)
  // The first listed value that is actually a phone number or email address.
  const phone = item.Contacts?.Phones?.map((p) => cleanPhone(p.Value)).find(Boolean)
  const email = item.Contacts?.Emails?.map((e) => cleanEmail(e.Value)).find(Boolean)
  const chain = chainOf(item)?.name
  const listedChain = Boolean(chainOf(item))
  const branch = looksLikeBranch(name)
  const sameBrand = signals.sameBrand ?? 0
  const sharedSite = signals.sharedSite ?? 0

  // Services and profiles from the analysis that mention this kind of business.
  const words = [...new Set([...fold(plan.industry).split(/[^\p{L}]+/u), ...fold(listedAs ?? "").split(/[^\p{L}]+/u)])].filter((w) => w.length > 3)
  const mentions = (i: AnalysisItem) => words.some((w) => fold(`${i.text} ${i.detail ?? ""}`).includes(w))
  const services = ctx.analysis.services.filter((s) => s.text)
  // Services that mention this kind of business; otherwise the rep's first (main) service.
  const fitting = services.filter(mentions)
  const matched = [...new Set((fitting.length ? fitting : services.slice(0, 1)).map((s) => s.text))].slice(0, 3)
  const profile = ctx.analysis.idealCustomerProfiles.find(mentions)
  const industryItem = ctx.analysis.customerIndustries.find((i) => i.text.trim() === plan.industry)
  const usp = ctx.analysis.uniqueSellingPoints[0]

  // A fixed-rule estimate of fit, not a prediction:
  // - the industry's priority and confidence in the business analysis
  // - whether the listing's main category is the one searched for
  // - independence: listed chain, branch-like name, repeated name, shared address (hints, not proof)
  // - whether the business can be reached (listed phone, website, email)
  // - a little for distance, so the territory's edge isn't ignored
  const industryFit = Math.max(0, 14 - plan.priority * 3) * confidenceWeight(industryItem)
  const categoryFit = plan.categoryIds.length ? (matchesPrimary ? 14 : matchesAny ? 3 : 0) : 3
  const proximity = (1 - km / ctx.radiusKm) * 5
  const reach = phone || website || email ? (phone ? 5 : 0) + (website ? 4 : 0) + (email ? 2 : 0) : -4
  const independence =
    (listedChain ? -12 : 0) + (branch ? -6 : 0) + (!listedChain && sameBrand > 0 ? -6 : 0) - Math.min(sharedSite * 2, 6)
  const score = Math.round(Math.min(95, Math.max(0, 45 + industryFit + categoryFit + proximity + reach + independence)))

  const where = `${kmText(km)} km ${compassWord(bearing)} of ${ctx.place}.`
  const whyFit = [
    plan.categoryIds.length
      ? matchesPrimary
        ? `Listed as ${listedAs ?? "a business"} on Amazon Location, which matches “${plan.industry}”, one of the customer industries in your business analysis.`
        : `Listed mainly as ${listedAs ?? "another kind of business"} on Amazon Location, and also under a category that matches “${plan.industry}” from your business analysis.`
      : `Found by searching for “${plan.industry}”, one of the customer industries in your business analysis${listedAs ? `; listed as ${listedAs}` : ""}.`,
    where,
    profile ? `It may fit your ideal customer “${profile.text}”.` : "",
    listedChain ? `Listed as part of ${chain ? `the ${chain} chain` : "a chain"}, so buying decisions may be made at head office.` : "",
    !listedChain && branch ? "Its name suggests it may be a branch of a larger business." : "",
    !listedChain && sameBrand > 0 ? `${sameBrand === 1 ? "Another listing" : `${sameBrand} other listings`} nearby ${sameBrand === 1 ? "starts" : "start"} with the same name, so it may be part of a chain.` : "",
    sharedSite > 0
      ? `${sharedSite === 1 ? "Another listed business shares" : `${sharedSite} other listed businesses share`} its address, so it may be in a shopping centre or food court.`
      : "",
  ].filter(Boolean).join(" ")

  const sources: LeadSourceCandidate[] = website
    ? [{ url: website, title: "Website listed for this business", sourceType: "website", isSimulated: false }]
    : []

  return {
    businessName: name,
    industry: plan.industry,
    website,
    address,
    ...(item.PlaceId?.trim() ? { externalPlaceId: item.PlaceId.trim() } : {}),
    distanceKm: Math.round(km * 100) / 100,
    latitude: position.lat,
    longitude: position.lng,
    bearingDeg: bearing,
    ...(listedAs ? { placeCategory: listedAs } : {}),
    ...(phone ? { phone } : {}),
    ...(email ? { email } : {}),
    opportunityScore: score,
    buyingSignal: "",
    whyFit,
    matchedServices: matched,
    salesApproach: [
      channelFor(km, Boolean(phone), Boolean(website)),
      matched[0] ? `Lead with ${matched[0]}.` : "",
      usp ? `Mention: ${usp.text.replace(/\.$/, "")}.` : "",
    ].filter(Boolean).join(" "),
    dataProvider: "amazon-location",
    isSimulated: false,
    sources,
  }
}

/* ----------------------------------------------------------- search points */

export type SearchPoint = { center: LatLng; radiusKm: number }

/**
 * Where to search, so results cover the territory instead of only the
 * businesses nearest its centre: one point uses the whole territory; more
 * points use a smaller circle at the centre (40% of the radius) and a ring
 * of circles 65% of the way out (first one due north), each just big
 * enough to reach the territory's edge between its neighbours. Each circle may reach past the territory; the
 * results are filtered by the territory radius afterwards.
 */
export function searchPoints(center: LatLng, radiusKm: number, count: number): SearchPoint[] {
  const n = Math.max(1, Math.floor(count))
  if (n === 1) return [{ center, radiusKm }]
  const ring = n - 1
  const d = radiusKm * 0.65
  // Big enough to reach the territory's edge halfway between two ring points.
  const ringRadius = Math.min(radiusKm, 1.02 * Math.sqrt(radiusKm ** 2 + d ** 2 - 2 * radiusKm * d * Math.cos(Math.PI / ring)))
  const points: SearchPoint[] = [{ center, radiusKm: radiusKm * 0.4 }]
  for (let i = 0; i < ring; i++) points.push({ center: destination(center, (360 / ring) * i, d), radiusKm: ringRadius })
  return points
}

type Query = { kind: "nearby"; categoryIds: string[]; plans: SearchPlan[] } | { kind: "text"; plan: SearchPlan }

/**
 * How the request budget is spent: industries with categories share one
 * category search, each other industry is one text search; every query
 * gets at least one point, and the rest go round-robin, category search
 * first. Queries that don't fit the budget are dropped, lowest priority first.
 */
export function allocateRequests(plans: SearchPlan[], budget: number): { query: Query; requests: number }[] {
  const nearbyPlans = plans.filter((p) => p.categoryIds.length)
  const queries: Query[] = []
  if (nearbyPlans.length) {
    const ids = [...new Set(nearbyPlans.flatMap((p) => p.categoryIds))].slice(0, 10) // the API takes at most 10 categories
    queries.push({ kind: "nearby", categoryIds: ids, plans: nearbyPlans })
  }
  for (const plan of plans) if (!plan.categoryIds.length) queries.push({ kind: "text", plan })
  const kept = queries.slice(0, Math.max(1, budget))
  const shares = kept.map(() => 1)
  for (let left = budget - kept.length, i = 0; left > 0; left--, i = (i + 1) % kept.length) shares[i]++
  return kept.map((query, i) => ({ query, requests: shares[i] }))
}

/**
 * Best first, but spread out: each pick is the best remaining lead after a
 * small penalty for every lead already picked close to it, so the top 5 or
 * 10 aren't all on one block.
 */
export function spreadRanking(leads: LeadCandidate[], spacingKm: number): LeadCandidate[] {
  const left = [...leads].sort((a, b) => b.opportunityScore - a.opportunityScore || a.distanceKm - b.distanceKm)
  const picked: LeadCandidate[] = []
  const near = (a: LeadCandidate, b: LeadCandidate) =>
    a.latitude !== undefined && a.longitude !== undefined && b.latitude !== undefined && b.longitude !== undefined &&
    distanceKm({ lat: a.latitude, lng: a.longitude }, { lat: b.latitude, lng: b.longitude }) <= spacingKm
  while (left.length) {
    let best = 0
    let bestValue = -Infinity
    for (let i = 0; i < left.length; i++) {
      const crowd = picked.reduce((n, p) => n + (near(p, left[i]) ? 1 : 0), 0)
      const value = left[i].opportunityScore - crowd * 6
      if (value > bestValue) {
        best = i
        bestValue = value
      }
    }
    picked.push(left.splice(best, 1)[0])
  }
  return picked
}

/* --------------------------------------------------------------- provider */

export type ScanStats = {
  requests: number
  failed: number
  pricingBuckets: Record<string, number>
  estimatedCostUsd: number
  /** Results returned by the API. */
  results: number
  /** Distinct usable businesses inside the radius, before ranking. */
  candidates: number
  /** Candidates returned to the caller. */
  kept: number
}

/** Errors that mean the setup is wrong, so retrying other searches is pointless. */
const FATAL = new Set(["AccessDeniedException", "UnrecognizedClientException", "ValidationException", "CredentialsProviderError", "ExpiredTokenException"])

type Collected = { item: PlaceItem; plan: SearchPlan; keys: string[] }

export class AmazonLocationLeadDiscoveryProvider implements LeadDiscoveryProvider {
  readonly id = "amazon-location" as const
  readonly simulated = false
  private readonly api: PlacesApi | null
  private readonly config: LocationConfig
  /** Counters for the most recent scan or geocode, for logs and tests. */
  lastStats: ScanStats = emptyStats()

  constructor(api: PlacesApi | null, config: Partial<LocationConfig> = {}) {
    this.api = api
    const c = { ...DEFAULT_LOCATION_CONFIG, ...config }
    const clamp = (v: number, lo: number, hi: number, fallback: number) => (Number.isFinite(v) ? Math.min(Math.max(Math.round(v), lo), hi) : fallback)
    const list = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter((x) => x && x.length <= 200) : [])
    this.config = {
      ...c,
      maxSearchRequests: clamp(c.maxSearchRequests, 1, HARD_LIMITS.maxSearchRequests, DEFAULT_LOCATION_CONFIG.maxSearchRequests),
      maxCandidates: clamp(c.maxCandidates, 1, HARD_LIMITS.maxCandidates, DEFAULT_LOCATION_CONFIG.maxCandidates),
      maxResultsPerRequest: clamp(c.maxResultsPerRequest, 1, HARD_LIMITS.maxResultsPerRequest, DEFAULT_LOCATION_CONFIG.maxResultsPerRequest),
      maxIndustries: clamp(c.maxIndustries, 1, HARD_LIMITS.maxIndustries, DEFAULT_LOCATION_CONFIG.maxIndustries),
      requestTimeoutMs: clamp(c.requestTimeoutMs, 1_000, HARD_LIMITS.requestTimeoutMs, DEFAULT_LOCATION_CONFIG.requestTimeoutMs),
      chainPolicy: c.chainPolicy === "exclude" ? "exclude" : "penalize",
      searchUse: c.searchUse === "SingleUse" ? "SingleUse" : "Storage",
      excludeChainIds: [...new Set(list(c.excludeChainIds))].slice(0, 10), // the API takes at most 10
      excludeChainNames: list(c.excludeChainNames).slice(0, 50),
    }
  }

  private requireApi(): PlacesApi {
    if (!this.api) throw new LeadProviderNotConfiguredError("amazon-location")
    return this.api
  }

  /** Runs one request with its own deadline and counts it. */
  private async call<T extends { PricingBucket?: string }>(run: (signal: AbortSignal) => Promise<T>, stats: ScanStats, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted()
    const deadline = AbortSignal.timeout(this.config.requestTimeoutMs)
    stats.requests++
    const response = await run(signal ? AbortSignal.any([signal, deadline]) : deadline)
    const bucket = response.PricingBucket ?? "Unknown"
    stats.pricingBuckets[bucket] = (stats.pricingBuckets[bucket] ?? 0) + 1
    stats.estimatedCostUsd = Math.round((stats.estimatedCostUsd + (PLACES_PRICE_USD[bucket] ?? PLACES_PRICE_USD.Stored)) * 1e6) / 1e6
    return response
  }

  async locate(territory: Omit<LeadDiscoveryInput["territory"], "center">, options?: { signal?: AbortSignal }): Promise<LatLng> {
    const api = this.requireApi()
    const query = territory.location.replace(/\s+/g, " ").trim().slice(0, 200)
    if (!query) throw new TerritoryNotFoundError("not-found")
    const stats = emptyStats()
    this.lastStats = stats
    const response = await this.call(
      (signal) =>
        api.geocode(
          {
            QueryText: query,
            MaxResults: 1,
            Filter: /^[A-Z]{2}$/.test(territory.countryCode) ? { IncludeCountries: [territory.countryCode] } : undefined,
            // The centre is stored on the profile, so the result must be requested for storage.
            IntendedUse: "Storage",
            ...(this.config.language ? { Language: this.config.language } : {}),
          },
          signal,
        ),
      stats,
      options?.signal,
    )
    const item = response.ResultItems?.[0]
    const position = fromLngLat(item?.Position)
    if (!item || !position) throw new TerritoryNotFoundError("not-found")
    if (item.PlaceType === "Country" || item.PlaceType === "Region") throw new TerritoryNotFoundError("too-broad")
    if (typeof item.MatchScores?.Overall === "number" && item.MatchScores.Overall < 0.5) throw new TerritoryNotFoundError("not-found")
    stats.results = 1
    stats.kept = 1
    return position
  }

  async discover(input: LeadDiscoveryInput, options?: { signal?: AbortSignal }): Promise<LeadCandidate[]> {
    const api = this.requireApi()
    const stats = emptyStats()
    this.lastStats = stats
    if (input.limit <= 0) return []

    const center = input.territory.center ?? (await this.locate(input.territory, options))
    this.lastStats = stats
    const radiusKm = input.territory.radiusKm
    const countries = /^[A-Z]{2}$/.test(input.territory.countryCode) ? [input.territory.countryCode] : undefined
    const plans = planSearches(input.analysis.customerIndustries.map((i) => i.text), this.config.maxIndustries)
    if (!plans.length) return []
    const ctx: Context = { center, radiusKm, place: input.territory.location.split(",")[0]?.trim() || input.territory.location, analysis: input.analysis }

    // The request list: every query's points, within the budget.
    const allocation = allocateRequests(plans, this.config.maxSearchRequests)
    const total = allocation.reduce((n, a) => n + a.requests, 0)
    // Enough per request to reach maxCandidates across the scan; pricing is per request.
    const maxResults = Math.min(this.config.maxResultsPerRequest, Math.ceil(this.config.maxCandidates / total))
    const common = {
      MaxResults: maxResults,
      ...(this.config.includeContacts ? { AdditionalFeatures: ["Contact" as const] } : {}),
      // Stored leads need Storage; results only used to find websites are SingleUse.
      IntendedUse: this.config.searchUse,
      ...(this.config.language ? { Language: this.config.language } : {}),
    }
    type Request = { query: Query; point: SearchPoint }
    const requests: Request[] = allocation.flatMap(({ query, requests: n }) => searchPoints(center, radiusKm, n).map((point) => ({ query, point })))

    const send = (r: Request) =>
      this.call(
        (signal) =>
          r.query.kind === "nearby"
            ? api.searchNearby(
                {
                  QueryPosition: toLngLat(r.point.center),
                  QueryRadius: Math.max(1, Math.round(r.point.radiusKm * 1000)),
                  Filter: {
                    IncludeCategories: r.query.categoryIds,
                    ...(countries ? { IncludeCountries: countries } : {}),
                    ...(this.config.excludeChainIds.length ? { ExcludeBusinessChains: this.config.excludeChainIds } : {}),
                  },
                  ...common,
                },
                signal,
              )
            : api.searchText(
                {
                  QueryText: r.query.plan.industry.slice(0, 120),
                  Filter: {
                    Circle: { Center: toLngLat(r.point.center), Radius: Math.max(1, Math.round(r.point.radiusKm * 1000)) },
                    ...(countries ? { IncludeCountries: countries } : {}),
                  },
                  ...common,
                },
                signal,
              ),
        stats,
        options?.signal,
      )

    // The first request alone, so a setup error (no permission) stops the
    // scan after one request; the rest together.
    const settle = (r: Request) => send(r).then((value) => ({ ok: true as const, value }), (error: unknown) => ({ ok: false as const, error }))
    const first = await settle(requests[0])
    if (!first.ok && (options?.signal?.aborted || FATAL.has((first.error as Error)?.name))) throw first.error
    const rest = await Promise.all(requests.slice(1).map(settle))
    const outcomes = [first, ...rest]
    if (options?.signal?.aborted) options.signal.throwIfAborted()

    // Collect in request order (deterministic), up to maxCandidates distinct businesses.
    const byKey = new Map<string, Collected>()
    const collected: Collected[] = []
    let lastError: unknown = null
    outcomes.forEach((outcome, i) => {
      if (!outcome.ok) {
        stats.failed++
        lastError = outcome.error
        return
      }
      const query = requests[i].query
      for (const item of outcome.value.ResultItems ?? []) {
        stats.results++
        if (collected.length >= this.config.maxCandidates) continue
        const plan = query.kind === "text" ? query.plan : planFor(item, query.plans)
        const probe = toCandidate(item, plan, ctx)
        if (!probe || excludedAsChain(item, this.config)) continue
        const keys = [probe.externalPlaceId ? `place:${probe.externalPlaceId}` : null, businessKeyOf(probe)].filter((k): k is string => Boolean(k))
        // Known to the rep, or already collected in this scan.
        if (keys.length === 0 || keys.some((k) => input.excludeKeys.has(k) || byKey.has(k))) continue
        const entry = { item, plan, keys }
        for (const k of keys) byKey.set(k, entry)
        collected.push(entry)
      }
    })
    if (stats.failed === stats.requests && lastError) throw lastError
    stats.candidates = collected.length

    // Signals that need the whole set: shared addresses and repeated names.
    const count = (key: string | null, map: Map<string, number>) => (key ? (map.get(key) ?? 0) : 0)
    const sites = new Map<string, number>()
    const brands = new Map<string, number>()
    for (const { item } of collected) {
      const site = siteKeyOf(item.Address)
      const brand = brandKeyOf(item.Title ?? "")
      if (site) sites.set(site, (sites.get(site) ?? 0) + 1)
      if (brand) brands.set(brand, (brands.get(brand) ?? 0) + 1)
    }
    const leads = collected
      .map(({ item, plan }) =>
        toCandidate(item, plan, ctx, {
          sharedSite: Math.max(0, count(siteKeyOf(item.Address), sites) - 1),
          sameBrand: Math.max(0, count(brandKeyOf(item.Title ?? ""), brands) - 1),
        }),
      )
      .filter((l): l is LeadCandidate => l !== null)

    const ranked = spreadRanking(leads, Math.max(0.2, radiusKm / 20)).slice(0, 30)
    stats.kept = ranked.length
    return ranked
  }
}

/** Which industry a category search result belongs to: its main category first, then any category. */
function planFor(item: PlaceItem, plans: SearchPlan[]): SearchPlan {
  const ids = (item.Categories ?? []).map((c) => c.Id).filter(Boolean)
  const primary = (item.Categories ?? []).find((c) => c.Primary)?.Id ?? ids[0]
  return plans.find((p) => primary && p.categoryIds.includes(primary)) ?? plans.find((p) => ids.some((id) => id && p.categoryIds.includes(id))) ?? plans[0]
}

function emptyStats(): ScanStats {
  return { requests: 0, failed: 0, pricingBuckets: {}, estimatedCostUsd: 0, results: 0, candidates: 0, kept: 0 }
}
