"use server"

import { cookies } from "next/headers"
import { redirect } from "next/navigation"
import { defaultProvider } from "@aws-sdk/credential-provider-node"
import { createServerAdmin } from "@aws-amplifygen3/auth-js/server"

import { authPost, sessionCookieFrom } from "@/lib/auth/backend-auth"
import type { FormState } from "@/lib/auth/form-state"
import { backendConfig } from "@/lib/backend/config"
import { getAppControls, OPERATIONS_PAUSED, SIGNUPS_PAUSED, takeGuard } from "@/lib/guard"
import { newDemoCredentials } from "./identity"

const FAILED = "The demo couldn’t start. Try again in a moment, or create an account."

/**
 * "Try the demo": a new account for this visitor, signed in at once, with no
 * email (its address is under a reserved domain with no mailbox). It is never
 * on the live list, so every feature stays simulated and free. Limited per
 * client address and app-wide, and refused while sign-ups or operations are
 * paused. The password is random and never shown: the account lasts as long
 * as this browser's session.
 */
export async function startDemoAction(): Promise<FormState> {
  const controls = await getAppControls()
  if (!controls.signupsEnabled) return { status: "error", message: SIGNUPS_PAUSED }
  if (!controls.operationsEnabled) return { status: "error", message: OPERATIONS_PAUSED }
  const guard = await takeGuard("demo", {})
  if (!guard.ok) return { status: "error", message: guard.message }

  const { email, password } = newDemoCredentials()
  const admin = createServerAdmin({ baseUrl: backendConfig().authUrl, awsCredentialsProvider: defaultProvider() })
  const created = await admin.createUser({ email, password, name: "Demo visitor", data: { emailVerified: true } })
  if (created.error || !created.data.user) {
    console.error("[demo] account not created", { code: created.error?.code ?? "no-user", status: created.error?.status ?? null })
    return { status: "error", message: FAILED }
  }
  if (!created.data.user.emailVerified) {
    // Never sign in unverified: the backend would email a link to an address with no mailbox.
    const updated = await admin.updateUser({ userId: created.data.user.id, data: { emailVerified: true } })
    if (updated.error) {
      console.error("[demo] account not verified", { code: updated.error.code ?? "error" })
      await admin.deleteUser({ userId: created.data.user.id })
      return { status: "error", message: FAILED }
    }
  }

  const result = await authPost("/sign-in/email", { email, password })
  const session = result.ok ? sessionCookieFrom(result.setCookies) : null
  if (!session) {
    console.error("[demo] sign-in failed", { code: result.code, status: result.status })
    return { status: "error", message: FAILED }
  }
  const store = await cookies()
  store.set(session.name, session.value, session.options)
  redirect("/onboarding")
}
