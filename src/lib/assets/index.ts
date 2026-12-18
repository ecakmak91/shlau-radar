import "server-only"

import { isMockOutcome, MockMediaProvider, type MockOutcome } from "./mock-provider"
import { AgencyError, type MediaGenerationProvider, type MediaProviderId } from "./provider"
import { parseShlauBaseUrl, ShlauAgencyClient } from "./shlau-client"
import { liveChoice } from "@/lib/live"

/**
 * The configured media provider, chosen on the server by
 * MEDIA_GENERATION_PROVIDER: "mock" (the default) or "shlau".
 *
 * Shlau needs SHLAU_API_BASE_URL and SHLAU_PARTNER_API_KEY (a secret),
 * which Shlau Agency issues to authorized partners. SHLAU_PARTNER_WEBHOOK_SECRET is reserved for webhooks and not read
 * yet. MOCK_VIDEO_STEP_MS sets how long each mock stage takes, and
 * MOCK_VIDEO_OUTCOME how mock videos end (success, the default; quota,
 * seller-unauthorized, onboarding-failed, missing-files or stale).
 * Shlau is used only for reps in LIVE_TEST_EMAILS (src/lib/live.ts).
 */
export function getMediaGenerationProvider(email: string | null): MediaGenerationProvider {
  return mediaProviderFor(mediaSimulated(email) ? "mock" : "shlau")
}

/** The provider an asset was made with, to poll it (whatever the current setting). */
export function mediaProviderFor(id: MediaProviderId): MediaGenerationProvider {
  if (id === "shlau") {
    const base = parseShlauBaseUrl(process.env.SHLAU_API_BASE_URL)
    const key = process.env.SHLAU_PARTNER_API_KEY?.trim()
    if (!base.ok || !key) {
      console.error("[video] shlau not configured:", base.ok ? "SHLAU_PARTNER_API_KEY is not set" : base.reason)
      return UNCONFIGURED
    }
    return new ShlauAgencyClient({ baseUrl: base.origin, apiKey: key })
  }
  const step = Number(process.env.MOCK_VIDEO_STEP_MS ?? 4000)
  const stepMs = Number.isFinite(step) ? Math.min(Math.max(step, 500), 60_000) : 4000
  const raw = process.env.MOCK_VIDEO_OUTCOME?.trim().toLowerCase()
  const outcome: MockOutcome = isMockOutcome(raw) ? raw : "success"
  const setup = `${stepMs}:${outcome}`
  if (!mock || mockSetup !== setup) {
    mock = new MockMediaProvider({ stepMs, outcome })
    mockSetup = setup
  }
  return mock
}

/** Whether this rep's videos are simulated: Shlau only for reps in LIVE_TEST_EMAILS. */
export const mediaSimulated = (email: string | null) => !liveChoice(process.env.MEDIA_GENERATION_PROVIDER, "shlau", email)

/**
 * Per rep: new videos per UTC day (1 while live videos are tested), and
 * videos in progress at once. The database enforces both
 * (lead_video_daily_limit()). Shlau Agency may apply limits of its own.
 */
export const DAILY_VIDEO_LIMIT = 1
export const ACTIVE_VIDEO_LIMIT = 1
/** Times one request may be sent (the first try and resends with the same key). */
export const VIDEO_SEND_LIMIT = 3

// One mock per server, so a resend with the same key gets the same request id.
let mock: MockMediaProvider | null = null
let mockSetup = ""

const UNCONFIGURED: MediaGenerationProvider = {
  id: "shlau",
  simulated: false,
  async createLeadVideo(): Promise<never> {
    throw new AgencyError("not-configured")
  },
  async getLeadVideo(): Promise<never> {
    throw new AgencyError("not-configured")
  },
}

/** Whether the provider can be used: the mock always, Shlau once its URL and key are set. */
export function mediaConfigured(id: MediaProviderId): boolean {
  if (id === "mock") return true
  return parseShlauBaseUrl(process.env.SHLAU_API_BASE_URL).ok && Boolean(process.env.SHLAU_PARTNER_API_KEY?.trim())
}
