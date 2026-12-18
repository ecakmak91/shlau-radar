import type { Metadata } from "next"
import { Suspense } from "react"

import { AuthHeading, FormSkeleton } from "@/components/auth/auth-heading"
import { ResendVerificationForm } from "./resend-form"

export const metadata: Metadata = { title: "Verify your email" }

export default function VerifyEmailPage({ searchParams }: PageProps<"/verify-email">) {
  return (
    <>
      <AuthHeading title="Check your inbox" />
      <Suspense fallback={<FormSkeleton fields={0} />}>
        <VerifyEmailBody searchParams={searchParams} />
      </Suspense>
    </>
  )
}

async function VerifyEmailBody({ searchParams }: { searchParams: PageProps<"/verify-email">["searchParams"] }) {
  const params = await searchParams
  const raw = Array.isArray(params.email) ? params.email[0] : params.email
  const email = raw && raw.length <= 254 ? raw : undefined
  return <ResendVerificationForm email={email} />
}
