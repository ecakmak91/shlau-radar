import type { BusinessAnalysisInput, BusinessAnalysisProvider } from "./provider"
import type { AnalysisItem, BusinessAnalysis, Confidence } from "./schema"

/**
 * A deterministic stand-in for the real analysis.
 *
 * It fetches nothing and calls nothing. It reads the words in the rep's domain
 * and company name, picks the closest business archetype, and fills it in with
 * a seeded random generator, so the same input and attempt always give the
 * same analysis, and a regeneration (the next attempt) gives a different one.
 * Every source URL is a page on the rep's own domain that was never loaded.
 */

type Line = { text: string; detail?: string }

type Archetype = {
  id: string
  keywords: string[]
  industry: Line
  /** {company}, {place} and {offer} are filled in. */
  descriptions: string[]
  services: string[]
  customerIndustries: string[]
  profiles: Line[]
  signals: Line[]
  /** {place} is filled in. */
  opportunities: Line[]
  sellingPoints: string[]
  tones: Line[]
}

const ARCHETYPES: Archetype[] = [
  {
    id: "creative",
    keywords: ["creative", "studio", "media", "video", "film", "design", "brand", "agency", "photo", "content", "social"],
    industry: { text: "Creative and content production", detail: "Video, photography and social content for local brands" },
    descriptions: [
      "{company} is a creative studio in {place} that produces {offer} for businesses that want to look as good online as they are in person.",
      "{company} makes {offer} for local businesses in {place}, from a single shoot to a monthly content plan.",
    ],
    services: ["Social media videos", "Product photography", "Brand identity", "Short-form ads", "Event coverage", "Monthly content packages", "Website photography", "Drone footage"],
    customerIndustries: ["Cafés and restaurants", "Retail shops", "Hotels", "Gyms and studios", "Beauty salons", "Real estate agencies", "Boutique fashion"],
    profiles: [
      { text: "Independent café owner", detail: "Runs one or two locations, posts on Instagram but has no time to make content." },
      { text: "Boutique retail manager", detail: "Launches new collections each season and needs product shots fast." },
      { text: "Hotel marketing lead", detail: "Wants room and experience videos for booking sites and social." },
      { text: "Studio or gym founder", detail: "Sells memberships through social media and needs a steady flow of clips." },
    ],
    signals: [
      { text: "Recently opened or renovated", detail: "New spaces need fresh photos and a launch video." },
      { text: "Outdated or stock photos online", detail: "A visible gap between the business and how it looks online." },
      { text: "Active social accounts with low engagement", detail: "They post, but the content isn't working." },
      { text: "Hiring a marketing or social media role", detail: "Budget for marketing exists; content is the next step." },
      { text: "Seasonal menu or collection change", detail: "A natural moment to reshoot." },
    ],
    opportunities: [
      { text: "Opening-season content packages in {place}", detail: "Offer a fixed-price shoot to businesses that opened in the last six months." },
      { text: "Monthly social content retainers", detail: "Turn one-off shoots into recurring revenue with a monthly clip plan." },
      { text: "Before-and-after renovation stories", detail: "Approach businesses with visible renovation work underway." },
    ],
    sellingPoints: ["Local crew that can shoot the same week", "Content made for vertical, mobile-first platforms", "Fixed-price packages without agency overhead", "One team from idea to edit"],
    tones: [
      { text: "Warm, visual and confident", detail: "“Show, don’t tell”, “made in {place}”, “content that feels like you”" },
      { text: "Friendly and practical", detail: "“No fuss”, “ready the same week”, “for busy owners”" },
    ],
  },
  {
    id: "print",
    keywords: ["print", "sign", "signage", "label", "packaging", "banner", "display", "wrap"],
    industry: { text: "Signage and print", detail: "Shop signs, printed materials and vehicle graphics" },
    descriptions: [
      "{company} designs and installs {offer} for shops and offices around {place}.",
      "{company} is a print and signage company in {place} that helps local businesses get noticed from the street.",
    ],
    services: ["Shop signage", "Window graphics", "Vehicle wraps", "Menus and flyers", "Banners and roll-ups", "Wayfinding signs", "Branded packaging"],
    customerIndustries: ["Retail shops", "Cafés and restaurants", "Dental and medical clinics", "Real estate agencies", "Builders and trades", "Event venues"],
    profiles: [
      { text: "New shop owner", detail: "Opening soon and needs a sign, window graphics and opening flyers." },
      { text: "Clinic practice manager", detail: "Needs clear signage and printed patient materials." },
      { text: "Trades business owner", detail: "Wants vans that advertise while they drive." },
    ],
    signals: [
      { text: "New business registration or lease", detail: "Every new storefront needs signage." },
      { text: "Rebrand or new logo", detail: "Old signs and print now look wrong." },
      { text: "Faded or damaged storefront signs", detail: "Visible from the street, easy to point out." },
      { text: "Upcoming opening or event", detail: "A deadline makes the decision quick." },
    ],
    opportunities: [
      { text: "Grand-opening bundles for new shops in {place}", detail: "Sign, window graphics and flyers at one price." },
      { text: "Fleet graphics for local trades", detail: "Approach businesses with several unbranded vans." },
      { text: "Seasonal window campaigns", detail: "Offer quick-change window graphics for holidays and sales." },
    ],
    sellingPoints: ["Design, print and installation in one place", "Fast turnaround for openings", "Permits handled for street-facing signs", "Durable materials with a warranty"],
    tones: [{ text: "Direct and dependable", detail: "“On time”, “built to last”, “seen from the street”" }],
  },
  {
    id: "software",
    keywords: ["soft", "tech", "digital", "web", "app", "cloud", "data", "dev", "code", "it", "systems", "solutions"],
    industry: { text: "Web and software services", detail: "Websites, booking systems and IT support for small businesses" },
    descriptions: [
      "{company} builds {offer} for small and mid-sized businesses in {place}.",
      "{company} helps local businesses in {place} run better online with {offer}.",
    ],
    services: ["Website design and build", "Online booking systems", "E-commerce stores", "IT support contracts", "Local SEO", "Business email and cloud setup", "Custom internal tools"],
    customerIndustries: ["Dental and medical clinics", "Law and accounting firms", "Salons and spas", "Retail shops", "Hotels", "Gyms and studios"],
    profiles: [
      { text: "Clinic owner without online booking", detail: "Still takes appointments by phone and wants fewer no-shows." },
      { text: "Professional services partner", detail: "Runs a small firm with ageing IT and no in-house support." },
      { text: "Retailer starting to sell online", detail: "Has a loyal local base and wants an online store." },
    ],
    signals: [
      { text: "Slow or outdated website", detail: "Not mobile-friendly or missing basic information." },
      { text: "No online booking or ordering", detail: "Customers have to call to buy." },
      { text: "Growing team or second location", detail: "Systems that worked for five people stop working at fifteen." },
      { text: "Poor local search visibility", detail: "Competitors appear first on maps and search." },
    ],
    opportunities: [
      { text: "Online booking for clinics and salons in {place}", detail: "Lead with fewer no-shows and less time on the phone." },
      { text: "Website refresh with local SEO", detail: "Target businesses whose sites aren’t mobile-friendly." },
      { text: "Managed IT for small offices", detail: "Offer a monthly support plan to firms with no IT staff." },
    ],
    sellingPoints: ["Local team with fixed-price projects", "Support after launch, not just a handover", "Plain-language advice for non-technical owners", "Built on tools the client can manage"],
    tones: [{ text: "Clear, helpful and modern", detail: "“Simple”, “we’ll handle it”, “no jargon”" }],
  },
  {
    id: "food",
    keywords: ["coffee", "roast", "roaster", "food", "bakery", "catering", "wine", "tea", "supply", "kitchen", "fresh"],
    industry: { text: "Food and beverage supply", detail: "Wholesale products for cafés, restaurants and offices" },
    descriptions: [
      "{company} supplies {offer} to cafés, restaurants and offices across {place}.",
      "{company} is a {place} producer selling {offer} wholesale to local hospitality businesses.",
    ],
    services: ["Wholesale coffee beans", "Office coffee supply", "Barista training", "Equipment leasing", "Catering trays", "Private-label products", "Tasting events"],
    customerIndustries: ["Cafés and restaurants", "Hotels", "Offices and coworking spaces", "Bakeries", "Delis and grocers", "Event venues"],
    profiles: [
      { text: "Café owner reviewing suppliers", detail: "Wants better quality or more consistent deliveries." },
      { text: "Office manager", detail: "Buys coffee and snacks for a team of 20 to 200." },
      { text: "Hotel food and beverage manager", detail: "Looks for a local story to tell guests." },
    ],
    signals: [
      { text: "New café or restaurant opening", detail: "Choosing suppliers is one of the first decisions." },
      { text: "Menu changes or new chef", detail: "New people often bring new suppliers." },
      { text: "Office move or expansion", detail: "A new office means new kitchen and coffee contracts." },
      { text: "Complaints about coffee in reviews", detail: "A visible reason to switch." },
    ],
    opportunities: [
      { text: "Supplier switch for new cafés in {place}", detail: "Offer a free tasting and first delivery to newly opened cafés." },
      { text: "Office coffee subscriptions", detail: "Target offices and coworking spaces with a monthly plan." },
      { text: "Locally made story for hotels", detail: "Pitch a local product guests will ask about." },
    ],
    sellingPoints: ["Roasted or made locally, delivered fresh", "Flexible minimum orders", "Training and equipment support included", "Consistent weekly deliveries"],
    tones: [{ text: "Warm, crafted and local", detail: "“Small batch”, “from {place}”, “fresh every week”" }],
  },
  {
    id: "facility",
    keywords: ["clean", "cleaning", "facility", "maintenance", "hygiene", "repair", "service", "services"],
    industry: { text: "Facility and cleaning services", detail: "Commercial cleaning and maintenance contracts" },
    descriptions: [
      "{company} provides {offer} for offices, shops and clinics in {place}.",
      "{company} keeps commercial spaces in {place} clean and running with {offer}.",
    ],
    services: ["Office cleaning", "Deep cleaning", "Window cleaning", "Facility maintenance", "Hygiene supplies", "After-hours cleaning", "Move-in and move-out cleaning"],
    customerIndustries: ["Offices and coworking spaces", "Dental and medical clinics", "Retail shops", "Gyms and studios", "Hotels", "Schools and nurseries"],
    profiles: [
      { text: "Office or facility manager", detail: "Responsible for a building and unhappy with the current contractor." },
      { text: "Clinic practice manager", detail: "Needs hygiene standards documented and met." },
      { text: "Gym operator", detail: "Needs cleaning several times a day, visible to members." },
    ],
    signals: [
      { text: "New office lease or move", detail: "Contracts are chosen in the first weeks." },
      { text: "Reviews mentioning cleanliness", detail: "A public reason to change provider." },
      { text: "Contract renewal season", detail: "Many contracts renew at the start of the year." },
    ],
    opportunities: [
      { text: "Move-in cleaning for new offices in {place}", detail: "Lead with a one-off deep clean, then offer a contract." },
      { text: "Clinic hygiene packages", detail: "Offer documented cleaning to clinics and dental practices." },
      { text: "Gym daytime cleaning", detail: "Pitch visible cleaning during busy hours." },
    ],
    sellingPoints: ["Vetted, insured staff", "Flexible after-hours schedules", "Documented checklists for every visit", "One contact for cleaning and maintenance"],
    tones: [{ text: "Reliable and professional", detail: "“Spotless”, “on schedule”, “trusted by local businesses”" }],
  },
  {
    id: "energy",
    keywords: ["solar", "energy", "power", "electric", "heating", "hvac", "green", "eco"],
    industry: { text: "Energy and building services", detail: "Solar, heating and energy-efficiency upgrades" },
    descriptions: [
      "{company} installs {offer} for homes and businesses in {place}.",
      "{company} helps businesses in {place} cut energy costs with {offer}.",
    ],
    services: ["Commercial solar installation", "Battery storage", "Heat pumps", "Energy audits", "LED lighting upgrades", "EV charging points", "Maintenance contracts"],
    customerIndustries: ["Hotels", "Retail shops", "Gyms and studios", "Builders and trades", "Offices and coworking spaces", "Farms and food producers"],
    profiles: [
      { text: "Business owner with high energy bills", detail: "Owns the building and wants a clear payback period." },
      { text: "Hotel operations manager", detail: "Runs heating and hot water all day and all year." },
      { text: "Property developer", detail: "Needs efficiency upgrades to meet new building rules." },
    ],
    signals: [
      { text: "Large, unused roof space", detail: "Visible potential for solar." },
      { text: "Building renovation planned", detail: "The cheapest time to add efficiency upgrades." },
      { text: "Sustainability goals on their website", detail: "Stated intent with no visible action yet." },
    ],
    opportunities: [
      { text: "Rooftop solar for warehouses and retail in {place}", detail: "Lead with a free roof assessment and payback estimate." },
      { text: "EV charging for hotels and offices", detail: "Offer charging points as a guest and staff benefit." },
      { text: "Energy audits before renovation", detail: "Approach businesses with renovation permits." },
    ],
    sellingPoints: ["Certified installers with local references", "Clear payback calculations", "Help with grants and incentives", "Maintenance included in the first years"],
    tones: [{ text: "Practical and numbers-driven", detail: "“Payback”, “save on every bill”, “certified”" }],
  },
  {
    id: "professional",
    keywords: [],
    industry: { text: "Professional services", detail: "Specialist services for local businesses" },
    descriptions: [
      "{company} provides {offer} to businesses in {place}.",
      "{company} is a {place} firm offering {offer} to small and mid-sized businesses.",
    ],
    services: ["Consulting", "Training and workshops", "Ongoing support contracts", "Audits and assessments", "Project delivery", "Outsourced services"],
    customerIndustries: ["Retail shops", "Cafés and restaurants", "Offices and coworking spaces", "Dental and medical clinics", "Builders and trades", "Hotels"],
    profiles: [
      { text: "Owner-operator", detail: "Runs a business of 5 to 50 people and makes buying decisions alone." },
      { text: "Operations manager", detail: "Responsible for keeping things running and cutting costs." },
      { text: "Growing local chain", detail: "Two to ten locations, standardising how they work." },
    ],
    signals: [
      { text: "Hiring for several roles", detail: "Growth creates new needs." },
      { text: "New location or expansion", detail: "Expansion brings new suppliers and services." },
      { text: "Negative reviews about service", detail: "A visible problem to solve." },
    ],
    opportunities: [
      { text: "Businesses expanding in {place}", detail: "Approach companies opening a second location." },
      { text: "Fixed-price starter engagement", detail: "Lower the barrier with a small first project." },
    ],
    sellingPoints: ["Local and easy to reach", "Fixed prices without surprises", "Experience with businesses like theirs"],
    tones: [{ text: "Professional and approachable", detail: "“Trusted”, “local”, “here to help”" }],
  },
]

/* ---------------------------------------------------------------- seeding */

/** FNV-1a: a small, stable string hash. */
function hash(text: string) {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** mulberry32: a seeded PRNG in [0, 1). */
function random(seed: number) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function pick<T>(rand: () => number, list: readonly T[], count: number): T[] {
  const copy = [...list]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy.slice(0, Math.min(count, copy.length))
}

function confidence(rand: () => number, bias: number): Confidence {
  const r = rand() + bias
  return r > 0.85 ? "high" : r > 0.4 ? "medium" : "low"
}

/** Words in the domain and company name: "moda-creative.example" → ["moda", "creative"]. */
function wordsOf(input: BusinessAnalysisInput) {
  let host = ""
  try {
    host = new URL(input.website).hostname.replace(/^www\./, "")
  } catch {}
  const domain = host.split(".").slice(0, -1).join(" ")
  return `${domain} ${input.companyName}`
    .toLocaleLowerCase("en")
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}

export function matchArchetype(input: BusinessAnalysisInput): Archetype {
  const words = wordsOf(input)
  let best = ARCHETYPES[ARCHETYPES.length - 1]
  let bestScore = 0
  for (const a of ARCHETYPES) {
    // A keyword matches a whole word or the start of one ("roasters" matches "roast").
    const score = a.keywords.filter((k) => words.some((w) => w === k || (k.length >= 4 && w.startsWith(k)))).length
    if (score > bestScore) {
      best = a
      bestScore = score
    }
  }
  return best
}

function countryName(code: string) {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code
  } catch {
    return code
  }
}

/** Joins ["a", "b", "c"] as "a, b and c". */
function joinList(items: string[]) {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`
}

/* --------------------------------------------------------------- provider */

const MOCK_LANGUAGES: Record<string, { code: string; name: string }> = {
  TR: { code: "tr", name: "Turkish" },
  DE: { code: "de", name: "German" },
  AT: { code: "de", name: "German" },
  FR: { code: "fr", name: "French" },
  ES: { code: "es", name: "Spanish" },
  IT: { code: "it", name: "Italian" },
  NL: { code: "nl", name: "Dutch" },
}

export function generateMockAnalysis(input: BusinessAnalysisInput): BusinessAnalysis {
  const archetype = matchArchetype(input)
  const rand = random(hash(`${input.website}|${input.companyName}|${input.location}|${input.countryCode}|${input.attempt}`))
  const origin = new URL(input.website).origin
  const page = (path: string) => new URL(path, origin).href
  const sources = [
    { url: page("/"), title: "Home page" },
    { url: page("/about"), title: "About" },
    { url: page("/services"), title: "Services" },
    { url: page("/clients"), title: "Clients and case studies" },
    { url: page("/contact"), title: "Contact" },
  ]
  const [home, about, servicesPage, clients, contact] = sources.map((s) => s.url)
  const place = input.location.split(",")[0]?.trim() || countryName(input.countryCode)
  const fill = (text: string, offer = "") =>
    text.replaceAll("{company}", input.companyName).replaceAll("{place}", place).replaceAll("{offer}", offer)

  const services = pick(rand, archetype.services, 4 + Math.floor(rand() * 3))
  const offer = joinList(services.slice(0, 3).map((s) => s.toLocaleLowerCase("en")))
  const description = pick(rand, archetype.descriptions, 1)[0]
  const tone = pick(rand, archetype.tones, 1)[0]

  const item = (line: Line, bias: number, source: string): AnalysisItem => ({
    text: fill(line.text),
    ...(line.detail ? { detail: fill(line.detail) } : {}),
    confidence: confidence(rand, bias),
    source,
  })

  return {
    companyDescription: {
      text: `${fill(description, offer)} Customers in ${countryName(input.countryCode)} reach them through ${new URL(origin).hostname}.`,
      confidence: confidence(rand, 0.35),
      source: about,
    },
    industry: { ...item(archetype.industry, 0.4, home) },
    brandTone: item(tone, 0.05, home),
    services: services.map((s) => item({ text: s }, 0.3, servicesPage)),
    customerIndustries: pick(rand, archetype.customerIndustries, 4 + Math.floor(rand() * 2)).map((s) => item({ text: s }, 0.1, clients)),
    idealCustomerProfiles: pick(rand, archetype.profiles, 3).map((p) => item(p, 0, clients)),
    buyingSignals: pick(rand, archetype.signals, 3 + Math.floor(rand() * 2)).map((s) => item(s, -0.05, home)),
    salesOpportunities: pick(rand, archetype.opportunities, 3).map((o) => item(o, -0.1, contact)),
    uniqueSellingPoints: pick(rand, archetype.sellingPoints, 3).map((s) => item({ text: s }, 0.15, about)),
    sources,
    // A guess from the country: mock mode doesn't load the website.
    language: MOCK_LANGUAGES[input.countryCode.toUpperCase()] ?? { code: "en", name: "English" },
  }
}

export class MockBusinessAnalysisProvider implements BusinessAnalysisProvider {
  readonly id = "mock" as const
  readonly model = "mock-archetypes-v1"
  readonly simulated = true

  /** Only makes the progress state visible; the result doesn't depend on it. */
  private readonly latencyMs: number

  constructor(latencyMs = 0) {
    this.latencyMs = latencyMs
  }

  async analyze(input: BusinessAnalysisInput, options?: { signal?: AbortSignal }) {
    if (this.latencyMs > 0) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, this.latencyMs)
        options?.signal?.addEventListener("abort", () => {
          clearTimeout(timer)
          reject(options.signal?.reason ?? new Error("aborted"))
        })
      })
    }
    return generateMockAnalysis(input)
  }
}
