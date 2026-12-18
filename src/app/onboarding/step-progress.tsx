"use client"

import { usePathname } from "next/navigation"

import { ONBOARDING_STEPS } from "@/lib/profile/steps"
import { cn } from "@/lib/utils"

/** "Step 2 of 3" with a segment per step. Steps are reached through the forms, not links. */
export function StepProgress() {
  const pathname = usePathname()
  const current = ONBOARDING_STEPS.findIndex((s) => pathname.startsWith(s.href))
  if (current < 0) return null

  return (
    <nav aria-label="Onboarding progress" className="mb-8">
      <p className="mb-3 text-[0.8125rem] text-muted-foreground tabular-nums">
        Step {current + 1} of {ONBOARDING_STEPS.length}
      </p>
      <ol className="grid grid-cols-3 gap-2">
        {ONBOARDING_STEPS.map((step, i) => (
          <li key={step.key} aria-current={i === current ? "step" : undefined} className="grid gap-2">
            <span
              aria-hidden="true"
              className={cn("h-1 rounded-full", i <= current ? "bg-foreground" : "bg-border")}
            />
            <span
              className={cn(
                "hidden text-[0.8125rem] sm:block",
                i === current ? "font-medium text-foreground" : "text-muted-foreground",
              )}
            >
              <span className="sr-only">{i < current ? "Done: " : i === current ? "Current: " : "Next: "}</span>
              {step.title}
            </span>
            <span className="sr-only sm:hidden">
              {i < current ? "Done: " : i === current ? "Current: " : "Next: "}
              {step.title}
            </span>
          </li>
        ))}
      </ol>
    </nav>
  )
}
