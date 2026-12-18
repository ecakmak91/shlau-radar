import "server-only"

import { dedupeKeyOf } from "./core"
import { createPlacesApi } from "./location-client"
import { AmazonLocationLeadDiscoveryProvider, DEFAULT_LOCATION_CONFIG } from "./location-provider"
import { MockLeadDiscoveryProvider } from "./mock-provider"
import type { LeadDiscoveryProvider } from "./provider"
import { liveResultStorageAllowed } from "./storage-policy"
import { liveChoice } from "@/lib/live"

/**
 * The configured provider, chosen on the server by LEAD_DISCOVERY_PROVIDER:
 * "mock" (the default) or "amazon-location". MOCK_SCAN_DELAY_MS slows the
 * mock so the scan shows.
 *
 * Amazon Location settings (all optional):
 * - LOCATION_REGION: default eu-west-1.
 * - LOCATION_API_KEY (secret): an Amazon Location API key for geo-places
 *   Geocode, SearchNearby and SearchText. Without it, the deployment's role signs.
 * - LOCATION_INCLUDE_CONTACTS: "false" to skip phone, website and email.
 * - LOCATION_MAX_REQUESTS: search requests per scan, 1 to 10, default 6.
 * - LOCATION_MAX_CANDIDATES: businesses collected per scan before ranking, 1 to 100, default 100.
 * - LOCATION_MAX_RESULTS: upper bound on results per request, 1 to 100, default 50.
 * - LOCATION_LANGUAGE: BCP 47 code for names and addresses.
 * - LOCATION_CHAIN_POLICY: "penalize" (default) or "exclude" listed chains.
 * - LOCATION_EXCLUDE_CHAINS: comma-separated chain names to leave out.
 * - LOCATION_EXCLUDE_CHAIN_IDS: comma-separated Amazon Location chain ids to leave out (at most 10).
 *
 * Live discovery is used only for reps in LIVE_TEST_EMAILS. Its results are
 * stored only when LOCATION_STORAGE_CONFIRMED=true (see storage-policy.ts);
 * until then a live scan keeps only what each business's own website says
 * (verify-scan.ts).
 */
export function getLeadDiscoveryProvider(email: string | null): LeadDiscoveryProvider {
  if (!leadDiscoverySimulated(email)) {
    const env = process.env
    const number = (v: string | undefined, fallback: number) => (v && Number.isFinite(Number(v)) ? Number(v) : fallback)
    return new AmazonLocationLeadDiscoveryProvider(createPlacesApi(locationRegion(), locationApiKey()), {
      includeContacts: env.LOCATION_INCLUDE_CONTACTS?.trim().toLowerCase() !== "false",
      maxSearchRequests: number(env.LOCATION_MAX_REQUESTS, DEFAULT_LOCATION_CONFIG.maxSearchRequests),
      maxResultsPerRequest: number(env.LOCATION_MAX_RESULTS, DEFAULT_LOCATION_CONFIG.maxResultsPerRequest),
      maxCandidates: number(env.LOCATION_MAX_CANDIDATES, DEFAULT_LOCATION_CONFIG.maxCandidates),
      chainPolicy: env.LOCATION_CHAIN_POLICY?.trim().toLowerCase() === "exclude" ? "exclude" : "penalize",
      excludeChainNames: csv(env.LOCATION_EXCLUDE_CHAINS),
      excludeChainIds: csv(env.LOCATION_EXCLUDE_CHAIN_IDS),
      ...(env.LOCATION_LANGUAGE?.trim() ? { language: env.LOCATION_LANGUAGE.trim() } : {}),
      searchUse: liveResultStorageAllowed() ? "Storage" : "SingleUse",
    })
  }
  const delay = Number(process.env.MOCK_SCAN_DELAY_MS ?? 3200)
  return new MockLeadDiscoveryProvider(dedupeKeyOf, Number.isFinite(delay) ? Math.min(Math.max(delay, 0), 10_000) : 3200)
}

const locationRegion = () => process.env.LOCATION_REGION?.trim() || "eu-west-1"
const locationApiKey = () => process.env.LOCATION_API_KEY?.trim() || undefined

const csv = (v: string | undefined) => (v ?? "").split(",").map((x) => x.trim()).filter(Boolean)

/** Live discovery only for reps in LIVE_TEST_EMAILS; everyone else keeps the mock. */
export const leadDiscoverySimulated = (email: string | null) => !liveChoice(process.env.LEAD_DISCOVERY_PROVIDER, "amazon-location", email)
