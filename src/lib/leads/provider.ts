import type { BusinessAnalysis } from "@/lib/analysis/schema"
import type { LeadCandidate } from "./core"
import type { LatLng } from "./geo"

export type LeadProviderId = "mock" | "amazon-location"

/** What a provider gets: the rep's territory and their business analysis. Nothing typed by hand. */
export type LeadDiscoveryInput = {
  territory: {
    /** City, neighbourhood or address, as the rep typed it. */
    location: string
    countryCode: string
    radiusKm: number
    /** The geocoded centre, when the provider needs one (see locate). The mock leaves it out. */
    center?: LatLng
  }
  /** The rep's own business, for context (never contacted). */
  seller: { companyName: string; website: string }
  analysis: Pick<
    BusinessAnalysis,
    "services" | "customerIndustries" | "idealCustomerProfiles" | "buyingSignals" | "salesOpportunities" | "uniqueSellingPoints"
  >
  /**
   * How many new leads this scan may add: what is left of the rep's daily
   * target (5 or 10 per day in total, not per scan). The database enforces it.
   */
  limit: number
  /**
   * Keys of businesses the rep already has: database dedupe keys and
   * business keys (core.knownLeadKeys). A provider skips these (a paging
   * provider can fetch more); the database skips them regardless.
   */
  excludeKeys: ReadonlySet<string>
}

/**
 * Finds businesses in a territory that could buy what the rep sells.
 *
 * Server-side only. A provider returns candidates; the caller validates them
 * (parseLeadCandidate), drops duplicates (selectNewLeads) and stores them in
 * one transaction (record_lead_scan), so a provider can never write directly.
 */
export interface LeadDiscoveryProvider {
  readonly id: LeadProviderId
  /** True when businesses are invented and must be labelled as simulated. */
  readonly simulated: boolean
  discover(input: LeadDiscoveryInput, options?: { signal?: AbortSignal }): Promise<LeadCandidate[]>
  /**
   * Providers that search around real coordinates geocode the territory
   * first. The caller stores the result on the profile and passes it back as
   * territory.center, so a territory is geocoded once, not on every scan.
   */
  locate?(territory: Omit<LeadDiscoveryInput["territory"], "center">, options?: { signal?: AbortSignal }): Promise<LatLng>
}

/** The territory couldn't be found on the map; the rep should fix it. */
export class TerritoryNotFoundError extends Error {
  readonly reason: "not-found" | "too-broad"
  constructor(reason: "not-found" | "too-broad") {
    super(reason === "not-found" ? "The territory could not be geocoded." : "The territory is a whole country or region.")
    this.name = "TerritoryNotFoundError"
    this.reason = reason
  }
}

export class LeadProviderNotConfiguredError extends Error {
  constructor(provider: string) {
    super(`The ${provider} lead discovery provider is not configured.`)
    this.name = "LeadProviderNotConfiguredError"
  }
}
