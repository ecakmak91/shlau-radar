import "server-only"

import type { PlacesApi } from "./location-provider"

/**
 * The one place that calls Amazon Location Service: the geo-places API (v2)
 * through the AWS SDK, loaded only when the live provider runs (mock mode
 * never loads it).
 *
 * Authentication, chosen by whether an API key is given:
 * - an Amazon Location API key (LOCATION_API_KEY): sent as the `key` query
 *   parameter instead of a SigV4 signature. The key is limited in AWS to
 *   geo-places Geocode, SearchNearby and SearchText, so the app's own role
 *   needs no Location permission. It stays on the server: never in the
 *   browser, logs or error messages.
 * - otherwise SigV4 from the default credential chain: the deployment's role
 *   when deployed, a local AWS profile in development. IAM:
 *   geo-places:Geocode, geo-places:SearchNearby and geo-places:SearchText on
 *   arn:aws:geo-places:<region>::provider/default.
 *
 * One attempt plus one SDK retry for throttling or a dropped connection;
 * each call also gets the provider's own deadline.
 */
export function createPlacesApi(region: string, apiKey?: string): PlacesApi {
  type Sdk = typeof import("@aws-sdk/client-geo-places")
  let loaded: Promise<{ sdk: Sdk; client: InstanceType<Sdk["GeoPlacesClient"]> }> | null = null

  const load = () =>
    (loaded ??= import("@aws-sdk/client-geo-places").then((sdk) => ({
      sdk,
      client: new sdk.GeoPlacesClient({
        region,
        maxAttempts: 2,
        ...(apiKey ? { httpAuthSchemes: apiKeyAuthSchemes(apiKey) as never } : {}),
      }),
    })))

  // The requests are plain objects that match the SDK's shapes.
  return {
    async geocode(request, signal) {
      const { sdk, client } = await load()
      const command = new sdk.GeocodeCommand(request as import("@aws-sdk/client-geo-places").GeocodeCommandInput)
      return (await client.send(command, { abortSignal: signal })) as Awaited<ReturnType<PlacesApi["geocode"]>>
    },
    async searchNearby(request, signal) {
      const { sdk, client } = await load()
      const command = new sdk.SearchNearbyCommand(request as import("@aws-sdk/client-geo-places").SearchNearbyCommandInput)
      return (await client.send(command, { abortSignal: signal })) as Awaited<ReturnType<PlacesApi["searchNearby"]>>
    },
    async searchText(request, signal) {
      const { sdk, client } = await load()
      const command = new sdk.SearchTextCommand(request as import("@aws-sdk/client-geo-places").SearchTextCommandInput)
      return (await client.send(command, { abortSignal: signal })) as Awaited<ReturnType<PlacesApi["searchText"]>>
    },
  }
}

type SignableRequest = { query?: Record<string, string | Array<string | null> | null> }

/**
 * Replaces the SDK's SigV4 scheme: no AWS credentials are looked up and the
 * request carries the API key as `?key=` instead of a signature. Amazon
 * Location accepts either; the key never leaves this request.
 */
export function apiKeyAuthSchemes(apiKey: string) {
  return [
    {
      schemeId: "aws.auth#sigv4",
      identityProvider: () => async () => ({}),
      signer: {
        async sign<T extends SignableRequest>(request: T): Promise<T> {
          request.query = { ...(request.query ?? {}), key: apiKey }
          return request
        },
      },
    },
  ]
}
