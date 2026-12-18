import "server-only"

import { cache } from "react"
import { headers } from "next/headers"
import { defaultProvider } from "@aws-sdk/credential-provider-node"
import { createClient } from "@aws-amplifygen3/backend-client-js"

import { backendConfig } from "@/lib/backend/config"
import type { Database } from "@/lib/db.types"
import { clientAddressFrom, hashIdentity } from "./identity"
import { bucketsFor, PAID_DAILY_LIMIT, refusalMessage, type GuardAction, type GuardIdentity, type GuardScope, type Limit } from "./policy"

/**
 * The server's own client for the guard tables, as service_role: an AWS
 * SigV4-signed client with no key (deployed code signs as the environment's
 * role; the local stack accepts placeholder credentials). It bypasses row
 * level security, so it only ever touches public.app_controls and
 * public.guard_take, never a user's rows.
 */
let serviceClient: ReturnType<typeof createClient<Database>> | null = null
function guardBackend() {
  serviceClient ??= createClient<Database>(backendConfig().url, { awsCredentialsProvider: defaultProvider() })
  return serviceClient
}

export type AppControls = { paidEnabled: boolean; operationsEnabled: boolean; signupsEnabled: boolean; known: boolean }

/** Everything off: what the app assumes when it can't read the switches. */
const CLOSED: AppControls = { paidEnabled: false, operationsEnabled: false, signupsEnabled: false, known: false }

/** The operator's switches (public.app_controls), read once per request. Unreadable means closed. */
export const getAppControls = cache(async function getAppControls(): Promise<AppControls> {
  try {
    const { data, error } = await guardBackend().from("app_controls").select("paid_enabled, operations_enabled, signups_enabled").limit(1).maybeSingle()
    if (error || !data) {
      console.error("[guard] controls unreadable", { code: error?.code ?? "missing" })
      return CLOSED
    }
    return { paidEnabled: data.paid_enabled, operationsEnabled: data.operations_enabled, signupsEnabled: data.signups_enabled, known: true }
  } catch (e) {
    console.error("[guard] controls unreadable", { code: e instanceof Error ? e.name : "error" })
    return CLOSED
  }
})

export { clientAddressFrom, hashIdentity }

export type GuardOutcome = { ok: true } | { ok: false; message: string }

export const OPERATIONS_PAUSED = "The demo is paused right now. Nothing was started. Try again later."
export const SIGNUPS_PAUSED = "New accounts are paused right now. Try again later."
const GUARD_UNAVAILABLE = "This can’t be started right now. Try again in a moment."

type GuardRequest = { userId?: string | null; email?: string | null; paid?: boolean; failOpen?: boolean; extra?: Limit[] }

async function runGuard(fn: "guard_take" | "guard_peek", action: GuardAction, who: GuardRequest): Promise<GuardOutcome & { scope?: GuardScope }> {
  const ip = clientAddressFrom(await headers())
  const identity: GuardIdentity = {
    userId: who.userId ? hashIdentity(who.userId) : null,
    email: who.email ? hashIdentity(who.email) : null,
    ip: ip ? hashIdentity(ip) : null,
  }
  const extra: Limit[] = [...(who.paid ? [PAID_DAILY_LIMIT] : []), ...(who.extra ?? [])]
  const { buckets, limits, windows, rules } = bucketsFor(action, identity, extra)
  try {
    const { data, error } = await guardBackend().rpc(fn, { p_buckets: buckets, p_limits: limits, p_window_seconds: windows })
    if (error || typeof data !== "number") {
      console.error("[guard] limit check failed", { action, fn, code: error?.code ?? "no-answer" })
      return who.failOpen ? { ok: true } : { ok: false, message: GUARD_UNAVAILABLE }
    }
    if (data === 0) return { ok: true }
    const rule = rules[data - 1]
    console.warn("[guard] limit reached", { action, scope: rule?.scope ?? "unknown", bucket: rule?.bucket ?? action })
    return { ok: false, message: refusalMessage(action, rule?.scope ?? "global"), scope: rule?.scope }
  } catch (e) {
    console.error("[guard] limit check failed", { action, fn, code: e instanceof Error ? e.name : "error" })
    return who.failOpen ? { ok: true } : { ok: false, message: GUARD_UNAVAILABLE }
  }
}

/**
 * Takes one use of `action` for this request, or refuses it. Counts per
 * account, client address, email address and app-wide (see GUARD_POLICY);
 * a paid request also counts against the app-wide paid budget.
 *
 * Fails closed: when the limits can't be checked, the request is refused.
 * Sign-in is the exception (failOpen), so a fault here can't lock every
 * visitor out; the backend's own per-address limits still apply to it.
 */
export async function takeGuard(action: GuardAction, who: GuardRequest): Promise<GuardOutcome> {
  return runGuard("guard_take", action, who)
}

/** Whether `action` would be refused now, without using it up. Same identities and fail rule as takeGuard. */
export async function peekGuard(action: GuardAction, who: GuardRequest): Promise<GuardOutcome & { scope?: GuardScope }> {
  return runGuard("guard_peek", action, who)
}

/**
 * For a signed-in feature (analysis, scan, research, outreach plan, video,
 * verified lead): refused while the operator has paused operations, else one
 * use of the action's limits.
 */
export async function guardOperation(action: GuardAction, userId: string, paid = false): Promise<GuardOutcome> {
  const controls = await getAppControls()
  if (!controls.operationsEnabled) return { ok: false, message: controls.known ? OPERATIONS_PAUSED : GUARD_UNAVAILABLE }
  return takeGuard(action, { userId, paid })
}
