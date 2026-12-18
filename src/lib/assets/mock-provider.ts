import { AgencyError, type AgencyStage, type LeadVideoRequest, type MediaGenerationProvider, type VideoStatusReport, type VideoSubmission } from "./provider"

const STAGES: Exclude<AgencyStage, "SUCCEEDED" | "FAILED">[] = ["QUEUED", "SELLER_ONBOARDING", "BUYER_BRAND", "RENDERING"]
const MOCK_ID = /^mock_([0-9a-f]{32})_([0-9a-z]{1,12})(?:_([a-z]))?$/

/**
 * How a mock video ends, to try every path without the Agency:
 * - success: walks the stages, then gives placeholder links.
 * - quota: the create is refused with 409 LEAD_VIDEO_QUOTA_EXCEEDED; the same key sent again
 *   answers FAILED with that code.
 * - seller-unauthorized / onboarding-failed: fails during seller
 *   onboarding with SELLER_UNAUTHORIZED / SELLER_ONBOARDING_FAILED.
 * - missing-files: answers SUCCEEDED without a video.
 * - stale: stays at RENDERING and never finishes.
 */
export const MOCK_OUTCOMES = ["success", "quota", "seller-unauthorized", "onboarding-failed", "missing-files", "stale"] as const
export type MockOutcome = (typeof MOCK_OUTCOMES)[number]
export const isMockOutcome = (v: unknown): v is MockOutcome => typeof v === "string" && (MOCK_OUTCOMES as readonly string[]).includes(v)
const LETTER: Record<MockOutcome, string> = { success: "s", quota: "q", "seller-unauthorized": "u", "onboarding-failed": "o", "missing-files": "m", stale: "t" }
const OUTCOME_OF = Object.fromEntries(Object.entries(LETTER).map(([k, v]) => [v, k])) as Record<string, MockOutcome>

/** The body as the Agency compares it for a replayed key: services sorted, email lower-case. */
function canonical(r: LeadVideoRequest): string {
  return JSON.stringify({
    rep: { email: r.rep.email.trim().toLowerCase(), name: r.rep.name.trim() },
    seller: { ...r.seller, services: [...r.seller.services].map((s) => s.trim()).sort() },
    lead: r.lead,
    language: r.language,
  })
}

/** The Agency's request validation, as far as Radar's body goes. */
function valid(r: LeadVideoRequest): boolean {
  const s = r.seller
  return (
    typeof r.rep?.email === "string" && r.rep.email.includes("@") &&
    typeof s?.companyName === "string" && s.companyName.trim().length > 0 &&
    typeof s.website === "string" && s.website.trim().length > 0 &&
    Array.isArray(s.services) && s.services.length <= 40 && s.services.every((x) => typeof x === "string" && x.trim().length > 0 && x.length <= 200) &&
    typeof r.lead?.externalId === "string" && r.lead.externalId.length > 0
  )
}

/**
 * The default provider: walks through the Agency's stages on a timer and
 * "finishes" with placeholder links on the reserved .example domain. No
 * network, nothing is rendered, nothing is paid for. The request id carries
 * when it started and how it ends, so status answers need no memory and
 * survive restarts. Like the Agency: the same idempotency key with the same
 * body gives back the same request, a different body is refused (409), and
 * every status answer signs fresh MP4 and thumbnail links (valid one hour).
 */
export class MockMediaProvider implements MediaGenerationProvider {
  readonly id = "mock" as const
  readonly simulated = true
  private readonly seen = new Map<string, { requestId: string; body: string }>()
  private readonly options: { stepMs?: number; now?: () => number; outcome?: MockOutcome }

  constructor(options: { stepMs?: number; now?: () => number; outcome?: MockOutcome } = {}) {
    this.options = options
  }

  private get step() {
    return Math.max(this.options.stepMs ?? 4000, 1)
  }

  private now() {
    return (this.options.now ?? Date.now)()
  }

  async createLeadVideo(request: LeadVideoRequest): Promise<VideoSubmission> {
    const key = request.idempotencyKey.replace(/-/g, "").toLowerCase()
    if (!/^[0-9a-f]{32}$/.test(key) || !valid(request)) throw new AgencyError("rejected", 400, "VALIDATION_ERROR")
    const body = canonical(request)
    const outcome = this.options.outcome ?? "success"
    const known = this.seen.get(key)
    if (known) {
      if (known.body !== body) throw new AgencyError("rejected", 409, "IDEMPOTENCY_KEY_REUSED")
      const r = await this.getLeadVideo(known.requestId)
      return { requestId: known.requestId, status: r.status, stage: r.stage, errorCode: r.errorCode, error: r.error }
    }
    const requestId = `mock_${key}_${this.now().toString(36)}_${LETTER[outcome]}`
    this.seen.set(key, { requestId, body })
    if (outcome === "quota") throw new AgencyError("rejected", 409, "LEAD_VIDEO_QUOTA_EXCEEDED")
    return { requestId, status: "QUEUED", stage: "QUEUED", errorCode: null, error: null }
  }

  async getLeadVideo(requestId: string): Promise<VideoStatusReport> {
    const m = MOCK_ID.exec(requestId)
    if (!m) throw new AgencyError("unavailable", 404, "LEAD_VIDEO_NOT_FOUND")
    const outcome = OUTCOME_OF[m[3] ?? "s"] ?? "success"
    const now = this.now()
    const index = Math.max(0, Math.floor((now - parseInt(m[2], 36)) / this.step))
    const base = { video: null, missingFiles: false, errorCode: null, error: null }
    if (outcome === "quota") return { ...base, status: "FAILED", stage: "FAILED", errorCode: "LEAD_VIDEO_QUOTA_EXCEEDED", error: "Lead-video quota exceeded" }
    if ((outcome === "seller-unauthorized" || outcome === "onboarding-failed") && index >= 2) {
      const errorCode = outcome === "seller-unauthorized" ? "SELLER_UNAUTHORIZED" : "SELLER_ONBOARDING_FAILED"
      return { ...base, status: "FAILED", stage: "FAILED", errorCode, error: "Simulated failure: no video was made." }
    }
    if (index < STAGES.length || outcome === "stale") {
      const stage = STAGES[Math.min(index, STAGES.length - 1)]
      return { ...base, status: stage === "QUEUED" ? "QUEUED" : "RUNNING", stage }
    }
    if (outcome === "missing-files") return { ...base, status: "SUCCEEDED", stage: "SUCCEEDED", missingFiles: true }
    const expires = Math.floor(now / 1000) + 3600
    return {
      ...base,
      status: "SUCCEEDED",
      stage: "SUCCEEDED",
      video: {
        mp4Url: `https://media.shlau.example/mock/${m[1]}.mp4?expires=${expires}`,
        shareUrl: `https://share.shlau.example/v/${m[1]}`,
        thumbnailUrl: `https://media.shlau.example/mock/${m[1]}.jpg?expires=${expires}`,
      },
    }
  }
}
