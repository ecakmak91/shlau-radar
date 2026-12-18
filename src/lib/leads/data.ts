import "server-only"

import { redirect } from "next/navigation"

import { getUserBackend } from "@/lib/backend/user-client"
import type { Json } from "@/lib/db.types"
import { DATA_PROVIDERS, type DataProvider, isLeadStatus, knownLeadKeys, type LeadCandidate, type LeadRow, type LeadStatus } from "./core"
import { isLatLng, type LatLng } from "./geo"
import type { LeadProviderId } from "./provider"
import { liveResultStorageAllowed } from "./storage-policy"
import type { VerifiedScanLead } from "./verify-scan"

/** Leads shown at once; each scan adds at most 10. */
const LIST_LIMIT = 500

export class LeadsUnavailableError extends Error {}

async function backendOrSignIn(next: string) {
  const ctx = await getUserBackend()
  if (!ctx) redirect(`/sign-in?next=${encodeURIComponent(next)}`)
  return ctx
}

/** The rep's leads with their sources, newest first. Read through RLS. */
export async function getMyLeads(next: string): Promise<LeadRow[]> {
  const { backend, userId } = await backendOrSignIn(next)
  const { data, error } = await backend
    .from("leads")
    .select(
      "id, business_name, category, website, address, distance_km, bearing_deg, place_category, phone, email, data_provider, opportunity_score, buying_signal, opportunity_reason, matched_services, sales_approach, status, is_simulated, campaign_id, created_at, lead_sources(url, title, source_type, excerpt, is_simulated)",
    )
    .eq("owner_id", userId)
    .order("created_at", { ascending: false })
    .limit(LIST_LIMIT)
  if (error) throw new LeadsUnavailableError(`Could not read leads (${error.code ?? "unknown"}).`)

  return (data ?? []).map((r) => ({
    id: r.id,
    businessName: r.business_name,
    industry: r.category ?? "Other",
    website: r.website,
    address: r.address,
    distanceKm: r.distance_km === null ? null : Number(r.distance_km),
    opportunityScore: r.opportunity_score,
    buyingSignal: r.buying_signal,
    whyFit: r.opportunity_reason,
    matchedServices: r.matched_services ?? [],
    salesApproach: r.sales_approach,
    status: isLeadStatus(r.status) ? r.status : "new",
    isSimulated: r.is_simulated,
    dataProvider: (DATA_PROVIDERS as readonly string[]).includes(r.data_provider) && !r.is_simulated ? (r.data_provider as DataProvider) : "mock",
    bearingDeg: r.bearing_deg === null || r.is_simulated ? null : Number(r.bearing_deg),
    placeCategory: r.place_category,
    phone: r.phone,
    email: r.email,
    campaignId: r.campaign_id,
    createdAt: r.created_at,
    sources: (r.lead_sources ?? []).map((s) => ({
      url: s.url,
      title: s.title,
      sourceType: s.source_type,
      excerpt: s.excerpt,
      isSimulated: s.is_simulated,
    })),
  }))
}

export type CampaignSummary = {
  id: string
  name: string
  provider: string
  leadsFound: number
  target: number
  radiusKm: number
  location: string
  createdAt: string
}

export async function getLatestCampaign(next: string): Promise<CampaignSummary | null> {
  const { backend, userId } = await backendOrSignIn(next)
  const { data, error } = await backend
    .from("campaigns")
    .select("id, name, provider, leads_found, target_lead_count, radius_km, location_label, created_at")
    .eq("owner_id", userId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) throw new LeadsUnavailableError(`Could not read scans (${error.code ?? "unknown"}).`)
  if (!data) return null
  return {
    id: data.id,
    name: data.name,
    provider: data.provider,
    leadsFound: data.leads_found,
    target: data.target_lead_count,
    radiusKm: Number(data.radius_km),
    location: data.location_label,
    createdAt: data.created_at,
  }
}

/**
 * Keys of every business the rep already has, so a scan can skip them: the
 * database's dedupe key and a normalized name + address key per lead.
 */
export async function getMyLeadKeys(): Promise<Set<string> | null> {
  const ctx = await getUserBackend()
  if (!ctx) return null
  const { data, error } = await ctx.backend.from("leads").select("dedupe_key, business_name, address").eq("owner_id", ctx.userId).limit(5000)
  if (error) throw new LeadsUnavailableError(`Could not read leads (${error.code ?? "unknown"}).`)
  return new Set((data ?? []).flatMap((r) => knownLeadKeys({ dedupeKey: r.dedupe_key, businessName: r.business_name, address: r.address })))
}

/* ------------------------------------------------------------ daily quota */

export type LeadQuota = {
  /** The daily target from the profile: 5 or 10 new leads per UTC day, across all scans. */
  target: number
  used: number
  remaining: number
  scansUsed: number
  scanLimit: number
  /** When today's count starts again (00:00 UTC). */
  resetsAt: string
}

function toQuota(value: unknown): LeadQuota {
  const v = (value ?? {}) as Record<string, unknown>
  const n = (x: unknown) => (Number.isFinite(Number(x)) ? Number(x) : 0)
  return {
    target: n(v.target),
    used: n(v.used),
    remaining: n(v.remaining),
    scansUsed: n(v.scans_used),
    scanLimit: n(v.scan_limit),
    resetsAt: typeof v.resets_at === "string" ? v.resets_at : new Date().toISOString(),
  }
}

/** Today's lead quota, counted by the database the same way it enforces it. */
export async function getLeadQuota(next: string): Promise<LeadQuota | null> {
  const { backend } = await backendOrSignIn(next)
  const { data, error } = await backend.rpc("lead_quota_state")
  if (error) {
    // 22023: no profile yet. Anything else is a real failure.
    if (error.code === "22023") return null
    throw new LeadsUnavailableError(`Could not read the lead quota (${error.code ?? "unknown"}).`)
  }
  return toQuota(data)
}

export type BeginResult =
  | { ok: true; quota: LeadQuota }
  | { ok: false; reason: "signed-out" | "target-met" | "limit" | "failed" }

/**
 * Reserves one scan before any provider is called. The database refuses
 * when today's lead target is met or the rep has run 20 scans today, so a
 * paid provider is never called for nothing.
 */
export async function beginScan(provider: LeadProviderId): Promise<BeginResult> {
  const ctx = await getUserBackend()
  if (!ctx) return { ok: false, reason: "signed-out" }
  const { data, error } = await ctx.backend.rpc("begin_lead_scan", { p_provider: provider })
  if (error) {
    if (error.code === "SR430") return { ok: false, reason: "target-met" }
    if (error.code === "SR429") return { ok: false, reason: "limit" }
    console.error("[leads] begin scan failed", { code: error.code })
    return { ok: false, reason: "failed" }
  }
  return { ok: true, quota: toQuota(data) }
}

/**
 * Stores one lead from a live scan that its own website confirmed (see
 * verify-scan.ts). It counts towards today's target; the database refuses
 * once nothing is left (target-met) and skips a website the rep already has
 * as a verified lead (duplicate).
 */
export async function addScannedVerifiedLead(
  lead: VerifiedScanLead["lead"],
  sources: VerifiedScanLead["sources"],
  locationLabel: string,
): Promise<"ok" | "duplicate" | "target-met" | "signed-out" | "failed"> {
  const ctx = await getUserBackend()
  if (!ctx) return "signed-out"
  const { error } = await ctx.backend.rpc("add_scanned_verified_lead", {
    p_lead: { ...lead, location_label: locationLabel.slice(0, 300) || "Verified leads" },
    p_sources: sources,
  })
  if (!error) return "ok"
  if (error.code === "SR430") return "target-met"
  if (error.code === "23505" || error.code === "WRITE_CONFLICT") return "duplicate"
  console.error("[leads] verified scan lead not stored", { code: error.code })
  return "failed"
}

/* -------------------------------------------------------- territory centre */

/** What the stored centre was geocoded from; a changed territory gives a different key. */
export const territoryQuery = (location: string, countryCode: string) => `${location.replace(/\s+/g, " ").trim()}|${countryCode}`.slice(0, 400)

/** The stored centre of the rep's territory, if it was geocoded from the current territory. */
export async function getTerritoryCenter(query: string): Promise<LatLng | null> {
  const ctx = await getUserBackend()
  if (!ctx) return null
  const { data, error } = await ctx.backend
    .from("profiles")
    .select("latitude, longitude, geocoded_query")
    .eq("owner_id", ctx.userId)
    .maybeSingle()
  if (error || !data || data.geocoded_query !== query) return null
  const center = { lat: Number(data.latitude), lng: Number(data.longitude) }
  return data.latitude !== null && data.longitude !== null && isLatLng(center) ? center : null
}

/** Stores the geocoded centre on the rep's own profile (RLS: owner only). */
export async function saveTerritoryCenter(query: string, center: LatLng): Promise<boolean> {
  const ctx = await getUserBackend()
  if (!ctx) return false
  const { error } = await ctx.backend
    .from("profiles")
    .update({ latitude: center.lat, longitude: center.lng, geocoded_query: query, geocoded_at: new Date().toISOString() })
    .eq("owner_id", ctx.userId)
  if (error) console.error("[leads] saving the territory centre failed", { code: error.code })
  return !error
}

export type ScanRecord = {
  name: string
  website: string
  services: string[]
  location: string
  radiusKm: number
  target: number
  provider: LeadProviderId
  analysisVersion: number
}

export type RecordResult =
  | { ok: true; campaignId: string; found: number; skipped: number; overQuota: number; remaining: number }
  | { ok: false; reason: "signed-out" | "limit" | "failed" | "storage-not-allowed" }

/**
 * Stores a scan: campaign, leads and sources in one transaction. Duplicates
 * are skipped, and the database stores no more new leads than are left of
 * today's target, even when two scans finish at once.
 */
export async function recordScan(scan: ScanRecord, leads: LeadCandidate[]): Promise<RecordResult> {
  // Live results stay out of the database until the storage terms are confirmed.
  if ((scan.provider === "amazon-location" || leads.some((l) => l.dataProvider === "amazon-location")) && !liveResultStorageAllowed()) {
    return { ok: false, reason: "storage-not-allowed" }
  }
  const ctx = await getUserBackend()
  if (!ctx) return { ok: false, reason: "signed-out" }
  const { data, error } = await ctx.backend.rpc("record_lead_scan", {
    p_campaign: {
      name: scan.name,
      website: scan.website,
      services: scan.services,
      location_label: scan.location,
      radius_km: scan.radiusKm,
      target_lead_count: scan.target,
      provider: scan.provider,
      analysis_version: scan.analysisVersion,
    },
    p_leads: leads.map((l) => ({
      business_name: l.businessName,
      category: l.industry,
      address: l.address,
      website: l.website,
      external_place_id: l.externalPlaceId ?? null,
      distance_km: l.distanceKm,
      latitude: l.latitude ?? null,
      longitude: l.longitude ?? null,
      bearing_deg: l.bearingDeg ?? null,
      place_category: l.placeCategory ?? null,
      phone: l.phone ?? null,
      email: l.email ?? null,
      data_provider: l.dataProvider,
      opportunity_score: l.opportunityScore,
      opportunity_reason: l.whyFit,
      buying_signal: l.buyingSignal || null,
      matched_services: l.matchedServices,
      sales_approach: l.salesApproach,
      is_simulated: l.isSimulated,
      sources: l.sources.map((s) => ({
        url: s.url,
        title: s.title,
        source_type: s.sourceType,
        excerpt: s.excerpt ?? null,
        is_simulated: s.isSimulated,
      })),
    })) as unknown as Json,
  })
  if (error) {
    if (error.code === "SR429") return { ok: false, reason: "limit" }
    console.error("[leads] record scan failed", { code: error.code })
    return { ok: false, reason: "failed" }
  }
  const result = data as { campaign_id: string; leads_found: number; skipped: number; over_quota: number; remaining: number }
  return {
    ok: true,
    campaignId: result.campaign_id,
    found: result.leads_found,
    skipped: result.skipped,
    overQuota: result.over_quota ?? 0,
    remaining: Math.max(0, result.remaining ?? 0),
  }
}

export async function updateMyLeadStatus(id: string, status: LeadStatus): Promise<"ok" | "not-found" | "signed-out" | "failed"> {
  const ctx = await getUserBackend()
  if (!ctx) return "signed-out"
  const { data, error } = await ctx.backend.from("leads").update({ status }).eq("id", id).eq("owner_id", ctx.userId).select("id")
  if (error) {
    console.error("[leads] status update failed", { code: error.code })
    return "failed"
  }
  return data && data.length > 0 ? "ok" : "not-found"
}
