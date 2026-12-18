import type { Metadata } from "next"
import Link from "next/link"
import { Suspense } from "react"
import { redirect } from "next/navigation"
import { BadgeCheck, CircleDashed, Pencil, Radar } from "lucide-react"

import { FormMessage } from "@/components/auth/form-parts"
import { Button } from "@/components/ui/button"
import { getMyAnalysis } from "@/lib/analysis/data"
import { requireUser } from "@/lib/auth/session"
import { getLatestCampaign, getMyLeads } from "@/lib/leads/data"
import { getMyProfile, nextOnboardingHref, type Profile } from "@/lib/profile/data"
import { countryName } from "@/lib/profile/options"
import { AnalysisPanel } from "./analysis/analysis-panel"
import { liveAccountEmail } from "@/lib/live-access"

export const metadata: Metadata = { title: "Overview" }

export default function DashboardPage({ searchParams }: PageProps<"/dashboard">) {
  return (
    <Suspense fallback={<OverviewSkeleton />}>
      <Overview searchParams={searchParams} />
    </Suspense>
  )
}

async function Overview({ searchParams }: { searchParams: PageProps<"/dashboard">["searchParams"] }) {
  // Server-side check on every request; the proxy only screens out requests with no cookie.
  const user = await requireUser("/dashboard")
  const profile = await getMyProfile("/dashboard")
  // New reps finish onboarding before they see the dashboard.
  if (!profile?.onboardingCompletedAt) redirect(nextOnboardingHref(profile))

  const [analysis, leads, latest, params] = await Promise.all([
    getMyAnalysis("/dashboard"),
    getMyLeads("/dashboard"),
    getLatestCampaign("/dashboard"),
    searchParams,
  ])
  const welcome = params.welcome === "1"
  const firstName = (profile.fullName ?? user.name)?.trim().split(/\s+/)[0]

  return (
    <div className="grid gap-10">
      <div className="grid gap-1.5">
        <h1 className="text-2xl font-semibold tracking-[-0.02em] sm:text-[1.75rem]">
          {firstName ? `Welcome, ${firstName}` : "Welcome"}
        </h1>
        <p className="text-[0.9375rem] text-muted-foreground">Your territory at a glance.</p>
      </div>

      {welcome ? (
        <FormMessage tone="success">
          You’re set up. Next, let Shlau Radar analyze your business so campaigns know what you sell and who to look for.
        </FormMessage>
      ) : null}

      <TerritorySummary profile={profile} />

      <AnalysisPanel profile={profile} stored={analysis} email={await liveAccountEmail()} />

      <LeadsSummary
        leads={leads.length}
        strong={leads.filter((l) => l.status !== "disqualified" && l.status !== "archived" && (l.opportunityScore ?? 0) >= 80).length}
        open={leads.filter((l) => l.status !== "disqualified" && l.status !== "archived").length}
        lastScan={latest?.createdAt ?? null}
        ready={Boolean(analysis)}
      />

      <section aria-labelledby="account-heading" className="grid gap-4">
        <h2 id="account-heading" className="text-sm font-medium">
          Account
        </h2>
        <dl className="divide-y rounded-xl border text-sm">
          <div className="grid gap-1 px-5 py-4 sm:grid-cols-[12rem_1fr] sm:gap-6">
            <dt className="text-muted-foreground">Name</dt>
            <dd className="font-medium">{profile.fullName ?? user.name ?? "Not set"}</dd>
          </div>
          <div className="grid gap-1 px-5 py-4 sm:grid-cols-[12rem_1fr] sm:gap-6">
            <dt className="text-muted-foreground">Email</dt>
            <dd className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-medium break-all">{user.email}</span>
              {user.emailVerified ? (
                <span className="inline-flex items-center gap-1 text-[0.8125rem] text-signal">
                  <BadgeCheck className="size-4" aria-hidden="true" />
                  Verified
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-[0.8125rem] text-muted-foreground">
                  <CircleDashed className="size-4" aria-hidden="true" />
                  Not verified
                </span>
              )}
            </dd>
          </div>
        </dl>
      </section>
    </div>
  )
}

function TerritorySummary({ profile }: { profile: Profile }) {
  const country = countryName(profile.countryCode)
  const area = [profile.location, country].filter(Boolean).join(", ")
  const websiteLabel = profile.website?.replace(/^https?:\/\//, "")
  const rows: { term: string; detail: React.ReactNode }[] = [
    { term: "Company", detail: profile.companyName },
    {
      term: "Website",
      detail: profile.website ? (
        <a
          href={profile.website}
          target="_blank"
          rel="noopener noreferrer"
          className="break-all underline decoration-border underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {websiteLabel}
        </a>
      ) : null,
    },
    {
      term: "Search area",
      detail: (
        <span>
          <span className="tabular-nums">{profile.radiusKm}&nbsp;km</span> around {area}
        </span>
      ),
    },
    { term: "Daily target", detail: <span className="tabular-nums">{profile.dailyLeadTarget} leads a day</span> },
  ]

  return (
    <section aria-labelledby="territory-heading" className="grid gap-4">
      <div className="flex items-center justify-between gap-4">
        <h2 id="territory-heading" className="text-sm font-medium">
          Your territory
        </h2>
        <Button asChild variant="ghost" size="sm" className="-my-1 h-9 text-muted-foreground sm:h-8">
          <Link href="/dashboard/profile">
            <Pencil aria-hidden="true" />
            Edit profile
          </Link>
        </Button>
      </div>
      <dl className="divide-y rounded-xl border text-sm">
        {rows.map((row) => (
          <div key={row.term} className="grid gap-1 px-5 py-4 sm:grid-cols-[12rem_1fr] sm:gap-6">
            <dt className="text-muted-foreground">{row.term}</dt>
            <dd className="min-w-0 font-medium">{row.detail ?? "Not set"}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

const scanDate = new Intl.DateTimeFormat("en", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" })

function LeadsSummary({ leads, open, strong, lastScan, ready }: { leads: number; open: number; strong: number; lastScan: string | null; ready: boolean }) {
  return (
    <section aria-labelledby="leads-summary-heading" className="grid gap-4">
      <h2 id="leads-summary-heading" className="text-sm font-medium">
        Leads
      </h2>
      <div className="flex flex-col items-start gap-4 rounded-xl border px-5 py-5 sm:flex-row sm:items-center sm:gap-6 sm:px-6">
        <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-signal-soft text-signal">
          <Radar className="size-5" aria-hidden="true" />
        </span>
        <div className="grid max-w-[60ch] gap-1">
          {leads === 0 ? (
            <>
              <p className="font-medium">No leads yet</p>
              <p className="text-sm leading-relaxed text-muted-foreground">
                {ready
                  ? "Scan your territory to find businesses that could buy what you sell, scored and with a suggested approach."
                  : "Analyze your business first. The scan uses it to know what you sell and who buys it."}
              </p>
            </>
          ) : (
            <>
              <p className="font-medium">
                <span className="tabular-nums">{open}</span> open {open === 1 ? "lead" : "leads"},{" "}
                <span className="tabular-nums">{strong}</span> strong
              </p>
              <p className="text-sm text-muted-foreground">
                {leads} in total{lastScan ? `. Last scan ${scanDate.format(new Date(lastScan))} UTC.` : "."}
              </p>
            </>
          )}
        </div>
        {ready || leads > 0 ? (
          <Button asChild variant="outline" size="xl" className="w-full sm:ml-auto sm:w-auto">
            <Link href="/dashboard/leads">
              {leads === 0 ? "Find leads" : "View leads"}
            </Link>
          </Button>
        ) : null}
      </div>
    </section>
  )
}

function OverviewSkeleton() {
  return (
    <div className="grid gap-10" aria-busy="true" aria-label="Loading overview">
      <div className="grid gap-2">
        <div className="h-8 w-56 rounded-md bg-muted" />
        <div className="h-5 w-44 rounded-md bg-muted" />
      </div>
      <div className="h-72 rounded-xl border" />
      <div className="h-40 rounded-xl border" />
      <div className="h-36 rounded-xl border border-dashed" />
      <div className="h-28 rounded-xl border" />
    </div>
  )
}
