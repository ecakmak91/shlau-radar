"use client"

import { useActionState } from "react"

import { FormMessage, SubmitButton } from "@/components/auth/form-parts"
import { initialFormState } from "@/lib/auth/form-state"
import { startDemoAction } from "@/lib/demo/actions"

/**
 * For judges and visitors: an instant demo account, no email needed. Every
 * feature in it runs on simulated data, so it costs nothing and contacts no one.
 */
export function DemoAccess() {
  const [state, formAction] = useActionState(startDemoAction, initialFormState)
  return (
    <form action={formAction} className="mt-8 grid gap-3 border-t pt-6">
      <div className="grid gap-1">
        <h2 className="text-[0.9375rem] font-medium">Judging the hackathon?</h2>
        <p className="text-[0.8125rem] leading-relaxed text-muted-foreground">
          Open a demo account in one click, with no email. Everything in it uses simulated data: it costs nothing and contacts no businesses.
        </p>
      </div>
      {state.message ? <FormMessage tone="error">{state.message}</FormMessage> : null}
      <SubmitButton pendingLabel="Opening the demo…" className="bg-secondary text-secondary-foreground hover:bg-secondary/80">
        Try the demo
      </SubmitButton>
    </form>
  )
}
