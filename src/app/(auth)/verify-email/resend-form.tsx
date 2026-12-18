"use client"

import Link from "next/link"
import { useActionState } from "react"
import { MailCheck } from "lucide-react"

import { Field, FormMessage, SubmitButton, useFocusFirstError } from "@/components/auth/form-parts"
import { resendVerificationAction } from "@/lib/auth/actions"
import { initialFormState } from "@/lib/auth/form-state"

export function ResendVerificationForm({ email }: { email?: string }) {
  const [state, formAction] = useActionState(resendVerificationAction, initialFormState)
  const formRef = useFocusFirstError(state)

  return (
    <div className="grid gap-6">
      <div className="flex gap-3 text-[0.9375rem] leading-relaxed">
        <MailCheck className="mt-0.5 size-5 shrink-0 text-signal" aria-hidden="true" />
        <p>
          {email ? (
            <>
              We sent a verification link to <strong className="font-semibold break-all">{email}</strong>.
            </>
          ) : (
            <>We sent you a verification link.</>
          )}{" "}
          Open it to activate your account, then sign in.
        </p>
      </div>

      <form ref={formRef} action={formAction} noValidate className="grid gap-4 border-t pt-6">
        {state.message ? (
          <FormMessage tone={state.status === "success" ? "success" : "error"}>{state.message}</FormMessage>
        ) : (
          <p className="text-sm text-muted-foreground">No email after a minute? Check spam, or send a new link.</p>
        )}
        {email ? (
          <input type="hidden" name="email" value={email} />
        ) : (
          <Field
            label="Work email"
            name="email"
            type="email"
            autoComplete="email"
            required
            defaultValue={state.values?.email}
            error={state.fieldErrors?.email}
          />
        )}
        <SubmitButton pendingLabel="Sending…">Send a new link</SubmitButton>
      </form>

      <p className="text-sm text-muted-foreground">
        Already verified?{" "}
        <Link href="/sign-in" className="font-medium text-foreground underline-offset-4 hover:underline">
          Sign in
        </Link>
      </p>
    </div>
  )
}
