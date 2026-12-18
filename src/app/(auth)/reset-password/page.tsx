import type { Metadata } from "next"
import Link from "next/link"
import { Suspense } from "react"

import { AuthHeading, FormSkeleton } from "@/components/auth/auth-heading"
import { FormMessage } from "@/components/auth/form-parts"
import { ResetPasswordForm } from "./reset-password-form"

export const metadata: Metadata = { title: "Choose a new password" }

export default function ResetPasswordPage({ searchParams }: PageProps<"/reset-password">) {
  return (
    <>
      <AuthHeading title="Choose a new password" description="You’ll use it the next time you sign in." />
      <Suspense fallback={<FormSkeleton fields={2} />}>
        <ResetPasswordBody searchParams={searchParams} />
      </Suspense>
    </>
  )
}

async function ResetPasswordBody({ searchParams }: { searchParams: PageProps<"/reset-password">["searchParams"] }) {
  const params = await searchParams
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)
  const token = first(params.token)
  const error = first(params.error)

  if (!token || error) {
    return (
      <div className="grid gap-5">
        <FormMessage tone="error">
          This reset link has expired or was already used. Request a new one to continue.
        </FormMessage>
        <Link href="/forgot-password" className="text-sm font-medium underline-offset-4 hover:underline">
          Request a new link
        </Link>
      </div>
    )
  }

  return <ResetPasswordForm token={token} />
}
