/**
 * Personalised lead videos with no network: every Shlau Agency answer is a
 * hand-written Response from a stand-in fetch, and the mock runs on a fake
 * clock. No request leaves the machine.
 */
import assert from "node:assert/strict"
import { afterEach, describe, test } from "node:test"

import { editsOf, insertVideoLink } from "@/lib/assets/email-link"
import { DAILY_VIDEO_LIMIT, getMediaGenerationProvider, mediaConfigured, mediaProviderFor } from "@/lib/assets/index"
import { MockMediaProvider, type MockOutcome } from "@/lib/assets/mock-provider"
import {
  AGENCY_ERROR_MESSAGES,
  AGENCY_STAGES,
  AgencyError,
  agencyErrorMessage,
  type AgencyStatus,
  ASSET_STATUS_OF,
  createFailureKind,
  nextAssetStatus,
  parseAgencyErrorBody,
  parseStatusReport,
  parseSubmission,
  safeMediaUrl,
  sanitizeAgencyError,
  VIDEO_STEPS,
  videoStepIndex,
} from "@/lib/assets/provider"
import { buildVideoRequest, defaultVideoLanguage, missingSellerInfo, parseStoredRequest, videoServices, videoWebsite, withIdempotencyKey } from "@/lib/assets/request"
import { parseShlauBaseUrl, ShlauAgencyClient } from "@/lib/assets/shlau-client"
import { toStoredVideo, VIDEO_DEADLINE_MS } from "@/lib/assets/stored"
import { applyEdits, checkStrategy } from "@/lib/strategy/check"
import { buildFacts, type StrategyContext } from "@/lib/strategy/facts"
import { MockSalesStrategyProvider } from "@/lib/strategy/mock-provider"

/* --------------------------------------------------------------- fixtures */

const KEY = "unit-test-partner-key-not-real-0000"
const BASE = "https://partner.agency.example"
const ASSET = "3f1c2a7e-8b4d-4c1a-9e2f-6d5b4a3c2e1f"

const seller = {
  repName: "Elif Arslan",
  repEmail: "elif@kalkansigorta.example",
  companyName: "Kalkan Sigorta",
  website: "https://kalkansigorta.example",
  services: ["Business insurance for restaurants", "Liability insurance", "Business insurance for restaurants"],
}
const lead = {
  id: "0b6e1f4a-2c3d-4e5f-8a9b-1c2d3e4f5a6b",
  businessName: "Lokanta Deniz",
  website: "https://lokantadeniz.example",
  category: "Restaurants",
  countryCode: "TR",
  city: null,
  opportunityReason: "A family restaurant opening a second branch.",
}
const request = withIdempotencyKey(ASSET, buildVideoRequest(seller, lead, "tr"))

type Call = { url: string; init: RequestInit }
function fakeFetch(answers: (Response | Error | ((call: Call) => Response | Promise<Response>))[]) {
  const calls: Call[] = []
  const fn = (async (url: string | URL, init: RequestInit = {}) => {
    const call = { url: String(url), init }
    calls.push(call)
    const next = answers.shift()
    if (!next) throw new Error("unexpected request")
    if (next instanceof Error) throw next
    return typeof next === "function" ? next(call) : next
  }) as typeof fetch
  return { fn, calls }
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const client = (f: typeof fetch, baseUrl = BASE) => new ShlauAgencyClient({ baseUrl, apiKey: KEY, fetch: f, timeoutMs: 200 })

/** Runs fn and returns the AgencyError it throws. */
async function agencyError(fn: () => Promise<unknown>): Promise<AgencyError> {
  try {
    await fn()
  } catch (e) {
    assert.ok(e instanceof AgencyError, `expected AgencyError, got ${e}`)
    assert.ok(!e.message.includes(KEY), "the key never appears in an error")
    return e
  }
  assert.fail("expected an error")
}

/* --------------------------------------------------------------- contract */

describe("Agency statuses and stages", () => {
  test("every status maps to an asset status, and status never moves back", () => {
    assert.deepEqual(ASSET_STATUS_OF, { QUEUED: "queued", RUNNING: "processing", SUCCEEDED: "succeeded", FAILED: "failed" })
    assert.equal(nextAssetStatus("pending", "QUEUED"), "queued")
    assert.equal(nextAssetStatus("queued", "RUNNING"), "processing")
    assert.equal(nextAssetStatus("processing", "QUEUED"), "processing", "a late QUEUED doesn't move it back")
    assert.equal(nextAssetStatus("processing", "SUCCEEDED"), "succeeded")
    assert.equal(nextAssetStatus("queued", "FAILED"), "failed")
  })

  test("every stage has a human step, in order, with no percentages", () => {
    assert.deepEqual(
      VIDEO_STEPS.map((s) => s.label),
      ["Queued", "Preparing your business profile", "Researching the target business", "Rendering personalized video", "Video ready"],
    )
    const at = (stage: (typeof AGENCY_STAGES)[number], status: "queued" | "processing" | "succeeded" | "failed") => videoStepIndex(stage, status)
    assert.equal(at("QUEUED", "queued"), 0)
    assert.equal(at("SELLER_ONBOARDING", "processing"), 1)
    assert.equal(at("BUYER_BRAND", "processing"), 2)
    assert.equal(at("RENDERING", "processing"), 3)
    assert.equal(at("SUCCEEDED", "succeeded"), 4)
    assert.equal(at("SUCCEEDED", "processing"), 3, "ready only once the video is stored")
    assert.equal(at("FAILED", "failed"), 0)
    assert.ok(VIDEO_STEPS.every((s) => !/%|\d/.test(s.label)))
  })

  test("the 202 answer is checked; sellerResolution (null on create) and video aren't used", () => {
    const id = "6f1d2c3b-4a59-4e8f-9d7c-1b2a3c4d5e6f"
    const answer = { requestId: id, status: "QUEUED", stage: "QUEUED", sellerResolution: null, video: null, error: null, errorCode: null }
    assert.deepEqual(parseSubmission(answer), { requestId: id, status: "QUEUED", stage: "QUEUED", errorCode: null, error: null })
    assert.deepEqual(
      parseSubmission({ ...answer, status: "FAILED", stage: "FAILED", errorCode: "LEAD_VIDEO_QUOTA_EXCEEDED", error: "Lead-video quota exceeded" }),
      { requestId: id, status: "FAILED", stage: "FAILED", errorCode: "LEAD_VIDEO_QUOTA_EXCEEDED", error: "Lead-video quota exceeded" },
      "a replayed key can answer FAILED",
    )
    assert.equal(parseSubmission({ ...answer, status: "FAILED", stage: "FAILED", errorCode: "<script>" })?.errorCode, null, "only a code-shaped errorCode is kept")
    for (const bad of [null, [], {}, { requestId: "", status: "QUEUED", stage: "QUEUED" }, { requestId: "a/b", status: "QUEUED", stage: "QUEUED" }, { requestId: "x", status: "DONE", stage: "QUEUED" }, { requestId: "x", status: "QUEUED", stage: "UPLOADING" }, { requestId: "x".repeat(201), status: "QUEUED", stage: "QUEUED" }]) {
      assert.equal(parseSubmission(bad), null, JSON.stringify(bad).slice(0, 60))
    }
  })
})

describe("media links", () => {
  test("https with a plain host only; http only for a local Agency when allowed", () => {
    for (const ok of ["https://share.agency.example/v/abc", "https://cdn.agency.example:8443/x.mp4?sig=1", "https://a.example"]) assert.equal(safeMediaUrl(ok), ok)
    for (const bad of [
      "http://share.agency.example/v/abc",
      "javascript:alert(1)",
      "data:video/mp4;base64,AAAA",
      "https://user:pw@share.agency.example/v",
      "https://share.agency.example/v/a b",
      'https://share.agency.example/"onload',
      "//share.agency.example/v",
      "https://-bad.example/",
      `https://share.agency.example/${"a".repeat(2050)}`,
      42,
      null,
    ]) {
      assert.equal(safeMediaUrl(bad), null, String(bad).slice(0, 50))
    }
    assert.equal(safeMediaUrl("http://localhost:4000/v/abc"), null)
    assert.equal(safeMediaUrl("http://localhost:4000/v/abc", true), "http://localhost:4000/v/abc")
    assert.equal(safeMediaUrl("http://127.0.0.1:4000/x.mp4", true), "http://127.0.0.1:4000/x.mp4")
    assert.equal(safeMediaUrl("http://example.com/x.mp4", true), null, "local http is for localhost only")
  })

  test("a SUCCEEDED answer needs valid MP4 and share links, or it's missing its files; a bad thumbnail is dropped", () => {
    const video = { mp4Url: "https://cdn.agency.example/v/1.mp4", shareUrl: "https://share.agency.example/v/1", thumbnailUrl: "https://cdn.agency.example/v/1.jpg" }
    assert.deepEqual(parseStatusReport({ status: "SUCCEEDED", stage: "SUCCEEDED", video, error: null, errorCode: null }), {
      status: "SUCCEEDED",
      stage: "SUCCEEDED",
      video,
      missingFiles: false,
      errorCode: null,
      error: null,
    })
    const missing = (v: unknown) => parseStatusReport({ status: "SUCCEEDED", stage: "SUCCEEDED", video: v })
    for (const [v, why] of [[null, "video null"], [undefined, "no video"], [{ ...video, shareUrl: "http://share.agency.example/v/1" }, "http share link"], [{ ...video, mp4Url: "javascript:x" }, "unsafe MP4 link"], [{ shareUrl: video.shareUrl }, "no MP4"]] as const) {
      const r = missing(v)
      assert.ok(r, why)
      assert.equal(r.video, null, why)
      assert.equal(r.missingFiles, true, why)
    }
    assert.equal(parseStatusReport({ status: "SUCCEEDED", stage: "SUCCEEDED", video: { ...video, thumbnailUrl: "ftp://x" } })?.video?.thumbnailUrl, null)
    assert.equal(parseStatusReport({ status: "RUNNING", stage: "RENDERING", video })?.video, null, "links only once it succeeded")
  })

  test("a FAILED answer's error is cleaned: no key, token, link or markup", () => {
    const report = parseStatusReport(
      { status: "FAILED", stage: "FAILED", error: `<b>Render failed</b> for key ${KEY}\nAuthorization: Bearer abc.def.ghi see https://internal.shlau/logs/1 api_key=xyz` },
      { secrets: [KEY] },
    )
    assert.ok(report)
    assert.equal(report.status, "FAILED")
    assert.ok(report.error)
    for (const leak of [KEY, "abc.def.ghi", "https://", "xyz", "<b>"]) assert.ok(!report.error.includes(leak), leak)
    assert.match(report.error, /^Render failed/)
    assert.equal(parseStatusReport({ status: "FAILED", stage: "FAILED", error: { code: 1 } })?.error, null, "only a string error is used")
    assert.equal(parseStatusReport({ status: "FAILED", stage: "FAILED", error: "x", errorCode: "SELLER_UNAUTHORIZED" })?.errorCode, "SELLER_UNAUTHORIZED")
    assert.equal(parseStatusReport({ status: "RUNNING", stage: "RENDERING", errorCode: "SELLER_UNAUTHORIZED" })?.errorCode, null, "codes only on FAILED")
    assert.equal(sanitizeAgencyError("render failed ".repeat(40))?.length, 300)
    assert.equal(sanitizeAgencyError("x".repeat(400)), "[removed]", "a long opaque token is removed")
  })
})

/* ---------------------------------------------------------------- request */

describe("the request shared with the Agency", () => {
  test("only documented fields, the asset id as idempotency key, services as a list of strings, no callbackUrl", () => {
    assert.deepEqual(Object.keys(request).sort(), ["idempotencyKey", "language", "lead", "rep", "seller"])
    assert.deepEqual(Object.keys(request.seller).sort(), ["companyName", "services", "website"])
    assert.deepEqual(Object.keys(request.lead).sort(), ["category", "city", "countryCode", "externalId", "name", "opportunityReason", "website"])
    assert.equal(request.idempotencyKey, ASSET)
    assert.equal(request.lead.externalId, lead.id)
    assert.deepEqual(request.seller.services, ["Business insurance for restaurants", "Liability insurance"], "in order, without repeats")
    assert.equal(request.seller.website, "https://kalkansigorta.example")
    assert.equal(request.language, "tr")
    assert.ok(JSON.stringify(request).length < 4000, "fits assets.prompt")
    const many = videoServices(Array.from({ length: 20 }, (_, i) => `Service ${i} ${"x".repeat(250)}`))
    assert.equal(many.length, 8)
    assert.ok(many.every((x) => x.length <= 200), "the Agency allows 200 characters a service")
  })

  test("the seller's website is required and must be a real http(s) site", () => {
    for (const ok of ["https://kalkansigorta.example", "http://www.kalkan.com.tr/", " https://kalkan.com/tr?x=1 "]) assert.equal(videoWebsite(ok), ok.trim(), ok)
    for (const bad of [null, "", "kalkan.com", "ftp://kalkan.com", "https://localhost", "https://10.0.0.1", "https://user:pw@kalkan.com", "https://kalkan .com", `https://${"a".repeat(500)}.com`]) {
      assert.equal(videoWebsite(bad), null, String(bad).slice(0, 40))
    }
    assert.deepEqual(missingSellerInfo({ ...seller, website: "kalkansigorta" }), ["your company website"])
  })

  test("missing seller details are named; a stored request reads back for a resend; an old-format request is never resent", () => {
    assert.deepEqual(missingSellerInfo(seller), [])
    assert.deepEqual(missingSellerInfo({ repName: " ", repEmail: "nope", companyName: null, website: null, services: [] }), [
      "your name",
      "your email address",
      "your company name",
      "your company website",
      "at least one service",
    ])
    const { idempotencyKey: _key, ...stored } = request
    assert.deepEqual(parseStoredRequest(JSON.stringify(stored)), stored)
    assert.equal(parseStoredRequest("{"), null)
    assert.equal(parseStoredRequest(JSON.stringify({ ...stored, language: "fr" })), null)
    assert.equal(parseStoredRequest(JSON.stringify({ ...stored, seller: { ...stored.seller, services: "Branding, Logos" } })), null, "services as one line")
    assert.equal(parseStoredRequest(JSON.stringify({ ...stored, seller: { ...stored.seller, website: null } })), null, "no website")
    assert.equal(parseStoredRequest(JSON.stringify({ ...stored, seller: { ...stored.seller, services: [] } })), null)
    assert.equal(defaultVideoLanguage("tr"), "tr")
    assert.equal(defaultVideoLanguage("de-AT"), "de")
    assert.equal(defaultVideoLanguage("fr"), "en")
  })
})

/* ----------------------------------------------------------------- client */

describe("Shlau Agency client (stand-in fetch)", () => {
  test("creates a video: POST to the documented path, bearer key, JSON body, no redirects", async () => {
    const f = fakeFetch([json(202, { requestId: "req_42", status: "QUEUED", stage: "QUEUED", sellerResolution: null, video: null, error: null, errorCode: null })])
    const sub = await client(f.fn).createLeadVideo(request)
    assert.deepEqual(sub, { requestId: "req_42", status: "QUEUED", stage: "QUEUED", errorCode: null, error: null })
    const [call] = f.calls
    assert.equal(call.url, `${BASE}/api/partner/v1/lead-videos`)
    assert.equal(call.init.method, "POST")
    assert.equal(call.init.redirect, "error")
    assert.equal((call.init.headers as Record<string, string>).authorization, `Bearer ${KEY}`)
    assert.deepEqual(JSON.parse(String(call.init.body)), request)
  })

  test("a refusal is final, with the Agency's code; a turn-away can be sent again; a lost or unreadable answer is unconfirmed", async () => {
    const refusal = (status: number, code: string) => json(status, { error: { code, message: `${code} with ${KEY}` } })
    for (const [status, code] of [
      [400, "VALIDATION_ERROR"],
      [400, "SELLER_WEBSITE_INVALID"],
      [401, "PARTNER_UNAUTHORIZED"],
      [403, "SELLER_UNAUTHORIZED"],
      [409, "LEAD_VIDEO_QUOTA_EXCEEDED"],
      [409, "IDEMPOTENCY_KEY_REUSED"],
      [404, "NOT_FOUND"],
    ] as const) {
      const e = await agencyError(() => client(fakeFetch([refusal(status, code)]).fn).createLeadVideo(request))
      assert.deepEqual([e.kind, e.httpStatus, e.code], ["rejected", status, code], code)
    }
    for (const answer of [refusal(429, "RATE_LIMITED"), refusal(503, "PARTNER_DISABLED"), json(429, {})]) {
      assert.equal((await agencyError(() => client(fakeFetch([answer]).fn).createLeadVideo(request))).kind, "retry-later")
    }
    for (const answer of [json(500, { error: { code: "INTERNAL", message: "x" } }), json(502, {}), json(503, {}), json(504, {}), json(202, { requestId: "x" }), new Response("<html>", { status: 202 }), new TypeError("fetch failed")]) {
      assert.equal((await agencyError(() => client(fakeFetch([answer]).fn).createLeadVideo(request))).kind, "unconfirmed")
    }
    const replay = await client(fakeFetch([json(202, { requestId: "req_9", status: "FAILED", stage: "FAILED", error: `quota for ${KEY}`, errorCode: "LEAD_VIDEO_QUOTA_EXCEEDED" })]).fn).createLeadVideo(request)
    assert.equal(replay.status, "FAILED", "a replayed refused request answers 202 FAILED")
    assert.equal(replay.errorCode, "LEAD_VIDEO_QUOTA_EXCEEDED")
    assert.ok(!replay.error?.includes(KEY), "the key is cleaned out of the error")
  })

  test("error codes: read only from the documented envelope, with a message for each documented one", () => {
    assert.equal(parseAgencyErrorBody({ error: { code: "RATE_LIMITED", message: "slow down" } }), "RATE_LIMITED")
    for (const bad of [null, "x", { error: "RATE_LIMITED" }, { error: { code: "rate limited" } }, { error: { code: 42 } }, { code: "RATE_LIMITED" }]) assert.equal(parseAgencyErrorBody(bad), null, JSON.stringify(bad))
    for (const code of ["VALIDATION_ERROR", "SELLER_WEBSITE_INVALID", "SELLER_UNAUTHORIZED", "LEAD_VIDEO_QUOTA_EXCEEDED", "IDEMPOTENCY_KEY_REUSED", "PARTNER_UNAUTHORIZED", "RATE_LIMITED", "PARTNER_DISABLED", "LEAD_VIDEO_NOT_FOUND", "SELLER_ONBOARDING_FAILED", "LEAD_VIDEO_PREPARE_FAILED", "LEAD_VIDEO_MISSING_ARTIFACT", "LEAD_VIDEO_STALE"]) {
      assert.ok(AGENCY_ERROR_MESSAGES[code], code)
    }
    assert.match(agencyErrorMessage("LEAD_VIDEO_QUOTA_EXCEEDED", "x"), /limit/)
    assert.equal(agencyErrorMessage("SOMETHING_NEW", "fallback"), "fallback")
    assert.equal(agencyErrorMessage(null, "fallback"), "fallback")
    assert.equal(createFailureKind(409, "LEAD_VIDEO_QUOTA_EXCEEDED"), "rejected", "the quota is a definite refusal")
    assert.equal(createFailureKind(503, null), "unconfirmed", "a 503 from a proxy may hide a stored request")
  })

  test("connection check: one GET of a random id, codes only, never the key", async () => {
    const refusal = (status: number, code: string) => json(status, { error: { code, message: `about ${KEY}` } })
    const cases: [Response | Error, string, boolean][] = [
      [refusal(404, "LEAD_VIDEO_NOT_FOUND"), "authenticated", true],
      [refusal(400, "VALIDATION_ERROR"), "authenticated", true],
      [refusal(401, "PARTNER_UNAUTHORIZED"), "key-rejected", false],
      [refusal(503, "PARTNER_DISABLED"), "partner-disabled", false],
      [new Response("<html>not found</html>", { status: 404 }), "unexpected-answer", false],
      [new TypeError("fetch failed"), "unreachable", false],
    ]
    for (const [answer, result, authenticated] of cases) {
      const f = fakeFetch([answer])
      const check = await client(f.fn).checkConnection()
      assert.equal(check.result, result)
      assert.equal(check.authenticated, authenticated)
      assert.ok(!JSON.stringify(check).includes(KEY), "the answer never carries the key")
      assert.equal(f.calls.length, 1)
      assert.equal(f.calls[0].init.method, "GET", "a read: never a POST")
      assert.match(f.calls[0].url, new RegExp(`^${BASE}/api/partner/v1/lead-videos/[0-9a-f-]{36}$`))
    }
  })

  test("a create that hangs times out as unconfirmed", async () => {
    const hang = (call: Call) =>
      new Promise<Response>((_, reject) => call.init.signal?.addEventListener("abort", () => reject(new DOMException("timeout", "TimeoutError"))))
    const e = await agencyError(() => client(fakeFetch([hang]).fn).createLeadVideo(request))
    assert.equal(e.kind, "unconfirmed")
  })

  test("polls status: every Agency status comes through; failures are temporary", async () => {
    const answers: [AgencyStatus, string][] = [["QUEUED", "QUEUED"], ["RUNNING", "SELLER_ONBOARDING"], ["RUNNING", "BUYER_BRAND"], ["RUNNING", "RENDERING"]]
    for (const [status, stage] of answers) {
      const f = fakeFetch([json(200, { status, stage })])
      const report = await client(f.fn).getLeadVideo("req_42")
      assert.deepEqual(report, { status, stage, video: null, missingFiles: false, errorCode: null, error: null })
      assert.equal(f.calls[0].url, `${BASE}/api/partner/v1/lead-videos/req_42`)
      assert.equal(f.calls[0].init.method, "GET")
    }
    const done = await client(fakeFetch([json(200, { status: "SUCCEEDED", stage: "SUCCEEDED", video: { mp4Url: "https://cdn.agency.example/1.mp4", shareUrl: "https://share.agency.example/v/1", thumbnailUrl: null } })]).fn).getLeadVideo("req_42")
    assert.equal(done.video?.shareUrl, "https://share.agency.example/v/1")
    const failed = await client(fakeFetch([json(200, { status: "FAILED", stage: "FAILED", error: "Brand assets missing", errorCode: "SELLER_ONBOARDING_FAILED" })]).fn).getLeadVideo("req_42")
    assert.equal(failed.error, "Brand assets missing")
    assert.equal(failed.errorCode, "SELLER_ONBOARDING_FAILED")
    const empty = await client(fakeFetch([json(200, { status: "SUCCEEDED", stage: "SUCCEEDED", video: null })]).fn).getLeadVideo("req_42")
    assert.deepEqual([empty.video, empty.missingFiles], [null, true], "SUCCEEDED without files is reported, not stored")

    for (const answer of [json(500, {}), json(404, { error: { code: "LEAD_VIDEO_NOT_FOUND", message: "x" } }), json(401, {}), json(429, {}), new TypeError("network")]) {
      assert.equal((await agencyError(() => client(fakeFetch([answer]).fn).getLeadVideo("req_42"))).kind, "unavailable")
    }
    for (const answer of [json(200, { status: "DONE" }), json(200, { status: "SUCCEEDED" }), new Response("not json", { status: 200 })]) {
      assert.equal((await agencyError(() => client(fakeFetch([answer]).fn).getLeadVideo("req_42"))).kind, "invalid-response")
    }
    assert.equal((await agencyError(() => client(fakeFetch([]).fn).getLeadVideo("../admin"))).kind, "invalid-response", "a bad id is never put in a URL")
  })

  test("an answer over 64 KB is refused", async () => {
    const big = new Response(JSON.stringify({ status: "QUEUED", stage: "QUEUED", pad: "x".repeat(70_000) }), { status: 200 })
    assert.equal((await agencyError(() => client(fakeFetch([big]).fn).getLeadVideo("req_42"))).kind, "invalid-response")
  })

  test("a local Agency may return local http links; production may not", async () => {
    const answer = () => json(200, { status: "SUCCEEDED", stage: "SUCCEEDED", video: { mp4Url: "http://localhost:4000/v/1.mp4", shareUrl: "http://localhost:4000/s/1", thumbnailUrl: null } })
    assert.equal((await client(fakeFetch([answer()]).fn, "http://localhost:4000").getLeadVideo("r1")).video?.mp4Url, "http://localhost:4000/v/1.mp4")
    assert.equal((await client(fakeFetch([answer()]).fn).getLeadVideo("r1")).missingFiles, true, "production never stores local http links")
  })

  test("the base URL must be an https origin, or http on localhost", () => {
    assert.deepEqual(parseShlauBaseUrl("https://partner.agency.example"), { ok: true, origin: "https://partner.agency.example", local: false })
    assert.deepEqual(parseShlauBaseUrl("http://localhost:4000"), { ok: true, origin: "http://localhost:4000", local: true })
    for (const bad of [undefined, "", "http://partner.agency.example", "https://u:p@partner.agency.example", "https://partner.agency.example/api", "nope"]) assert.equal(parseShlauBaseUrl(bad).ok, false, String(bad))
    assert.throws(() => new ShlauAgencyClient({ baseUrl: "http://partner.agency.example", apiKey: KEY }), AgencyError)
    assert.throws(() => new ShlauAgencyClient({ baseUrl: BASE, apiKey: " " }), AgencyError)
  })
})

/* ------------------------------------------------------------------- mock */

describe("mock provider", () => {
  test("walks every stage on its clock, then gives placeholder .example links, signed afresh on every answer", async () => {
    let now = 1_000_000
    const mock = new MockMediaProvider({ stepMs: 1000, now: () => now })
    const sub = await mock.createLeadVideo(request)
    assert.equal(sub.status, "QUEUED")
    const seen: string[] = []
    for (let i = 0; i < 5; i++) {
      const r = await mock.getLeadVideo(sub.requestId)
      seen.push(`${r.status}/${r.stage}`)
      now += 1000
    }
    assert.deepEqual(seen, ["QUEUED/QUEUED", "RUNNING/SELLER_ONBOARDING", "RUNNING/BUYER_BRAND", "RUNNING/RENDERING", "SUCCEEDED/SUCCEEDED"])
    const done = await mock.getLeadVideo(sub.requestId)
    assert.match(done.video!.shareUrl, /^https:\/\/share\.shlau\.example\/v\/[0-9a-f]{32}$/)
    assert.ok(safeMediaUrl(done.video!.mp4Url))
    now += 3_600_000
    const later = await mock.getLeadVideo(sub.requestId)
    assert.notEqual(later.video!.mp4Url, done.video!.mp4Url, "fresh signed MP4 link")
    assert.equal(later.video!.shareUrl, done.video!.shareUrl, "the share link never changes")
  })

  test("like the Agency: same key and body give the same request; another body is refused; the body is validated", async () => {
    let now = 5_000
    const mock = new MockMediaProvider({ stepMs: 1000, now: () => now })
    const a = await mock.createLeadVideo(request)
    now += 3000
    const again = await mock.createLeadVideo({ ...request, seller: { ...request.seller, services: [...request.seller.services].reverse() } })
    assert.equal(again.requestId, a.requestId, "service order doesn't make it a different request")
    assert.equal(again.stage, "RENDERING", "a replay answers the current state")
    const reused = await agencyError(() => mock.createLeadVideo({ ...request, language: "en" }))
    assert.deepEqual([reused.kind, reused.httpStatus, reused.code], ["rejected", 409, "IDEMPOTENCY_KEY_REUSED"])
    const legacy = { ...request, idempotencyKey: "1a1a1a1a-1a1a-4a1a-9a1a-1a1a1a1a1a1a", seller: { ...request.seller, services: "Branding" as unknown as string[] } }
    assert.equal((await agencyError(() => mock.createLeadVideo(legacy))).code, "VALIDATION_ERROR", "services as one line is refused")
    assert.equal((await agencyError(() => mock.getLeadVideo("req_from_elsewhere"))).kind, "unavailable")
  })

  test("every failure path can be simulated", async () => {
    let now = 5_000
    const key = (n: number) => `${n}a9a9a9a-9a9a-4a9a-9a9a-9a9a9a9a9a9a`
    const make = (outcome: MockOutcome) => new MockMediaProvider({ stepMs: 1000, now: () => now, outcome })

    const quota = make("quota")
    const q = await agencyError(() => quota.createLeadVideo({ ...request, idempotencyKey: key(1) }))
    assert.deepEqual([q.kind, q.httpStatus, q.code], ["rejected", 409, "LEAD_VIDEO_QUOTA_EXCEEDED"])
    const replay = await quota.createLeadVideo({ ...request, idempotencyKey: key(1) })
    assert.deepEqual([replay.status, replay.errorCode], ["FAILED", "LEAD_VIDEO_QUOTA_EXCEEDED"], "the same key answers 202 FAILED")

    for (const [outcome, code] of [["seller-unauthorized", "SELLER_UNAUTHORIZED"], ["onboarding-failed", "SELLER_ONBOARDING_FAILED"]] as const) {
      const p = make(outcome)
      const sub = await p.createLeadVideo({ ...request, idempotencyKey: key(2) })
      assert.equal((await p.getLeadVideo(sub.requestId)).status, "QUEUED")
      now += 2500
      const r = await p.getLeadVideo(sub.requestId)
      assert.deepEqual([r.status, r.errorCode], ["FAILED", code])
    }

    const missing = make("missing-files")
    const m = await missing.createLeadVideo({ ...request, idempotencyKey: key(3) })
    now += 10_000
    const r = await missing.getLeadVideo(m.requestId)
    assert.deepEqual([r.status, r.video, r.missingFiles], ["SUCCEEDED", null, true])

    const stale = make("stale")
    const st = await stale.createLeadVideo({ ...request, idempotencyKey: key(4) })
    now += 10 * 3_600_000
    assert.deepEqual([(await stale.getLeadVideo(st.requestId)).status, (await stale.getLeadVideo(st.requestId)).stage], ["RUNNING", "RENDERING"], "never finishes")
  })
})

describe("provider choice", () => {
  const saved = { ...process.env }
  afterEach(() => {
    for (const k of ["MEDIA_GENERATION_PROVIDER", "SHLAU_API_BASE_URL", "SHLAU_PARTNER_API_KEY", "LIVE_TEST_EMAILS"]) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  })

  test("1 video per rep per day while live videos are tested", () => {
    assert.equal(DAILY_VIDEO_LIMIT, 1)
  })

  test("mock by default; shlau only with an https URL and a key; unconfigured sends nothing", async () => {
    const LIVE = "live@kalkansigorta.example"
    process.env.LIVE_TEST_EMAILS = ` ${LIVE.toUpperCase()} , not-an-email`
    delete process.env.MEDIA_GENERATION_PROVIDER
    assert.equal(getMediaGenerationProvider(LIVE).id, "mock")
    process.env.MEDIA_GENERATION_PROVIDER = "shlau"
    assert.equal(getMediaGenerationProvider("other@kalkansigorta.example").id, "mock", "reps not on the live list stay mock")
    assert.equal(getMediaGenerationProvider(null).id, "mock")
    delete process.env.SHLAU_API_BASE_URL
    delete process.env.SHLAU_PARTNER_API_KEY
    assert.equal(mediaConfigured("shlau"), false)
    const unconfigured = getMediaGenerationProvider(LIVE)
    assert.equal(unconfigured.id, "shlau")
    assert.equal((await agencyError(() => unconfigured.createLeadVideo(request))).kind, "not-configured")
    process.env.SHLAU_API_BASE_URL = "http://partner.agency.example"
    process.env.SHLAU_PARTNER_API_KEY = KEY
    assert.equal(mediaConfigured("shlau"), false, "plain http to production is refused")
    process.env.SHLAU_API_BASE_URL = BASE
    assert.equal(mediaConfigured("shlau"), true)
    assert.ok(getMediaGenerationProvider(LIVE) instanceof ShlauAgencyClient)
    delete process.env.LIVE_TEST_EMAILS
    assert.equal(getMediaGenerationProvider(LIVE).id, "mock", "an empty live list means nobody is live")
    assert.equal(mediaProviderFor("mock").id, "mock", "mock videos keep polling the mock")
  })
})

/* ------------------------------------------------------------ stored rows */

describe("stored video state", () => {
  const row = {
    id: ASSET, lead_id: lead.id, provider: "shlau", status: "pending", external_job_id: null, external_stage: null, language: "tr",
    url: null, share_url: null, thumbnail_url: null, links_refreshed_at: null, error_message: null, submit_attempts: 1,
    submitted_at: "2026-12-17T10:00:00Z", created_at: "2026-12-17T10:00:00Z", completed_at: null,
  }
  test("a send in flight; unconfirmed after an error or 2 minutes with no outcome (persists across reloads)", () => {
    const t = Date.parse("2026-12-17T10:00:30Z")
    assert.equal(toStoredVideo(row, t).unconfirmed, false)
    assert.equal(toStoredVideo({ ...row, error_message: "Shlau Agency didn’t confirm the request." }, t).unconfirmed, true)
    const stuck = toStoredVideo(row, Date.parse("2026-12-17T10:02:01Z"))
    assert.equal(stuck.unconfirmed, true)
    assert.ok(stuck.error)
    assert.equal(stuck.sendsLeft, 2)
    assert.equal(stuck.simulated, false)
    assert.equal(toStoredVideo({ ...row, status: "processing", external_job_id: "req_1", external_stage: "RENDERING" }, t).stage, "RENDERING")
  })

  test("in progress past the deadline is overdue (the next poll ends it)", () => {
    const sent = Date.parse(row.submitted_at)
    const running = { ...row, status: "processing", external_job_id: "req_1" }
    assert.equal(toStoredVideo(running, sent + VIDEO_DEADLINE_MS - 1).overdue, false)
    assert.equal(toStoredVideo(running, sent + VIDEO_DEADLINE_MS).overdue, true)
    assert.equal(VIDEO_DEADLINE_MS, 150 * 60_000, "as the database's lead_video_deadline()")
  })

  test("a ready video's signed links: fresh, then due for re-signing at 40 minutes, expired at 55; the share link never", () => {
    const ready = { ...row, status: "succeeded", external_job_id: "req_1", url: "https://cdn.shlau.example/1.mp4", share_url: "https://share.shlau.example/v/1", completed_at: "2026-12-17T10:30:00Z", links_refreshed_at: "2026-12-17T11:00:00Z" }
    const at = (iso: string) => toStoredVideo(ready, Date.parse(iso))
    assert.deepEqual([at("2026-12-17T11:39:00Z").linksStale, at("2026-12-17T11:39:00Z").linksExpired], [false, false])
    assert.deepEqual([at("2026-12-17T11:40:00Z").linksStale, at("2026-12-17T11:40:00Z").linksExpired], [true, false])
    assert.deepEqual([at("2026-12-17T11:55:00Z").linksStale, at("2026-12-17T11:55:00Z").linksExpired], [true, true])
    assert.equal(at("2026-12-17T11:55:00Z").shareUrl, ready.share_url)
    assert.equal(toStoredVideo({ ...ready, links_refreshed_at: null }, Date.parse("2026-12-17T11:00:00Z")).linksSignedAt, ready.completed_at, "older rows count from completion")
    assert.equal(toStoredVideo(row, Date.parse("2026-12-17T11:00:00Z")).linksStale, false, "only ready videos")
  })
})

/* ------------------------------------------------------------------ email */

describe("adding the video to the email draft", () => {
  const ctx: StrategyContext = {
    lead: { businessName: "Lokanta Deniz", industry: "Restaurants", placeCategory: "Lokanta", address: "Moda Caddesi 41, Kadıköy", website: "https://lokantadeniz.example", phone: null, email: "rezervasyon@lokantadeniz.example", isSimulated: false, buyingSignal: null, matchedServices: [] },
    research: null,
    rep: { fullName: "Elif Arslan", companyName: "Kalkan Sigorta", website: "https://kalkansigorta.example", location: "Kadıköy", services: ["Business insurance for restaurants"], strengths: [], language: { code: "en", name: "English" } },
  }
  const SHARE = "https://share.agency.example/v/abc123"
  const MP4 = "https://cdn.agency.example/v/abc123.mp4"

  test("goes above the sign-off, never duplicates, swaps an older video's link", () => {
    const body = "Hello Lokanta Deniz team,\n\nI work at Kalkan Sigorta.\n\nBest regards,\nElif Arslan\nKalkan Sigorta"
    const once = insertVideoLink(body, SHARE, "en")
    assert.ok(once.ok && once.changed)
    assert.equal(once.body, `Hello Lokanta Deniz team,\n\nI work at Kalkan Sigorta.\n\nI made a short video for you: ${SHARE}\n\nBest regards,\nElif Arslan\nKalkan Sigorta`)
    assert.ok(!once.body.includes(MP4))
    const twice = insertVideoLink(once.body, SHARE, "en")
    assert.ok(twice.ok && !twice.changed && twice.body === once.body)
    const newer = insertVideoLink(once.body, "https://share.agency.example/v/new999", "en", [SHARE])
    assert.ok(newer.ok && newer.changed)
    assert.equal(newer.body.split("share.agency.example").length - 1, 1, "one video link")
    assert.ok(newer.body.includes("/v/new999"))
  })

  test("in the email's language; at the end when there's no sign-off; refused when too long", () => {
    const tr = insertVideoLink("Merhaba,\n\nKısa bir not.\n\nSaygılarımla,\nElif", SHARE, "tr")
    assert.ok(tr.ok)
    assert.match(tr.body, /Sizin için kısa bir video hazırladım: https:\/\/share\.agency\.example\/v\/abc123\n\nSaygılarımla,/)
    const de = insertVideoLink("Hallo,\n\nein kurzer Hinweis.\n\nViele Grüße\nElif", SHARE, "de")
    assert.ok(de.ok && de.body.includes("Ich habe ein kurzes Video für Sie gemacht"))
    const plain = insertVideoLink("Just one paragraph.", SHARE, "en")
    assert.ok(plain.ok && plain.body === `Just one paragraph.\n\nI made a short video for you: ${SHARE}`)
    assert.deepEqual(insertVideoLink("x".repeat(100), SHARE, "en", [], 120), { ok: false, reason: "too-long" })
  })

  test("saved as the rep's edit, keeping every other rewrite", async () => {
    const facts = buildFacts(ctx)
    const generated = await new MockSalesStrategyProvider(0).generate({ context: ctx, facts })
    const plan = checkStrategy(generated.draft, ctx, facts)
    const rewritten = applyEdits(plan, editsOf(plan, { angle: "My own angle.", emailSubject: "My subject" }))
    assert.ok(rewritten.ok)
    const inserted = insertVideoLink(rewritten.strategy.email.body, SHARE, rewritten.strategy.language.code)
    assert.ok(inserted.ok && inserted.changed)
    const saved = applyEdits(rewritten.strategy, editsOf(rewritten.strategy, { emailBody: inserted.body }))
    assert.ok(saved.ok)
    assert.equal(saved.strategy.angle.text, "My own angle.")
    assert.equal(saved.strategy.email.subject, "My subject")
    assert.ok(saved.strategy.email.body.includes(SHARE))
    assert.ok(saved.strategy.edited.includes("email") && saved.strategy.edited.includes("angle"))
    assert.equal(saved.strategy.valueProposition.basis, plan.valueProposition.basis, "untouched parts keep their basis")
  })
})
