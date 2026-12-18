/**
 * Whether live Amazon Location results may be stored.
 *
 * Off until AWS confirms in writing that SearchNearby/SearchText results
 * requested with IntendedUse=Storage may be stored: AWS Service Terms 82.4(a)
 * only names geocoding results (see docs/amazon-location.md). While it is
 * off, a live scan requests results for single use and keeps only what each
 * business's own website says (verify-scan.ts), and the data layer refuses to
 * write any amazon-location lead.
 *
 * Turn on with LOCATION_STORAGE_CONFIRMED=true, only after that confirmation.
 */
export function liveResultStorageAllowed(env: Record<string, string | undefined> = process.env): boolean {
  return env.LOCATION_STORAGE_CONFIRMED?.trim().toLowerCase() === "true"
}

export const LIVE_STORAGE_PAUSED_MESSAGE =
  "Live discovery is paused: Amazon Location results can’t be saved until AWS confirms its storage terms. Nothing was searched and today’s quota is unchanged."

/** Shown on the leads page in live mode while storage is off. */
export const LIVE_VERIFY_NOTE =
  "Scans use Amazon Location only to find businesses near you. Each lead is then checked on the business’s own website, and only what that website says is saved: nothing from the listing is kept, so leads aren’t placed on the radar."
