"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"

import { getMyProfile, nextOnboardingHref, type SaveResult, saveMyProfile, stepDone } from "./data"
import {
  type ProfileField,
  type ProfileFormState,
  parseProfileFields,
  STEP_FIELDS,
  type StepKey,
} from "./validation"

const ALL_FIELDS = [
  ...STEP_FIELDS.business,
  ...STEP_FIELDS.territory,
] as const satisfies readonly ProfileField[]

const NEXT_STEP: Record<StepKey, string> = {
  business: "/onboarding/territory",
  territory: "/dashboard?welcome=1",
}

function saveFailed(result: Extract<SaveResult, { ok: false }>, next: string, echo: ProfileFormState["values"]): ProfileFormState {
  if (result.reason === "signed-out") redirect(`/sign-in?next=${encodeURIComponent(next)}`)
  return {
    status: "error",
    message: "We couldn’t save your details. Check your connection and try again.",
    values: echo,
  }
}

/** Saved values in the shape the form echoes back after an error. */
function echoOf(values: Partial<Record<ProfileField, string | number>>): ProfileFormState["values"] {
  return Object.fromEntries(
    Object.entries(values).map(([k, v]) => [k, typeof v === "number" ? String(v) : v]),
  ) as ProfileFormState["values"]
}

async function saveStep(step: StepKey, formData: FormData): Promise<ProfileFormState> {
  const here = `/onboarding/${step}`
  const parsed = parseProfileFields(formData, STEP_FIELDS[step])
  if (!parsed.ok) {
    return { status: "error", message: "Check the highlighted fields.", fieldErrors: parsed.errors, values: parsed.echo }
  }

  let completeOnboarding = false
  if (step === "territory") {
    // Finishing needs the earlier steps; a rep who skipped ahead goes back to them.
    const profile = await getMyProfile(here)
    if (!stepDone(profile, "business")) redirect(nextOnboardingHref(profile))
    completeOnboarding = !profile?.onboardingCompletedAt
  }

  const result = await saveMyProfile(parsed.values, { completeOnboarding })
  if (!result.ok) return saveFailed(result, here, echoOf(parsed.values))

  revalidatePath("/dashboard", "layout")
  redirect(NEXT_STEP[step])
}

export async function saveBusinessStep(_prev: ProfileFormState, formData: FormData) {
  return saveStep("business", formData)
}

export async function saveTerritoryStep(_prev: ProfileFormState, formData: FormData) {
  return saveStep("territory", formData)
}

/** The profile page: every field at once, for a rep who finished onboarding. */
export async function updateProfileAction(_prev: ProfileFormState, formData: FormData): Promise<ProfileFormState> {
  const parsed = parseProfileFields(formData, ALL_FIELDS)
  if (!parsed.ok) {
    return { status: "error", message: "Check the highlighted fields.", fieldErrors: parsed.errors, values: parsed.echo }
  }
  const result = await saveMyProfile(parsed.values)
  if (!result.ok) return saveFailed(result, "/dashboard/profile", echoOf(parsed.values))

  revalidatePath("/dashboard", "layout")
  return { status: "success", message: "Profile saved." }
}
