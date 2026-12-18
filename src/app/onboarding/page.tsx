import { Suspense } from "react"
import { redirect } from "next/navigation"

import { FormSkeleton } from "@/components/auth/auth-heading"
import { getMyProfile, nextOnboardingHref } from "@/lib/profile/data"

/** /onboarding: continue at the first unfinished step. */
export default function OnboardingIndex() {
  return (
    <Suspense fallback={<FormSkeleton fields={3} />}>
      <Continue />
    </Suspense>
  )
}

async function Continue() {
  const profile = await getMyProfile("/onboarding")
  redirect(profile?.onboardingCompletedAt ? "/dashboard/profile" : nextOnboardingHref(profile))
  return null
}
