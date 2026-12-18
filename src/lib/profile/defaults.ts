import type { ProfileDefaults } from "@/components/profile/profile-fields"
import type { Profile } from "./data"
import { DEFAULT_DAILY_TARGET, DEFAULT_RADIUS } from "./options"

/** Form starting values from the saved profile; the name falls back to the one given at sign-up. */
export function profileDefaults(profile: Profile | null, signUpName: string | null): ProfileDefaults {
  return {
    fullName: profile?.fullName ?? signUpName ?? "",
    companyName: profile?.companyName ?? "",
    website: profile?.website ?? "",
    countryCode: profile?.countryCode ?? "",
    location: profile?.location ?? "",
    radiusKm: profile?.radiusKm ?? DEFAULT_RADIUS,
    dailyLeadTarget: profile?.dailyLeadTarget ?? DEFAULT_DAILY_TARGET,
  }
}
