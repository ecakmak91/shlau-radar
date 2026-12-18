/**
 * Puts a video's share link into the rep's email draft. Pure.
 *
 * - The share link, never the raw MP4 link.
 * - Nothing else in the draft changes: the link goes in its own paragraph
 *   above the sign-off ("Best regards," …), or at the end when there's none.
 * - No duplicates: a draft that already has this link is left alone, and a
 *   link to an older video of the same lead is swapped for the new one.
 */
import type { StrategyEdits } from "@/lib/strategy/check"
import { type SalesStrategy, STRATEGY_LIMITS } from "@/lib/strategy/schema"

const LINE: Record<"en" | "de" | "tr", (url: string) => string> = {
  en: (url) => `I made a short video for you: ${url}`,
  de: (url) => `Ich habe ein kurzes Video für Sie gemacht: ${url}`,
  tr: (url) => `Sizin için kısa bir video hazırladım: ${url}`,
}

const SIGN_OFF =
  /^(best|kind|warm|many thanks|thanks|thank you|regards|cheers|sincerely|yours|saygılarımla|saygılar|sevgiler|teşekkürler|iyi çalışmalar|mit freundlichen grüßen|freundliche grüße|viele grüße|beste grüße|liebe grüße|herzliche grüße|danke)\b/i

export type LinkInsert = { ok: true; body: string; changed: boolean } | { ok: false; reason: "too-long" }

export function insertVideoLink(body: string, shareUrl: string, languageCode: string, olderLinks: string[] = [], max: number = STRATEGY_LIMITS.body): LinkInsert {
  if (body.includes(shareUrl)) return { ok: true, body, changed: false }
  for (const old of olderLinks) {
    if (old && old !== shareUrl && body.includes(old)) {
      const swapped = body.split(old).join(shareUrl)
      return swapped.length > max ? { ok: false, reason: "too-long" } : { ok: true, body: swapped, changed: true }
    }
  }
  const lang = (languageCode.toLowerCase().split("-")[0] as keyof typeof LINE) in LINE ? (languageCode.toLowerCase().split("-")[0] as keyof typeof LINE) : "en"
  const line = LINE[lang](shareUrl)
  const paragraphs = body.replace(/\r\n?/g, "\n").trimEnd().split(/\n{2,}/)
  const last = paragraphs[paragraphs.length - 1] ?? ""
  const lastLines = last.split("\n")
  const isSignOff = paragraphs.length >= 2 && lastLines.length <= 4 && (SIGN_OFF.test(lastLines[0].trim()) || /,\s*$/.test(lastLines[0]))
  const next = isSignOff ? [...paragraphs.slice(0, -1), line, last].join("\n\n") : [...paragraphs.filter(Boolean), line].join("\n\n")
  return next.length > max ? { ok: false, reason: "too-long" } : { ok: true, body: next, changed: true }
}

/** The edit form's values for a strategy as it stands, with the given overrides. */
export function editsOf(s: SalesStrategy, overrides: Partial<StrategyEdits> = {}): StrategyEdits {
  return {
    angle: s.angle.text,
    valueProposition: s.valueProposition.text,
    callToAction: s.callToAction,
    emailSubject: s.email.subject,
    emailBody: s.email.body,
    imageConcept: s.imageBrief.concept,
    imageScene: s.imageBrief.scene,
    imageText: s.imageBrief.onImageText,
    imageStyle: s.imageBrief.style,
    sceneVisual: s.video.scenes.map((x) => x.visual),
    sceneVoiceover: s.video.scenes.map((x) => x.voiceover),
    ...overrides,
  }
}
