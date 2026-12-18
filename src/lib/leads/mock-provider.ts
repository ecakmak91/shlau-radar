import type { AnalysisItem } from "@/lib/analysis/schema"
import type { LeadCandidate, LeadSourceCandidate } from "./core"
import type { LeadDiscoveryInput, LeadDiscoveryProvider } from "./provider"

/**
 * Invents plausible local businesses for a territory. Nothing is fetched,
 * geocoded or looked up.
 *
 * A territory has a fixed, seeded pool of businesses: the same territory,
 * radius and customer industries always give the same pool, ranked best
 * first. Each scan returns the best businesses the rep doesn't have yet, so
 * repeated scans move down the list and eventually run out, like a real area.
 *
 * Websites and sources use the reserved .example domain, so no link can ever
 * reach a real business. Every lead and source is marked simulated.
 */

type Category = { id: string; keys: string[]; names: string[]; noun: string }

const CATEGORIES: Category[] = [
  { id: "food", keys: ["café", "cafe", "coffee", "restaurant", "bistro", "bakery", "bakeries", "deli", "bar", "food", "catering"], names: ["Corner Café", "Bean & Leaf", "Morning Ritual", "The Daily Grind", "Copper Pot Kitchen", "Olive & Thyme", "Sunday Table", "Little Harbour Bistro", "Saffron House", "Crumb & Crust", "Fig Tree Deli", "Ember Grill"], noun: "Kitchen" },
  { id: "beauty", keys: ["salon", "beauty", "spa", "barber", "hair", "nail"], names: ["Velvet Hair Studio", "Glow Beauty Lounge", "Sharp & Co Barbers", "Lotus Day Spa", "Mirror Mirror", "Bloom Nail Bar", "The Cut Room", "Silk Skin Studio", "Amber Wellness Spa"], noun: "Salon" },
  { id: "hotel", keys: ["hotel", "hostel", "guest", "lodging", "hospitality"], names: ["Harbour View Hotel", "The Linden Rooms", "Stone Court Inn", "Blue Door Boutique Hotel", "Old Town Suites", "Garden House Hotel", "Seaside Residence", "Courtyard 12 Hotel"], noun: "Hotel" },
  { id: "fitness", keys: ["gym", "fitness", "studio", "yoga", "pilates", "sport", "climbing"], names: ["Iron Works Gym", "Flow Yoga Studio", "Core Pilates", "Peak Performance Club", "Pulse Fitness", "Balance Movement Studio", "Summit Climbing Hall", "Northside Boxing Club"], noun: "Studio" },
  { id: "retail", keys: ["retail", "shop", "store", "boutique", "fashion", "grocer", "florist"], names: ["Thread & Needle", "Northside Goods", "The Paper Shop", "Maple Home Store", "Atelier Nine", "Urban Closet", "Fern & Fable Gifts", "Market Corner Grocers", "Petal & Stem Florist"], noun: "Store" },
  { id: "property", keys: ["real estate", "property", "estate", "realtor", "letting"], names: ["Keystone Properties", "Open Door Realty", "Cornerstone Estates", "Blue Key Homes", "Landmark Property Group", "Hearth & Home Lettings"], noun: "Estates" },
  { id: "health", keys: ["dental", "medical", "clinic", "health", "pharmacy", "physio", "vet", "optician"], names: ["Bright Smile Dental", "Linden Family Clinic", "Harbour Physio", "Clearview Eye Care", "Green Cross Pharmacy", "Paws & Claws Vet", "Calm Mind Therapy"], noun: "Clinic" },
  { id: "office", keys: ["office", "coworking", "co-working", "firm", "law", "account", "agency", "consult", "professional"], names: ["The Hive Coworking", "Northlight Offices", "Meridian Partners", "Ledger & Co Accountants", "Hart & Vale Law", "Bridgepoint Consulting", "Workbench Studios"], noun: "Partners" },
  { id: "trades", keys: ["builder", "trade", "construction", "plumb", "electric", "contractor", "renovation"], names: ["Solid Ground Builders", "BrightSpark Electrical", "FlowRight Plumbing", "Oak & Iron Renovations", "Keystone Contractors", "True Level Tiling"], noun: "Builders" },
  { id: "education", keys: ["school", "nursery", "nurseries", "education", "academy", "tutor", "kindergarten"], names: ["Little Acorns Nursery", "Bright Minds Academy", "Northside Language School", "Sunflower Kindergarten", "Studio Music School", "Open Book Tutoring"], noun: "Academy" },
  { id: "venue", keys: ["event", "venue", "wedding", "conference", "hall"], names: ["The Grand Hall", "Orchard Event Barn", "Riverside Venue", "Loft 21 Events", "Glasshouse Gardens"], noun: "Venue" },
  { id: "producer", keys: ["farm", "producer", "winery", "brewery", "agri", "roaster"], names: ["Hillside Farm", "Old Mill Brewery", "Sunrise Orchards", "Valley Creamery", "Stone Wall Winery"], noun: "Farm" },
]

const FALLBACK_PREFIXES = ["Northgate", "Riverside", "Cornerstone", "Bluebell", "Summit", "Harbour", "Linden", "Meridian", "Oakwood", "Silverline", "Brightwater", "Fieldstone"]

const STREETS: Record<string, string[]> = {
  TR: ["Cumhuriyet Caddesi", "İstasyon Caddesi", "Lale Sokak", "Çınar Sokak", "Gül Sokak", "Atatürk Caddesi", "Pazar Sokak", "Okul Sokak"],
  DE: ["Hauptstraße", "Bahnhofstraße", "Gartenstraße", "Schulstraße", "Lindenstraße", "Marktplatz", "Kirchweg"],
  default: ["High Street", "Station Road", "Market Street", "Mill Lane", "Church Street", "Park Avenue", "Bridge Street", "Victoria Road", "Harbour Way"],
}

const POOL_SIZE: Record<number, number> = { 5: 24, 10: 32, 25: 44, 50: 56, 100: 70 }

/* ---------------------------------------------------------------- seeding */

function hash(text: string) {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

function random(seed: number) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function shuffle<T>(rand: () => number, list: readonly T[]): T[] {
  const copy = [...list]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy
}

const pickOne = <T,>(rand: () => number, list: readonly T[]): T => list[Math.floor(rand() * list.length)]

export function slugify(text: string) {
  return text
    .toLocaleLowerCase("en")
    .replaceAll("ı", "i")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
}

export function categoryOf(industry: string): Category | null {
  const t = industry.toLocaleLowerCase("en")
  return CATEGORIES.find((c) => c.keys.some((k) => t.includes(k))) ?? null
}

/* ------------------------------------------------------------- evidence */

/** Signals that only make sense for some kinds of business. Others apply to any. */
const SIGNAL_SCOPES: [RegExp, string[]][] = [
  [/menu|chef|kitchen|barista/, ["food", "hotel"]],
  [/collection|fashion|boutique/, ["retail", "beauty"]],
  [/patient|clinic|hygiene/, ["health", "beauty", "fitness"]],
  [/\bvans?\b|fleet/, ["trades", "producer"]],
]

export function signalFits(signal: string, categoryId: string | undefined) {
  const t = signal.toLocaleLowerCase("en")
  const scopes = SIGNAL_SCOPES.filter(([re]) => re.test(t))
  // "Seasonal menu or collection change" names two trades: it fits either.
  return scopes.length === 0 || (categoryId !== undefined && scopes.some(([, ids]) => ids.includes(categoryId)))
}

function evidenceFor(signal: string, rand: () => number): string {
  const n = 2 + Math.floor(rand() * 9)
  const s = signal.toLocaleLowerCase("en")
  if (/open|new business|launch|renovat/.test(s)) return `Listing shows it opened ${n} months ago.`
  if (/hir|job|role|staff/.test(s)) return `Posted a job ad for a marketing or front-of-house role ${n} days ago.`
  if (/review|complain|clean/.test(s)) return `${n + 3} recent reviews mention this.`
  if (/website|online|booking|search|photo|stock|social|engagement/.test(s)) return `Its website was last updated ${n > 6 ? "over a year" : `${n} months`} ago and has no online booking.`
  if (/season|menu|collection|event|opening|deadline/.test(s)) return `Announced a seasonal change for next month.`
  if (/expan|location|grow|move|lease|office/.test(s)) return `Announced a second location ${n} weeks ago.`
  if (/rebrand|logo/.test(s)) return `Changed its logo on social media ${n} weeks ago.`
  return `Public listing points to this ${n} weeks ago.`
}

function channelFor(distanceKm: number) {
  if (distanceKm <= 3) return "Drop by in person; it’s close enough for a short visit"
  if (distanceKm <= 15) return "Call to book a 15-minute visit"
  return "Send a short email, then follow up by phone two days later"
}

const confidenceBonus = (item?: AnalysisItem) =>
  item ? ({ confirmed: 15, high: 15, medium: 10, low: 5 } as const)[item.confidence] : 5

/* --------------------------------------------------------------- the pool */

/** Every business the mock knows in this territory, best first. Deterministic. */
export function mockTerritoryPool(input: Omit<LeadDiscoveryInput, "limit" | "excludeKeys">): LeadCandidate[] {
  const { territory, analysis } = input
  const industries = analysis.customerIndustries.map((i) => i.text).filter(Boolean).slice(0, 12)
  const services = analysis.services.map((i) => i.text).filter(Boolean)
  if (industries.length === 0 || services.length === 0) return []

  const seed = hash([territory.location, territory.countryCode, territory.radiusKm, industries.join("|"), services.join("|")].join("#"))
  const rand = random(seed)
  const place = territory.location.split(",")[0]?.trim() || territory.countryCode
  const placeSlug = slugify(place) || "area"
  const streets = STREETS[territory.countryCode] ?? STREETS.default
  const size = POOL_SIZE[territory.radiusKm] ?? Math.min(80, Math.max(20, Math.round(territory.radiusKm * 0.6 + 20)))
  const quota = Math.ceil(size / industries.length)

  const taken = new Set<string>()
  const pool: LeadCandidate[] = []

  industries.forEach((industry, industryIndex) => {
    const category = categoryOf(industry)
    // Only cite an ideal customer profile that's about this kind of business.
    const words = [...(category?.keys ?? []), ...industry.toLocaleLowerCase("en").split(/[^\p{L}]+/u).filter((w) => w.length > 3)]
    const fitting = analysis.buyingSignals.filter((sig) => signalFits(sig.text, category?.id))
    const signals = fitting.length ? fitting : analysis.buyingSignals
    const related = analysis.idealCustomerProfiles.find((p) => {
      const t = `${p.text} ${p.detail ?? ""}`.toLocaleLowerCase("en")
      return words.some((w) => t.includes(w))
    })
    // Known names for this kind of business first, then distinct made-up ones.
    // Each name is used once per territory, even across industries that share a category.
    const noun = category?.noun ?? industry.split(/\s+and\s+|,/)[0].trim()
    const names = [...(category ? shuffle(rand, category.names) : []), ...shuffle(rand, FALLBACK_PREFIXES).map((p) => `${p} ${noun}`)]

    let made = 0
    for (const name of names) {
      if (made >= quota) break
      const slug = slugify(name)
      if (!slug || taken.has(slug)) continue
      taken.add(slug)
      made++

      // sqrt spreads businesses evenly over the area, not bunched at the centre.
      const distanceKm = Math.max(0.2, Math.round(Math.sqrt(rand()) * territory.radiusKm * 10) / 10)
      // Rotate through the fitting signals so leads don't all share one.
      const signalItem = signals.length ? signals[(made + industryIndex) % signals.length] : undefined
      const signal = signalItem?.text ?? "Active local business"
      const evidence = evidenceFor(signal, rand)
      const profile = related
      const opportunity = analysis.salesOpportunities.length ? pickOne(rand, analysis.salesOpportunities) : undefined
      const usp = analysis.uniqueSellingPoints.length ? pickOne(rand, analysis.uniqueSellingPoints) : undefined
      const matched = shuffle(rand, services).slice(0, 1 + Math.floor(rand() * Math.min(3, services.length)))

      const industryFit = Math.max(0, 14 - industryIndex * 3) // earlier industries are the rep's priorities
      const proximity = (1 - distanceKm / territory.radiusKm) * 14
      const score = Math.round(Math.min(97, Math.max(32, 46 + industryFit + confidenceBonus(signalItem) + proximity + (rand() * 14 - 5))))

      const street = pickOne(rand, streets)
      const number = 1 + Math.floor(rand() * 180)
      const address =
        territory.countryCode === "TR" ? `${street} No: ${number}, ${territory.location}`
        : territory.countryCode === "DE" ? `${street} ${number}, ${territory.location}`
        : `${number} ${street}, ${territory.location}`

      const host = `${slug}-${placeSlug}`.slice(0, 60)
      const website = `https://${host}.example/`
      const reviews = 12 + Math.floor(rand() * 400)
      const rating = (3.4 + rand() * 1.5).toFixed(1)

      const sources: LeadSourceCandidate[] = [
        { url: website, title: `${name} website`, sourceType: "website", excerpt: evidence, isSimulated: true },
        { url: `https://maps.example/place/${host}`, title: "Map listing", sourceType: "maps", excerpt: `${address}. Rated ${rating} from ${reviews} reviews.`, isSimulated: true },
      ]
      if (rand() > 0.45) {
        sources.push({ url: `https://reviews.example/${host}`, title: "Customer reviews", sourceType: "reviews", excerpt: `Reviewers mention: ${signal.toLocaleLowerCase("en")}.`, isSimulated: true })
      }

      pool.push({
        businessName: name,
        industry,
        website,
        address,
        distanceKm,
        opportunityScore: score,
        buyingSignal: `${signal}. ${evidence}`,
        whyFit: [
          `${name} is in ${industry.toLocaleLowerCase("en")}, one of the customer industries you sell to, ${distanceKm.toLocaleString("en")} km from ${place}.`,
          signalItem?.detail ? `${signal}: ${signalItem.detail.replace(/\.$/, "").toLocaleLowerCase("en")}.` : "",
          profile ? `It matches your ideal customer “${profile.text}”.` : "",
        ].filter(Boolean).join(" "),
        matchedServices: matched,
        salesApproach: [
          `${channelFor(distanceKm)}.`,
          `Lead with ${matched[0]}${opportunity ? `: ${(opportunity.detail ?? opportunity.text).replace(/\.$/, "")}` : ""}.`,
          usp ? `Mention: ${usp.text.replace(/\.$/, "")}.` : "",
        ].filter(Boolean).join(" "),
        dataProvider: "mock",
        isSimulated: true,
        sources,
      })
    }
  })

  return pool.sort((a, b) => b.opportunityScore - a.opportunityScore || a.distanceKm - b.distanceKm)
}

export class MockLeadDiscoveryProvider implements LeadDiscoveryProvider {
  readonly id = "mock" as const
  readonly simulated = true
  private readonly latencyMs: number
  private readonly keyOf: (lead: LeadCandidate) => string

  /**
   * keyOf is the dedupe function (core.dedupeKeyOf), passed in so this file
   * needs no runtime imports. latencyMs only makes the scan visible.
   */
  constructor(keyOf: (lead: LeadCandidate) => string, latencyMs = 0) {
    this.keyOf = keyOf
    this.latencyMs = latencyMs
  }

  async discover(input: LeadDiscoveryInput, options?: { signal?: AbortSignal }): Promise<LeadCandidate[]> {
    if (this.latencyMs > 0) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, this.latencyMs)
        options?.signal?.addEventListener("abort", () => {
          clearTimeout(timer)
          reject(options.signal?.reason ?? new Error("aborted"))
        })
      })
    }
    return mockTerritoryPool(input)
      .filter((lead) => !input.excludeKeys.has(this.keyOf(lead)))
      .slice(0, input.limit)
  }
}
