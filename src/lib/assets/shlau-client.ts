import "server-only"

import {
  AgencyError,
  createFailureKind,
  type LeadVideoRequest,
  type MediaGenerationProvider,
  parseAgencyErrorBody,
  parseStatusReport,
  parseSubmission,
  REQUEST_ID,
  type VideoStatusReport,
  type VideoSubmission,
} from "./provider"

const PATH = "/api/partner/v1/lead-videos"
const MAX_BODY = 64 * 1024

export type ShlauBaseUrl = { ok: true; origin: string; local: boolean } | { ok: false; reason: string }

/**
 * SHLAU_API_BASE_URL, checked: https (the origin Shlau Agency gives its
 * authorized partners), or http only for a development server on localhost. No
 * path, user name or password. Never echoed back in errors.
 */
export function parseShlauBaseUrl(raw: string | undefined): ShlauBaseUrl {
  if (!raw?.trim()) return { ok: false, reason: "SHLAU_API_BASE_URL is not set" }
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return { ok: false, reason: "SHLAU_API_BASE_URL is not a URL" }
  }
  if (url.username || url.password || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) {
    return { ok: false, reason: "SHLAU_API_BASE_URL must be an origin only" }
  }
  const local = url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1")
  if (url.protocol !== "https:" && !local) return { ok: false, reason: "SHLAU_API_BASE_URL must use https" }
  return { ok: true, origin: url.origin, local }
}

type Fetch = typeof globalThis.fetch

/** The outcome of `checkConnection`: codes only, no answer text and no key. */
export type AgencyConnectionCheck = {
  reachable: boolean
  authenticated: boolean
  httpStatus: number | null
  code: string | null
  result: "authenticated" | "key-rejected" | "partner-disabled" | "unexpected-answer" | "unreachable" | "not-configured"
}

/**
 * The Shlau Agency partner API. Server-side only: the API key is sent in the
 * Authorization header and nowhere else, never logged, never put in an
 * error. Redirects are refused (they could carry the header elsewhere),
 * answers over 64 KB are refused, and every call has a timeout.
 */
export class ShlauAgencyClient implements MediaGenerationProvider {
  readonly id = "shlau" as const
  readonly simulated = false
  private readonly origin: string
  private readonly local: boolean
  private readonly apiKey: string
  private readonly fetch: Fetch
  private readonly timeoutMs: number

  constructor(options: { baseUrl: string; apiKey: string; fetch?: Fetch; timeoutMs?: number }) {
    const base = parseShlauBaseUrl(options.baseUrl)
    if (!base.ok || !options.apiKey?.trim()) throw new AgencyError("not-configured")
    this.origin = base.origin
    this.local = base.local
    this.apiKey = options.apiKey.trim()
    this.fetch = options.fetch ?? globalThis.fetch
    this.timeoutMs = options.timeoutMs ?? 15_000
  }

  /** One HTTP call. Throws `failure` when there's no HTTP answer (network, timeout, too large). */
  private async call(method: "GET" | "POST", path: string, body: unknown, signal: AbortSignal | undefined, failure: "unconfirmed" | "unavailable") {
    const timeout = AbortSignal.timeout(this.timeoutMs)
    let res: Response
    try {
      res = await this.fetch(this.origin + path, {
        method,
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "error",
        cache: "no-store",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      })
    } catch {
      throw new AgencyError(failure)
    }
    let json: unknown = null
    try {
      const declared = Number(res.headers.get("content-length") ?? 0)
      if (declared > MAX_BODY) throw new Error("too large")
      const text = await readCapped(res, MAX_BODY)
      json = text ? JSON.parse(text) : null
    } catch {
      json = undefined // not JSON, or too large
    }
    return { status: res.status, json }
  }

  /**
   * POST the request. Requests are idempotent per key, so the same request
   * sent again after a lost answer gets the same requestId back. A 2xx answer may already say FAILED (a replay
   * of a refused request); the caller handles that.
   */
  async createLeadVideo(request: LeadVideoRequest, options: { signal?: AbortSignal } = {}): Promise<VideoSubmission> {
    const { status, json } = await this.call("POST", PATH, request, options.signal, "unconfirmed")
    if (status >= 200 && status < 300) {
      const submission = parseSubmission(json, { secrets: [this.apiKey] })
      // A 2xx we can't read may still have started a video.
      if (!submission) throw new AgencyError("unconfirmed", status)
      return submission
    }
    const code = parseAgencyErrorBody(json)
    throw new AgencyError(createFailureKind(status, code), status, code)
  }

  /**
   * Checks the connection and the key without creating anything: GETs a
   * random request id that can't exist: 404 LEAD_VIDEO_NOT_FOUND means the
   * key was accepted, and 401 PARTNER_UNAUTHORIZED that it wasn't. A read: no video, no cost,
   * no quota or rate-limit use. Returns codes only, never the answer's text.
   */
  async checkConnection(options: { signal?: AbortSignal } = {}): Promise<AgencyConnectionCheck> {
    let status: number
    let json: unknown
    try {
      ;({ status, json } = await this.call("GET", `${PATH}/${crypto.randomUUID()}`, undefined, options.signal, "unavailable"))
    } catch {
      return { reachable: false, authenticated: false, httpStatus: null, code: null, result: "unreachable" }
    }
    const code = parseAgencyErrorBody(json)
    const accepted = (status === 404 && code === "LEAD_VIDEO_NOT_FOUND") || (status === 400 && code === "VALIDATION_ERROR")
    const result: AgencyConnectionCheck["result"] = accepted
      ? "authenticated"
      : status === 401 || status === 403
        ? "key-rejected"
        : status === 503 && code === "PARTNER_DISABLED"
          ? "partner-disabled"
          : "unexpected-answer"
    return { reachable: true, authenticated: accepted, httpStatus: status, code: code ?? null, result }
  }

  /** GET the request's status; signed MP4 and thumbnail links are fresh on every answer. */
  async getLeadVideo(requestId: string, options: { signal?: AbortSignal } = {}): Promise<VideoStatusReport> {
    if (!REQUEST_ID.test(requestId)) throw new AgencyError("invalid-response")
    const { status, json } = await this.call("GET", `${PATH}/${encodeURIComponent(requestId)}`, undefined, options.signal, "unavailable")
    if (status !== 200) throw new AgencyError("unavailable", status, parseAgencyErrorBody(json))
    const report = parseStatusReport(json, { allowLocalHttp: this.local, secrets: [this.apiKey] })
    if (!report) throw new AgencyError("invalid-response", status)
    return report
  }
}

async function readCapped(res: Response, max: number): Promise<string> {
  if (!res.body) return ""
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel().catch(() => {})
      throw new Error("too large")
    }
    chunks.push(value)
  }
  return new TextDecoder().decode(Buffer.concat(chunks))
}
