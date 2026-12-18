"use client"

import { useActionState } from "react"
import { Globe, Loader2, Mail, MapPin, Phone, Quote } from "lucide-react"

import { Button } from "@/components/ui/button"
import { researchLeadAction, type ResearchState } from "@/lib/enrichment/actions"
import type { LeadResearch as Research } from "@/lib/enrichment/data"
import { type EnrichmentFailure, SIGNAL_LABELS } from "@/lib/enrichment/schema"
import type { LeadRow } from "@/lib/leads/core"

import { Detail, DetailGroup, InferredTag, SimulatedTag, SourceUrl } from "./detail-parts"

const FAILURE_TEXT: Record<EnrichmentFailure, string> = {
  blocked: "The website address isn’t one we can safely open.",
  unreachable: "The website didn’t answer.",
  timeout: "The website took too long to answer.",
  "not-html": "The address doesn’t lead to a web page.",
  "http-error": "The website returned an error.",
  "too-many-redirects": "The website redirected too many times.",
  empty: "The website had too little text to read.",
}

/**
 * Website research for one lead, on request. Facts copied from the
 * business's own site sit on the left with the page each came from; what
 * they could mean for the rep sits on the right, marked inferred. Mock
 * results are marked simulated throughout.
 */
export function LeadResearch({ row, research }: { row: LeadRow; research?: Research }) {
  const [state, action, pending] = useActionState<ResearchState, FormData>(researchLeadAction, { status: "idle" })
  const result = research?.result
  const simulated = research?.simulated ?? false
  const noWebsite = !row.website || result?.status === "no-website"

  return (
    <section aria-label={`Website research for ${row.businessName}`} className="grid gap-4 border-t pt-5 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold">Website research</h3>
            {research && simulated ? <SimulatedTag /> : null}
          </div>
          <p className="max-w-[60ch] text-[0.75rem] leading-snug text-muted-foreground">
            {noWebsite
              ? "Research reads a business’s own website."
              : research
                ? `Researched ${formatWhen(research.at)}${simulated ? " in mock mode: nothing was read" : ""}.`
                : "Reads up to four pages of the business’s own website: home, about, services and contact."}
          </p>
        </div>
        {noWebsite ? null : (
          <form action={action}>
            <input type="hidden" name="leadId" value={row.id} />
            <Button type="submit" variant="outline" size="sm" disabled={pending} className="min-h-9">
              {pending ? <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Globe className="size-3.5" aria-hidden="true" />}
              {pending ? "Reading the website…" : research ? "Research again" : "Research this business"}
            </Button>
          </form>
        )}
      </div>

      <p aria-live="polite" className="sr-only">
        {pending ? "Reading the website." : state.status === "done" ? "Research finished." : ""}
      </p>
      {state.status === "error" && state.message ? (
        <p role="alert" className="text-[0.8125rem] text-destructive">
          {state.message}
        </p>
      ) : null}

      {noWebsite ? (
        <p className="flex items-center gap-1.5 text-muted-foreground">
          <Globe className="size-3.5 shrink-0" aria-hidden="true" />
          Website not found
        </p>
      ) : result?.status === "failed" ? (
        <p className="text-muted-foreground">
          {result.failure ? FAILURE_TEXT[result.failure] : "The website couldn’t be read."} Nothing was saved from it.
        </p>
      ) : result?.status === "complete" ? (
        <Findings research={research!} />
      ) : null}
    </section>
  )
}

function Findings({ research }: { research: Research }) {
  const r = research.result!
  const sim = research.simulated
  const v = r.verified
  const hasContact = v.phones.length > 0 || v.emails.length > 0 || v.address || v.contactPage
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] lg:gap-10">
      <div className="grid content-start gap-4">
        <DetailGroup
          title="On their website"
          tag={sim ? <SimulatedTag /> : <WebsiteTag />}
          note={sim ? undefined : "Copied from the business’s own pages. Each item links to where it was found."}
        />
        {v.description ? (
          <Detail title="What they say they do">
            {v.description.text} <SourceLink url={v.description.source} simulated={sim} />
          </Detail>
        ) : null}
        {v.industry ? (
          <Detail title="Industry">
            {v.industry.text} <span className="text-muted-foreground">(as the site declares it)</span>
          </Detail>
        ) : null}
        {v.services.length ? (
          <Detail title="Services">
            <ul className="flex flex-wrap gap-1.5">
              {v.services.map((s) => (
                <li key={s.text} className="rounded-md border bg-background px-2 py-0.5 text-[0.8125rem]">
                  {s.text}
                </li>
              ))}
            </ul>
          </Detail>
        ) : null}
        <Detail title="Contact">
          {hasContact ? (
            <ul className="grid gap-1">
              {v.phones.map((p) => (
                <li key={p.value} className="flex items-center gap-1.5">
                  <Phone className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <a href={`tel:${p.value.replace(/[^\d+]/g, "")}`} className="tabular-nums underline decoration-border underline-offset-2 outline-none hover:decoration-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
                    {p.value}
                  </a>
                </li>
              ))}
              {v.emails.map((e) => (
                <li key={e.value} className="flex min-w-0 items-center gap-1.5">
                  <Mail className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="break-all">{e.value}</span>
                </li>
              ))}
              {v.address ? (
                <li className="flex items-start gap-1.5">
                  <MapPin className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span>{v.address.text}</span>
                </li>
              ) : null}
              {v.contactPage ? (
                <li>
                  <SourceUrl url={v.contactPage} simulated={sim} />
                </li>
              ) : null}
            </ul>
          ) : (
            <span className="text-muted-foreground">No phone number or business email address on the pages read.</span>
          )}
        </Detail>
        <Detail title="Buying signals">
          {r.signals.length ? (
            <ul className="grid gap-3">
              {r.signals.map((s) => (
                <li key={s.kind} className="grid gap-1">
                  <span className="font-medium">{SIGNAL_LABELS[s.kind]}</span>
                  <blockquote className="flex gap-1.5 border-l-2 border-signal/60 pl-2.5 text-[0.8125rem] text-foreground/85">
                    <Quote className="mt-0.5 size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span>{s.evidence}</span>
                  </blockquote>
                  <SourceUrl url={s.source} simulated={sim} />
                </li>
              ))}
            </ul>
          ) : (
            <span className="text-muted-foreground">None found on the pages read.</span>
          )}
        </Detail>
      </div>

      <div className="grid content-start gap-4">
        <DetailGroup
          title="What it could mean"
          tag={sim ? <SimulatedTag /> : <InferredTag />}
          note={sim ? undefined : "Our reading of the signals on the left. Check it before you reach out."}
        />
        {r.inferred.industry ? (
          <Detail title="Looks like">
            {r.inferred.industry.text} <span className="text-muted-foreground">(guessed from words on the site)</span>
          </Detail>
        ) : null}
        <Detail title="Sales opportunities">
          {r.inferred.opportunities.length ? (
            <ul className="grid gap-2">
              {r.inferred.opportunities.map((o) => (
                <li key={o.text}>{o.text}</li>
              ))}
            </ul>
          ) : (
            <span className="text-muted-foreground">None, because no buying signal was found.</span>
          )}
        </Detail>
        <Detail title="Pages read">
          <ul className="grid gap-1.5">
            {r.pages.map((p) => (
              <li key={p.url} className="grid">
                <span className="text-[0.8125rem] font-medium">{p.title}</span>
                <SourceUrl url={p.url} simulated={sim} />
              </li>
            ))}
          </ul>
        </Detail>
        {r.notes.length ? (
          <ul className="grid gap-1 text-[0.75rem] leading-snug text-muted-foreground">
            {r.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  )
}

/** Facts from the business's own website: solid outline, like the listing tag. */
function WebsiteTag() {
  return (
    <span className="inline-flex h-5 items-center gap-1 rounded-full border border-foreground/25 px-1.5 text-[0.6875rem] text-foreground/80">
      <Globe className="size-3" aria-hidden="true" />
      From their website
    </span>
  )
}

function SourceLink({ url, simulated }: { url: string; simulated: boolean }) {
  const path = url.replace(/^https?:\/\/[^/]+/, "") || "/"
  if (simulated) return <span className="text-[0.75rem] text-muted-foreground">({path})</span>
  return (
    <a href={url} target="_blank" rel="noopener noreferrer nofollow" className="text-[0.75rem] text-muted-foreground underline decoration-border underline-offset-2 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
      ({path})
    </a>
  )
}

function formatWhen(iso: string) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return "earlier"
  return d.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC"
}
