import "server-only"

/**
 * Who may use the live (paid) providers. A provider setting such as
 * BUSINESS_ANALYSIS_PROVIDER=bedrock only applies to reps whose sign-in email
 * is in LIVE_TEST_EMAILS (comma-separated, compared case-insensitively).
 * Everyone else keeps the mock, whatever the provider settings say. With the
 * list empty or unset, nobody is live.
 *
 * Lead discovery (LEAD_DISCOVERY_PROVIDER=amazon-location) follows the same
 * rule; what a live scan may store depends on LOCATION_STORAGE_CONFIRMED.
 */
export function liveTestEmails(raw = process.env.LIVE_TEST_EMAILS): string[] {
  return (raw ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e))
}

/** Whether this rep may use live providers. */
export function isLiveUser(email: string | null | undefined, raw = process.env.LIVE_TEST_EMAILS): boolean {
  const normalized = email?.trim().toLowerCase()
  return Boolean(normalized) && liveTestEmails(raw).includes(normalized as string)
}

/** A provider setting that names a live value, for this rep: live only when they're allowed. */
export function liveChoice(setting: string | undefined, liveValue: string, email: string | null | undefined): boolean {
  return (setting ?? "mock").trim().toLowerCase() === liveValue && isLiveUser(email)
}
