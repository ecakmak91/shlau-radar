import { redirect } from "next/navigation"

import { AuthHeading, FormSkeleton } from "@/components/auth/auth-heading"
import { requireUser } from "@/lib/auth/session"
import { getMyProfile, nextOnboardingHref, stepDone } from "@/lib/profile/data"
import { profileDefaults } from "@/lib/profile/defaults"
import { countryOptions } from "@/lib/profile/options"
import type { StepKey } from "@/lib/profile/validation"
import { StepForm } from "./step-form"

const COPY: Record<StepKey, { title: string; description: string; fields: number }> = {
  business: {
    title: "Tell us about your business",
    description: "Shlau Radar writes to leads on your behalf, so it starts with who you are and who you sell for.",
    fields: 3,
  },
  territory: {
    title: "Set your territory",
    description: "Pick where to search and how many leads you want each day. You can change these at any time.",
    fields: 4,
  },
}

export function StepHeading({ step }: { step: StepKey }) {
  return <AuthHeading title={COPY[step].title} description={COPY[step].description} />
}

export function StepSkeleton({ step }: { step: StepKey }) {
  return <FormSkeleton fields={COPY[step].fields} />
}

const REQUIRES: Record<StepKey, StepKey[]> = {
  business: [],
  territory: ["business"],
}

/** Loads the rep's profile and renders one step, or sends them where they belong. */
export async function StepBody({ step }: { step: StepKey }) {
  const here = `/onboarding/${step}`
  const user = await requireUser(here)
  const profile = await getMyProfile(here)
  // Finished reps edit their details on the profile page instead.
  if (profile?.onboardingCompletedAt) redirect("/dashboard/profile")
  // No skipping ahead: an unfinished earlier step comes first.
  if (REQUIRES[step].some((s) => !stepDone(profile, s))) redirect(nextOnboardingHref(profile))

  return (
    <StepForm
      step={step}
      defaults={profileDefaults(profile, user.name)}
      countries={step === "territory" ? countryOptions() : undefined}
    />
  )
}
