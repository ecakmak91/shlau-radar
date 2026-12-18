import "server-only"

import { cache } from "react"

import { getCurrentUser } from "@/lib/auth/session"
import { getAppControls } from "@/lib/guard"
import { isLiveUser } from "@/lib/live"

/**
 * The signed-in rep's email when they may use live (paid) providers this
 * request, else null. All of these must hold, checked on the server:
 *
 * - the backend validated the session (`GET /auth/get-session`), and the
 *   account's email address is verified;
 * - the address is in LIVE_TEST_EMAILS;
 * - the operator has paid operations on (public.app_controls.paid_enabled,
 *   off by default; unreadable counts as off).
 *
 * Each provider setting (BUSINESS_ANALYSIS_PROVIDER and the rest) must also
 * name its live provider. Pass this result, never a raw session email, to
 * the provider choices (`liveChoice` and the `*Simulated` helpers).
 */
export const liveAccountEmail = cache(async function liveAccountEmail(): Promise<string | null> {
  const user = await getCurrentUser()
  if (!user?.email || !user.emailVerified || !isLiveUser(user.email)) return null
  const controls = await getAppControls()
  return controls.paidEnabled ? user.email : null
})
