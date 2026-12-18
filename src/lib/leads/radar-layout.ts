/**
 * Marker positions for the territory radar (a 320×320 SVG). Pure, so it can
 * be tested.
 *
 * Distance uses a square-root scale so nearby businesses get room. Markers
 * that would overlap (several businesses in one building, or a simulated
 * lead on a similar bearing) are fanned out on a small ring around a shared
 * anchor, and each keeps a leader line to its true position. A fan close to
 * the centre is pushed outward so it doesn't cover the rep's marker.
 */

export const RADAR = { C: 160, R: 146, INNER: 16 } as const

export type RadarInput = { id: string; distanceKm: number; bearing: number; score: number }

export type RadarMarker = {
  id: string
  /** Where the marker is drawn. */
  x: number
  y: number
  /** The true position; differs from x/y when the marker is fanned out. */
  anchorX: number
  anchorY: number
  /** Size of the group this marker shares a spot with (1 when alone). */
  groupSize: number
}

/** Square-root scale from kilometres to SVG units. */
export const ringRadius = (km: number, radiusKm: number) =>
  RADAR.INNER + Math.sqrt(Math.min(Math.max(km, 0), radiusKm) / radiusKm) * (RADAR.R - RADAR.INNER)

const MERGE = 8 // closer than this, two markers read as one
const CENTER_CLEARANCE = 12 // keep fans off the rep's marker (radius 7)

export function layoutRadar(points: RadarInput[], radiusKm: number): RadarMarker[] {
  const { C } = RADAR
  const placed = points.map((p) => {
    const r = ringRadius(p.distanceKm, radiusKm)
    const a = (p.bearing * Math.PI) / 180
    return { p, x: C + r * Math.sin(a), y: C - r * Math.cos(a) }
  })

  // Greedy grouping, strongest first, so the best lead anchors its group.
  const order = [...placed].sort((a, b) => b.p.score - a.p.score || a.p.id.localeCompare(b.p.id))
  const groups: { x: number; y: number; members: typeof placed }[] = []
  for (const m of order) {
    const g = groups.find((g) => Math.hypot(g.x - m.x, g.y - m.y) < MERGE)
    if (g) g.members.push(m)
    else groups.push({ x: m.x, y: m.y, members: [m] })
  }

  const out = new Map<string, RadarMarker>()
  for (const g of groups) {
    const n = g.members.length
    if (n === 1) {
      const m = g.members[0]
      out.set(m.p.id, { id: m.p.id, x: m.x, y: m.y, anchorX: m.x, anchorY: m.y, groupSize: 1 })
      continue
    }
    // A ring big enough that neighbours don't touch (markers are up to 4.5 units).
    const ring = Math.min(40, Math.max(9, (n * 12) / (2 * Math.PI)))
    // Outward from the centre, pushed out if the ring would cover the rep.
    const dx = g.x - C
    const dy = g.y - C
    const d = Math.hypot(dx, dy) || 1
    const ux = d > 0.5 ? dx / d : 0
    const uy = d > 0.5 ? dy / d : -1
    // Never past the outer ring by more than a marker's width.
    const fanDistance = Math.min(Math.max(d, ring + CENTER_CLEARANCE), RADAR.R + 6 - ring)
    const fx = C + ux * fanDistance
    const fy = C + uy * fanDistance
    const start = Math.atan2(uy, ux)
    g.members.forEach((m, i) => {
      const a = start + (2 * Math.PI * i) / n
      out.set(m.p.id, { id: m.p.id, x: fx + ring * Math.cos(a), y: fy + ring * Math.sin(a), anchorX: g.x, anchorY: g.y, groupSize: n })
    })
  }
  return points.map((p) => out.get(p.id)!)
}
