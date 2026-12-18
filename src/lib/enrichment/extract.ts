import { htmlToText } from "@/lib/analysis/untrusted-content"
import { type FetchedPage, looksLikeInstructions, stripHiddenElements } from "@/lib/analysis/website-fetcher"
import { cleanEmail, cleanPhone } from "@/lib/leads/core"

import {
  type BuyingSignal,
  type Enrichment,
  ENRICHMENT_LIMITS,
  ENRICHMENT_VERSION,
  type Opportunity,
  parseEnrichment,
  type SignalKind,
  type Sourced,
} from "./schema"

/**
 * Rule-based reading of a business's own website: no model, no guessing.
 *
 * Everything here is copied from what the site visibly says or declares in
 * its structured data (schema.org JSON-LD), with the page it came from:
 * - contact details: mailto/tel links, JSON-LD, and "Tel:"-style labels.
 *   Only role addresses (info@, iletisim@, …) are kept; addresses that look
 *   like a person's own are left out and counted in a note. Nothing is
 *   derived from a name or a domain.
 * - description, services, address, industry (JSON-LD @type only).
 * - buying signals: a sentence on the page that matches a known pattern
 *   (hiring, new location, renovation, new offering, recently founded),
 *   quoted as evidence.
 * Inferred, and labelled so: an industry guessed from keywords when the site
 * doesn't declare one, and sales opportunities built from the signals and
 * the rep's own services.
 *
 * Hidden elements are removed before anything is read, and sentences that
 * read like instructions to an AI are never quoted. The website is
 * untrusted: whatever it says, it can only fill these fields.
 */

export type ResearchInput = {
  lead: { businessName: string; industry: string; placeCategory?: string | null }
  /** The rep's services, from their business analysis, best first. */
  sellerServices: string[]
  /** For "recently founded"; defaults to the current year. */
  year?: number
}

/* ------------------------------------------------------------------ text */

const fold = (s: string) =>
  s.toLocaleLowerCase("en").replaceAll("ı", "i").replaceAll("İ", "i").normalize("NFKD").replace(/\p{M}/gu, "")

/** Visible text of an HTML fragment. */
function visibleText(html: string, max = 20_000) {
  return htmlToText(stripHiddenElements(html), max)
}

/** The page's own content, without navigation, header, footer and forms. */
function mainContent(html: string) {
  const body = html.match(/<body\b[^>]*>([\s\S]*)$/i)?.[1] ?? html
  const main = body.match(/<main\b[^>]*>([\s\S]*?)<\/main\s*>/i)?.[1] ?? body
  return stripHiddenElements(main).replace(/<(nav|header|footer|form|aside)\b[\s\S]*?<\/\1\s*>/gi, " ")
}

/** Sentences from the page's visible text blocks (paragraphs, list items, headings, cells), never across blocks. */
function sentences(html: string): string[] {
  const body = stripHiddenElements(html.match(/<body\b[^>]*>([\s\S]*)$/i)?.[1] ?? html).replace(/<(nav|script|style|template)\b[\s\S]*?<\/\1\s*>/gi, " ")
  const out: string[] = []
  for (const m of body.matchAll(/<(p|li|h[1-6]|td|th|blockquote|dd|figcaption|address)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)) {
    for (const part of htmlToText(m[2], 2000).split(/(?<=[.!?…])\s+|\s+[•·|]\s+/u)) {
      const s = part.trim()
      if (s.length >= 12 && s.length <= 600) out.push(s)
    }
    if (out.length >= 400) break
  }
  return out
}

/** A meta tag's content by name or property, whatever the attribute order and quotes. */
function metaContent(html: string, names: string[]): string | undefined {
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const attr = (a: string) => tag.match(new RegExp(`\\s${a}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i"))
    const name = attr("name") ?? attr("property")
    const key = (name?.[1] ?? name?.[2] ?? name?.[3] ?? "").toLowerCase()
    if (!names.includes(key)) continue
    const content = attr("content")
    const value = content?.[1] ?? content?.[2] ?? content?.[3]
    if (value) return value
  }
  return undefined
}

/* ---------------------------------------------------------- structured data */

type JsonObject = Record<string, unknown>

/** schema.org objects from a page's JSON-LD, flattened. At most 10 blocks of 100 kB. */
export function jsonLdObjects(html: string): JsonObject[] {
  const out: JsonObject[] = []
  const blocks = [...html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi)].slice(0, 10)
  const visit = (v: unknown, depth: number) => {
    if (depth > 4 || out.length >= 50 || !v || typeof v !== "object") return
    if (Array.isArray(v)) return v.slice(0, 50).forEach((x) => visit(x, depth + 1))
    const o = v as JsonObject
    out.push(o)
    if (o["@graph"]) visit(o["@graph"], depth + 1)
  }
  for (const [, raw] of blocks) {
    if (raw.length > 100_000) continue
    try {
      visit(JSON.parse(raw), 0)
    } catch {
      // Not JSON: ignore it.
    }
  }
  return out
}

const BUSINESS_TYPES =
  /^(LocalBusiness|Organization|Corporation|Restaurant|FoodEstablishment|CafeOrCoffeeShop|Bakery|BarOrPub|Hotel|LodgingBusiness|Store|ProfessionalService|LegalService|Attorney|Dentist|MedicalBusiness|MedicalClinic|HealthAndBeautyBusiness|BeautySalon|HairSalon|AutoRepair|AutoDealer|RealEstateAgent|AccountingService|FinancialService|InsuranceAgency|SportsActivityLocation|ExerciseGym|EducationalOrganization|School|[A-Z][A-Za-z]+(Business|Store|Service|Shop|Establishment))$/

const typesOf = (o: JsonObject) => (Array.isArray(o["@type"]) ? o["@type"] : [o["@type"]]).filter((t): t is string => typeof t === "string")

/** "CafeOrCoffeeShop" → "Cafe or coffee shop". Generic types say nothing about the industry. */
function industryFromType(type: string): string | null {
  if (/^(LocalBusiness|Organization|Corporation|Store|ProfessionalService|Thing|WebSite|WebPage)$/.test(type)) return null
  const words = type.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/\bOr\b/g, "or").toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

function addressText(a: unknown): string | null {
  if (typeof a === "string") return a.trim() || null
  if (!a || typeof a !== "object") return null
  const o = a as JsonObject
  const parts = [o.streetAddress, o.postalCode, o.addressLocality, o.addressRegion, o.addressCountry]
    .map((p) => (typeof p === "string" ? p.trim() : p && typeof p === "object" && typeof (p as JsonObject).name === "string" ? String((p as JsonObject).name) : ""))
    .filter(Boolean)
  return parts.length >= 2 ? parts.join(", ") : null
}

/* -------------------------------------------------------------- contacts */

/** Addresses a business publishes for its customers. Anything else may be a person's own. */
const ROLE_LOCAL =
  /^(info|bilgi|contact|kontakt|iletisim|hello|hi|merhaba|office|ofis|sales|satis|support|destek|help|service|servis|booking|bookings|rezervasyon|reservations?|reception|resepsiyon|orders?|siparis|team|ekip|admin|mail|email|enquiries|inquiries|marketing|pr|press|basin|careers|kariyer|jobs|ik|hr|events|etkinlik|catering|muhasebe|accounts|billing|hotel|restaurant|restoran|cafe|kafe)([._-]?[a-z0-9]{0,12})?$/

/** Platform and tracking addresses that aren't the business's. */
const PLATFORM_DOMAINS = /(^|\.)(sentry\.io|sentry-next\.wixpress\.com|wixpress\.com|wix\.com|godaddy\.com|squarespace\.com|example\.com|domain\.com|yourdomain\.com|email\.com)$/i

export type EmailVerdict = "keep" | "personal" | "invalid"

export function emailVerdict(raw: string): EmailVerdict {
  const email = cleanEmail(raw)?.toLowerCase()
  if (!email) return "invalid"
  const [local, domain] = email.split("@")
  if (PLATFORM_DOMAINS.test(domain) || /\.(png|jpe?g|gif|webp|svg)$/.test(domain)) return "invalid"
  return ROLE_LOCAL.test(fold(local)) ? "keep" : "personal"
}

const EMAIL_IN_TEXT = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}/g
const LABELLED_PHONE = /(?:tel|telefon|phone|gsm|cep|mobile|whatsapp|☎)\s*[:.]?\s*(\+?\d[\d\s().-]{7,20}\d)/gi

/* --------------------------------------------------------------- signals */

const SIGNALS: { kind: SignalKind; re: RegExp }[] = [
  {
    kind: "hiring",
    re: /\b(we('| a)re hiring|now hiring|join our team|open positions?|job openings?|vacanc(y|ies)|eleman (aran|ariyoruz)|personel (aran|ariyoruz)|ekibimize katil|is ilan|garson (aran|ariyoruz)|asci (aran|ariyoruz)|calisma arkadasi ariyoruz)/,
  },
  {
    kind: "expansion",
    re: /\b(new (branch|location|store|restaurant|outlet)|second (branch|location)|now open in|opening soon|grand opening|yeni subemiz|yeni sube|subemiz acil|yakinda acil|ikinci subemiz|yeni (restoran|magaza)imiz)/,
  },
  { kind: "renovation", re: /\b(renovat|refurbish|newly (renovated|redesigned)|yenilendi|yenilenen|yeniledik|tadilat)/ },
  {
    kind: "new-offering",
    re: /\b(now (offering|delivering)|new menu|launch(ed|ing) (our|a) new|introducing our new|yeni menu|yeni hizmet|artik .{0,30}(hizmet|servis)|online siparis|paket servis(e| hizmeti) basla)/,
  },
]

const FOUNDED = /\b(since|established|founded|est\.?|kurulus(u|umuz)?|kurulan|kurulduk|kuruldu)\D{0,20}((19|20)\d\d)\b|\b((19|20)\d\d)\s*(yilinda|'?(de|da|te|ta))?\s*(kurul|acil)/

const OPPORTUNITY_TEXT: Record<SignalKind, (service: string) => string> = {
  hiring: (s) => `They are hiring, so the team is growing. Growth is a natural time to look at ${s}.`,
  expansion: (s) => `A new location is opening. New premises often need ${s}.`,
  renovation: (s) => `The premises were recently renovated. Changes like that can be a reason to review ${s}.`,
  "new-offering": (s) => `They have started offering something new, which can bring new needs for ${s}.`,
  "recently-founded": (s) => `A young business may not have settled suppliers yet: a chance to introduce ${s}.`,
}

/* ------------------------------------------------------------- industry */

const INDUSTRY_WORDS: [string, RegExp][] = [
  ["Restaurant", /\b(restaurant|restoran|lokanta|kebap|meyhane|bistro)\b/],
  ["Café", /\b(cafe|kafe|coffee|kahve)\b/],
  ["Bakery", /\b(bakery|firin|pastane|patisserie)\b/],
  ["Hotel", /\b(hotel|otel|pansiyon|hostel)\b/],
  ["Hair and beauty salon", /\b(kuafor|berber|barber|hair salon|guzellik|beauty)\b/],
  ["Dental clinic", /\b(dentist|dental|dis hekimi|dis klinigi)\b/],
  ["Law firm", /\b(law firm|avukat|hukuk burosu|attorney)\b/],
  ["Car repair", /\b(oto servis|car repair|auto repair|oto tamir)\b/],
]

/* ------------------------------------------------------------------ main */

/** Turns the pages read from a business's site into an enrichment (already validated). */
export function analyzeSite(pages: FetchedPage[], input: ResearchInput): Enrichment {
  const read = pages.slice(0, ENRICHMENT_LIMITS.pages)
  const notes: string[] = []
  const phones: { value: string; source: string }[] = []
  const emails: { value: string; source: string }[] = []
  let personal = 0
  const seenPhone = new Set<string>()
  const seenEmail = new Set<string>()
  const addPhone = (raw: unknown, source: string) => {
    const phone = typeof raw === "string" ? cleanPhone(raw.replace(/^tel:/i, "")) : undefined
    const digits = phone?.replace(/\D/g, "")
    if (!phone || !digits || digits.length < 7 || digits.length > 15) return
    // The same number written nationally (0216 …) and internationally (+90 216 …).
    const key = digits.slice(-10)
    if (seenPhone.has(key)) return
    seenPhone.add(key)
    phones.push({ value: phone, source })
  }
  const addEmail = (raw: unknown, source: string) => {
    if (typeof raw !== "string") return
    const value = raw.replace(/^mailto:/i, "").split("?")[0].trim()
    const key = value.toLowerCase()
    if (seenEmail.has(key)) return
    seenEmail.add(key)
    const verdict = emailVerdict(value)
    if (verdict === "personal") personal++
    if (verdict === "keep") emails.push({ value: cleanEmail(value)!, source })
  }

  let description: Sourced | undefined
  let industry: Sourced | undefined
  let address: Sourced | undefined
  let contactPage: string | undefined
  const services: Sourced[] = []
  const signals: BuyingSignal[] = []
  const year = input.year ?? new Date().getUTCFullYear()
  let instructionLike = false

  for (const page of read) {
    const html = page.html ?? ""
    const url = page.url
    const visibleHtml = stripHiddenElements(html)
    if (/(iletisim|contact|kontakt)/.test(fold(new URL(url).pathname)) && !contactPage) contactPage = url

    // Structured data the site declares about itself.
    for (const o of jsonLdObjects(html)) {
      const types = typesOf(o)
      if (!types.some((t) => BUSINESS_TYPES.test(t))) continue
      if (!industry) {
        const named = types.map(industryFromType).find(Boolean)
        if (named) industry = { text: named, source: url }
      }
      if (!description && typeof o.description === "string" && !looksLikeInstructions(o.description)) {
        const text = htmlToText(o.description, ENRICHMENT_LIMITS.description)
        if (text.length >= 20) description = { text, source: url }
      }
      for (const t of [o.telephone].flat()) addPhone(t, url)
      for (const e of [o.email].flat()) addEmail(e, url)
      if (!address) {
        const a = addressText(o.address)
        if (a) address = { text: a.slice(0, 300), source: url }
      }
      const offers = (o.hasOfferCatalog as JsonObject | undefined)?.itemListElement ?? o.makesOffer
      for (const item of [offers].flat().slice(0, 20)) {
        const offered = (item as JsonObject | undefined)?.itemOffered as JsonObject | undefined
        const name = (item as JsonObject | undefined)?.name ?? offered?.name
        if (typeof name === "string") addService(services, name, url)
      }
    }

    // Visible contact links and labels.
    for (const m of visibleHtml.matchAll(/href\s*=\s*["']\s*(mailto:[^"'?#\s]+)/gi)) addEmail(m[1], url)
    for (const m of visibleHtml.matchAll(/href\s*=\s*["']\s*(tel:[^"']+)/gi)) addPhone(m[1], url)
    const text = visibleText(html)
    for (const m of text.matchAll(EMAIL_IN_TEXT)) addEmail(m[0], url)
    for (const m of text.matchAll(LABELLED_PHONE)) addPhone(m[1], url)
    if (!address) {
      const a = visibleHtml.match(/<address\b[^>]*>([\s\S]*?)<\/address\s*>/i)?.[1]
      const t = a ? htmlToText(a, 300) : ""
      if (t.length >= 10) address = { text: t, source: url }
    }

    // A description: the home page's meta description, else the first real paragraph of an about page.
    if (!description && page === read[0]) {
      const meta = metaContent(html, ["description", "og:description"])
      const t = meta ? htmlToText(meta, ENRICHMENT_LIMITS.description) : ""
      if (t.length >= 20 && !looksLikeInstructions(t)) description = { text: t, source: url }
    }
    if (!description && /(hakkimizda|hakkinda|about|uber|kurumsal)/.test(fold(new URL(url).pathname))) {
      for (const m of mainContent(html).matchAll(/<p\b[^>]*>([\s\S]*?)<\/p\s*>/gi)) {
        const t = htmlToText(m[1], ENRICHMENT_LIMITS.description)
        if (t.length >= 60 && !looksLikeInstructions(t)) {
          description = { text: t, source: url }
          break
        }
      }
    }

    // Services: short headings and list items in the content of a services or menu page.
    if (services.length < ENRICHMENT_LIMITS.services && /(hizmet|services?|urun|products?|menu|leistungen|cozum|solutions?)/.test(fold(new URL(url).pathname))) {
      for (const m of mainContent(html).matchAll(/<(h2|h3|li)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)) {
        addService(services, htmlToText(m[2], 200), url)
        if (services.length >= ENRICHMENT_LIMITS.services) break
      }
    }

    // Buying signals: a sentence on the page, quoted.
    for (const sentence of sentences(html)) {
      if (looksLikeInstructions(sentence)) {
        instructionLike = true
        continue
      }
      const f = fold(sentence)
      for (const { kind, re } of SIGNALS) {
        if (!signals.some((s) => s.kind === kind) && re.test(f)) signals.push({ kind, evidence: quote(sentence), source: url })
      }
      if (!signals.some((s) => s.kind === "recently-founded")) {
        const m = f.match(FOUNDED)
        const founded = Number(m?.[2] ?? m?.[4])
        if (founded && founded <= year && founded >= year - 2) signals.push({ kind: "recently-founded", evidence: quote(sentence), source: url })
      }
    }
    if (page.instructionLike) instructionLike = true
  }

  // Industry: declared, else guessed from the words on the site (inferred).
  let inferredIndustry: Sourced | undefined
  if (!industry) {
    for (const page of read) {
      const f = fold(`${page.title} ${page.text.slice(0, 4000)}`)
      const hit = INDUSTRY_WORDS.find(([, re]) => re.test(f))
      if (hit) {
        inferredIndustry = { text: hit[0], source: page.url }
        break
      }
    }
  }

  // Opportunities: one per signal, pointing at the rep's best-matching service.
  const service = pickService(input)
  const opportunities: Opportunity[] = service
    ? signals.map((s) => ({ text: OPPORTUNITY_TEXT[s.kind](lowerFirst(service)), basedOn: [s.kind], service }))
    : []

  if (personal) notes.push(`${personal === 1 ? "1 email address that looks" : `${personal} email addresses that look`} like a person’s own ${personal === 1 ? "was" : "were"} not collected.`)
  if (instructionLike) notes.push("Some text on this site was written as instructions to AI tools. It was ignored.")
  if (!phones.length && !emails.length) notes.push("The website lists no phone number or business email address.")
  if (!signals.length) notes.push("No buying signals were found on the pages read.")

  return parseEnrichment({
    version: ENRICHMENT_VERSION,
    status: "complete",
    website: read[0]?.url ?? null,
    pages: read.map((p) => ({ url: p.url, title: p.title })),
    verified: { description, industry, services, phones, emails, address, contactPage },
    inferred: { industry: inferredIndustry, opportunities },
    signals,
    notes,
  })!
}

function addService(list: Sourced[], raw: string, source: string) {
  const text = raw.replace(/\s+/g, " ").trim()
  if (text.length < 3 || text.length > ENRICHMENT_LIMITS.service || list.length >= ENRICHMENT_LIMITS.services) return
  if (/^(home|anasayfa|ana sayfa|menu|contact|iletisim|about|hakkimizda|read more|devami|detay|more)$/i.test(fold(text))) return
  if (/[@<>{}]|https?:|\d{6,}/.test(text) || looksLikeInstructions(text)) return
  if (list.some((s) => fold(s.text) === fold(text))) return
  list.push({ text, source })
}

const quote = (s: string) => (s.length > ENRICHMENT_LIMITS.evidence ? `${s.slice(0, ENRICHMENT_LIMITS.evidence - 1).trimEnd()}…` : s)

const lowerFirst = (s: string) => (/^[A-ZÇĞİÖŞÜ][a-zçğıöşü]/.test(s) ? s.charAt(0).toLocaleLowerCase("tr") + s.slice(1) : s)

/** The rep's service that mentions this kind of business, else their first one. */
function pickService(input: ResearchInput): string | undefined {
  const words = fold(`${input.lead.industry} ${input.lead.placeCategory ?? ""}`).split(/[^a-z]+/).filter((w) => w.length > 3)
  return input.sellerServices.find((s) => words.some((w) => fold(s).includes(w))) ?? input.sellerServices[0]
}
