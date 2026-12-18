/**
 * What "Prepare outreach" produces for one lead, and the only shape that is
 * stored or shown.
 *
 * Facts and assumptions are kept apart everywhere:
 * - facts: built by the server (never by a model) from the lead's listing,
 *   the business's own website (lead research) and the rep's own business
 *   analysis. Each has an id (F1, F2, ...) and, where there is one, a source.
 * - claims: each point of the strategy cites the facts it rests on. A claim
 *   that cites none is an AI assumption and is shown as one. A claim the rep
 *   rewrote is shown as theirs.
 *
 * Every provider's output goes through checkStrategy (check.ts) and every
 * stored value through parseSalesStrategy, so nothing outside these fields
 * and limits gets through. No imports beyond pure helpers.
 */

import { cleanText } from "@/lib/analysis/schema"
import type { SignalKind } from "@/lib/enrichment/schema"

export const STRATEGY_VERSION = 1

export type FactKind = "listing" | "website" | "signal" | "your-business"

export const FACT_KIND_LABELS: Record<FactKind, string> = {
  listing: "Listing",
  website: "Their website",
  signal: "Buying signal",
  "your-business": "Your business",
}

export type Fact = {
  id: string
  kind: FactKind
  /** What the fact is about, like "Phone" or "Service you sell". */
  label: string
  text: string
  /** The page it came from, when it came from one. */
  source?: string
  /** For buying signals: which kind, so claims of intent can be checked. */
  signal?: SignalKind
}

/** fact: rests on the cited facts. assumption: the AI's own reading. edited: the rep wrote it. */
export type Basis = "fact" | "assumption" | "edited"

export type Claim = { text: string; basis: Basis; facts: string[] }

export const CHANNELS = ["email", "phone", "contact-form", "visit", "find-contact"] as const
export type Channel = (typeof CHANNELS)[number]

export const CHANNEL_LABELS: Record<Channel, string> = {
  email: "Email",
  phone: "Phone call",
  "contact-form": "Their contact page",
  visit: "Visit in person",
  "find-contact": "Find a contact first",
}

export type VideoScene = { seconds: number; visual: string; voiceover: string }

export type SalesStrategy = {
  version: typeof STRATEGY_VERSION
  /** The language the drafts are written in. */
  language: { code: string; name: string }
  facts: Fact[]
  whyCustomer: Claim
  offer: { service: string; reason: Claim }
  angle: Claim
  painPoints: Claim[]
  valueProposition: Claim
  channel: {
    channel: Channel
    reason: string
    /** The verified address, number or page to use; set by the server from the facts. */
    to?: string
    toFact?: string
  }
  email: {
    subject: string
    body: string
    /** A verified business address only, never one the model wrote. */
    to?: string
    toFact?: string
  }
  imageBrief: { concept: string; scene: string; onImageText: string; style: string; avoid: string[] }
  video: { scenes: VideoScene[] }
  callToAction: string
  /** What the AI assumed, in its own words. */
  assumptions: string[]
  /** What the checks removed or changed, in plain words. */
  notes: string[]
  /** Fields the rep rewrote; a new strategy keeps them unless asked not to. */
  edited: EditableField[]
}

export const EDITABLE_FIELDS = ["angle", "valueProposition", "callToAction", "email", "imageBrief", "video"] as const
export type EditableField = (typeof EDITABLE_FIELDS)[number]

export const STRATEGY_LIMITS = {
  facts: 24,
  factText: 300,
  claim: 400,
  painPoints: 4,
  service: 160,
  reason: 300,
  subject: 120,
  body: 2000,
  imageField: 300,
  onImageText: 60,
  avoid: 5,
  avoidItem: 80,
  scenes: 4,
  sceneMinSeconds: 2,
  videoSeconds: 15,
  visual: 200,
  voiceover: 200,
  callToAction: 200,
  assumptions: 6,
  assumption: 200,
  notes: 8,
  note: 240,
} as const

const FACT_ID = /^F([1-9]\d?)$/

/** Text with its line breaks kept (for the email body): each line cleaned, at most one empty line in a row. */
export function cleanMultiline(value: unknown, max: number): string {
  if (typeof value !== "string") return ""
  const lines = value
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => cleanText(line, max))
  const out: string[] = []
  for (const line of lines) {
    if (!line && (out.length === 0 || out[out.length - 1] === "")) continue
    out.push(line)
  }
  while (out.length && out[out.length - 1] === "") out.pop()
  const text = out.join("\n")
  return text.length <= max ? text : text.slice(0, max - 1).trimEnd() + "…"
}

function str(value: unknown, max: number) {
  return cleanText(value, max)
}

function parseFact(raw: unknown): Fact | null {
  if (!raw || typeof raw !== "object") return null
  const v = raw as Record<string, unknown>
  const id = typeof v.id === "string" && FACT_ID.test(v.id) ? v.id : null
  const kind = v.kind === "listing" || v.kind === "website" || v.kind === "signal" || v.kind === "your-business" ? v.kind : null
  const label = str(v.label, 60)
  const text = str(v.text, STRATEGY_LIMITS.factText)
  if (!id || !kind || !label || !text) return null
  const fact: Fact = { id, kind, label, text }
  const source = safeHttpUrl(v.source)
  if (source) fact.source = source
  if (typeof v.signal === "string" && ["hiring", "expansion", "renovation", "new-offering", "recently-founded"].includes(v.signal)) {
    fact.signal = v.signal as SignalKind
  }
  return fact
}

export function safeHttpUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 2048) return undefined
  try {
    const url = new URL(value)
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return undefined
    return url.href
  } catch {
    return undefined
  }
}

function parseClaim(raw: unknown, ids: Set<string>, max: number = STRATEGY_LIMITS.claim): Claim | null {
  if (!raw || typeof raw !== "object") return null
  const v = raw as Record<string, unknown>
  const text = str(v.text, max)
  if (!text) return null
  const facts = Array.isArray(v.facts) ? [...new Set(v.facts.filter((f): f is string => typeof f === "string" && ids.has(f)))].slice(0, 6) : []
  let basis: Basis = v.basis === "edited" ? "edited" : v.basis === "fact" ? "fact" : "assumption"
  // A fact-based claim must cite at least one fact that exists.
  if (basis === "fact" && facts.length === 0) basis = "assumption"
  return { text, basis, facts: basis === "edited" ? [] : facts }
}

function strings(value: unknown, count: number, max: number): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    const s = str(item, max)
    if (s && !out.includes(s)) out.push(s)
    if (out.length >= count) break
  }
  return out
}

/** Scenes that fit in 15 seconds: whole seconds, at least 2 each; scenes past the limit are dropped. */
export function fitScenes(raw: unknown): VideoScene[] {
  if (!Array.isArray(raw)) return []
  const scenes: VideoScene[] = []
  let total = 0
  for (const item of raw.slice(0, STRATEGY_LIMITS.scenes)) {
    if (!item || typeof item !== "object") continue
    const v = item as Record<string, unknown>
    const seconds = Math.round(Number(v.seconds))
    const visual = str(v.visual, STRATEGY_LIMITS.visual)
    const voiceover = str(v.voiceover, STRATEGY_LIMITS.voiceover)
    if (!Number.isFinite(seconds) || seconds < STRATEGY_LIMITS.sceneMinSeconds || !visual) continue
    if (total + seconds > STRATEGY_LIMITS.videoSeconds) break
    total += seconds
    scenes.push({ seconds, visual, voiceover })
  }
  return scenes
}

export const videoSeconds = (scenes: VideoScene[]) => scenes.reduce((sum, s) => sum + s.seconds, 0)

/**
 * Parses a stored or generated strategy. Keeps what fits, trims what is too
 * long, drops the rest; returns null if an essential part is missing.
 */
export function parseSalesStrategy(value: unknown): SalesStrategy | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const v = value as Record<string, unknown>

  const facts: Fact[] = []
  const seen = new Set<string>()
  for (const raw of Array.isArray(v.facts) ? v.facts.slice(0, STRATEGY_LIMITS.facts) : []) {
    const fact = parseFact(raw)
    if (fact && !seen.has(fact.id)) {
      seen.add(fact.id)
      facts.push(fact)
    }
  }
  const ids = new Set(facts.map((f) => f.id))

  const whyCustomer = parseClaim(v.whyCustomer, ids)
  const offerRaw = (v.offer ?? {}) as Record<string, unknown>
  const service = str(offerRaw.service, STRATEGY_LIMITS.service)
  const offerReason = parseClaim(offerRaw.reason, ids)
  const angle = parseClaim(v.angle, ids)
  const valueProposition = parseClaim(v.valueProposition, ids)
  const painPoints = (Array.isArray(v.painPoints) ? v.painPoints : [])
    .map((p) => parseClaim(p, ids))
    .filter((p): p is Claim => p !== null)
    .slice(0, STRATEGY_LIMITS.painPoints)

  const channelRaw = (v.channel ?? {}) as Record<string, unknown>
  const channel = (CHANNELS as readonly unknown[]).includes(channelRaw.channel) ? (channelRaw.channel as Channel) : null
  const emailRaw = (v.email ?? {}) as Record<string, unknown>
  const subject = str(emailRaw.subject, STRATEGY_LIMITS.subject)
  const body = cleanMultiline(emailRaw.body, STRATEGY_LIMITS.body)
  const imageRaw = (v.imageBrief ?? {}) as Record<string, unknown>
  const scenes = fitScenes((v.video as Record<string, unknown> | undefined)?.scenes)
  const callToAction = str(v.callToAction, STRATEGY_LIMITS.callToAction)
  const languageRaw = (v.language ?? {}) as Record<string, unknown>
  const code = typeof languageRaw.code === "string" && /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(languageRaw.code) ? languageRaw.code : "en"

  if (!whyCustomer || !service || !offerReason || !angle || !valueProposition || !channel || !subject || !body || !callToAction || scenes.length === 0) {
    return null
  }

  const concept = str(imageRaw.concept, STRATEGY_LIMITS.imageField)
  if (!concept) return null

  const strategy: SalesStrategy = {
    version: STRATEGY_VERSION,
    language: { code, name: str(languageRaw.name, 40) || code },
    facts,
    whyCustomer,
    offer: { service, reason: offerReason },
    angle,
    painPoints,
    valueProposition,
    channel: { channel, reason: str(channelRaw.reason, STRATEGY_LIMITS.reason) },
    email: { subject, body },
    imageBrief: {
      concept,
      scene: str(imageRaw.scene, STRATEGY_LIMITS.imageField),
      onImageText: str(imageRaw.onImageText, STRATEGY_LIMITS.onImageText),
      style: str(imageRaw.style, STRATEGY_LIMITS.imageField),
      avoid: strings(imageRaw.avoid, STRATEGY_LIMITS.avoid, STRATEGY_LIMITS.avoidItem),
    },
    video: { scenes },
    callToAction,
    assumptions: strings(v.assumptions, STRATEGY_LIMITS.assumptions, STRATEGY_LIMITS.assumption),
    notes: strings(v.notes, STRATEGY_LIMITS.notes, STRATEGY_LIMITS.note),
    edited: Array.isArray(v.edited) ? EDITABLE_FIELDS.filter((f) => (v.edited as unknown[]).includes(f)) : [],
  }
  // Recipients are only ever facts: an address that isn't one is dropped.
  const to = channelTarget(channelRaw.to, channelRaw.toFact, facts)
  if (to) Object.assign(strategy.channel, to)
  const emailTo = channelTarget(emailRaw.to, emailRaw.toFact, facts)
  if (emailTo && /@/.test(emailTo.to)) {
    strategy.email.to = emailTo.to
    strategy.email.toFact = emailTo.toFact
  }
  return strategy
}

function channelTarget(to: unknown, toFact: unknown, facts: Fact[]): { to: string; toFact: string } | null {
  if (typeof to !== "string" || typeof toFact !== "string") return null
  const fact = facts.find((f) => f.id === toFact)
  if (!fact) return null
  if (fact.text !== to && fact.source !== to) return null
  return { to, toFact }
}
