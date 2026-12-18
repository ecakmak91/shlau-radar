"use client"

import Link from "next/link"
import { useActionState, useEffect, useRef, useState } from "react"
import { Check, Loader2, Radar } from "lucide-react"

import { FormMessage } from "@/components/auth/form-parts"
import { Button } from "@/components/ui/button"
import { scanTerritoryAction, type ScanState } from "@/lib/leads/actions"
import { cn } from "@/lib/utils"
import { type RadarPoint, TerritoryRadar } from "./territory-radar"

export type BlockReason = "no-territory" | "no-analysis" | "stale-analysis" | "no-industries" | "no-services"

const BLOCKED: Record<BlockReason, { title: string; body: string; href: string; cta: string }> = {
  "no-territory": {
    title: "Set your territory first",
    body: "The scan needs your website, country and a city or address to search around.",
    href: "/dashboard/profile",
    cta: "Edit profile",
  },
  "no-analysis": {
    title: "Analyze your business first",
    body: "The scan reads your business analysis to know what you sell and which businesses buy it. You don’t need to type anything.",
    href: "/dashboard",
    cta: "Go to business analysis",
  },
  "stale-analysis": {
    title: "Your business analysis is out of date",
    body: "Your website changed since the analysis. Regenerate it so the scan looks for the right customers.",
    href: "/dashboard",
    cta: "Go to business analysis",
  },
  "no-industries": {
    title: "Add a customer industry",
    body: "Your business analysis lists no customer industries, so there’s nothing to search for. Correct it to add at least one.",
    href: "/dashboard",
    cta: "Go to business analysis",
  },
  "no-services": {
    title: "Add a product or service",
    body: "Your business analysis lists no products or services to match against. Correct it to add at least one.",
    href: "/dashboard",
    cta: "Go to business analysis",
  },
}

const initial: ScanState = { status: "idle" }

export type QuotaView = { target: number; used: number; remaining: number }

export function ScanPanel({
  blocked,
  place,
  area,
  radiusKm,
  industries,
  services,
  target,
  quota,
  live,
  lastScan,
  points,
}: {
  blocked: BlockReason | null
  place: string
  area: string
  radiusKm: number
  industries: string[]
  services: string[]
  target: number
  /** Today's new leads against the daily target; null before a profile exists. */
  quota: QuotaView | null
  /** True when the live provider (Amazon Location) runs scans. */
  live: boolean
  lastScan: { at: string; found: number } | null
  points: RadarPoint[]
}) {
  const [state, action, pending] = useActionState(scanTerritoryAction, initial)
  const remaining = quota?.remaining ?? target
  const targetMet = !blocked && quota !== null && quota.remaining <= 0
  const resultRef = useRef<HTMLDivElement>(null)

  // Announce the outcome and move focus to it once a scan finishes.
  useEffect(() => {
    if (state.status !== "idle") resultRef.current?.focus()
  }, [state])

  return (
    <section aria-labelledby="scan-heading" className="overflow-hidden rounded-xl border">
      <div className="grid md:grid-cols-[minmax(0,19rem)_minmax(0,1fr)] lg:grid-cols-[minmax(0,21rem)_minmax(0,1fr)]">
        <div className="flex flex-col items-center justify-center gap-3 border-b bg-muted/30 p-5 md:border-r md:border-b-0 md:p-6">
          <TerritoryRadar
            radiusKm={radiusKm}
            place={place}
            points={points}
            scanning={pending}
            inactive={blocked !== null}
            className="max-w-[17rem] md:max-w-none"
          />
          <RadarCaption live={live} points={points} place={place} />
        </div>

        <div className="grid content-start gap-5 px-5 py-5 sm:px-6 sm:py-6">
          <div className="grid gap-1">
            <h2 id="scan-heading" className="text-lg font-semibold tracking-[-0.01em]">
              {blocked ? BLOCKED[blocked].title : pending ? "Scanning your territory" : targetMet ? "Today’s leads are in" : "Scan your territory"}
            </h2>
            <p className="text-sm leading-relaxed text-muted-foreground">
              {blocked
                ? BLOCKED[blocked].body
                : targetMet
                  ? `You’ve added ${quota?.used ?? target} new leads today, your daily target. Scanning opens again after 00:00 UTC.`
                  : `Finds up to ${remaining} more ${remaining === 1 ? "business" : "businesses"} you don’t have yet within ${radiusKm} km${
                      live ? " from Amazon Location business listings" : ""
                    }, scores each one and says what to sell them.`}
            </p>
          </div>

          {blocked ? (
            <Button asChild size="xl" variant="outline" className="w-full sm:w-fit">
              <Link href={BLOCKED[blocked].href}>{BLOCKED[blocked].cta}</Link>
            </Button>
          ) : pending ? (
            <ScanSteps place={place} radiusKm={radiusKm} industries={industries} live={live} />
          ) : (
            <>
              <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[7.5rem_1fr]">
                {quota ? (
                  <>
                    <dt className="text-muted-foreground">Today</dt>
                    <dd className="-mt-2 sm:mt-0">
                      <QuotaMeter quota={quota} />
                    </dd>
                  </>
                ) : null}
                <dt className="text-muted-foreground">Area</dt>
                <dd className="-mt-2 sm:mt-0">
                  <span className="tabular-nums">{radiusKm}&nbsp;km</span> around {area}{" "}
                  <Link href="/dashboard/profile" className="text-muted-foreground underline decoration-border underline-offset-2 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
                    Change
                  </Link>
                </dd>
                <dt className="text-muted-foreground">Looking for</dt>
                <dd className="-mt-2 sm:mt-0">
                  <TagList items={industries} />
                </dd>
                <dt className="text-muted-foreground">Selling</dt>
                <dd className="-mt-2 sm:mt-0">
                  <TagList items={services} />
                </dd>
              </dl>
              <p className="-mt-1 text-[0.8125rem] text-muted-foreground">
                From your business analysis. To change what the scan looks for, correct the analysis on the overview.
              </p>
            </>
          )}

          {!blocked ? (
            <form action={action} className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <Button type="submit" size="xl" disabled={pending || targetMet} className="w-full sm:w-auto">
                {pending ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Radar aria-hidden="true" />}
                {pending ? "Scanning…" : targetMet ? "Daily target reached" : "Scan my territory"}
              </Button>
              {targetMet && target < 10 ? (
                <Link href="/dashboard/profile" className="text-[0.8125rem] text-muted-foreground underline decoration-border underline-offset-2 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
                  Raise your daily target to 10
                </Link>
              ) : lastScan && !pending ? (
                <p className="text-[0.8125rem] text-muted-foreground">
                  Last scan {formatWhen(lastScan.at)}: {lastScan.found} new {lastScan.found === 1 ? "lead" : "leads"}.
                </p>
              ) : null}
            </form>
          ) : null}

          <div ref={resultRef} tabIndex={-1} aria-live="polite" className="outline-none empty:hidden">
            {!pending && state.status === "error" ? (
              <FormMessage tone="error">
                {state.message}
                {state.fix ? (
                  <>
                    {" "}
                    <Link href={state.fix.href} className="underline underline-offset-2">
                      {state.fix.label}
                    </Link>
                  </>
                ) : null}
              </FormMessage>
            ) : null}
            {!pending && state.status === "success" ? <ScanOutcome state={state} /> : null}
          </div>
        </div>
      </div>
    </section>
  )
}

function ScanOutcome({ state }: { state: Extract<ScanState, { status: "success" }> }) {
  const { found, wanted, remaining, overQuota, radiusKm, simulated, verified } = state
  const leads = (n: number) => `${n} new ${n === 1 ? "lead" : "leads"}`
  if (verified) {
    const sites = `${verified.websitesChecked} ${verified.websitesChecked === 1 ? "website" : "websites"}`
    if (found === 0 && overQuota > 0) {
      return <FormMessage tone="info">Another scan filled today’s target while this one ran, so nothing more was added. Scanning opens again after 00:00 UTC.</FormMessage>
    }
    if (found === 0) {
      return (
        <FormMessage tone="info">
          No new leads this time. {verified.websitesChecked ? `We checked ${sites}, but none clearly showed the business, or they couldn’t be read.` : "None of the new businesses found nearby lists a website to check."}{" "}
          <Link href="/dashboard/profile" className="underline underline-offset-2">
            Widen your search radius
          </Link>{" "}
          or scan again later.
        </FormMessage>
      )
    }
    return (
      <FormMessage tone="success">
        Added {leads(found)} within {radiusKm}&nbsp;km, each checked on its own website ({sites} read). They’re listed below.
        {remaining === 0 ? " That’s today’s target." : ""}
        {found < wanted && overQuota === 0 ? ` That’s fewer than the ${wanted} left for today: only businesses whose own website could be checked were added.` : ""}
        {overQuota > 0 ? " Another scan filled the rest of today’s target." : ""}
      </FormMessage>
    )
  }
  if (found === 0 && overQuota > 0) {
    return <FormMessage tone="info">Another scan filled today’s target while this one ran, so nothing more was added. Scanning opens again after 00:00 UTC.</FormMessage>
  }
  if (found === 0) {
    return (
      <FormMessage tone="info">
        No new businesses this time. {simulated ? "Every business the scan found" : "Every matching business Amazon Location lists"} within{" "}
        {radiusKm}&nbsp;km is already in your list.{" "}
        <Link href="/dashboard/profile" className="underline underline-offset-2">
          Widen your search radius
        </Link>{" "}
        to find more.
      </FormMessage>
    )
  }
  const short = found < wanted && overQuota === 0
  return (
    <FormMessage tone="success">
      Found {leads(found)} within {radiusKm}&nbsp;km. They’re plotted on the radar and listed below.
      {remaining === 0 ? " That’s today’s target." : ""}
      {short
        ? ` That’s fewer than the ${wanted} left for today: ${simulated ? "the area is running out of new businesses" : "Amazon Location lists no more new matching businesses nearby"}. Nothing was made up to fill the gap.`
        : ""}
      {overQuota > 0 ? " Another scan filled the rest of today’s target." : ""}
    </FormMessage>
  )
}

/** Today's new leads as a row of slots, one per lead in the daily target. */
function QuotaMeter({ quota }: { quota: QuotaView }) {
  const used = Math.min(quota.used, quota.target)
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <span className="flex gap-1" aria-hidden="true">
        {Array.from({ length: quota.target }, (_, i) => (
          <span key={i} className={cn("h-2 w-3 rounded-[2px]", i < used ? "bg-signal" : "border border-foreground/20")} />
        ))}
      </span>
      <span className="tabular-nums">
        {used} of {quota.target} new leads
      </span>
      <span className="text-[0.8125rem] text-muted-foreground">resets 00:00 UTC</span>
    </span>
  )
}

function RadarCaption({ live, points, place }: { live: boolean; points: RadarPoint[]; place: string }) {
  const real = points.some((p) => p.bearing !== null)
  const simulated = points.some((p) => p.bearing === null)
  const text =
    real && simulated
      ? `North is up. Filled dots sit on their real bearing from ${place}; hollow ones are simulated.`
      : real || live
        ? `North is up. Each dot sits on its real distance and bearing from ${place}.`
        : "Simulated businesses: distances are invented and directions are only illustrative."
  return <p className="max-w-[17rem] text-center text-[0.75rem] leading-snug text-muted-foreground">{text}</p>
}

function TagList({ items }: { items: string[] }) {
  const shown = items.slice(0, 4)
  const more = items.length - shown.length
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label={items.join(", ")}>
      {shown.map((item) => (
        <li key={item} className="rounded-md border bg-background px-2 py-0.5 text-[0.8125rem]">
          {item}
        </li>
      ))}
      {more > 0 ? (
        <li className="px-1 py-0.5 text-[0.8125rem] text-muted-foreground" title={items.slice(4).join(", ")}>
          +{more} more
        </li>
      ) : null}
    </ul>
  )
}

function ScanSteps({ place, radiusKm, industries, live }: { place: string; radiusKm: number; industries: string[]; live: boolean }) {
  const looking =
    industries.length > 1
      ? `Looking for ${industries[0].toLocaleLowerCase("en")} and ${industries.length - 1} more ${industries.length === 2 ? "industry" : "industries"}`
      : `Looking for ${industries[0]?.toLocaleLowerCase("en") ?? "businesses"}`
  const steps = live
    ? [`Locating ${place}`, `${looking} within ${radiusKm} km`, "Measuring distance and direction", "Matching against your business analysis", "Saving new leads"]
    : [`Sweeping ${radiusKm} km around ${place}`, looking, "Checking buying signals", "Scoring opportunities", "Saving new leads"]
  const [current, setCurrent] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setCurrent((i) => Math.min(i + 1, steps.length - 1)), 700)
    return () => clearInterval(timer)
  }, [steps.length])

  return (
    <div className="grid gap-2" aria-busy="true">
      <ol className="grid gap-2">
        {steps.map((label, i) => {
          const done = i < current
          const active = i === current
          return (
            <li
              key={label}
              aria-current={active ? "step" : undefined}
              className={cn(
                "flex items-center gap-2.5 text-sm",
                done ? "text-foreground" : active ? "font-medium text-foreground" : "text-muted-foreground/70",
              )}
            >
              <span className="flex size-4 shrink-0 items-center justify-center" aria-hidden="true">
                {done ? <Check className="size-4 text-signal" /> : active ? <Loader2 className="size-4 animate-spin" /> : <span className="size-1.5 rounded-full bg-current" />}
              </span>
              {label}
            </li>
          )
        })}
      </ol>
      <p className="sr-only" aria-live="polite">
        {steps[current]}
      </p>
    </div>
  )
}

const when = new Intl.DateTimeFormat("en", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" })
const formatWhen = (iso: string) => `${when.format(new Date(iso))} UTC`
