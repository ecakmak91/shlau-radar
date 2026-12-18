/**
 * Geographic helpers for lead discovery. Pure: no server or browser APIs.
 *
 * Positions are { lat, lng } in degrees (WGS 84). Amazon Location returns
 * positions as [longitude, latitude]; convert with fromLngLat.
 */

export type LatLng = { lat: number; lng: number }

const EARTH_RADIUS_KM = 6371.0088 // mean Earth radius (IUGG)
const rad = (deg: number) => (deg * Math.PI) / 180
const deg = (r: number) => (r * 180) / Math.PI

export function isLatLng(p: unknown): p is LatLng {
  if (!p || typeof p !== "object") return false
  const { lat, lng } = p as Record<string, unknown>
  return typeof lat === "number" && typeof lng === "number" && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
}

/** [longitude, latitude] from Amazon Location, or null if it isn't a valid position. */
export function fromLngLat(position: unknown): LatLng | null {
  if (!Array.isArray(position) || position.length < 2) return null
  const p = { lng: Number(position[0]), lat: Number(position[1]) }
  return isLatLng(p) ? p : null
}

export const toLngLat = (p: LatLng): [number, number] => [p.lng, p.lat]

/** Great-circle distance in kilometres (haversine). */
export function distanceKm(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat)
  const dLng = rad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** Initial bearing from a to b in degrees, 0 = north, clockwise, in [0, 360). */
export function bearingDeg(a: LatLng, b: LatLng): number {
  const φ1 = rad(a.lat)
  const φ2 = rad(b.lat)
  const Δλ = rad(b.lng - a.lng)
  const y = Math.sin(Δλ) * Math.cos(φ2)
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ)
  const b0 = (deg(Math.atan2(y, x)) + 360) % 360
  // Round to the stored precision; 359.96 rounds to 0, not 360.
  const r = Math.round(b0 * 10) / 10
  return r >= 360 ? 0 : r
}

/** The point distanceKm away from a on the given bearing. Used by tests and fixtures. */
export function destination(a: LatLng, bearing: number, km: number): LatLng {
  const δ = km / EARTH_RADIUS_KM
  const θ = rad(bearing)
  const φ1 = rad(a.lat)
  const λ1 = rad(a.lng)
  const φ2 = Math.asin(Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ))
  const λ2 = λ1 + Math.atan2(Math.sin(θ) * Math.sin(δ) * Math.cos(φ1), Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2))
  return { lat: deg(φ2), lng: ((deg(λ2) + 540) % 360) - 180 }
}

const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const
const COMPASS_WORDS = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"] as const

/** Eight-point compass label: "NE". */
export const compassPoint = (bearing: number) => COMPASS[Math.round((((bearing % 360) + 360) % 360) / 45) % 8]
/** Eight-point compass word: "northeast". */
export const compassWord = (bearing: number) => COMPASS_WORDS[Math.round((((bearing % 360) + 360) % 360) / 45) % 8]

/**
 * A distance for display, without the unit: "<0.1" below 100 metres (the
 * listing's position isn't that precise), otherwise one decimal.
 */
export function kmText(km: number): string {
  if (!Number.isFinite(km) || km < 0.1) return "<0.1"
  return (Math.round(km * 10) / 10).toLocaleString("en")
}
