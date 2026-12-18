/**
 * What a lead video request shares with Shlau Agency. Pure, and used both by
 * the server (to send it) and by the review step in the browser (to show it),
 * so the rep approves exactly what is sent. Only fields of the documented
 * request body; the stored copy (assets.prompt) leaves out the idempotency
 * key, which is the asset id. Resends send the stored copy unchanged: the
 * Agency refuses a key reused with a different body.
 */
import { isVideoLanguage, type LeadVideoRequest, type VideoLanguage } from "./provider"

export type VideoSeller = {
  repName: string | null
  repEmail: string | null
  companyName: string | null
  website: string | null
  services: string[]
}

export type VideoLead = {
  id: string
  businessName: string
  website: string | null
  category: string | null
  /** The territory's country: discovery only searches inside it. */
  countryCode: string | null
  /** Not stored for leads today, so always null. */
  city: string | null
  opportunityReason: string | null
}

export type StoredVideoRequest = Omit<LeadVideoRequest, "idempotencyKey">

const clip = (v: string | null | undefined, max: number): string | null => {
  if (typeof v !== "string") return null
  const t = v.replace(/\s+/g, " ").trim()
  if (!t) return null
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t
}

const EMAIL = /^[^@\s]{1,64}@[^@\s]{1,190}\.[^@\s]{2,63}$/

/**
 * A website the Agency can turn into a domain: http(s), a host name with a
 * dot (not an IP or localhost), no user:password@, at most 500 characters.
 * Returned trimmed, as entered; null when it isn't one.
 */
export function videoWebsite(value: string | null | undefined): string | null {
  const v = typeof value === "string" ? value.trim() : ""
  if (!v || v.length > 500 || /\s/.test(v)) return null
  let url: URL
  try {
    url = new URL(v)
  } catch {
    return null
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null
  if (url.username || url.password) return null
  const host = url.hostname.toLowerCase()
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host) || /^[0-9.]+$/.test(host)) return null
  return v
}

/** What the rep still has to fill in before a video can be requested, as labels. */
export function missingSellerInfo(seller: VideoSeller): string[] {
  const missing: string[] = []
  if (!clip(seller.repName, 200)) missing.push("your name")
  if (!seller.repEmail || !EMAIL.test(seller.repEmail)) missing.push("your email address")
  if (!clip(seller.companyName, 200)) missing.push("your company name")
  if (!videoWebsite(seller.website)) missing.push("your company website")
  if (!seller.services.some((s) => clip(s, 200))) missing.push("at least one service")
  return missing
}

/** The services shared: the given ones, in order, without repeats, at most 8 of up to 200 characters each. */
export function videoServices(services: string[]): string[] {
  return [...new Set(services.map((s) => clip(s, 200)).filter((s): s is string => Boolean(s)))].slice(0, 8)
}

/** The request body without its idempotency key. Call missingSellerInfo first. */
export function buildVideoRequest(seller: VideoSeller, lead: VideoLead, language: VideoLanguage): StoredVideoRequest {
  return {
    rep: { email: (seller.repEmail ?? "").trim(), name: clip(seller.repName, 200) ?? "" },
    seller: { companyName: clip(seller.companyName, 200) ?? "", website: videoWebsite(seller.website) ?? "", services: videoServices(seller.services) },
    lead: {
      externalId: lead.id,
      name: clip(lead.businessName, 300) ?? "",
      website: videoWebsite(lead.website),
      category: clip(lead.category, 200),
      countryCode: lead.countryCode && /^[A-Z]{2}$/.test(lead.countryCode) ? lead.countryCode : null,
      city: clip(lead.city, 100),
      opportunityReason: clip(lead.opportunityReason, 1200),
    },
    language,
  }
}

/** The full request, with the asset id as its idempotency key. */
export const withIdempotencyKey = (assetId: string, request: StoredVideoRequest): LeadVideoRequest => ({ idempotencyKey: assetId, ...request })

/**
 * A stored request (assets.prompt) read back for a resend, or null when it
 * doesn't match today's contract. A request stored in the old shape
 * (services as one line, no website) is never sent: the Agency would refuse
 * it, and changing it would make it a different request under the same key.
 */
export function parseStoredRequest(text: string | null): StoredVideoRequest | null {
  if (!text) return null
  let v: unknown
  try {
    v = JSON.parse(text)
  } catch {
    return null
  }
  const r = v as StoredVideoRequest
  const str = (x: unknown) => typeof x === "string" && x.length > 0
  const opt = (x: unknown) => x === null || typeof x === "string"
  if (!r || typeof r !== "object" || !r.rep || !r.seller || !r.lead) return null
  if (!str(r.rep.email) || !str(r.rep.name) || !str(r.seller.companyName) || !str(r.seller.website)) return null
  if (!Array.isArray(r.seller.services) || !r.seller.services.length || !r.seller.services.every(str)) return null
  const l = r.lead
  if (!str(l.externalId) || !str(l.name) || ![l.website, l.category, l.countryCode, l.city, l.opportunityReason].every(opt)) return null
  if (!isVideoLanguage(r.language)) return null
  return {
    rep: { email: r.rep.email, name: r.rep.name },
    seller: { companyName: r.seller.companyName, website: r.seller.website, services: [...r.seller.services] },
    lead: { externalId: l.externalId, name: l.name, website: l.website, category: l.category, countryCode: l.countryCode, city: l.city, opportunityReason: l.opportunityReason },
    language: r.language,
  }
}

/** The default video language: the email's, when it's one the Agency makes. */
export function defaultVideoLanguage(languageCode: string | null | undefined): VideoLanguage {
  const base = (languageCode ?? "").toLowerCase().split("-")[0]
  return isVideoLanguage(base) ? base : "en"
}
