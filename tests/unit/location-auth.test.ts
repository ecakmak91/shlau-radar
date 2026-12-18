import assert from "node:assert/strict"
import { Readable } from "node:stream"
import { describe, test } from "node:test"

import { GeoPlacesClient, GeocodeCommand } from "@aws-sdk/client-geo-places"

import { checkPlacesConnection, checkQuery } from "@/lib/leads/location-check"
import { apiKeyAuthSchemes } from "@/lib/leads/location-client"
import type { PlacesApi } from "@/lib/leads/location-provider"

const KEY = "v1.public.test-key-value"

type Captured = { query?: Record<string, unknown>; headers: Record<string, string>; hostname?: string; path?: string }

/** A client that answers from memory and records the request it would have sent. */
function recordingClient(status = 200) {
  const sent: Captured[] = []
  const client = new GeoPlacesClient({
    region: "eu-west-1",
    maxAttempts: 1,
    httpAuthSchemes: apiKeyAuthSchemes(KEY) as never,
    requestHandler: {
      handle: async (request: Captured) => {
        sent.push({ query: { ...request.query }, headers: { ...request.headers }, hostname: request.hostname, path: request.path })
        const body = status === 200 ? { ResultItems: [{ Title: "Dublin" }] } : { message: "Forbidden" }
        return {
          response: {
            statusCode: status,
            headers: { "content-type": "application/json", ...(status === 200 ? {} : { "x-amzn-errortype": "AccessDeniedException" }) },
            body: Readable.from([Buffer.from(JSON.stringify(body))]),
          },
        }
      },
    } as never,
  })
  return { client, sent }
}

describe("Amazon Location API key", () => {
  test("is sent as the key query parameter, with no SigV4 signature", async () => {
    const { client, sent } = recordingClient()
    await client.send(new GeocodeCommand(checkQuery() as never))
    assert.equal(sent.length, 1)
    assert.equal(sent[0].query?.key, KEY)
    assert.match(sent[0].hostname ?? "", /^places\.geo\.eu-west-1\.amazonaws\.com$/)
    const headerNames = Object.keys(sent[0].headers).map((h) => h.toLowerCase())
    assert.ok(!headerNames.includes("authorization"))
    assert.ok(!headerNames.includes("x-amz-security-token"))
    assert.ok(!JSON.stringify(sent[0].headers).includes(KEY))
  })

  test("keeps the request's own query parameters", async () => {
    const [scheme] = apiKeyAuthSchemes(KEY)
    const request = await scheme.signer.sign({ query: { nextToken: "abc" } })
    assert.deepEqual(request.query, { nextToken: "abc", key: KEY })
  })

  test("a rejected key surfaces without the key in the error", async () => {
    const { client } = recordingClient(403)
    const error = await client.send(new GeocodeCommand(checkQuery() as never)).then(
      () => null,
      (e: unknown) => e,
    )
    assert.ok(error)
    const text = `${String(error)} ${JSON.stringify(error)} ${(error as Error).stack ?? ""}`
    assert.ok(!text.includes(KEY))
  })
})

describe("Amazon Location connection check", () => {
  const api = (geocode: PlacesApi["geocode"]): PlacesApi => ({
    geocode,
    searchNearby: async () => ({}),
    searchText: async () => ({}),
  })
  const failing = (name: string, status?: number) => async () => {
    throw Object.assign(new Error("service text with secrets?key=" + KEY), { name, ...(status ? { $metadata: { httpStatusCode: status } } : {}) })
  }

  test("asks for a fixed public place, once, for single use", async () => {
    const requests: unknown[] = []
    const result = await checkPlacesConnection(api(async (r) => (requests.push(r), { ResultItems: [{ Title: "Dublin" }] })))
    assert.deepEqual(result, { result: "authenticated", httpStatus: 200, code: null })
    assert.deepEqual(requests, [{ QueryText: "Dublin", MaxResults: 1, Filter: { IncludeCountries: ["IE"] }, IntendedUse: "SingleUse" }])
  })

  test("maps answers to codes, never to the service's message", async () => {
    const cases: [PlacesApi["geocode"], string, number | null][] = [
      [async () => ({ ResultItems: [] }), "unexpected-answer", 200],
      [failing("AccessDeniedException", 403), "key-rejected", 403],
      [failing("UnauthorizedException", 401), "key-rejected", 401],
      [failing("ThrottlingException", 429), "throttled", 429],
      [failing("ValidationException", 400), "unexpected-answer", 400],
      [failing("TimeoutError"), "unreachable", null],
    ]
    for (const [geocode, result, httpStatus] of cases) {
      const check = await checkPlacesConnection(api(geocode))
      assert.equal(check.result, result)
      assert.equal(check.httpStatus, httpStatus)
      assert.ok(!JSON.stringify(check).includes(KEY))
      assert.ok(!JSON.stringify(check).includes("service text"))
    }
  })
})
