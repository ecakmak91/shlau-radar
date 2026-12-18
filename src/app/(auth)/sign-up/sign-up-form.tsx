"use client"

import Link from "next/link"
import { useActionState } from "react"

import { Field, FormMessage, SubmitButton, useFocusFirstError } from "@/components/auth/form-parts"
import { signUpAction } from "@/lib/auth/actions"
import { initialFormState, MIN_PASSWORD_LENGTH } from "@/lib/auth/form-state"

export function SignUpForm() {
  const [state, formAction] = useActionState(signUpAction, initialFormState)
  const formRef = useFocusFirstError(state)

  return (
    <form ref={formRef} action={formAction} noValidate className="grid gap-5">
      {state.message ? <FormMessage tone="error">{state.message}</FormMessage> : null}

      <Field
        label="Full name"
        name="name"
        autoComplete="name"
        required
        maxLength={120}
        defaultValue={state.values?.name}
        error={state.fieldErrors?.name}
      />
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
        hint="We’ll send a link to verify it."
      />
      <Field
        label="Password"
        name="password"
        type="password"
        autoComplete="new-password"
        required
        minLength={MIN_PASSWORD_LENGTH}
        error={state.fieldErrors?.password}
        hint={`At least ${MIN_PASSWORD_LENGTH} characters.`}
      />

      <SubmitButton pendingLabel="Creating account…">Create account</SubmitButton>

      <p className="text-sm text-muted-foreground">
        Already have an account?{" "}
        <Link href="/sign-in" className="font-medium text-foreground underline-offset-4 hover:underline">
          Sign in
        </Link>
      </p>
    </form>
  )
}
