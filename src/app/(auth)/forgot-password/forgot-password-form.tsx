"use client"

import Link from "next/link"
import { useActionState } from "react"
import { ArrowLeft } from "lucide-react"

import { Field, FormMessage, SubmitButton, useFocusFirstError } from "@/components/auth/form-parts"
import { requestPasswordResetAction } from "@/lib/auth/actions"
import { initialFormState } from "@/lib/auth/form-state"

export function ForgotPasswordForm() {
  const [state, formAction] = useActionState(requestPasswordResetAction, initialFormState)
  const formRef = useFocusFirstError(state)

  return (
    <div className="grid gap-6">
      {state.status === "success" ? (
        <FormMessage tone="success">{state.message}</FormMessage>
      ) : (
        <form ref={formRef} action={formAction} noValidate className="grid gap-5">
          {state.message ? <FormMessage tone="error">{state.message}</FormMessage> : null}
          <Field
            label="Work email"
            name="email"
            type="email"
            autoComplete="email"
            inputMode="email"
            spellCheck={false}
            required
            defaultValue={state.values?.email}
            error={state.fieldErrors?.email}
          />
          <SubmitButton pendingLabel="Sending link…">Send reset link</SubmitButton>
        </form>
      )}

      <Link
        href="/sign-in"
        className="inline-flex w-fit items-center gap-1.5 rounded-sm text-sm text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
        Back to sign in
      </Link>
    </div>
  )
}
