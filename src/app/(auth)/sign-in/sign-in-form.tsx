"use client"

import Link from "next/link"
import { useActionState } from "react"

import { Field, FormMessage, SubmitButton, useFocusFirstError } from "@/components/auth/form-parts"
import { signInAction } from "@/lib/auth/actions"
import { initialFormState } from "@/lib/auth/form-state"

export function SignInForm({
  next,
  notice,
}: {
  next?: string
  notice?: { tone: "success" | "info"; text: string }
}) {
  const [state, formAction] = useActionState(signInAction, initialFormState)
  const formRef = useFocusFirstError(state)

  return (
    <form ref={formRef} action={formAction} noValidate className="grid gap-5">
      {state.message ? (
        <FormMessage tone="error">{state.message}</FormMessage>
      ) : notice ? (
        <FormMessage tone={notice.tone}>{notice.text}</FormMessage>
      ) : null}

      <input type="hidden" name="next" value={next ?? ""} />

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
      <Field
        label="Password"
        name="password"
        type="password"
        autoComplete="current-password"
        required
        error={state.fieldErrors?.password}
        aside={
          <Link
            href="/forgot-password"
            className="rounded-sm text-[0.8125rem] text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            Forgot password?
          </Link>
        }
      />

      <SubmitButton pendingLabel="Signing in…">Sign in</SubmitButton>

      <p className="text-sm text-muted-foreground">
        New to Shlau Radar?{" "}
        <Link href="/sign-up" className="font-medium text-foreground underline-offset-4 hover:underline">
          Create an account
        </Link>
      </p>
    </form>
  )
}
