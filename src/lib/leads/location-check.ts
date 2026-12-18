import type { GeocodeRequest, PlacesApi } from "./location-provider"

/**
 * What one test Geocode said:
 * - authenticated: Amazon Location answered with a result.
 * - key-rejected: 401 or 403, an unknown, expired or too narrow key (or, with
 *   no key, a role without the permission).
 * - throttled: 429; the key works but try again later.
 * - unexpected-answer: any other answer.
 * - unreachable: no answer in time.
 */
export type LocationConnectionResult = "authenticated" | "key-rejected" | "throttled" | "unexpected-answer" | "unreachable"

/** Codes only: never the key, the request URL or the service's message text. */
export type LocationConnectionCheck = {
  result: LocationConnectionResult
  httpStatus: number | null
  code: string | null
}

/** A fixed, public place: nothing about the rep or their territory is sent. */
export const checkQuery = (): GeocodeRequest => ({ QueryText: "Dublin", MaxResults: 1, Filter: { IncludeCountries: ["IE"] }, IntendedUse: "SingleUse" })

export async function checkPlacesConnection(api: PlacesApi, timeoutMs = 10_000): Promise<LocationConnectionCheck> {
  try {
    const answer = await api.geocode(checkQuery(), AbortSignal.timeout(timeoutMs))
    return (answer.ResultItems?.length ?? 0) > 0
      ? { result: "authenticated", httpStatus: 200, code: null }
      : { result: "unexpected-answer", httpStatus: 200, code: "NO_RESULT" }
  } catch (error) {
    const e = error as { name?: unknown; $metadata?: { httpStatusCode?: unknown } }
    const status = typeof e?.$metadata?.httpStatusCode === "number" ? e.$metadata.httpStatusCode : null
    const name = typeof e?.name === "string" && /^[A-Za-z]{1,64}$/.test(e.name) ? e.name : null
    if (status === null) return { result: "unreachable", httpStatus: null, code: name }
    if (status === 401 || status === 403) return { result: "key-rejected", httpStatus: status, code: name }
    if (status === 429) return { result: "throttled", httpStatus: status, code: name }
    return { result: "unexpected-answer", httpStatus: status, code: name }
  }
}
