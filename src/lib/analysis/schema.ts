/**
 * The shape of a business analysis, and the one function that decides whether
 * a value has that shape.
 *
 * Every analysis passes through `parseBusinessAnalysis` before it is stored and
 * after it is read: provider output (a mock today, a model later) and the
 * stored jsonb are both untrusted. The parser keeps what fits, trims what is
 * too long, and drops the rest; it never throws on bad input.
 *
 * No imports: this file runs in the app, in the server actions and in the
 * Node test runner as is.
 */

export const CONFIDENCES = ["high", "medium", "low", "confirmed"] as const
/** `confirmed`: written or corrected by the rep, so no longer a guess. */
export type Confidence = (typeof CONFIDENCES)[number]

export type AnalysisItem = {
  text: string
  detail?: string
  confidence: Confidence
  /** The page the finding came from. */
  source?: string
  /** A short quote from that page, checked to appear on it. */
  evidence?: string
}

export type AnalysisSource = { url: string; title: string }

/** The main language of the website, as a BCP 47 tag and its English name. */
export type WebsiteLanguage = { code: string; name: string }

export type BusinessAnalysis = {
  companyDescription: AnalysisItem
  industry: AnalysisItem
  brandTone: AnalysisItem
  services: AnalysisItem[]
  idealCustomerProfiles: AnalysisItem[]
  customerIndustries: AnalysisItem[]
  buyingSignals: AnalysisItem[]
  salesOpportunities: AnalysisItem[]
  uniqueSellingPoints: AnalysisItem[]
  sources: AnalysisSource[]
  language?: WebsiteLanguage
  /**
   * Findings the rep removed or rewrote, per list (lowercased text). A new
   * analysis doesn't bring them back.
   */
  dismissed?: Partial<Record<ListSectionKey, string[]>>
}

export type SingleSectionKey = "companyDescription" | "industry" | "brandTone"
export type ListSectionKey =
  | "services"
  | "idealCustomerProfiles"
  | "customerIndustries"
  | "buyingSignals"
  | "salesOpportunities"
  | "uniqueSellingPoints"
export type SectionKey = SingleSectionKey | ListSectionKey

export type SectionMeta = {
  key: SectionKey
  title: string
  kind: "single" | "list"
  /** Whether items carry a second line (a description, an example). */
  detailLabel?: string
  textLabel: string
  textMax: number
}

export const LIMITS = {
  items: 12,
  sources: 10,
  text: 160,
  description: 600,
  detail: 300,
  url: 2048,
  sourceTitle: 120,
  evidence: 200,
  dismissed: 40,
} as const

export const SECTIONS: Record<SectionKey, SectionMeta> = {
  companyDescription: { key: "companyDescription", title: "Company description", kind: "single", textLabel: "Description", textMax: LIMITS.description },
  industry: { key: "industry", title: "Industry", kind: "single", textLabel: "Industry", textMax: LIMITS.text, detailLabel: "Niche" },
  brandTone: { key: "brandTone", title: "Brand tone and language", kind: "single", textLabel: "Tone", textMax: LIMITS.text, detailLabel: "Words and phrases they use" },
  services: { key: "services", title: "Products and services", kind: "list", textLabel: "Product or service", textMax: LIMITS.text },
  customerIndustries: { key: "customerIndustries", title: "Customer industries", kind: "list", textLabel: "Industry", textMax: LIMITS.text },
  idealCustomerProfiles: { key: "idealCustomerProfiles", title: "Ideal customer profiles", kind: "list", textLabel: "Profile", textMax: LIMITS.text, detailLabel: "Who they are" },
  buyingSignals: { key: "buyingSignals", title: "Buying signals", kind: "list", textLabel: "Signal", textMax: LIMITS.text, detailLabel: "Why it matters" },
  salesOpportunities: { key: "salesOpportunities", title: "Sales opportunities", kind: "list", textLabel: "Opportunity", textMax: LIMITS.text, detailLabel: "How to approach it" },
  uniqueSellingPoints: { key: "uniqueSellingPoints", title: "Unique selling points", kind: "list", textLabel: "Selling point", textMax: LIMITS.text },
}

export const SINGLE_SECTIONS: SingleSectionKey[] = ["companyDescription", "industry", "brandTone"]
export const LIST_SECTIONS: ListSectionKey[] = [
  "services",
  "customerIndustries",
  "idealCustomerProfiles",
  "buyingSignals",
  "salesOpportunities",
  "uniqueSellingPoints",
]

export const isSectionKey = (v: unknown): v is SectionKey => typeof v === "string" && v in SECTIONS

/** Trim, drop control characters, collapse whitespace, cap the length. */
export function cleanText(value: unknown, max: number): string {
  if (typeof value !== "string") return ""
  const text = value.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]+/g, " ").replace(/\s+/g, " ").trim()
  if (text.length <= max) return text
  return text.slice(0, max - 1).trimEnd() + "…"
}

/** An absolute http(s) URL without credentials, or undefined. */
export function cleanUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > LIMITS.url) return undefined
  try {
    const url = new URL(value)
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined
    if (url.username || url.password) return undefined
    return url.href
  } catch {
    return undefined
  }
}

function parseItem(value: unknown, textMax: number): AnalysisItem | null {
  if (!value || typeof value !== "object") return null
  const v = value as Record<string, unknown>
  const text = cleanText(v.text, textMax)
  if (!text) return null
  const item: AnalysisItem = {
    text,
    confidence: CONFIDENCES.includes(v.confidence as Confidence) ? (v.confidence as Confidence) : "low",
  }
  const detail = cleanText(v.detail, LIMITS.detail)
  if (detail) item.detail = detail
  const source = cleanUrl(v.source)
  if (source) item.source = source
  const evidence = cleanText(v.evidence, LIMITS.evidence)
  if (evidence && source) item.evidence = evidence
  return item
}

function parseList(value: unknown, textMax: number): AnalysisItem[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const out: AnalysisItem[] = []
  for (const raw of value) {
    const item = parseItem(raw, textMax)
    if (!item) continue
    const key = item.text.toLocaleLowerCase("en")
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item)
    if (out.length >= LIMITS.items) break
  }
  return out
}

/**
 * The analysis in `value`, cleaned, or null when the essentials (a description
 * and an industry) are missing. Lists may be empty; a rep can fill them in.
 */
export function parseBusinessAnalysis(value: unknown): BusinessAnalysis | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const v = value as Record<string, unknown>

  const companyDescription = parseItem(v.companyDescription, LIMITS.description)
  const industry = parseItem(v.industry, LIMITS.text)
  if (!companyDescription || !industry) return null
  const brandTone = parseItem(v.brandTone, LIMITS.text) ?? { text: "Not identified", confidence: "low" }

  const sources: AnalysisSource[] = []
  if (Array.isArray(v.sources)) {
    for (const raw of v.sources) {
      if (!raw || typeof raw !== "object") continue
      const s = raw as Record<string, unknown>
      const url = cleanUrl(s.url)
      if (!url || sources.some((x) => x.url === url)) continue
      sources.push({ url, title: cleanText(s.title, LIMITS.sourceTitle) || new URL(url).pathname })
      if (sources.length >= LIMITS.sources) break
    }
  }

  const analysis: BusinessAnalysis = {
    companyDescription,
    industry,
    brandTone,
    services: parseList(v.services, LIMITS.text),
    idealCustomerProfiles: parseList(v.idealCustomerProfiles, LIMITS.text),
    customerIndustries: parseList(v.customerIndustries, LIMITS.text),
    buyingSignals: parseList(v.buyingSignals, LIMITS.text),
    salesOpportunities: parseList(v.salesOpportunities, LIMITS.text),
    uniqueSellingPoints: parseList(v.uniqueSellingPoints, LIMITS.text),
    sources,
  }
  const language = parseLanguage(v.language)
  if (language) analysis.language = language
  const dismissed = parseDismissed(v.dismissed)
  if (dismissed) analysis.dismissed = dismissed
  return analysis
}

const LANGUAGE_TAG = /^[a-z]{2,3}(-[a-z0-9]{2,8}){0,2}$/i

/** A BCP 47 language tag such as "tr" or "en-GB", or undefined. */
export function cleanLanguageTag(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const tag = value.trim().replace(/_/g, "-")
  return LANGUAGE_TAG.test(tag) ? tag : undefined
}

function parseLanguage(value: unknown): WebsiteLanguage | undefined {
  if (!value || typeof value !== "object") return undefined
  const v = value as Record<string, unknown>
  const code = cleanLanguageTag(v.code)
  const name = cleanText(v.name, 40)
  return code && name ? { code, name } : undefined
}

function parseDismissed(value: unknown): BusinessAnalysis["dismissed"] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  const out: NonNullable<BusinessAnalysis["dismissed"]> = {}
  for (const key of LIST_SECTIONS) {
    const list = (value as Record<string, unknown>)[key]
    if (!Array.isArray(list)) continue
    const texts = [...new Set(list.map((t) => cleanText(t, LIMITS.text).toLocaleLowerCase("en")).filter(Boolean))]
    if (texts.length) out[key] = texts.slice(-LIMITS.dismissed)
  }
  return Object.keys(out).length ? out : undefined
}

const keyOf = (item: AnalysisItem) => item.text.toLocaleLowerCase("en")

/**
 * The texts of a list the rep took out in one correction: removed rows, and
 * rows they rewrote (the old wording). Added to what was dismissed before;
 * anything the rep put back is no longer dismissed.
 */
export function dismissedAfterEdit(before: AnalysisItem[], after: AnalysisItem[], previously: string[] = []): string[] {
  const kept = new Set(after.map(keyOf))
  const removed = before.map(keyOf).filter((k) => !kept.has(k))
  return [...new Set([...previously, ...removed])].filter((k) => !kept.has(k)).slice(-LIMITS.dismissed)
}

/**
 * A new analysis with the rep's corrections carried over: findings they wrote
 * or corrected (confirmed) stay, findings they removed don't come back, and the
 * new findings fill the rest.
 */
export function mergeCorrections(previous: BusinessAnalysis, generated: BusinessAnalysis): BusinessAnalysis {
  const merged: BusinessAnalysis = { ...generated }
  for (const key of SINGLE_SECTIONS) {
    if (previous[key].confidence === "confirmed") merged[key] = previous[key]
  }
  for (const key of LIST_SECTIONS) {
    const confirmed = previous[key].filter((i) => i.confidence === "confirmed")
    const skip = new Set([...confirmed.map(keyOf), ...(previous.dismissed?.[key] ?? [])])
    const fresh = generated[key].filter((i) => !skip.has(keyOf(i)))
    merged[key] = [...confirmed, ...fresh].slice(0, LIMITS.items)
  }
  if (previous.dismissed) merged.dismissed = previous.dismissed
  else delete merged.dismissed
  return merged
}

/** The lists the rest of the product keeps in profiles.services and profiles.target_customers. */
export function profileListsOf(analysis: BusinessAnalysis) {
  // profiles allows 20 items and 1,600 characters per list; LIMITS keep well inside that.
  return {
    services: analysis.services.map((i) => i.text.slice(0, 120)),
    targetCustomers: analysis.customerIndustries.map((i) => i.text.slice(0, 120)),
  }
}
