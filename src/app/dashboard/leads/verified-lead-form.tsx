"use client"

import { useActionState, useId } from "react"

import { Field, FormMessage, SubmitButton, useFocusFirstError } from "@/components/auth/form-parts"
import { Label } from "@/components/ui/label"
import { addVerifiedLeadAction, type VerifiedLeadState } from "@/lib/leads/verified-actions"

const TEXTAREA =
  "w-full min-w-0 resize-y rounded-lg border border-input bg-transparent px-3 py-2 text-base leading-snug outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30"

const initial: VerifiedLeadState = { status: "idle" }

/**
 * Live test accounts only: add one business found and checked by hand. Every
 * detail must come from the business's own website or another permitted
 * source, never from an Amazon Location result.
 */
export function VerifiedLeadForm() {
  const [state, formAction] = useActionState(addVerifiedLeadAction, initial)
  const formRef = useFocusFirstError(state)
  const reasonId = useId()
  const sourcesId = useId()
  const e = state.fieldErrors ?? {}

  return (
    <details className="group rounded-xl border border-border px-4 py-3 sm:px-5">
      <summary className="cursor-pointer text-[0.9375rem] font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
        Add a verified lead
      </summary>
      <form ref={formRef} action={formAction} className="mt-4 grid gap-4" noValidate>
        <p className="max-w-[72ch] text-[0.8125rem] leading-relaxed text-muted-foreground">
          For a business you checked yourself. Enter only what its own website or another permitted source states. Don’t copy anything from a map or
          Amazon Location result: no coordinates, listing details or reviews.
        </p>
        {state.message ? <FormMessage tone={state.status === "done" ? "success" : "error"}>{state.message}</FormMessage> : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Business name" name="businessName" required maxLength={300} error={e.businessName} />
          <Field label="Official website" name="website" required inputMode="url" placeholder="https://" maxLength={500} error={e.website} />
          <Field label="Category" name="category" maxLength={200} hint="What the business does, in a few words." />
          <Field label="Address" name="address" maxLength={500} hint="As the website states it." />
          <Field label="Phone" name="phone" type="tel" maxLength={50} />
          <Field label="Public business email" name="email" type="email" maxLength={200} error={e.email} hint="Only an address the business publishes." />
          <Field label="Fit score" name="score" inputMode="numeric" maxLength={3} error={e.score} hint="0 to 100." />
          <Field label="Services that fit" name="services" maxLength={1200} hint="Yours, separated by commas." />
        </div>
        <div className="grid gap-2">
          <Label htmlFor={reasonId}>Why this business</Label>
          <textarea id={reasonId} name="reason" rows={3} maxLength={4000} aria-invalid={e.reason ? true : undefined} className={TEXTAREA} />
          {e.reason ? <p className="text-[0.8125rem] text-destructive">{e.reason}</p> : null}
        </div>
        <Field label="Buying signal" name="signal" maxLength={500} hint="Something on its website that suggests it needs you now. Optional." />
        <div className="grid gap-2">
          <Label htmlFor={sourcesId}>Sources</Label>
          <textarea
            id={sourcesId}
            name="sources"
            rows={3}
            placeholder={"https://business.example/about About us"}
            aria-invalid={e.sources ? true : undefined}
            className={TEXTAREA}
          />
          <p className={e.sources ? "text-[0.8125rem] text-destructive" : "text-[0.8125rem] text-muted-foreground"}>
            {e.sources ?? "One link per line, optionally followed by a title. At least one must be on the business’s own website."}
          </p>
        </div>
        <SubmitButton pendingLabel="Adding…" className="sm:w-auto">
          Add verified lead
        </SubmitButton>
      </form>
    </details>
  )
}
