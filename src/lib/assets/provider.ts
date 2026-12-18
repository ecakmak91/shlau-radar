/**
 * The Shlau Agency lead video contract, and the provider interface both the
 * mock and the real client implement. Pure: safe to import in the browser
 * (stage labels) and in tests. Only the fields of the partner API are used:
 * POST /api/partner/v1/lead-videos and GET /api/partner/v1/lead-videos/:id
 * both answer { requestId, status, stage, sellerResolution, video, error,
 * errorCode }; refusals answer { error: { code, message } }.
 */

export const AGENCY_STATUSES = ["QUEUED", "RUNNING", "SUCCEEDED", "FAILED"] as const
export type AgencyStatus = (typeof AGENCY_STATUSES)[number]

export const AGENCY_STAGES = ["QUEUED", "SELLER_ONBOARDING", "BUYER_BRAND", "RENDERING", "SUCCEEDED", "FAILED"] as const
export type AgencyStage = (typeof AGENCY_STAGES)[number]

export const VIDEO_LANGUAGES = ["en", "de", "tr"] as const
export type VideoLanguage = (typeof VIDEO_LANGUAGES)[number]
export const VIDEO_LANGUAGE_LABELS: Record<VideoLanguage, string> = { en: "English", de: "German", tr: "Turkish" }
export const isVideoLanguage = (v: unknown): v is VideoLanguage => typeof v === "string" && (VIDEO_LANGUAGES as readonly string[]).includes(v)

/**
 * The request body, as the partner API takes it. A resend with the same
 * idempotency key must carry the same body, byte for byte.
 * No callbackUrl: Radar polls.
 */
export type LeadVideoRequest = {
  idempotencyKey: string
  rep: { email: string; name: string }
  seller: { companyName: string; website: string; services: string[] }
  lead: {
    externalId: string
    name: string
    website: string | null
    category: string | null
    countryCode: string | null
    city: string | null
    opportunityReason: string | null
  }
  language: VideoLanguage
}

/**
 * The answer to a create. Usually QUEUED; a replayed key answers with the
 * request's current state, which can already be FAILED (for example a
 * partner quota refusal) or further along.
 */
export type VideoSubmission = { requestId: string; status: AgencyStatus; stage: AgencyStage; errorCode: string | null; error: string | null }
export type VideoLinks = { mp4Url: string; shareUrl: string; thumbnailUrl: string | null }
/**
 * A status answer. video is set only for SUCCEEDED with usable links;
 * missingFiles marks a SUCCEEDED answer without them (the Agency couldn't
 * sign the MP4 or has no share link), which is retried, never stored.
 */
export type VideoStatusReport = {
  status: AgencyStatus
  stage: AgencyStage
  video: VideoLinks | null
  missingFiles: boolean
  errorCode: string | null
  error: string | null
}

export type MediaProviderId = "mock" | "shlau"

/**
 * Makes personalised lead videos. Implementations: the mock (default, no
 * network, nothing rendered) and the Shlau Agency partner API.
 */
export interface MediaGenerationProvider {
  readonly id: MediaProviderId
  readonly simulated: boolean
  createLeadVideo(request: LeadVideoRequest, options?: { signal?: AbortSignal }): Promise<VideoSubmission>
  getLeadVideo(requestId: string, options?: { signal?: AbortSignal }): Promise<VideoStatusReport>
}

/**
 * Why a call didn't give a usable answer:
 * - rejected: the Agency refused the create (400, 401, 403, 404, 409, …);
 *   no video is being made. Final.
 * - retry-later: the Agency turned the create away before reading it (429
 *   RATE_LIMITED, 503 PARTNER_DISABLED); nothing was made, and sending the
 *   same request again later is safe.
 * - unconfirmed: no usable answer to a create (network, timeout, 5xx); the
 *   request may exist. Sending it again with the same key and body returns
 *   it, never a second video.
 * - unavailable: a status call got no usable answer; try again later.
 * - invalid-response: the answer didn't match the contract.
 * - not-configured: the live provider is selected but not set up.
 * code is the Agency's error code when it sent one (checked, never free
 * text). Messages are fixed strings: never a response body, URL or credential.
 */
export type AgencyErrorKind = "rejected" | "retry-later" | "unconfirmed" | "unavailable" | "invalid-response" | "not-configured"
export class AgencyError extends Error {
  readonly kind: AgencyErrorKind
  readonly httpStatus: number | null
  readonly code: string | null
  constructor(kind: AgencyErrorKind, httpStatus: number | null = null, code: string | null = null) {
    super(`Shlau Agency: ${kind}${httpStatus ? ` (HTTP ${httpStatus})` : ""}${code ? ` ${code}` : ""}`)
    this.name = "AgencyError"
    this.kind = kind
    this.httpStatus = httpStatus
    this.code = code
  }
}

/* --------------------------------------------------------- error codes */

/** An Agency error code: upper-case letters, digits and underscores. */
const ERROR_CODE = /^[A-Z][A-Z0-9_]{1,63}$/
export const agencyErrorCode = (v: unknown): string | null => (typeof v === "string" && ERROR_CODE.test(v) ? v : null)

/** The code of a refusal body, { error: { code, message } }, or null. The message is never used. */
export function parseAgencyErrorBody(body: unknown): string | null {
  const v = record(body)
  return agencyErrorCode(record(v?.error)?.code)
}

/**
 * What the rep reads for each documented Agency error code: what happened
 * and what to do. Unknown codes fall back to the caller's own message.
 */
export const AGENCY_ERROR_MESSAGES: Record<string, string> = {
  VALIDATION_ERROR: "Shlau Agency couldn’t read the request, so no video was made. Check your profile details and try again.",
  SELLER_WEBSITE_INVALID: "Shlau Agency couldn’t use your website address, so no video was made. Check it in your profile.",
  SELLER_UNAUTHORIZED:
    "Shlau Agency already has a company for your website, and your sign-in email isn’t one of its members. Ask that company’s Shlau owner to add your email, then try again.",
  LEAD_VIDEO_QUOTA_EXCEEDED: "Shlau Agency’s video limit is used up for now (for Radar or for your company), so no video was made. Try again tomorrow.",
  IDEMPOTENCY_KEY_REUSED: "Shlau Agency already has a different request under this video’s id, so nothing new was made. Generate a new video.",
  PARTNER_UNAUTHORIZED: "Shlau Agency didn’t accept this server’s partner key, so no video was made. Ask your admin to check the video setup.",
  RATE_LIMITED: "Shlau Agency is busy and didn’t take the request yet. Nothing was made. Send it again in a minute.",
  PARTNER_DISABLED: "Shlau Agency isn’t taking video requests right now. Nothing was made. Send it again later.",
  LEAD_VIDEO_NOT_FOUND: "Shlau Agency doesn’t know this video. Generate a new one.",
  SELLER_ONBOARDING_FAILED: "Shlau Agency couldn’t build your business profile from your website. Check that your website loads, then try again.",
  LEAD_VIDEO_PREPARE_FAILED: "Shlau Agency couldn’t prepare this video. Try again later.",
  LEAD_VIDEO_MISSING_ARTIFACT: "Shlau Agency finished the video but didn’t deliver its file. Generate a new one.",
  LEAD_VIDEO_STALE: "Shlau Agency stopped this video because it took too long. Generate a new one.",
  COMPANY_NOT_FOUND: "Shlau Agency couldn’t find your company. Try again later.",
}

export const agencyErrorMessage = (code: string | null | undefined, fallback: string): string => (code && AGENCY_ERROR_MESSAGES[code]) || fallback

/**
 * How a refused create is handled, from its HTTP status and code. Refusals
 * the Agency documents as made before anything is stored are retry-later;
 * the rest of 4xx are final; anything else may have created the request.
 */
export function createFailureKind(httpStatus: number, code: string | null): "rejected" | "retry-later" | "unconfirmed" {
  if (httpStatus === 429) return "retry-later"
  if (httpStatus === 503 && code === "PARTNER_DISABLED") return "retry-later"
  if ([400, 401, 403, 404, 405, 409, 410, 413, 415, 422].includes(httpStatus)) return "rejected"
  return "unconfirmed"
}

/* ------------------------------------------------------------- statuses */

export type AssetStatus = "pending" | "queued" | "processing" | "succeeded" | "failed" | "cancelled"

export const ASSET_STATUS_OF: Record<AgencyStatus, Exclude<AssetStatus, "pending" | "cancelled">> = {
  QUEUED: "queued",
  RUNNING: "processing",
  SUCCEEDED: "succeeded",
  FAILED: "failed",
}

const ORDER: Record<AssetStatus, number> = { pending: 0, queued: 1, processing: 2, succeeded: 3, failed: 3, cancelled: 3 }

/** The status to store: the Agency's, mapped, but never a step back from what's stored. */
export function nextAssetStatus(current: AssetStatus, reported: AgencyStatus): AssetStatus {
  const next = ASSET_STATUS_OF[reported]
  return ORDER[next] < ORDER[current] ? current : next
}

/** The steps shown while a video is made, in order. FAILED isn't a step. */
export const VIDEO_STEPS: { stage: Exclude<AgencyStage, "FAILED">; label: string }[] = [
  { stage: "QUEUED", label: "Queued" },
  { stage: "SELLER_ONBOARDING", label: "Preparing your business profile" },
  { stage: "BUYER_BRAND", label: "Researching the target business" },
  { stage: "RENDERING", label: "Rendering personalized video" },
  { stage: "SUCCEEDED", label: "Video ready" },
]

/** Index of the current step (0–4), from the Agency's stage and the stored status. */
export function videoStepIndex(stage: AgencyStage | null, status: AssetStatus): number {
  if (status === "succeeded") return 4
  const i = VIDEO_STEPS.findIndex((s) => s.stage === stage)
  return i >= 0 ? Math.min(i, 3) : 0
}

/* ----------------------------------------------------------- validation */

/** The Agency's request id: a short opaque token (also checked by the database). */
export const REQUEST_ID = /^[A-Za-z0-9._:-]{1,200}$/

const HOST_HTTPS = /^https:\/\/[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?(\/|\?|#|$)/
const HOST_LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:[0-9]{1,5})?(\/|\?|#|$)/
 
const UNSAFE = /[\s\u0000-\u001f\u007f<>"\\`]/

/**
 * A media link the app may store and show: https with a plain host name (no
 * user:password@), at most 2048 characters. Plain http only for a local
 * Agency (localhost), and only when allowLocalHttp is set. The same rule as
 * the database's is_media_url.
 */
export function safeMediaUrl(value: unknown, allowLocalHttp = false): string | null {
  if (typeof value !== "string") return null
  const url = value.trim()
  if (!url || url.length > 2048 || UNSAFE.test(url)) return null
  if (!HOST_HTTPS.test(url) && !(allowLocalHttp && HOST_LOCAL.test(url))) return null
  try {
    const parsed = new URL(url)
    if (parsed.username || parsed.password) return null
  } catch {
    return null
  }
  return url
}

const isStatus = (v: unknown): v is AgencyStatus => typeof v === "string" && (AGENCY_STATUSES as readonly string[]).includes(v)
const isStage = (v: unknown): v is AgencyStage => typeof v === "string" && (AGENCY_STAGES as readonly string[]).includes(v)
const record = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null)

/** The 202 answer to a create, or null when it doesn't match the contract. sellerResolution and video aren't used. */
export function parseSubmission(body: unknown, options: { secrets?: string[] } = {}): VideoSubmission | null {
  const v = record(body)
  if (!v) return null
  if (typeof v.requestId !== "string" || !REQUEST_ID.test(v.requestId)) return null
  if (!isStatus(v.status) || !isStage(v.stage)) return null
  const failed = v.status === "FAILED"
  return {
    requestId: v.requestId,
    status: v.status,
    stage: v.stage,
    errorCode: failed ? agencyErrorCode(v.errorCode) : null,
    error: failed ? sanitizeAgencyError(v.error, options.secrets) : null,
  }
}

/**
 * A status answer, or null when it doesn't match the contract. A SUCCEEDED
 * answer whose video is missing, or whose mp4Url or shareUrl isn't a safe
 * link, comes back with video null and missingFiles set (the caller retries
 * and never stores it as ready); thumbnailUrl is kept only when valid. The
 * error of a FAILED answer is cleaned (sanitizeAgencyError), and its code
 * kept when it has the documented shape.
 */
export function parseStatusReport(body: unknown, options: { allowLocalHttp?: boolean; secrets?: string[] } = {}): VideoStatusReport | null {
  const v = record(body)
  if (!v || !isStatus(v.status) || !isStage(v.stage)) return null
  let video: VideoLinks | null = null
  if (v.status === "SUCCEEDED") {
    const raw = record(v.video)
    const mp4Url = safeMediaUrl(raw?.mp4Url, options.allowLocalHttp)
    const shareUrl = safeMediaUrl(raw?.shareUrl, options.allowLocalHttp)
    if (mp4Url && shareUrl) video = { mp4Url, shareUrl, thumbnailUrl: safeMediaUrl(raw?.thumbnailUrl, options.allowLocalHttp) }
  }
  const failed = v.status === "FAILED"
  return {
    status: v.status,
    stage: v.stage,
    video,
    missingFiles: v.status === "SUCCEEDED" && !video,
    errorCode: failed ? agencyErrorCode(v.errorCode) : null,
    error: failed ? sanitizeAgencyError(v.error, options.secrets) : null,
  }
}

/**
 * The Agency's error text, safe to store and show: plain text, one line, at
 * most 300 characters, with links, tokens and the given secrets removed.
 * Null when there's nothing usable (the caller shows its own message).
 */
export function sanitizeAgencyError(value: unknown, secrets: string[] = []): string | null {
  if (typeof value !== "string") return null
  let text = value
  for (const secret of secrets) if (secret && secret.length >= 6) text = text.split(secret).join("[removed]")
  text = text
    .replace(/[\u0000-\u001f\u007f]+/g, " ")  
    .replace(/<[^>]*>/g, " ")
    .replace(/\b(bearer|basic)\s+\S+/gi, "[removed]")
    .replace(/\b(api[_-]?key|token|secret|password|authorization)\b\s*[:=]\s*\S+/gi, "[removed]")
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, "[removed]")
    .replace(/\b(?:https?|ftp):\/\/\S+/gi, "[link removed]")
    .replace(/\s+/g, " ")
    .trim()
  if (!text) return null
  return text.length > 300 ? `${text.slice(0, 299).trimEnd()}…` : text
}
