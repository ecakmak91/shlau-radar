import { createHash } from "node:crypto"

/** Hashes an identity before it becomes part of a bucket name: no raw emails or addresses are stored. */
export function hashIdentity(value: string): string {
  return createHash("sha256").update(`shlau-radar-guard:${value.trim().toLowerCase()}`).digest("hex").slice(0, 32)
}

/**
 * The client's address. CloudFront's viewer address first (CloudFront sets it
 * and a client can't), then the first X-Forwarded-For entry. Null when the
 * request carries neither: such requests share one bucket.
 */
export function clientAddressFrom(h: Pick<Headers, "get">): string | null {
  const viewer = h.get("cloudfront-viewer-address")?.trim()
  if (viewer) return viewer.replace(/:\d+$/, "").replace(/^\[|\]$/g, "") || null
  const forwarded = h.get("x-forwarded-for")?.split(",")[0]?.trim()
  if (forwarded) return forwarded
  return h.get("x-real-ip")?.trim() || null
}
