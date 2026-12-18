import type { Metadata } from "next"
import Link from "next/link"
import { Suspense } from "react"
import { redirect } from "next/navigation"
import { Radar } from "lucide-react"

import { FormMessage } from "@/components/auth/form-parts"
import { Button } from "@/components/ui/button"
import { getMyAnalysis } from "@/lib/analysis/data"
import { getMyLeadResearch } from "@/lib/enrichment/data"
import { getMyStrategies } from "@/lib/strategy/data"
import { getMyLeadVideos, getVideoUsage, videoSellerFrom } from "@/lib/assets/data"
import { mediaSimulated } from "@/lib/assets"
import { getUserBackend } from "@/lib/backend/user-client"
import { requireUser } from "@/lib/auth/session"
import { scanReadiness } from "@/lib/leads/core"
import { getLatestCampaign, getLeadQuota, getMyLeads, LeadsUnavailableError } from "@/lib/leads/data"
import { leadDiscoverySimulated } from "@/lib/leads/index"
import { liveAccountEmail } from "@/lib/live-access"
import { LIVE_VERIFY_NOTE, liveResultStorageAllowed } from "@/lib/leads/storage-policy"
import { getMyProfile, nextOnboardingHref } from "@/lib/profile/data"
import { countryName } from "@/lib/profile/options"
import { SimulatedBadge } from "../analysis/analysis-controller"
import { LeadList, LiveDataBadge, LocationAttribution } from "./lead-list"
import { VerifiedLeadForm } from "./verified-lead-form"
import { ScanPanel } from "./scan-panel"

export const metadata: Metadata = { title: "Leads" }

export default function LeadsPage() {
  return (
    <Suspense fallback={<LeadsSkeleton />}>
      <Leads />
    </Suspense>
  )
}

async function Leads() {
  await requireUser("/dashboard/leads")
  const profile = await getMyProfile("/dashboard/leads")
  if (!profile?.onboardingCompletedAt) redirect(nextOnboardingHref(profile))

  let data
  try {
    const [analysis, rows, latest, quota] = await Promise.all([
      getMyAnalysis("/dashboard/leads"),
      getMyLeads("/dashboard/leads"),
      getLatestCampaign("/dashboard/leads"),
      getLeadQuota("/dashboard/leads"),
    ])
    data = { analysis, rows, latest, quota }
  } catch (error) {
    if (!(error instanceof LeadsUnavailableError)) throw error
    return <LeadsError />
  }
  const { analysis, rows, latest, quota } = data
  const ids = rows.map((r) => r.id)
  const [research, strategies, videos, videoUsage, session] = await Promise.all([getMyLeadResearch(ids), getMyStrategies(ids), getMyLeadVideos(ids), getVideoUsage(), getUserBackend()])
  const liveEmail = await liveAccountEmail()
  const video = { videos, usage: videoUsage, seller: videoSellerFrom(profile, analysis, session?.email ?? null), countryCode: profile.countryCode, simulated: mediaSimulated(liveEmail) }

  const readiness = scanReadiness(profile, analysis)
  const mockMode = leadDiscoverySimulated(liveEmail)
  const hasSimulatedRows = rows.some((r) => r.isSimulated)
  const simulated = mockMode || hasSimulatedRows
  const place = profile.location?.split(",")[0].trim() || "your area"
  const area = [profile.location, countryName(profile.countryCode)].filter(Boolean).join(", ")
  const points = rows
    .filter((r) => r.status !== "disqualified" && r.status !== "archived" && r.distanceKm !== null)
    .slice(0, 150)
    .map((r) => ({
      id: r.id,
      name: r.businessName,
      distanceKm: r.distanceKm as number,
      bearing: r.isSimulated ? null : r.bearingDeg,
      score: r.opportunityScore ?? 0,
      fresh: r.campaignId === latest?.id,
    }))

  return (
    <div className="grid gap-8">
      <div className="grid gap-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h1 className="text-2xl font-semibold tracking-[-0.02em] sm:text-[1.75rem]">Leads</h1>
          {!mockMode ? <LiveDataBadge /> : null}
          {simulated ? <SimulatedBadge /> : null}
        </div>
        <p className="text-[0.9375rem] text-muted-foreground">Businesses in your territory that could buy what you sell.</p>
        {mockMode ? (
          <p className="max-w-[72ch] text-[0.8125rem] leading-relaxed text-muted-foreground">
            Mock mode: every business, address, score and source here is invented for testing and marked{" "}
            <span className="whitespace-nowrap">simulated</span>. Their websites use the reserved .example domain and don’t exist.
          </p>
        ) : liveResultStorageAllowed() ? (
          <p className="max-w-[72ch] text-[0.8125rem] leading-relaxed text-muted-foreground">
            Names, addresses, positions and listed contact details come from Amazon Location Service business listings. Scores, fit and
            approach are inferred from your business analysis.
            {hasSimulatedRows ? " Leads marked simulated were invented in mock mode and aren’t real businesses." : ""}
          </p>
        ) : (
          <p className="max-w-[72ch] text-[0.8125rem] leading-relaxed text-muted-foreground">
            {LIVE_VERIFY_NOTE} Scores, fit and approach are inferred from your business analysis.
            {hasSimulatedRows ? " Leads marked simulated were invented in mock mode and aren’t real businesses." : ""}
          </p>
        )}
        {!mockMode ? <LocationAttribution className="max-w-[72ch] text-[0.8125rem]" /> : null}
      </div>

      <ScanPanel
        blocked={readiness.ready ? null : readiness.reason}
        place={place}
        area={area}
        radiusKm={profile.radiusKm}
        industries={readiness.ready ? readiness.industries : []}
        services={readiness.ready ? readiness.services : []}
        target={profile.dailyLeadTarget}
        quota={quota ? { target: quota.target, used: quota.used, remaining: quota.remaining } : null}
        live={!mockMode}
        lastScan={latest ? { at: latest.createdAt, found: latest.leadsFound } : null}
        points={points}
      />

      {liveEmail ? <VerifiedLeadForm /> : null}

      {rows.length > 0 ? (
        <LeadList rows={rows} latestCampaignId={latest?.id ?? null} research={research} strategies={strategies} canPrepare={Boolean(analysis)} video={video} />
      ) : (
        <section aria-labelledby="leads-heading" className="grid gap-4">
          <h2 id="leads-heading" className="text-sm font-medium">
            Your leads
          </h2>
          <div className="flex flex-col items-start gap-4 rounded-xl border border-dashed px-6 py-10 sm:flex-row sm:items-center sm:gap-6 sm:px-8">
            <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-signal-soft text-signal">
              <Radar className="size-5" aria-hidden="true" />
            </span>
            <div className="grid max-w-[60ch] gap-1">
              <p className="font-medium">No leads yet</p>
              <p className="text-sm leading-relaxed text-muted-foreground">
                {readiness.ready
                  ? `Run your first scan to find ${profile.dailyLeadTarget} businesses around ${place} that could buy ${readiness.services[0].toLocaleLowerCase("en")}. Each one comes with a score, a buying signal and how to approach it.`
                  : "Once your business analysis is ready, a scan finds businesses around you, scores them and says how to approach each one."}
              </p>
            </div>
          </div>
        </section>
      )}
    </div>
  )
}

function LeadsError() {
  return (
    <div className="grid gap-6">
      <h1 className="text-2xl font-semibold tracking-[-0.02em] sm:text-[1.75rem]">Leads</h1>
      <FormMessage tone="error">Your leads couldn’t be loaded. Check your connection, then reload the page.</FormMessage>
      <Button asChild variant="outline" size="xl" className="w-fit">
        <Link href="/dashboard/leads">Reload</Link>
      </Button>
    </div>
  )
}

function LeadsSkeleton() {
  return (
    <div className="grid gap-8" aria-busy="true" aria-label="Loading leads">
      <div className="grid gap-2">
        <div className="h-8 w-32 rounded-md bg-muted" />
        <div className="h-5 w-80 max-w-full rounded-md bg-muted" />
      </div>
      <div className="grid overflow-hidden rounded-xl border md:grid-cols-[19rem_1fr]">
        <div className="flex items-center justify-center border-b bg-muted/30 p-6 md:border-r md:border-b-0">
          <div className="aspect-square w-full max-w-[17rem] rounded-full border" />
        </div>
        <div className="grid content-start gap-3 p-6">
          <div className="h-6 w-48 rounded-md bg-muted" />
          <div className="h-4 w-full max-w-md rounded-md bg-muted" />
          <div className="h-4 w-2/3 rounded-md bg-muted" />
          <div className="mt-3 h-10 w-44 rounded-lg bg-muted" />
        </div>
      </div>
      <div className="h-64 rounded-xl border" />
    </div>
  )
}
