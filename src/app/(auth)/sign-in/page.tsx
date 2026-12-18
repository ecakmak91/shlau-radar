import type { Metadata } from "next"
import { Suspense } from "react"

import { AuthHeading, FormSkeleton } from "@/components/auth/auth-heading"
import { DemoAccess } from "@/components/auth/demo-access"
import { SignInForm } from "./sign-in-form"

export const metadata: Metadata = { title: "Sign in" }

export default function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  return (
    <>
      <AuthHeading title="Sign in to Shlau Radar" description="Pick up where you left off in your territory." />
      <Suspense fallback={<FormSkeleton fields={2} />}>
        <SignInNotice searchParams={searchParams} />
      </Suspense>
      <DemoAccess />
    </>
  )
}

async function SignInNotice({ searchParams }: { searchParams: PageProps<"/sign-in">["searchParams"] }) {
  const params = await searchParams
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

  let notice: { tone: "success" | "info"; text: string } | undefined
  if (first(params.verified) === "1") notice = { tone: "success", text: "Your email is verified. Sign in to continue." }
  else if (first(params.reset) === "1") notice = { tone: "success", text: "Your password is updated. Sign in with the new one." }
  else if (first(params.signedOut) === "1") notice = { tone: "info", text: "You’re signed out." }
  else if (first(params.error)) notice = { tone: "info", text: "That link didn’t work. It may have expired or been used already." }

  return <SignInForm next={first(params.next)} notice={notice} />
}
