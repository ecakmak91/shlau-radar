import "server-only"

import { redirect } from "next/navigation"

import { getUserBackend } from "@/lib/backend/user-client"
import type { Database } from "@/lib/db.types"
import { type DailyLeadTarget, DEFAULT_DAILY_TARGET, DEFAULT_RADIUS, type RadiusKm, RADIUS_OPTIONS } from "./options"
import { ONBOARDING_STEPS } from "./steps"
import type { ProfileValues, StepKey } from "./validation"

type ProfileRow = Database["public"]["Tables"]["profiles"]["Row"]
type ProfileUpdate = Database["public"]["Tables"]["profiles"]["Update"]

export type Profile = {
  fullName: string | null
  companyName: string | null
  website: string | null
  countryCode: string | null
  location: string | null
  radiusKm: RadiusKm
  dailyLeadTarget: DailyLeadTarget
  onboardingCompletedAt: string | null
}

const PROFILE_COLUMNS =
  "full_name, company_name, website, country_code, location_label, search_radius_km, daily_lead_target, onboarding_completed_at"

function toProfile(row: Pick<ProfileRow, Exclude<keyof ProfileRow, "id" | "owner_id" | "created_at" | "updated_at" | "latitude" | "longitude" | "geocoded_query" | "geocoded_at" | "services" | "target_customers">>): Profile {
  const radius = Number(row.search_radius_km)
  return {
    fullName: row.full_name,
    companyName: row.company_name,
    website: row.website,
    countryCode: row.country_code,
    location: row.location_label,
    radiusKm: (RADIUS_OPTIONS as readonly number[]).includes(radius) ? (radius as RadiusKm) : DEFAULT_RADIUS,
    dailyLeadTarget: row.daily_lead_target === 10 ? 10 : DEFAULT_DAILY_TARGET,
    onboardingCompletedAt: row.onboarding_completed_at,
  }
}

function toColumns(values: Partial<ProfileValues>): ProfileUpdate {
  const columns: ProfileUpdate = {}
  if (values.fullName !== undefined) columns.full_name = values.fullName
  if (values.companyName !== undefined) columns.company_name = values.companyName
  if (values.website !== undefined) columns.website = values.website
  if (values.countryCode !== undefined) columns.country_code = values.countryCode
  if (values.location !== undefined) columns.location_label = values.location
  if (values.radiusKm !== undefined) columns.search_radius_km = values.radiusKm
  if (values.dailyLeadTarget !== undefined) columns.daily_lead_target = values.dailyLeadTarget
  return columns
}

export class ProfileUnavailableError extends Error {}

/**
 * The signed-in rep's own profile, or null if they haven't started onboarding.
 * Redirects to sign-in when there is no session. Throws when the backend fails,
 * so a failed read is never mistaken for "no profile yet".
 */
export async function getMyProfile(next: string): Promise<Profile | null> {
  const ctx = await getUserBackend()
  if (!ctx) redirect(`/sign-in?next=${encodeURIComponent(next)}`)
  const { data, error } = await ctx.backend
    .from("profiles")
    .select(PROFILE_COLUMNS)
    .eq("owner_id", ctx.userId)
    .maybeSingle()
  if (error) throw new ProfileUnavailableError(`Could not read the profile (${error.code ?? "unknown"}).`)
  return data ? toProfile(data) : null
}

export type SaveResult = { ok: true } | { ok: false; reason: "signed-out" | "failed" }

/**
 * Creates or updates the signed-in rep's profile with the given fields only.
 * The row is always the caller's own: owner_id comes from the verified session,
 * and the owner-only RLS policies refuse any other.
 */
export async function saveMyProfile(
  values: Partial<ProfileValues>,
  options: { completeOnboarding?: boolean } = {},
): Promise<SaveResult> {
  const ctx = await getUserBackend()
  if (!ctx) return { ok: false, reason: "signed-out" }

  const columns: ProfileUpdate = { ...toColumns(values), owner_id: ctx.userId }
  if (options.completeOnboarding) columns.onboarding_completed_at = new Date().toISOString()

  const { data, error } = await ctx.backend
    .from("profiles")
    .upsert(columns, { onConflict: "owner_id" })
    .select("owner_id")
  if (error || !data || data.length !== 1) {
    console.error("[profile] save failed", { code: error?.code, rows: data?.length })
    return { ok: false, reason: "failed" }
  }
  return { ok: true }
}

/** Whether a wizard step's fields are all filled in. */
export function stepDone(profile: Profile | null, step: StepKey) {
  if (!profile) return false
  switch (step) {
    case "business":
      return Boolean(profile.fullName && profile.companyName && profile.website)
    case "territory":
      return Boolean(profile.countryCode && profile.location)
  }
}

/** Where a rep who hasn't finished onboarding should continue. */
export function nextOnboardingHref(profile: Profile | null) {
  return ONBOARDING_STEPS.find((s) => !stepDone(profile, s.key))?.href ?? "/onboarding/territory"
}
