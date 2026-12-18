/**
 * Rate limits for the public demo, in one place. Every guarded request names
 * an action; its limits are counted per account, per client address, per
 * email address and app-wide, in the database (public.guard_take), so they
 * hold across server instances and restarts.
 *
 * The app-wide limits cap what the whole demo can do in a day, whoever asks.
 * The auth email limits stay under the backend's own cap of 100 auth emails
 * per AWS account and day, so abuse can't use them all up before real
 * visitors verify their addresses.
 */

export type GuardAction =
  | "sign-in"
  | "sign-up"
  | "verification-email"
  | "password-reset-email"
  | "password-reset"
  | "analysis"
  | "scan"
  | "research"
  | "strategy"
  | "video"
  | "verified-lead"
  | "unverified-sign-in"
  | "auth-email"
  | "demo"

export type GuardScope = "user" | "ip" | "email" | "global"

export type Limit = { scope: GuardScope; limit: number; windowSeconds: number; bucket?: string }

const MIN = 60
const HOUR = 60 * MIN
const DAY = 24 * HOUR

/**
 * Auth emails share one app-wide daily budget: the backend sends at most 100
 * a day for the whole AWS account. Sign-ups (30), plus one resend each from a
 * sign-in refused as unverified (30, charged after the fact), stay under it
 * with the resend and reset emails this budget also covers.
 */
export const AUTH_EMAILS_PER_DAY: Limit = { scope: "global", limit: 60, windowSeconds: DAY, bucket: "auth-email" }

export const GUARD_POLICY: Record<GuardAction, Limit[]> = {
  "sign-in": [
    { scope: "email", limit: 10, windowSeconds: 15 * MIN },
    { scope: "ip", limit: 30, windowSeconds: 15 * MIN },
    { scope: "global", limit: 3000, windowSeconds: HOUR },
  ],
  "sign-up": [
    { scope: "ip", limit: 5, windowSeconds: HOUR },
    { scope: "global", limit: 30, windowSeconds: DAY },
    AUTH_EMAILS_PER_DAY,
  ],
  "verification-email": [
    { scope: "email", limit: 3, windowSeconds: HOUR },
    { scope: "ip", limit: 10, windowSeconds: HOUR },
    AUTH_EMAILS_PER_DAY,
  ],
  "password-reset-email": [
    { scope: "email", limit: 3, windowSeconds: HOUR },
    { scope: "ip", limit: 10, windowSeconds: HOUR },
    AUTH_EMAILS_PER_DAY,
  ],
  "password-reset": [
    { scope: "ip", limit: 10, windowSeconds: 15 * MIN },
    { scope: "global", limit: 500, windowSeconds: HOUR },
  ],
  analysis: [
    { scope: "user", limit: 10, windowSeconds: HOUR },
    { scope: "user", limit: 30, windowSeconds: DAY, bucket: "analysis-day" },
    { scope: "global", limit: 1500, windowSeconds: DAY },
  ],
  scan: [
    { scope: "user", limit: 10, windowSeconds: HOUR },
    { scope: "user", limit: 30, windowSeconds: DAY, bucket: "scan-day" },
    { scope: "global", limit: 1500, windowSeconds: DAY },
  ],
  research: [
    { scope: "user", limit: 30, windowSeconds: HOUR },
    { scope: "user", limit: 100, windowSeconds: DAY, bucket: "research-day" },
    { scope: "global", limit: 3000, windowSeconds: DAY },
  ],
  strategy: [
    { scope: "user", limit: 20, windowSeconds: HOUR },
    { scope: "user", limit: 60, windowSeconds: DAY, bucket: "strategy-day" },
    { scope: "global", limit: 2000, windowSeconds: DAY },
  ],
  video: [
    { scope: "user", limit: 5, windowSeconds: HOUR },
    { scope: "global", limit: 500, windowSeconds: DAY },
  ],
  "verified-lead": [
    { scope: "user", limit: 30, windowSeconds: HOUR },
    { scope: "global", limit: 1000, windowSeconds: DAY },
  ],
  // A sign-in refused as unverified makes the backend email the link again.
  // Checked before sign-in (guard_peek) and recorded after such a refusal:
  // one resend per address a day. (No per-address limit here: it would lock
  // verified accounts out of a shared network.)
  "unverified-sign-in": [{ scope: "email", limit: 1, windowSeconds: DAY }],
  // Records an auth email the backend sent on its own (the resend above) against the shared budget.
  "auth-email": [AUTH_EMAILS_PER_DAY],
  // "Try the demo": an instant account with no email, so it costs no email budget.
  demo: [
    { scope: "ip", limit: 3, windowSeconds: HOUR },
    { scope: "global", limit: 200, windowSeconds: DAY },
  ],
}

/** Paid (live) operations also count against one small app-wide daily budget. */
export const PAID_DAILY_LIMIT: Limit = { scope: "global", limit: 40, windowSeconds: DAY, bucket: "paid" }

export type GuardIdentity = { userId?: string | null; ip?: string | null; email?: string | null }

/**
 * The database buckets for one request. A scope whose identity is missing is
 * left out, except the client address: an unknown address shares one bucket,
 * so stripping it doesn't escape the limit. Identities are hashed by the caller.
 */
export function bucketsFor(action: GuardAction, who: GuardIdentity, extra: Limit[] = []): { buckets: string[]; limits: number[]; windows: number[]; rules: Limit[] } {
  const out = { buckets: [] as string[], limits: [] as number[], windows: [] as number[], rules: [] as Limit[] }
  for (const rule of [...GUARD_POLICY[action], ...extra]) {
    const name = rule.bucket ?? action
    let key: string | null
    if (rule.scope === "global") key = "all"
    else if (rule.scope === "user") key = who.userId ?? null
    else if (rule.scope === "email") key = who.email ?? null
    else key = who.ip ?? "unknown"
    if (!key) continue
    out.buckets.push(`${name}:${rule.scope}:${key}`)
    out.limits.push(rule.limit)
    out.windows.push(rule.windowSeconds)
    out.rules.push(rule)
  }
  return out
}

/** What a refused request is told: which limit, without numbers that help tune an attack. */
export function refusalMessage(action: GuardAction, scope: GuardScope): string {
  if (scope === "global") {
    return action === "sign-up" || action === "demo" || action === "verification-email" || action === "password-reset-email"
      ? "The demo has reached today’s limit for new accounts and emails. Try again tomorrow."
      : "The demo has reached today’s usage limit for this feature. Try again tomorrow."
  }
  if (action === "sign-in" || action === "password-reset") return "Too many attempts. Wait a few minutes, then try again."
  if (action === "sign-up" || action === "demo") return "Too many new accounts from your network. Try again in an hour."
  if (action === "verification-email" || action === "password-reset-email") return "Too many emails requested. Try again in an hour."
  return "You’ve reached the limit for this feature for now. Try again later."
}
