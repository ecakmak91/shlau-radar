"use client"

import Link from "next/link"
import { useActionState } from "react"

import { Field, FormMessage, SubmitButton, useFocusFirstError } from "@/components/auth/form-parts"
import { resetPasswordAction } from "@/lib/auth/actions"
import { initialFormState, MIN_PASSWORD_LENGTH } from "@/lib/auth/form-state"

export function ResetPasswordForm({ token }: { token: string }) {
  const [state, formAction] = useActionState(resetPasswordAction, initialFormState)
  const formRef = useFocusFirstError(state)

  return (
    <form ref={formRef} action={formAction} noValidate className="grid gap-5">
      {state.message ? (
        <FormMessage tone="error">
          {state.message}{" "}
          <Link href="/forgot-password" className="font-medium underline underline-offset-4">
            Request a new link
          </Link>
        </FormMessage>
      ) : null}
      <input type="hidden" name="token" value={token} />
      <Field
        label="New password"
        name="password"
        type="password"
        autoComplete="new-password"
        required
        minLength={MIN_PASSWORD_LENGTH}
        error={state.fieldErrors?.password}
        hint={`At least ${MIN_PASSWORD_LENGTH} characters.`}
      />
      <Field
        label="Confirm new password"
        name="confirmPassword"
        type="password"
        autoComplete="new-password"
        required
        error={state.fieldErrors?.confirmPassword}
      />
      <SubmitButton pendingLabel="Saving…">Save new password</SubmitButton>
    </form>
  )
}
