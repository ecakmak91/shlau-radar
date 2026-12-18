/**
 * The facts a sales strategy may rest on, built by the server from data it
 * already holds: the lead's listing, the business's own website (lead
 * research) and the rep's own business analysis. A model never adds to this
 * list; it can only cite ids from it. Pure.
 */

import { cleanText } from "@/lib/analysis/schema"
import { type Enrichment, SIGNAL_LABELS, type SignalKind } from "@/lib/enrichment/schema"

import { type Channel, type Fact, STRATEGY_LIMITS } from "./schema"

export type StrategyLead = {
  businessName: string
  industry: string
  placeCategory: string | null
  address: string | null
  website: string | null
  phone: string | null
  email: string | null
  isSimulated: boolean
  /** The listing's own buying signal (simulated leads only carry one). */
  buyingSignal: string | null
  matchedServices: string[]
}

export type StrategyRep = {
  fullName: string | null
  companyName: string
  website: string | null
  location: string | null
  /** The rep's services, best first (from their business analysis). */
  services: string[]
  /** What sets the rep's business apart, only ones they confirmed or the site states plainly. */
  strengths: string[]
  /** The language the rep's own website is written in, for the drafts. */
  language?: { code: string; name: string }
}

export type StrategyContext = {
  lead: StrategyLead
  /** The newest finished website research of this lead, if any. */
  research: Enrichment | null
  rep: StrategyRep
}

const clip = (s: string) => cleanText(s, STRATEGY_LIMITS.factText)

export function buildFacts(ctx: StrategyContext): Fact[] {
  const facts: Omit<Fact, "id">[] = []
  const add = (f: Omit<Fact, "id">) => {
    const text = clip(f.text)
    if (!text || facts.some((x) => x.kind === f.kind && x.label === f.label && x.text === text)) return
    facts.push({ ...f, text })
  }
  const { lead, research, rep } = ctx

  // The listing.
  add({ kind: "listing", label: "Business name", text: lead.businessName })
  add({ kind: "listing", label: "Listed as", text: lead.placeCategory || lead.industry })
  if (lead.address) add({ kind: "listing", label: "Address", text: lead.address })
  if (lead.phone) add({ kind: "listing", label: "Phone", text: lead.phone })
  if (lead.email) add({ kind: "listing", label: "Email", text: lead.email })
  if (lead.website) add({ kind: "listing", label: "Website", text: lead.website, source: lead.website })
  if (lead.buyingSignal) {
    add({ kind: "signal", label: lead.isSimulated ? "Simulated signal" : "Listing signal", text: lead.buyingSignal, signal: signalKindsIn(lead.buyingSignal)[0] })
  }

  // Their own website.
  if (research?.status === "complete") {
    const v = research.verified
    if (v.description) add({ kind: "website", label: "What they say they do", text: v.description.text, source: v.description.source })
    if (v.industry) add({ kind: "website", label: "Industry they declare", text: v.industry.text, source: v.industry.source })
    if (v.services.length) {
      add({ kind: "website", label: "Their services", text: v.services.map((s) => s.text).join(", "), source: v.services[0].source })
    }
    for (const p of v.phones.slice(0, 2)) add({ kind: "website", label: "Phone", text: p.value, source: p.source })
    for (const e of v.emails.slice(0, 2)) add({ kind: "website", label: "Email", text: e.value, source: e.source })
    if (v.address) add({ kind: "website", label: "Address", text: v.address.text, source: v.address.source })
    if (v.contactPage) add({ kind: "website", label: "Contact page", text: v.contactPage, source: v.contactPage })
    for (const s of research.signals) {
      add({ kind: "signal", label: SIGNAL_LABELS[s.kind], text: s.evidence, source: s.source, signal: s.kind })
    }
  }

  // The rep's own business.
  for (const s of rep.services.slice(0, 4)) add({ kind: "your-business", label: "Service you sell", text: s })
  for (const s of rep.strengths.slice(0, 3)) add({ kind: "your-business", label: "What sets you apart", text: s })

  return facts.slice(0, STRATEGY_LIMITS.facts).map((f, i) => ({ id: `F${i + 1}`, ...f }))
}

/* ------------------------------------------------------------- channels */

export type ChannelOption = { channel: Channel; to?: string; toFact?: string }

/**
 * The ways to reach the business that the facts support, best first. Email
 * prefers an address from their own website (role addresses only, checked
 * when researched) over the listing.
 */
export function availableChannels(facts: Fact[]): ChannelOption[] {
  const out: ChannelOption[] = []
  const pick = (label: string) => facts.find((f) => f.kind === "website" && f.label === label) ?? facts.find((f) => f.kind === "listing" && f.label === label)
  const email = pick("Email")
  if (email) out.push({ channel: "email", to: email.text, toFact: email.id })
  const phone = pick("Phone")
  if (phone) out.push({ channel: "phone", to: phone.text, toFact: phone.id })
  const page = facts.find((f) => f.label === "Contact page")
  if (page?.source) out.push({ channel: "contact-form", to: page.source, toFact: page.id })
  const address = pick("Address")
  if (address) out.push({ channel: "visit", to: address.text, toFact: address.id })
  out.push({ channel: "find-contact" })
  return out
}

/* --------------------------------------------------------------- intent */

const fold = (s: string) =>
  s.toLocaleLowerCase("en").replaceAll("ı", "i").replaceAll("İ", "i").normalize("NFKD").replace(/\p{M}/gu, "")

/**
 * Phrases that claim a business is doing something that would make it buy
 * now. A strategy may only say these when a fact shows it; checked on folded
 * text, in English and Turkish.
 */
const INTENT: { kind: SignalKind; re: RegExp }[] = [
  { kind: "hiring", re: /\b(hiring|recruit(ing|ment)|growing (your|their|the) team|new (staff|hires|employees)|job (openings?|ads?)|eleman ari|personel ari|ise alim)/ },
  {
    kind: "expansion",
    re: /\b(new (branch|location|site|store|outlet|premises|restaurant|shop)|second (branch|location|site)|(expanding|expansion)|opening (a|your|their|another)|yeni sube|subeniz|ikinci sube)/,
  },
  { kind: "renovation", re: /\b(renovat|refurbish|remodel|refit|yenilen|yeniledi|tadilat)/ },
  { kind: "new-offering", re: /\b(new (menu|service|product|offering|line)|now offer(ing)?|started offering|launch(ed|ing) (a|your|their)|yeni (menu|hizmet|urun))/ },
  { kind: "recently-founded", re: /\b(just opened|newly (opened|founded)|recently (opened|founded|started|launched)|new business|young business|yeni acil|yeni kurul)/ },
]

/** The kinds of buying intent a text claims. */
export function signalKindsIn(text: string): SignalKind[] {
  const folded = fold(text)
  return INTENT.filter((i) => i.re.test(folded)).map((i) => i.kind)
}

/** The kinds of buying intent the facts show. */
export function verifiedSignalKinds(facts: Fact[]): Set<SignalKind> {
  const kinds = new Set<SignalKind>()
  for (const f of facts) {
    if (f.kind !== "signal") continue
    if (f.signal) kinds.add(f.signal)
    for (const k of signalKindsIn(f.text)) kinds.add(k)
  }
  return kinds
}

/* ------------------------------------------------------------- contacts */

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
const URL_LIKE = /\b(?:https?:\/\/|www\.)[^\s<>"')]+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|co|example|tr|de|uk|eu|info|biz)(?:\.[a-z]{2})?(?:\/[^\s<>"')]*)?/gi
const PHONE = /(?:\+|\b00)?\d[\d\s().-]{6,}\d/g

const digits = (s: string) => s.replace(/\D/g, "").slice(-10)
const hostOf = (s: string) => {
  try {
    return new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`).hostname.replace(/^www\./, "").toLowerCase()
  } catch {
    return ""
  }
}

/** The contact details the strategy may mention: the verified ones, and the rep's own website. */
export function allowedContacts(facts: Fact[], rep: StrategyRep) {
  const emails = new Set<string>()
  const phones = new Set<string>()
  const hosts = new Set<string>()
  for (const f of facts) {
    for (const e of f.text.match(EMAIL) ?? []) if (f.label === "Email") emails.add(e.toLowerCase())
    if (f.label === "Phone") phones.add(digits(f.text))
    if (f.source) hosts.add(hostOf(f.source))
    if (f.label === "Website") hosts.add(hostOf(f.text))
  }
  if (rep.website) hosts.add(hostOf(rep.website))
  hosts.delete("")
  return { emails, phones, hosts }
}

export type Allowed = ReturnType<typeof allowedContacts>

/** Email addresses, phone numbers and web addresses in a text that aren't verified. */
export function unverifiedContacts(text: string, allowed: Allowed): string[] {
  const found: string[] = []
  const withoutEmails = text.replace(EMAIL, (e) => {
    if (!allowed.emails.has(e.toLowerCase())) found.push(e)
    return " "
  })
  for (const u of withoutEmails.match(URL_LIKE) ?? []) {
    const host = hostOf(u.replace(/[.,;:!?]+$/, ""))
    if (host && ![...allowed.hosts].some((h) => host === h || host.endsWith(`.${h}`))) found.push(u)
  }
  for (const p of withoutEmails.replace(URL_LIKE, " ").match(PHONE) ?? []) {
    const d = p.replace(/\D/g, "")
    // Years, prices and short counts aren't phone numbers.
    if (d.length < 7) continue
    if (!allowed.phones.has(digits(p))) found.push(p.trim())
  }
  return found
}
