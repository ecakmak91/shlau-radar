import type { Metadata } from "next"
import { Suspense } from "react"
import { redirect } from "next/navigation"

import { requireUser } from "@/lib/auth/session"
import { getMyProfile, nextOnboardingHref } from "@/lib/profile/data"
import { profileDefaults } from "@/lib/profile/defaults"
import { countryOptions } from "@/lib/profile/options"
import { ProfileForm } from "./profile-form"

export const metadata: Metadata = { title: "Profile" }

export default function ProfilePage() {
  return (
    <div className="grid gap-10">
      <div className="grid gap-1.5">
        <h1 className="text-2xl font-semibold tracking-[-0.02em] sm:text-[1.75rem]">Profile</h1>
        <p className="text-[0.9375rem] text-muted-foreground">
          What Shlau Radar knows about you and where to look for leads.
        </p>
      </div>
      <Suspense fallback={<ProfileSkeleton />}>
        <ProfileBody />
      </Suspense>
    </div>
  )
}

async function ProfileBody() {
  const user = await requireUser("/dashboard/profile")
  const profile = await getMyProfile("/dashboard/profile")
  if (!profile?.onboardingCompletedAt) redirect(nextOnboardingHref(profile))
  return <ProfileForm defaults={profileDefaults(profile, user.name)} countries={countryOptions()} />
}

function ProfileSkeleton() {
  return (
    <div className="grid gap-10" aria-busy="true" aria-label="Loading profile">
      {[3, 4].map((n, i) => (
        <div key={i} className="grid gap-6 border-t pt-8 lg:grid-cols-[16rem_1fr] lg:gap-12">
          <div className="grid h-min gap-2">
            <div className="h-5 w-32 rounded bg-muted" />
            <div className="h-4 w-48 rounded bg-muted" />
          </div>
          <div className="grid max-w-xl gap-5">
            {Array.from({ length: n }, (_, j) => (
              <div key={j} className="h-16 rounded-lg bg-muted/60" />
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}
