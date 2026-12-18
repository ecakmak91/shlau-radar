"use client"

import Link from "next/link"
import { useActionState } from "react"
import { ArrowLeft } from "lucide-react"

import { FormMessage, SubmitButton, useActionSubmit, useFocusFirstError } from "@/components/auth/form-parts"
import {
  BusinessFields,
  type ProfileDefaults,
  TerritoryFields,
  withEcho,
} from "@/components/profile/profile-fields"
import { Button } from "@/components/ui/button"
import { saveBusinessStep, saveTerritoryStep } from "@/lib/profile/actions"
import type { CountryOption } from "@/lib/profile/options"
import { initialProfileFormState, type StepKey } from "@/lib/profile/validation"

const ACTIONS = { business: saveBusinessStep, territory: saveTerritoryStep }
const BACK: Record<StepKey, string | null> = {
  business: null,
  territory: "/onboarding/business",
}

export function StepForm({
  step,
  defaults,
  countries = [],
}: {
  step: StepKey
  defaults: ProfileDefaults
  countries?: CountryOption[]
}) {
  const [state, formAction, pending] = useActionState(ACTIONS[step], initialProfileFormState)
  const formRef = useFocusFirstError(state)
  const onSubmit = useActionSubmit(formAction)
  const values = withEcho(defaults, state.values)
  const errors = state.fieldErrors
  const back = BACK[step]

  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate className="grid gap-7">
      {state.status === "error" && state.message && !errors ? (
        <FormMessage tone="error">{state.message}</FormMessage>
      ) : null}

      {step === "business" ? <BusinessFields defaults={values} errors={errors} /> : null}
      {step === "territory" ? <TerritoryFields defaults={values} errors={errors} countries={countries} /> : null}

      <div className="flex flex-col-reverse gap-2 border-t pt-6 sm:flex-row sm:items-center sm:justify-between">
        {back ? (
          <Button asChild variant="ghost" className="h-11 sm:h-10">
            <Link href={back}>
              <ArrowLeft aria-hidden="true" />
              Back
            </Link>
          </Button>
        ) : (
          <span className="hidden sm:block" />
        )}
        <SubmitButton pending={pending} pendingLabel="Saving…" className="sm:w-auto sm:min-w-40">
          {step === "territory" ? "Finish setup" : "Continue"}
        </SubmitButton>
      </div>
    </form>
  )
}
