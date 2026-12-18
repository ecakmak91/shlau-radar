"use client"

import { useActionState, useId, useMemo, useState, useTransition } from "react"
import { ArrowDown, ArrowUp, ChevronDown, FlaskConical, Loader2, Mail, MapPin, Phone } from "lucide-react"

import { Button } from "@/components/ui/button"
import { type StatusState, updateLeadStatusAction } from "@/lib/leads/actions"
import {
  filterAndSortLeads,
  LEAD_STATUSES,
  type LeadFilters,
  type LeadRow,
  type LeadStatus,
  SCORE_BAND_LABELS,
  SCORE_FILTERS,
  type ScoreFilter,
  scoreBand,
  DATA_PROVIDER_LABELS,
  SORT_KEYS,
  SORT_LABELS,
  type SortKey,
  STATUS_LABELS,
} from "@/lib/leads/core"
import { compassPoint, compassWord, kmText } from "@/lib/leads/geo"
import type { LeadResearch as Research } from "@/lib/enrichment/data"
import type { StoredStrategy } from "@/lib/strategy/data"
import { cn } from "@/lib/utils"

import { Detail, DetailGroup, InferredTag, SimulatedTag, SourceUrl } from "./detail-parts"
import { LeadOutreach } from "./lead-outreach"
import type { VideoContext } from "./lead-video"
import { LeadResearch } from "./lead-research"

const DEFAULT_FILTERS: LeadFilters = { minScore: 0, industry: "all", status: "open" }

export function LeadList({
  rows,
  latestCampaignId,
  research = {},
  strategies = {},
  canPrepare = false,
  video,
}: {
  rows: LeadRow[]
  latestCampaignId: string | null
  /** Newest website research per lead id. */
  research?: Record<string, Research>
  /** Newest outreach plan per lead id. */
  strategies?: Record<string, StoredStrategy>
  /** Whether the rep has a business analysis to build plans on. */
  canPrepare?: boolean
  /** Newest video per lead, today's video usage and what a request shares. */
  video?: VideoContext
}) {
  const [filters, setFilters] = useState<LeadFilters>(DEFAULT_FILTERS)
  const [sort, setSort] = useState<SortKey>("score")
  const [open, setOpen] = useState<string | null>(null)

  const industries = useMemo(() => [...new Set(rows.map((r) => r.industry))].sort((a, b) => a.localeCompare(b, "en")), [rows])
  const shown = useMemo(() => filterAndSortLeads(rows, filters, sort), [rows, filters, sort])
  const filtered = filters.minScore !== 0 || filters.industry !== "all" || filters.status !== "open"

  return (
    <section aria-labelledby="leads-heading" className="grid gap-4">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <h2 id="leads-heading" className="text-sm font-medium">
          Your leads{" "}
          <span className="font-normal text-muted-foreground tabular-nums" aria-live="polite">
            {shown.length === rows.length ? rows.length : `${shown.length} of ${rows.length}`}
          </span>
        </h2>
        <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:items-end">
          <FilterSelect
            label="Score"
            value={String(filters.minScore)}
            onChange={(v) => setFilters((f) => ({ ...f, minScore: Number(v) as ScoreFilter }))}
            options={SCORE_FILTERS.map((s) => ({ value: String(s), label: s === 0 ? "Any score" : `${s} and up` }))}
          />
          <FilterSelect
            label="Industry"
            value={filters.industry}
            onChange={(v) => setFilters((f) => ({ ...f, industry: v }))}
            options={[{ value: "all", label: "All industries" }, ...industries.map((i) => ({ value: i, label: i }))]}
          />
          <FilterSelect
            label="Status"
            value={filters.status}
            onChange={(v) => setFilters((f) => ({ ...f, status: v as LeadFilters["status"] }))}
            options={[
              { value: "open", label: "Open leads" },
              { value: "all", label: "All statuses" },
              ...LEAD_STATUSES.map((s) => ({ value: s, label: STATUS_LABELS[s] })),
            ]}
          />
          <FilterSelect
            label="Sort by"
            className="md:hidden"
            value={sort}
            onChange={(v) => setSort(v as SortKey)}
            options={SORT_KEYS.map((k) => ({ value: k, label: SORT_LABELS[k] }))}
          />
        </div>
      </div>

      {shown.length === 0 ? (
        <div className="flex flex-col items-start gap-3 rounded-xl border border-dashed px-5 py-8 sm:px-6">
          <p className="font-medium">No leads match these filters</p>
          <p className="text-sm text-muted-foreground">
            {filters.status === "open" && rows.every((r) => r.status === "disqualified" || r.status === "archived")
              ? "Every lead is set aside as not a fit or archived."
              : "Try a lower score or another industry."}
          </p>
          {filtered ? (
            <Button variant="outline" size="lg" onClick={() => setFilters(DEFAULT_FILTERS)} className="h-10 sm:h-9">
              Clear filters
            </Button>
          ) : null}
        </div>
      ) : (
        <>
          {/* Desktop and tablet: a sortable table. */}
          <div className="hidden overflow-hidden rounded-xl border md:block">
            <table className="w-full table-fixed text-sm">
              <caption className="sr-only">Leads, sorted by {SORT_LABELS[sort].toLocaleLowerCase("en")}. Select a business to see details.</caption>
              <thead className="border-b bg-muted/40 text-left text-[0.8125rem] text-muted-foreground">
                <tr>
                  <SortHeader label="Score" sortKey="score" sort={sort} onSort={setSort} className="w-[7.5rem] pl-5" />
                  <SortHeader label="Business" sortKey="name" sort={sort} onSort={setSort} />
                  <SortHeader label="Distance" sortKey="distance" sort={sort} onSort={setSort} className="w-[6.5rem]" />
                  <th scope="col" className="hidden px-3 py-2.5 font-medium lg:table-cell">
                    Buying signal
                  </th>
                  <SortHeader label="Added" sortKey="newest" sort={sort} onSort={setSort} className="w-[6.5rem]" />
                  <th scope="col" className="w-[7.5rem] py-2.5 pr-5 pl-3 font-medium">
                    Status
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((row) => {
                  const expanded = open === row.id
                  const detailsId = `lead-${row.id}`
                  return (
                    <LeadTableRows
                      key={row.id}
                      row={row}
                      expanded={expanded}
                      detailsId={detailsId}
                      fresh={row.campaignId === latestCampaignId}
                      onToggle={() => setOpen(expanded ? null : row.id)}
                      research={research[row.id]}
                      strategy={strategies[row.id]}
                      canPrepare={canPrepare} video={video}
                    />
                  )
                })}
              </tbody>
            </table>
          </div>

          {/* Phones: one card per lead. */}
          <ul className="grid gap-3 md:hidden">
            {shown.map((row) => {
              const expanded = open === row.id
              const detailsId = `lead-m-${row.id}`
              return (
                <li key={row.id} className="rounded-xl border">
                  <button
                    type="button"
                    aria-expanded={expanded}
                    aria-controls={detailsId}
                    onClick={() => setOpen(expanded ? null : row.id)}
                    className="grid w-full gap-2 rounded-xl px-4 py-3.5 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                  >
                    <span className="flex items-start justify-between gap-3">
                      <span className="grid min-w-0 gap-0.5">
                        <BusinessName row={row} fresh={row.campaignId === latestCampaignId} />
                        <span className="text-[0.8125rem] text-muted-foreground">
                          {industryLabel(row)}
                          {row.distanceKm !== null ? <span className="tabular-nums">, {distanceLabel(row)}</span> : null}
                        </span>
                      </span>
                      <ScoreBadge score={row.opportunityScore} />
                    </span>
                    {row.buyingSignal ? (
                      <span className="line-clamp-2 text-[0.8125rem] text-muted-foreground">{row.buyingSignal}</span>
                    ) : !row.isSimulated && row.placeCategory ? (
                      <span className="line-clamp-1 text-[0.8125rem] text-muted-foreground">Listed as {row.placeCategory}</span>
                    ) : null}
                    <span className="flex items-center justify-between text-[0.8125rem]">
                      <StatusLabel status={row.status} />
                      <span className="inline-flex items-center gap-1 text-muted-foreground">
                        {expanded ? "Hide details" : "Details"}
                        <ChevronDown className={cn("size-4 transition-transform", expanded && "rotate-180")} aria-hidden="true" />
                      </span>
                    </span>
                  </button>
                  {expanded ? (
                    <div id={detailsId} className="border-t px-4 py-4">
                      <LeadDetails row={row} research={research[row.id]} strategy={strategies[row.id]} canPrepare={canPrepare} video={video} />
                    </div>
                  ) : null}
                </li>
              )
            })}
          </ul>
        </>
      )}
    </section>
  )
}

function LeadTableRows({
  row,
  expanded,
  detailsId,
  fresh,
  onToggle,
  research,
  strategy,
  canPrepare,
  video,
}: {
  row: LeadRow
  expanded: boolean
  detailsId: string
  fresh: boolean
  onToggle: () => void
  research?: Research
  strategy?: StoredStrategy
  canPrepare: boolean
  video?: VideoContext
}) {
  return (
    <>
      <tr className={cn("border-b align-top transition-colors last:border-b-0 hover:bg-muted/30", expanded && "border-b-0 bg-muted/30")}>
        <td className="py-3 pr-3 pl-5">
          <ScoreBadge score={row.opportunityScore} />
        </td>
        <td className="min-w-0 px-3 py-3">
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={detailsId}
            onClick={onToggle}
            className="group -mx-1 -my-0.5 grid w-[calc(100%+0.5rem)] min-w-0 gap-0.5 rounded-md px-1 py-0.5 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <BusinessName row={row} fresh={fresh} className="group-hover:underline group-hover:decoration-border group-hover:underline-offset-4" />
              <ChevronDown className={cn("size-4 shrink-0 text-muted-foreground transition-transform", expanded && "rotate-180")} aria-hidden="true" />
            </span>
            <span className="truncate text-[0.8125rem] text-muted-foreground">{industryLabel(row)}</span>
          </button>
        </td>
        <td className="px-3 py-3 tabular-nums">{row.distanceKm !== null ? distanceLabel(row) : "Unknown"}</td>
        <td className="hidden px-3 py-3 lg:table-cell">
          <p className="line-clamp-2 text-[0.8125rem] text-muted-foreground">
            {row.buyingSignal ?? (row.isSimulated ? "None recorded" : row.dataProvider === "verified" ? "None found on its website" : "None found in the listing")}
          </p>
        </td>
        <td className="px-3 py-3 text-[0.8125rem] text-muted-foreground tabular-nums">{shortDate.format(new Date(row.createdAt))}</td>
        <td className="py-3 pr-5 pl-3">
          <StatusLabel status={row.status} />
        </td>
      </tr>
      {expanded ? (
        <tr className="border-b bg-muted/30 last:border-b-0">
          <td colSpan={6} id={detailsId} className="px-5 pt-1 pb-5">
            <LeadDetails row={row} research={research} strategy={strategy} canPrepare={canPrepare} video={video} />
          </td>
        </tr>
      ) : null}
    </>
  )
}

function SortHeader({
  label,
  sortKey,
  sort,
  onSort,
  className,
}: {
  label: string
  sortKey: SortKey
  sort: SortKey
  onSort: (key: SortKey) => void
  className?: string
}) {
  const active = sort === sortKey
  // Score and newest sort high to low; distance and name low to high.
  const descending = sortKey === "score" || sortKey === "newest"
  const Icon = descending ? ArrowDown : ArrowUp
  return (
    <th scope="col" aria-sort={active ? (descending ? "descending" : "ascending") : undefined} className={cn("px-3 py-1.5 font-medium", className)}>
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={cn(
          "-mx-1.5 inline-flex h-8 items-center gap-1 rounded-md px-1.5 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50",
          active && "text-foreground",
        )}
      >
        {label}
        <Icon className={cn("size-3.5", !active && "opacity-0")} aria-hidden="true" />
        {!active ? <span className="sr-only">, sort</span> : null}
      </button>
    </th>
  )
}

function BusinessName({ row, fresh, className }: { row: LeadRow; fresh: boolean; className?: string }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span className={cn("truncate font-medium text-foreground", className)}>{row.businessName}</span>
      {row.isSimulated ? (
        <FlaskConical className="size-3.5 shrink-0 text-muted-foreground" aria-label="Simulated business" role="img" />
      ) : null}
      {fresh ? (
        <span className="shrink-0 rounded-full bg-signal-soft px-1.5 text-[0.6875rem] font-medium text-signal">New</span>
      ) : null}
    </span>
  )
}

function ScoreBadge({ score }: { score: number | null }) {
  if (score === null) return <span className="text-muted-foreground">No score</span>
  const band = scoreBand(score)
  return (
    <span className="inline-flex shrink-0 items-center gap-2" aria-label={`Opportunity score ${score} of 100, ${SCORE_BAND_LABELS[band].toLocaleLowerCase("en")}`}>
      <span className="text-base font-semibold tabular-nums">{score}</span>
      <span className="grid gap-1" aria-hidden="true">
        <span className="text-[0.6875rem] leading-none text-muted-foreground">{SCORE_BAND_LABELS[band]}</span>
        <span className="h-1 w-10 overflow-hidden rounded-full bg-border">
          <span
            className={cn("block h-full rounded-full", band === "strong" ? "bg-signal" : band === "good" ? "bg-foreground/60" : "bg-foreground/30")}
            style={{ width: `${score}%` }}
          />
        </span>
      </span>
    </span>
  )
}

function StatusLabel({ status }: { status: LeadStatus }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[0.8125rem]">
      <span
        className={cn(
          "size-1.5 rounded-full",
          status === "new" ? "bg-signal" : status === "disqualified" || status === "archived" ? "bg-muted-foreground/40" : "bg-foreground/70",
        )}
        aria-hidden="true"
      />
      {STATUS_LABELS[status]}
    </span>
  )
}

/** "2.4 km NE" for real leads; distance only for simulated ones, whose direction is invented. */
function distanceLabel(row: LeadRow) {
  if (row.distanceKm === null) return "Unknown"
  const km = `${kmText(row.distanceKm)}\u00a0km`
  return row.bearingDeg !== null ? `${km} ${compassPoint(row.bearingDeg)}` : km
}

/**
 * Two halves, labelled by where they come from. Business details: what the
 * listing says (Amazon Location) or invented (mock). Sales opportunity:
 * inferred from the rep's business analysis, never presented as fact.
 */
function LeadDetails({ row, research, strategy, canPrepare, video }: { row: LeadRow; research?: Research; strategy?: StoredStrategy; canPrepare: boolean; video?: VideoContext }) {
  const real = !row.isSimulated
  const onSite = row.dataProvider === "verified"
  return (
    <div className="grid gap-6">
      <div className="grid gap-6 text-sm lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] lg:gap-10">
        <div className="grid content-start gap-4">
          <DetailGroup
            title="Sales opportunity"
            tag={real ? <InferredTag /> : <SimulatedTag />}
            note={real ? (onSite ? "Worked out from your business analysis and what its website says. Check it before you reach out." : "Worked out from your business analysis and the listing’s category. Check it before you reach out.") : undefined}
          />
          <Detail title="Why it’s a fit">{row.whyFit ?? "No reason recorded."}</Detail>
          <Detail title="Buying signal">
            {row.buyingSignal ?? (real ? <span className="text-muted-foreground">{onSite ? "None found. Its website shows no sign of buying intent." : "None found. The scan reads business listings, which don’t show buying intent."}</span> : "None recorded.")}
          </Detail>
          <Detail title="What to sell">
            {row.matchedServices.length ? (
              <ul className="flex flex-wrap gap-1.5">
                {row.matchedServices.map((s) => (
                  <li key={s} className="rounded-md border bg-background px-2 py-0.5 text-[0.8125rem]">
                    {s}
                  </li>
                ))}
              </ul>
            ) : (
              "No match recorded."
            )}
          </Detail>
          <Detail title="Recommended approach">{row.salesApproach ?? "None recorded."}</Detail>
        </div>

        <div className="grid content-start gap-4">
          <DetailGroup title="Business details" tag={real ? <ListingTag provider={row.dataProvider} /> : <SimulatedTag />} />
          {real && row.placeCategory ? <Detail title="Listed as">{row.placeCategory}</Detail> : null}
          {onSite ? <Detail title="Found for">{row.industry}, a customer industry from your business analysis. Check what the business actually does on its website.</Detail> : null}
          <Detail title="Location">
            <span className="flex items-start gap-1.5">
              <MapPin className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span>
                {row.address ?? (onSite ? <span className="text-muted-foreground">Its website doesn’t show a clear address</span> : "No address")}
                {row.distanceKm !== null ? (
                  <span className="text-muted-foreground tabular-nums">
                    , {kmText(row.distanceKm)}&nbsp;km{row.bearingDeg !== null ? ` to the ${compassWord(row.bearingDeg)}` : " away"}
                  </span>
                ) : null}
              </span>
            </span>
          </Detail>
          {real ? (
            <Detail title="Contact">
              {row.phone || row.email ? (
                <ul className="grid gap-1">
                  {row.phone ? (
                    <li className="flex items-center gap-1.5">
                      <Phone className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <a href={`tel:${row.phone.replace(/[^\d+]/g, "")}`} className="tabular-nums underline decoration-border underline-offset-2 outline-none hover:decoration-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
                        {row.phone}
                      </a>
                    </li>
                  ) : null}
                  {row.email ? (
                    <li className="flex min-w-0 items-center gap-1.5">
                      <Mail className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="break-all">{row.email}</span>
                    </li>
                  ) : null}
                </ul>
              ) : (
                <span className="text-muted-foreground">{onSite ? "No phone or email on its website." : "No phone or email listed."}</span>
              )}
            </Detail>
          ) : null}
          <Detail title="Website">
            {row.website ? <SourceUrl url={row.website} simulated={row.isSimulated} /> : real ? <span className="text-muted-foreground">None listed</span> : "None found"}
          </Detail>
          <StatusControl row={row} />
          {row.sources.length ? (
            <Detail title="Sources">
              <ul className="grid gap-2.5">
                {row.sources.map((s) => (
                  <li key={s.url} className="grid gap-0.5">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="font-medium">{s.title ?? s.sourceType}</span>
                      {s.isSimulated ? <SimulatedTag /> : null}
                    </span>
                    <SourceUrl url={s.url} simulated={s.isSimulated} />
                    {s.excerpt ? <span className="text-[0.8125rem] text-muted-foreground">{s.excerpt}</span> : null}
                  </li>
                ))}
              </ul>
            </Detail>
          ) : null}
          {real && row.dataProvider === "amazon-location" ? (
            <LocationAttribution className="text-[0.75rem]" />
          ) : null}
        </div>
      </div>
      <LeadResearch row={row} research={research} />
      <LeadOutreach row={row} stored={strategy} canPrepare={canPrepare} video={video} researched={research?.result?.status === "complete"} />
    </div>
  )
}


/**
 * A website-verified lead's industry is the target industry the territory
 * search used, not the business's own type (nothing from the listing is kept).
 */
function industryLabel(row: LeadRow): string {
  return row.dataProvider === "verified" ? `Found for ${row.industry}` : row.industry
}

/** Real listing data: solid outline, the counterpart of the dashed Simulated tag. */
function ListingTag({ provider }: { provider: LeadRow["dataProvider"] }) {
  return (
    <span className="inline-flex h-5 items-center gap-1 rounded-full border border-foreground/25 px-1.5 text-[0.6875rem] text-foreground/80">
      <MapPin className="size-3" aria-hidden="true" />
      {provider === "amazon-location" ? "From Amazon Location" : DATA_PROVIDER_LABELS[provider]}
    </span>
  )
}


export const LOCATION_ATTRIBUTION_URL = "https://docs.aws.amazon.com/location/latest/developerguide/data-attribution.html"

/**
 * The notice AWS Service Terms 82.10 asks apps to pass through to anyone who
 * receives Amazon Location data, with the link the data attribution page
 * asks for. Shown next to every real listing and on the leads page in live
 * mode. Its wording must not hide or change the providers' own notices.
 */
export function LocationAttribution({ className }: { className?: string }) {
  return (
    <p className={cn("text-muted-foreground", className)}>
      Business data from Amazon Location Service and its data providers. Listings can be out of date.{" "}
      <a
        href={LOCATION_ATTRIBUTION_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="underline underline-offset-2 hover:text-foreground focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        Data attribution<span className="sr-only"> (opens in a new tab)</span>
      </a>
    </p>
  )
}

/** Page-level marker for live discovery, next to the heading. */
export function LiveDataBadge() {
  return (
    <span className="inline-flex h-5 items-center gap-1 rounded-full border border-foreground/25 px-2 text-[0.6875rem] font-medium text-foreground/80">
      <MapPin className="size-3" aria-hidden="true" />
      Live: Amazon Location
    </span>
  )
}




const initialStatus: StatusState = { status: "idle" }

function StatusControl({ row }: { row: LeadRow }) {
  const [state, action, pending] = useActionState(updateLeadStatusAction, initialStatus)
  const [, startTransition] = useTransition()
  const [value, setValue] = useState<LeadStatus>(row.status)
  const id = useId()

  return (
    <div className="grid gap-1">
      <label htmlFor={id} className="text-[0.8125rem] font-medium text-muted-foreground">
        Status
      </label>
      <div className="flex items-center gap-3">
        <div className="relative w-full max-w-[13rem]">
          <select
            id={id}
            value={value}
            onChange={(e) => {
              const next = e.target.value as LeadStatus
              setValue(next)
              const data = new FormData()
              data.set("leadId", row.id)
              data.set("status", next)
              startTransition(() => action(data))
            }}
            className={SELECT}
          >
            {LEAD_STATUSES.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABELS[s]}
              </option>
            ))}
          </select>
          <ChevronDown className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        </div>
        <span className="text-[0.8125rem] text-muted-foreground" aria-live="polite">
          {pending ? (
            <span className="inline-flex items-center gap-1.5">
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              Saving…
            </span>
          ) : state.status === "success" ? (
            "Saved"
          ) : null}
        </span>
      </div>
      {state.status === "error" && !pending ? <p className="text-[0.8125rem] text-destructive">{state.message}</p> : null}
    </div>
  )
}

function FilterSelect({
  label,
  value,
  options,
  onChange,
  className,
}: {
  label: string
  value: string
  options: { value: string; label: string }[]
  onChange: (value: string) => void
  className?: string
}) {
  const id = useId()
  return (
    <div className={cn("grid min-w-0 gap-1", className)}>
      <label htmlFor={id} className="text-[0.75rem] text-muted-foreground">
        {label}
      </label>
      <div className="relative">
        <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={cn(SELECT, "sm:w-auto sm:min-w-[9.5rem]")}>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <ChevronDown className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
      </div>
    </div>
  )
}

const SELECT =
  "h-11 w-full appearance-none truncate rounded-lg border border-input bg-background pr-9 pl-3 text-base text-foreground outline-none sm:h-9 md:text-sm dark:bg-input/30 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 [&>option]:bg-popover [&>option]:text-popover-foreground"

const shortDate = new Intl.DateTimeFormat("en", { day: "numeric", month: "short", timeZone: "UTC" })
