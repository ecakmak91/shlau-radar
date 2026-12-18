"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"

import { getMyAnalysis } from "@/lib/analysis/data"
import { fetchSite } from "@/lib/analysis/website-fetcher"
import { nodeTransport } from "@/lib/analysis/website-transport"
import { getCurrentUser } from "@/lib/auth/session"
import { getMyProfile, nextOnboardingHref } from "@/lib/profile/data"
import { isLeadStatus, scanReadiness, selectNewLeads } from "./core"
import {
  addScannedVerifiedLead,
  beginScan,
  getMyLeadKeys,
  getTerritoryCenter,
  recordScan,
  saveTerritoryCenter,
  territoryQuery,
  updateMyLeadStatus,
} from "./data"
import type { LatLng } from "./geo"
import { getLeadDiscoveryProvider } from "./index"
import { AmazonLocationLeadDiscoveryProvider } from "./location-provider"
import { LeadProviderNotConfiguredError, TerritoryNotFoundError } from "./provider"
import { LIVE_STORAGE_PAUSED_MESSAGE, liveResultStorageAllowed } from "./storage-policy"
import { verifyCandidates } from "./verify-scan"
import { guardOperation } from "@/lib/guard"
import { liveAccountEmail } from "@/lib/live-access"

export type ScanState =
  | { status: "idle" }
  | { status: "error"; message: string; fix?: { href: string; label: string } }
  | {
      status: "success"
      found: number
      /** What was left of today's target when the scan started. */
      wanted: number
      target: number
      remaining: number
      /** Found but not stored because today's target filled up meanwhile (another scan). */
      overQuota: number
      radiusKm: number
      simulated: boolean
      /** Set when each lead was confirmed on its own website and nothing from the listing was kept. */
      verified?: { websitesChecked: number }
      at: number
    }

const READINESS_MESSAGES = {
  "no-territory": "Add your website and territory on the profile page first.",
  "no-analysis": "Analyze your business first, so the scan knows what you sell and who buys it.",
  "stale-analysis": "Your website changed since the business analysis. Regenerate it before scanning.",
  "no-industries": "Your business analysis has no customer industries. Add at least one, then scan.",
  "no-services": "Your business analysis has no products or services. Add at least one, then scan.",
} as const

const PROFILE_FIX = { href: "/dashboard/profile", label: "Edit territory" }

/**
 * Scans the rep's territory for new leads. Everything runs on the server:
 * the rep's analysis and territory are read through RLS, the provider runs
 * here, and the result is stored in one transaction.
 *
 * The daily target (5 or 10 new leads per UTC day, across all scans) is
 * enforced by the database twice: begin_lead_scan refuses before the
 * provider is called when nothing is left, and record_lead_scan stores no
 * more than what is left at that moment.
 */
export async function scanTerritoryAction(): Promise<ScanState> {
  const profile = await getMyProfile("/dashboard/leads")
  if (!profile?.onboardingCompletedAt) redirect(nextOnboardingHref(profile))
  const stored = await getMyAnalysis("/dashboard/leads")

  const readiness = scanReadiness(profile, stored)
  if (!readiness.ready || !stored || !profile.website || !profile.location || !profile.countryCode) {
    return { status: "error", message: READINESS_MESSAGES[readiness.ready ? "no-analysis" : readiness.reason] }
  }

  const existing = await getMyLeadKeys()
  if (!existing) redirect("/sign-in?next=%2Fdashboard%2Fleads")

  const user = await getCurrentUser()
  if (!user) redirect("/sign-in?next=%2Fdashboard%2Fleads")
  const provider = getLeadDiscoveryProvider(await liveAccountEmail())
  const guard = await guardOperation("scan", user.id, !provider.simulated)
  if (!guard.ok) return { status: "error", message: guard.message }
  // While live results can't be stored, the listing only points to each business's own website.
  const verifyOnSite = !provider.simulated && !liveResultStorageAllowed()

  // Reserve the scan first: no provider call once today's target is met.
  const begun = await beginScan(provider.id)
  if (!begun.ok) {
    if (begun.reason === "signed-out") redirect("/sign-in?next=%2Fdashboard%2Fleads")
    if (begun.reason === "target-met") {
      return { status: "error", message: `You already have today’s ${profile.dailyLeadTarget} new leads. Scan again after 00:00 UTC.` }
    }
    if (begun.reason === "limit") return { status: "error", message: "You’ve reached today’s limit of 20 scans. Try again after 00:00 UTC." }
    return { status: "error", message: "The scan couldn’t start. Try again in a moment." }
  }
  const wanted = Math.min(begun.quota.remaining, 10)
  const signal = AbortSignal.timeout(45_000)
  const territory = { location: profile.location, countryCode: profile.countryCode, radiusKm: profile.radiusKm }

  let candidates: unknown[]
  try {
    // Real providers search around coordinates: geocode the territory once and keep it on the profile.
    let center: LatLng | undefined
    if (provider.locate) {
      const query = territoryQuery(profile.location, profile.countryCode)
      center = (await getTerritoryCenter(query)) ?? undefined
      if (!center) {
        center = await provider.locate(territory, { signal })
        await saveTerritoryCenter(query, center)
      }
    }
    candidates = await provider.discover(
      {
        territory: { ...territory, ...(center ? { center } : {}) },
        seller: { companyName: profile.companyName ?? "", website: profile.website },
        analysis: stored.analysis,
        // Verifying needs spares: some businesses have no website, or one that doesn't load.
        limit: verifyOnSite ? Math.min(wanted * 4, 30) : wanted,
        excludeKeys: existing,
      },
      { signal },
    )
  } catch (error) {
    if (error instanceof LeadProviderNotConfiguredError) {
      return { status: "error", message: "Lead discovery isn’t available yet. Try again later." }
    }
    if (error instanceof TerritoryNotFoundError) {
      return {
        status: "error",
        message:
          error.reason === "too-broad"
            ? `“${profile.location}” is too broad to search around. Add a city, district or street address.`
            : `We couldn’t find “${profile.location}” on the map. Check the spelling or add the city.`,
        fix: PROFILE_FIX,
      }
    }
    console.error("[leads] provider failed", { provider: provider.id, name: (error as Error)?.name })
    return { status: "error", message: signal.aborted ? "The scan took too long and was stopped. Try again." : "The scan didn’t finish. Try again." }
  } finally {
    if (provider instanceof AmazonLocationLeadDiscoveryProvider) {
      // Counts and cost only: no business names, addresses or coordinates.
      console.info("[leads] amazon-location scan", provider.lastStats)
    }
  }

  if (verifyOnSite) return storeVerifiedOnSite(candidates, existing, wanted, begun.quota.target, begun.quota.remaining, readiness.services, profile.location, profile.radiusKm)

  // Provider output is untrusted: validate, drop known businesses, cap at what's left today.
  // The live provider ranks for spread across the territory; keep its order.
  const leads = selectNewLeads(candidates, existing, wanted, { order: provider.simulated ? "score" : "given" })
  const place = profile.location.split(",")[0].trim()

  const result = await recordScan(
    {
      name: `${place}, ${profile.radiusKm} km`,
      website: profile.website,
      services: readiness.services.slice(0, 20),
      location: profile.location,
      radiusKm: profile.radiusKm,
      target: profile.dailyLeadTarget,
      provider: provider.id,
      analysisVersion: stored.version,
    },
    leads,
  )
  if (!result.ok) {
    if (result.reason === "signed-out") redirect("/sign-in?next=%2Fdashboard%2Fleads")
    if (result.reason === "limit") return { status: "error", message: "You’ve reached today’s limit of 20 scans. Try again after 00:00 UTC." }
    if (result.reason === "storage-not-allowed") return { status: "error", message: LIVE_STORAGE_PAUSED_MESSAGE }
    return { status: "error", message: "We couldn’t save the scan. Try again in a moment." }
  }

  revalidatePath("/dashboard", "layout")
  return {
    status: "success",
    found: result.found,
    wanted,
    target: begun.quota.target,
    remaining: result.remaining,
    overQuota: result.overQuota,
    radiusKm: profile.radiusKm,
    simulated: provider.simulated,
    at: Date.now(),
  }
}

/**
 * The live scan while Amazon Location results can't be stored: read each
 * candidate's own website, best first, and store only what it says (see
 * verify-scan.ts). The listing itself is dropped here.
 */
async function storeVerifiedOnSite(
  candidates: unknown[],
  existing: Set<string>,
  wanted: number,
  target: number,
  remainingBefore: number,
  services: string[],
  location: string,
  radiusKm: number,
): Promise<ScanState> {
  const valid = selectNewLeads(candidates, existing, 30, { order: "given" })
  const { leads, stats } = await verifyCandidates(
    valid,
    { fetchSite: (website, options) => fetchSite(website, nodeTransport, options), sellerServices: services, existingKeys: existing },
    { limit: wanted, maxSites: Math.min(wanted * 3, 12), concurrency: 3, signal: AbortSignal.timeout(40_000) },
  )
  let found = 0
  let overQuota = 0
  for (const { lead, sources } of leads) {
    const stored = await addScannedVerifiedLead(lead, sources, location)
    if (stored === "signed-out") redirect("/sign-in?next=%2Fdashboard%2Fleads")
    if (stored === "ok") found++
    else if (stored === "target-met") overQuota++
  }
  // Counts only: no business names, websites or addresses.
  console.info("[leads] website-verified scan", { candidates: valid.length, ...stats, stored: found, overQuota })
  revalidatePath("/dashboard", "layout")
  return {
    status: "success",
    found,
    wanted,
    target,
    remaining: Math.max(remainingBefore - found, 0),
    overQuota,
    radiusKm,
    simulated: false,
    verified: { websitesChecked: stats.checked },
    at: Date.now(),
  }
}

export type StatusState = { status: "idle" | "error" | "success"; message?: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function updateLeadStatusAction(_prev: StatusState, formData: FormData): Promise<StatusState> {
  const id = formData.get("leadId")
  const status = formData.get("status")
  if (typeof id !== "string" || !UUID.test(id) || !isLeadStatus(status)) {
    return { status: "error", message: "Something went wrong. Reload the page and try again." }
  }
  const result = await updateMyLeadStatus(id, status)
  if (result === "signed-out") redirect("/sign-in?next=%2Fdashboard%2Fleads")
  if (result !== "ok") return { status: "error", message: result === "not-found" ? "This lead no longer exists. Reload the page." : "We couldn’t save the status. Try again." }
  revalidatePath("/dashboard/leads")
  return { status: "success" }
}
