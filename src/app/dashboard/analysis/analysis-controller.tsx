"use client"

import { useActionState, useEffect, useRef, useState } from "react"
import { Check, FlaskConical, Loader2, RefreshCw, Sparkles } from "lucide-react"

import { FormMessage, useActionSubmit } from "@/components/auth/form-parts"
import { Button } from "@/components/ui/button"
import { analyzeBusinessAction, type AnalyzeState } from "@/lib/analysis/actions"
import { cn } from "@/lib/utils"

const initial: AnalyzeState = { status: "idle" }

/**
 * The analysis section's frame: heading, the analyze or regenerate control, a
 * progress state while the server works, and the results (server-rendered,
 * passed in as children) the rest of the time.
 */
export function AnalysisController({
  host,
  hasAnalysis,
  simulated,
  providerSimulated,
  children,
}: {
  host: string
  hasAnalysis: boolean
  /** Whether the analysis on screen is simulated (the badge). */
  simulated: boolean
  /** Whether the next run will be: the configured provider, which sets the wording and pace. */
  providerSimulated: boolean
  children?: React.ReactNode
}) {
  const [state, formAction, pending] = useActionState(analyzeBusinessAction, initial)
  const submit = useActionSubmit(formAction)

  return (
    <section aria-labelledby="analysis-heading" className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex items-center gap-2.5">
          <h2 id="analysis-heading" className="scroll-mt-24 text-sm font-medium">
            Business analysis
          </h2>
          {simulated ? <SimulatedBadge /> : null}
        </div>
        {hasAnalysis && !pending ? (
          // Corrections are kept: findings the rep confirmed stay, removed ones don't come back.
          <form onSubmit={submit}>
            <Button type="submit" variant="ghost" size="sm" className="-my-1 h-9 text-muted-foreground sm:h-8">
              <RefreshCw aria-hidden="true" />
              Regenerate
            </Button>
          </form>
        ) : null}
      </div>

      {state.status === "error" && state.message && !pending ? <FormMessage tone="error">{state.message}</FormMessage> : null}

      {pending ? (
        <AnalysisProgress host={host} simulated={providerSimulated} />
      ) : hasAnalysis ? (
        children
      ) : (
        <EmptyState host={host} simulated={providerSimulated} onSubmit={submit} />
      )}
    </section>
  )
}

export function SimulatedBadge() {
  return (
    <span className="inline-flex h-5 items-center gap-1 rounded-full border border-dashed border-foreground/25 px-2 text-[0.6875rem] font-medium text-muted-foreground">
      <FlaskConical className="size-3" aria-hidden="true" />
      Simulated
    </span>
  )
}

function EmptyState({
  host,
  simulated,
  onSubmit,
}: {
  host: string
  simulated: boolean
  onSubmit: (event: React.FormEvent<HTMLFormElement>) => void
}) {
  return (
    <div className="flex flex-col gap-5 rounded-xl border px-5 py-6 sm:flex-row sm:items-center sm:gap-8 sm:px-6">
      <div className="grid max-w-[62ch] gap-1.5">
        <p className="font-medium">Let Shlau Radar work out what you sell and who buys it</p>
        <p className="text-sm leading-relaxed text-muted-foreground">
          It reads <span className="font-medium text-foreground">{host}</span> and your territory, then lists your
          services, ideal customers, buying signals and selling points. Review the findings and correct anything
          that’s off.
        </p>
        <p className="text-[0.8125rem] leading-relaxed text-muted-foreground">
          {simulated
            ? "Mock mode: results are simulated from your website address and company name. No website is loaded."
            : "It reads your home page and up to 4 pages linked from it, like services and about. Each finding links to the page it came from."}
        </p>
      </div>
      <form onSubmit={onSubmit} className="sm:ml-auto">
        <Button type="submit" size="xl" className="w-full sm:w-auto">
          <Sparkles aria-hidden="true" />
          Analyze my business
        </Button>
      </form>
    </div>
  )
}

const STEPS = [
  "Reading {host} and the pages it links to",
  "Identifying products and services",
  "Mapping ideal customers and industries",
  "Finding buying signals and opportunities",
  "Saving the findings",
]

/** Steps advance on a timer while the server works; the last one waits for it. */
function AnalysisProgress({ host, simulated }: { host: string; simulated: boolean }) {
  const [current, setCurrent] = useState(0)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    ref.current?.focus()
    // A real analysis reads pages and waits for the model: 10 to 30 seconds, not 2.
    const timer = setInterval(() => setCurrent((i) => Math.min(i + 1, STEPS.length - 1)), simulated ? 520 : 3200)
    return () => clearInterval(timer)
  }, [simulated])

  const label = (i: number) => STEPS[i].replace("{host}", host)

  return (
    <div
      ref={ref}
      tabIndex={-1}
      aria-busy="true"
      className="grid gap-5 rounded-xl border px-5 py-6 outline-none sm:px-6"
    >
      <div className="flex items-center gap-3">
        <RadarSweep />
        <div className="grid gap-0.5">
          <p className="font-medium">Analyzing your business</p>
          <p className="text-[0.8125rem] text-muted-foreground">
            {simulated ? "This takes a few seconds." : "This takes up to half a minute."}
          </p>
        </div>
      </div>
      <ol className="grid gap-2.5">
        {STEPS.map((_, i) => {
          const done = i < current
          const active = i === current
          return (
            <li
              key={i}
              aria-current={active ? "step" : undefined}
              className={cn(
                "flex items-center gap-2.5 text-sm transition-colors",
                done ? "text-foreground" : active ? "font-medium text-foreground" : "text-muted-foreground/70",
              )}
            >
              <span className="flex size-4 shrink-0 items-center justify-center" aria-hidden="true">
                {done ? (
                  <Check className="size-4 text-signal" />
                ) : active ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <span className="size-1.5 rounded-full bg-current" />
                )}
              </span>
              {label(i)}
            </li>
          )
        })}
      </ol>
      <p className="sr-only" aria-live="polite">
        {label(current)}
      </p>
    </div>
  )
}

/** The radar mark with a rotating sweep. Still under reduced motion. */
function RadarSweep() {
  return (
    <svg viewBox="0 0 40 40" className="size-10 shrink-0" aria-hidden="true">
      <circle cx="20" cy="20" r="18" fill="none" className="stroke-border" />
      <circle cx="20" cy="20" r="11" fill="none" className="stroke-border" />
      <g
        className="animate-spin [animation-duration:2.4s] motion-reduce:animate-none"
        style={{ transformBox: "view-box", transformOrigin: "20px 20px" }}
      >
        <path d="M20 20 L20 2 A18 18 0 0 1 35.6 11 Z" className="fill-signal/20" />
        <line x1="20" y1="20" x2="20" y2="2" className="stroke-signal" strokeWidth="1.5" />
      </g>
      <circle cx="20" cy="20" r="2" className="fill-foreground" />
    </svg>
  )
}
