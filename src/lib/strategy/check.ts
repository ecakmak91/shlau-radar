/**
 * Turns a provider's draft (a model's tool call, or the mock's) into a
 * SalesStrategy that keeps the rules, whatever the draft says:
 *
 *  - A point is "fact" only if it cites facts that exist; otherwise it's an
 *    assumption. A "fact" point with a number none of its facts contain is
 *    demoted to an assumption.
 *  - Buying intent (hiring, a new branch, a renovation, ...) is only claimed
 *    when a fact shows that kind of signal; sentences that claim it anyway
 *    are removed, everywhere, including the email.
 *  - Email addresses, phone numbers and web addresses that aren't verified
 *    facts (or the rep's own website) are removed.
 *  - The offer is one of the rep's own services.
 *  - The channel is one the facts support, and recipients are set here from
 *    the facts, never from the draft.
 *
 * Every change is listed in notes, in plain words. Pure.
 */

import { cleanText } from "@/lib/analysis/schema"
import { SIGNAL_LABELS, type SignalKind } from "@/lib/enrichment/schema"

import { allowedContacts, availableChannels, type StrategyContext, signalKindsIn, unverifiedContacts, verifiedSignalKinds } from "./facts"
import {
  type Basis,
  CHANNELS,
  type Channel,
  type Claim,
  cleanMultiline,
  EDITABLE_FIELDS,
  type EditableField,
  type Fact,
  fitScenes,
  parseSalesStrategy,
  type SalesStrategy,
  STRATEGY_LIMITS,
  STRATEGY_VERSION,
} from "./schema"

export class StrategyRejectedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "StrategyRejectedError"
  }
}

type Counters = { intent: Set<SignalKind>; contacts: number; demoted: number }

const sentences = (text: string) => text.split(/(?<=[.!?…])\s+/u)

export function languageOf(code: string | undefined): { code: string; name: string } {
  const c = code && /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(code) ? code : "en"
  try {
    return { code: c, name: new Intl.DisplayNames(["en"], { type: "language" }).of(c) ?? c }
  } catch {
    return { code: c, name: c }
  }
}

export function checkStrategy(draft: unknown, ctx: StrategyContext, facts: Fact[]): SalesStrategy {
  if (!draft || typeof draft !== "object" || Array.isArray(draft)) throw new StrategyRejectedError("empty draft")
  const d = draft as Record<string, unknown>
  const byId = new Map(facts.map((f) => [f.id, f]))
  const verified = verifiedSignalKinds(facts)
  const allowed = allowedContacts(facts, ctx.rep)
  const counters: Counters = { intent: new Set(), contacts: 0, demoted: 0 }

  /** A sentence that claims intent the facts don't show, or carries an unverified contact, goes. */
  const cleanSentence = (s: string): string | null => {
    const claimed = signalKindsIn(s).filter((k) => !verified.has(k))
    if (claimed.length) {
      claimed.forEach((k) => counters.intent.add(k))
      return null
    }
    const bad = unverifiedContacts(s, allowed)
    if (bad.length) {
      counters.contacts += bad.length
      return null
    }
    return s
  }
  const cleanProse = (value: unknown, max: number) =>
    sentences(cleanText(value, max))
      .map(cleanSentence)
      .filter((s): s is string => Boolean(s))
      .join(" ")
      .trim()
  const cleanBody = (value: unknown) =>
    cleanMultiline(value, STRATEGY_LIMITS.body)
      .split("\n")
      .map((line) => (line ? sentences(line).map(cleanSentence).filter(Boolean).join(" ") : line))
      .join("\n")
  /** Short fields (subject, on-image text): an unverified contact or intent empties them. */
  const cleanShort = (value: unknown, max: number) => {
    const s = cleanText(value, max)
    return s && cleanSentence(s) ? s : ""
  }

  const claim = (raw: unknown, fallback: Claim): Claim => {
    const v = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>
    const text = cleanProse(v.text, STRATEGY_LIMITS.claim)
    if (!text) return fallback
    const cited = Array.isArray(v.facts) ? [...new Set(v.facts.filter((f): f is string => typeof f === "string" && byId.has(f.trim().toUpperCase())).map((f) => f.trim().toUpperCase()))] : []
    let basis: Basis = cited.length ? "fact" : "assumption"
    if (basis === "fact") {
      // A number the cited facts don't contain wasn't taken from them.
      const factText = cited.map((id) => byId.get(id)!.text).join(" ")
      const numbers = text.match(/\d+(?:[.,]\d+)?/g) ?? []
      if (numbers.some((n) => !factText.includes(n))) {
        basis = "assumption"
        counters.demoted++
      }
    }
    return { text, basis, facts: basis === "fact" ? cited : [] }
  }

  const { lead, rep } = ctx
  const listedAs = facts.find((f) => f.label === "Listed as")
  const serviceFacts = facts.filter((f) => f.label === "Service you sell")

  // The offer: one of the rep's own services.
  const offerRaw = (d.offer ?? {}) as Record<string, unknown>
  const wanted = cleanText(offerRaw.service, STRATEGY_LIMITS.service).toLocaleLowerCase("en")
  const service =
    rep.services.find((s) => s.toLocaleLowerCase("en") === wanted) ??
    rep.services.find((s) => wanted && (s.toLocaleLowerCase("en").includes(wanted) || wanted.includes(s.toLocaleLowerCase("en")))) ??
    rep.services.find((s) => lead.matchedServices.includes(s)) ??
    rep.services[0]
  if (!service) throw new StrategyRejectedError("the rep has no services")
  const notes: string[] = []
  if (!wanted || service.toLocaleLowerCase("en") !== wanted) {
    if (wanted) notes.push("The suggested offer wasn’t one of your services, so your closest service is shown instead.")
  }
  const serviceFact = serviceFacts.find((f) => f.text === service)

  const fallbackWhy: Claim = {
    text: `${lead.businessName} is listed as ${listedAs?.text ?? lead.industry}, and you sell ${service}.`,
    basis: "fact",
    facts: [listedAs?.id, serviceFact?.id].filter((x): x is string => Boolean(x)),
  }
  const fallbackGeneric = (text: string): Claim => ({ text, basis: "assumption", facts: [] })

  const whyCustomer = claim(d.whyCustomer, fallbackWhy)
  const reason = claim(offerRaw.reason, fallbackGeneric(`${service} is the service of yours that fits a ${lead.industry.toLocaleLowerCase("en")} business best.`))
  const angle = claim(d.angle, fallbackGeneric(`Lead with what ${service} changes for a business like ${lead.businessName}.`))
  const valueProposition = claim(d.valueProposition, fallbackGeneric(`${rep.companyName} can take ${service} off their plate.`))
  const painPoints = (Array.isArray(d.painPoints) ? d.painPoints : [])
    .slice(0, STRATEGY_LIMITS.painPoints + 2)
    .map((p) => claim(p, { text: "", basis: "assumption", facts: [] }))
    .filter((p) => p.text)
    .slice(0, STRATEGY_LIMITS.painPoints)

  // The channel: one the facts support; the recipient comes from the facts.
  const options = availableChannels(facts)
  const channelRaw = (d.channel ?? {}) as Record<string, unknown>
  const asked = (CHANNELS as readonly unknown[]).includes(channelRaw.channel) ? (channelRaw.channel as Channel) : null
  const chosen = options.find((o) => o.channel === asked) ?? options[0]
  if (asked && chosen.channel !== asked) notes.push(`The suggested channel (${asked}) has no verified contact, so ${chosen.channel === "find-contact" ? "you’ll need to find a contact first" : `${chosen.channel} is suggested instead`}.`)
  const channelReason = cleanProse(channelRaw.reason, STRATEGY_LIMITS.reason) || defaultChannelReason(chosen.channel)
  const emailOption = options.find((o) => o.channel === "email")

  const emailRaw = (d.email ?? {}) as Record<string, unknown>
  const subject = cleanShort(emailRaw.subject, STRATEGY_LIMITS.subject) || `${service} for ${lead.businessName}`
  const body = cleanBody(emailRaw.body)

  const imageRaw = (d.imageBrief ?? {}) as Record<string, unknown>
  const videoRaw = (d.video ?? {}) as Record<string, unknown>
  const scenes = fitScenes(
    (Array.isArray(videoRaw.scenes) ? videoRaw.scenes : []).map((s: unknown) => {
      const v = (s && typeof s === "object" ? s : {}) as Record<string, unknown>
      return { seconds: v.seconds, visual: cleanProse(v.visual, STRATEGY_LIMITS.visual), voiceover: cleanProse(v.voiceover, STRATEGY_LIMITS.voiceover) }
    }),
  )
  const asList = Array.isArray(d.assumptions) ? d.assumptions : []
  const assumptions = asList.map((a) => cleanProse(a, STRATEGY_LIMITS.assumption)).filter(Boolean)

  if (counters.intent.size) {
    const kinds = [...counters.intent].map((k) => SIGNAL_LABELS[k].toLocaleLowerCase("en")).join(", ")
    notes.push(`Removed statements about buying intent no fact shows (${kinds}).`)
  }
  if (counters.contacts) notes.push(`Removed ${counters.contacts} contact detail${counters.contacts === 1 ? "" : "s"} that aren’t verified.`)
  if (counters.demoted) notes.push(`${counters.demoted} point${counters.demoted === 1 ? "" : "s"} used numbers the facts don’t contain, so ${counters.demoted === 1 ? "it is" : "they are"} marked as assumption.`)
  if (!emailOption) notes.push("No verified email address: find one yourself, or use the draft on their contact page.")
  if (!verified.size) notes.push("No buying signal was found, so the plan doesn’t claim one.")

  const strategy = parseSalesStrategy({
    version: STRATEGY_VERSION,
    language: languageOf(typeof d.languageCode === "string" ? d.languageCode : rep.language?.code),
    facts,
    whyCustomer,
    offer: { service, reason },
    angle,
    painPoints,
    valueProposition,
    channel: { channel: chosen.channel, reason: channelReason, to: chosen.to, toFact: chosen.toFact },
    email: { subject, body, to: emailOption?.to, toFact: emailOption?.toFact },
    imageBrief: {
      concept: cleanProse(imageRaw.concept, STRATEGY_LIMITS.imageField),
      scene: cleanProse(imageRaw.scene, STRATEGY_LIMITS.imageField),
      onImageText: cleanShort(imageRaw.onImageText, STRATEGY_LIMITS.onImageText),
      style: cleanProse(imageRaw.style, STRATEGY_LIMITS.imageField),
      avoid: Array.isArray(imageRaw.avoid) ? imageRaw.avoid : [],
    },
    video: { scenes },
    callToAction: cleanProse(d.callToAction, STRATEGY_LIMITS.callToAction),
    assumptions,
    notes,
    edited: [],
  })
  if (!strategy) throw new StrategyRejectedError("the draft is missing a required part")
  return strategy
}

function defaultChannelReason(channel: Channel) {
  switch (channel) {
    case "email":
      return "Their business email address is listed."
    case "phone":
      return "Their phone number is listed; there is no business email address."
    case "contact-form":
      return "Their website has a contact page."
    case "visit":
      return "Only their address is known."
    case "find-contact":
      return "No phone number, email address or address is known."
  }
}

/* ----------------------------------------------------------------- edits */

/** Form fields the rep can rewrite, by name. */
export type StrategyEdits = {
  angle: string
  valueProposition: string
  callToAction: string
  emailSubject: string
  emailBody: string
  imageConcept: string
  imageScene: string
  imageText: string
  imageStyle: string
  sceneVisual: string[]
  sceneVoiceover: string[]
}

export type EditResult = { ok: true; strategy: SalesStrategy; changed: EditableField[] } | { ok: false; errors: Partial<Record<keyof StrategyEdits, string>> }

const FIELD_MAX: Record<Exclude<keyof StrategyEdits, "sceneVisual" | "sceneVoiceover">, [number, string]> = {
  angle: [STRATEGY_LIMITS.claim, "sales angle"],
  valueProposition: [STRATEGY_LIMITS.claim, "value proposition"],
  callToAction: [STRATEGY_LIMITS.callToAction, "call to action"],
  emailSubject: [STRATEGY_LIMITS.subject, "subject"],
  emailBody: [STRATEGY_LIMITS.body, "email"],
  imageConcept: [STRATEGY_LIMITS.imageField, "image concept"],
  imageScene: [STRATEGY_LIMITS.imageField, "scene"],
  imageText: [STRATEGY_LIMITS.onImageText, "text on the image"],
  imageStyle: [STRATEGY_LIMITS.imageField, "style"],
}
const REQUIRED = new Set<keyof StrategyEdits>(["angle", "valueProposition", "callToAction", "emailSubject", "emailBody", "imageConcept"])

/**
 * The rep's rewrite of the editable parts. What they change is theirs:
 * claims become "edited" (no longer the AI's, no longer citing facts).
 * Scene lengths stay as generated so the script still fits 15 seconds.
 */
export function applyEdits(current: SalesStrategy, edits: StrategyEdits): EditResult {
  const errors: Partial<Record<keyof StrategyEdits, string>> = {}
  const value = {} as Record<keyof typeof FIELD_MAX, string>
  for (const key of Object.keys(FIELD_MAX) as (keyof typeof FIELD_MAX)[]) {
    const [max, label] = FIELD_MAX[key]
    const raw = edits[key] ?? ""
    if (raw.trim().length > max) errors[key] = `Use ${max} characters or fewer.`
    value[key] = key === "emailBody" ? cleanMultiline(raw, max) : cleanText(raw, max)
    if (!errors[key] && REQUIRED.has(key) && !value[key]) errors[key] = `Enter the ${label}.`
  }
  const scenes = current.video.scenes.map((scene, i) => {
    const visual = cleanText(edits.sceneVisual[i] ?? "", STRATEGY_LIMITS.visual)
    const voiceover = cleanText(edits.sceneVoiceover[i] ?? "", STRATEGY_LIMITS.voiceover)
    if ((edits.sceneVisual[i] ?? "").trim().length > STRATEGY_LIMITS.visual || (edits.sceneVoiceover[i] ?? "").trim().length > STRATEGY_LIMITS.voiceover) {
      errors.sceneVisual = `Keep each scene to ${STRATEGY_LIMITS.visual} characters or fewer.`
    } else if (!visual) errors.sceneVisual = "Describe what each scene shows."
    return { seconds: scene.seconds, visual, voiceover }
  })
  if (Object.keys(errors).length) return { ok: false, errors }

  const next: SalesStrategy = structuredClone(current)
  const changed = new Set<EditableField>(current.edited)
  const edit = (c: Claim, text: string): Claim => (c.text === text ? c : { text, basis: "edited", facts: [] })
  const mark = (field: EditableField, differs: boolean) => differs && changed.add(field)

  next.angle = edit(current.angle, value.angle)
  mark("angle", next.angle !== current.angle)
  next.valueProposition = edit(current.valueProposition, value.valueProposition)
  mark("valueProposition", next.valueProposition !== current.valueProposition)
  next.callToAction = value.callToAction
  mark("callToAction", value.callToAction !== current.callToAction)
  next.email = { ...current.email, subject: value.emailSubject, body: value.emailBody }
  mark("email", value.emailSubject !== current.email.subject || value.emailBody !== current.email.body)
  next.imageBrief = { ...current.imageBrief, concept: value.imageConcept, scene: value.imageScene, onImageText: value.imageText, style: value.imageStyle }
  mark(
    "imageBrief",
    value.imageConcept !== current.imageBrief.concept || value.imageScene !== current.imageBrief.scene || value.imageText !== current.imageBrief.onImageText || value.imageStyle !== current.imageBrief.style,
  )
  next.video = { scenes }
  mark("video", scenes.some((s, i) => s.visual !== current.video.scenes[i].visual || s.voiceover !== current.video.scenes[i].voiceover))

  next.edited = EDITABLE_FIELDS.filter((f) => changed.has(f))
  const parsed = parseSalesStrategy(next)
  if (!parsed) return { ok: false, errors: { angle: "Something went wrong. Reload the page and try again." } }
  return { ok: true, strategy: parsed, changed: [...changed].filter((f) => !current.edited.includes(f)) }
}

/**
 * A new strategy with the rep's rewritten parts carried over from the
 * previous one, so preparing again doesn't throw their work away.
 */
export function carryEdits(previous: SalesStrategy, next: SalesStrategy): SalesStrategy {
  if (!previous.edited.length) return next
  const out: SalesStrategy = structuredClone(next)
  for (const field of previous.edited) {
    if (field === "angle") out.angle = previous.angle
    if (field === "valueProposition") out.valueProposition = previous.valueProposition
    if (field === "callToAction") out.callToAction = previous.callToAction
    if (field === "email") out.email = { ...out.email, subject: previous.email.subject, body: previous.email.body }
    if (field === "imageBrief") out.imageBrief = previous.imageBrief
    if (field === "video") out.video = previous.video
  }
  out.edited = [...previous.edited]
  out.notes = [...out.notes, "Kept the parts you rewrote last time."].slice(0, STRATEGY_LIMITS.notes)
  return parseSalesStrategy(out) ?? next
}
