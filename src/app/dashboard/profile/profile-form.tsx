"use client"

import { useActionState } from "react"

import { FormMessage, SubmitButton, useActionSubmit, useFocusFirstError } from "@/components/auth/form-parts"
import {
  BusinessFields,
  type ProfileDefaults,
  TerritoryFields,
  withEcho,
} from "@/components/profile/profile-fields"
import { updateProfileAction } from "@/lib/profile/actions"
import type { CountryOption } from "@/lib/profile/options"
import { initialProfileFormState } from "@/lib/profile/validation"

const SECTIONS = [
  { id: "business", title: "Your business", description: "Who you are and the company you sell for." },
  { id: "territory", title: "Your territory", description: "Where to search, and how many leads a day." },
] as const

export function ProfileForm({ defaults, countries }: { defaults: ProfileDefaults; countries: CountryOption[] }) {
  const [state, formAction, pending] = useActionState(updateProfileAction, initialProfileFormState)
  const formRef = useFocusFirstError(state)
  const onSubmit = useActionSubmit(formAction)
  const values = withEcho(defaults, state.values)
  const errors = state.fieldErrors

  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate className="grid gap-10">
      {SECTIONS.map((section) => (
        <section
          key={section.id}
          aria-labelledby={`${section.id}-heading`}
          className="grid gap-6 border-t pt-8 lg:grid-cols-[16rem_1fr] lg:gap-12"
        >
          <div className="grid h-min gap-1">
            <h2 id={`${section.id}-heading`} className="text-[0.9375rem] font-medium">
              {section.title}
            </h2>
            <p className="text-sm leading-relaxed text-muted-foreground">{section.description}</p>
          </div>
          <div className="max-w-xl">
            {section.id === "business" ? <BusinessFields defaults={values} errors={errors} /> : null}
            {section.id === "territory" ? (
              <TerritoryFields defaults={values} errors={errors} countries={countries} />
            ) : null}
          </div>
        </section>
      ))}

      <div className="flex flex-col gap-4 border-t pt-6 sm:flex-row sm:items-center sm:justify-end">
        <div className="sm:mr-auto">
          {state.message ? (
            <FormMessage tone={state.status === "success" ? "success" : "error"}>{state.message}</FormMessage>
          ) : null}
        </div>
        <SubmitButton pending={pending} pendingLabel="Saving…" className="sm:w-auto sm:min-w-36">
          Save changes
        </SubmitButton>
      </div>
    </form>
  )
}
