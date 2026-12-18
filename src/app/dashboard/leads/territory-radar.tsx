"use client"

import { useId } from "react"

import { scoreBand } from "@/lib/leads/core"
import { compassPoint, kmText } from "@/lib/leads/geo"
import { layoutRadar, RADAR, ringRadius } from "@/lib/leads/radar-layout"
import { cn } from "@/lib/utils"

export type RadarPoint = {
  id: string
  name: string
  distanceKm: number
  /** Real bearing from the territory centre (0 = north), or null for simulated leads. */
  bearing: number | null
  score: number
  fresh: boolean
}

const { C, R } = RADAR

/** A stable stand-in bearing for simulated leads, which have no coordinates. */
function illustrativeBearing(id: string) {
  let h = 0x811c9dc5
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193)
  return ((h >>> 0) % 3600) / 10
}

function ticks(radiusKm: number) {
  const below = [1, 2, 5, 10, 25, 50].filter((k) => k < radiusKm)
  return [...below.slice(-2), radiusKm]
}

/**
 * The territory as a radar: rings at distances from the rep, one blip per
 * open lead, bigger and teal for strong opportunities. Real leads sit on
 * their actual bearing from the territory centre, north up; simulated leads
 * are hollow and their direction is illustrative. Markers that would
 * overlap are fanned out around their true spot, with a hairline back to it.
 * The sweep turns only while
 * a scan runs; leads from the latest scan ping once when they appear.
 */
export function TerritoryRadar({
  radiusKm,
  place,
  points,
  scanning,
  inactive = false,
  className,
}: {
  radiusKm: number
  place: string
  points: RadarPoint[]
  scanning: boolean
  inactive?: boolean
  className?: string
}) {
  const gradientId = useId()
  const visible = points.filter((p) => p.distanceKm <= radiusKm)
  const real = visible.some((p) => p.bearing !== null)
  const strong = visible.filter((p) => scoreBand(p.score) === "strong").length
  const nearest = visible.reduce<number | null>((min, p) => (min === null || p.distanceKm < min ? p.distanceKm : min), null)
  const markers = layoutRadar(
    visible.map((p) => ({ id: p.id, distanceKm: p.distanceKm, bearing: p.bearing ?? illustrativeBearing(p.id), score: p.score })),
    radiusKm,
  )
  const fanned = markers.filter((m) => m.groupSize > 1).length
  // Weaker leads first, so strong ones are drawn on top.
  const drawOrder = visible
    .map((p, i) => ({ p, i, m: markers[i] }))
    .sort((a, b) => a.p.score - b.p.score)
  const label =
    visible.length === 0
      ? `Radar of ${radiusKm} km around ${place}. No leads plotted yet.`
      : `Radar of ${radiusKm} km around ${place}, north up: ${visible.length} leads, ${strong} strong. Nearest ${kmText(nearest ?? 0)} km away.${
          fanned ? ` ${fanned} leads that share a spot are spread around it.` : ""
        }`

  const sweepEnd = (() => {
    const a = (42 * Math.PI) / 180
    return { x: C + R * Math.sin(a), y: C - R * Math.cos(a) }
  })()

  return (
    <svg viewBox="0 0 320 320" role="img" aria-label={label} className={cn("aspect-square w-full", inactive && "opacity-45", className)}>
      <defs>
        <linearGradient id={gradientId} gradientUnits="userSpaceOnUse" x1={C} y1={C - R} x2={sweepEnd.x} y2={sweepEnd.y}>
          <stop offset="0" className="[stop-color:var(--signal)]" stopOpacity="0.38" />
          <stop offset="1" className="[stop-color:var(--signal)]" stopOpacity="0" />
        </linearGradient>
      </defs>

      {/* Disc, crosshair and distance rings. */}
      <circle cx={C} cy={C} r={R} className="fill-muted/50 stroke-border" />
      <line x1={C - R} y1={C} x2={C + R} y2={C} className="stroke-border/70" strokeDasharray="2 4" />
      <line x1={C} y1={C - R} x2={C} y2={C + R} className="stroke-border/70" strokeDasharray="2 4" />
      {ticks(radiusKm).map((km) => {
        const r = ringRadius(km, radiusKm)
        return (
          <g key={km}>
            <circle cx={C} cy={C} r={r} fill="none" className={km === radiusKm ? "stroke-foreground/25" : "stroke-border"} />
            <text
              x={C + 4}
              y={C - r + 11}
              strokeWidth="3"
              className="fill-muted-foreground stroke-background text-[9px] tabular-nums [paint-order:stroke]"
            >
              {km} km
            </text>
          </g>
        )
      })}

      {/* North: real bearings are drawn north-up. */}
      {real ? (
        <text x={C} y={C - R - 4} textAnchor="middle" className="fill-muted-foreground text-[9px] font-medium" aria-hidden="true">
          N
        </text>
      ) : null}

      {/* The sweep: only while scanning. */}
      {scanning ? (
        <g className="radar-sweep">
          <path d={`M${C} ${C} L${C} ${C - R} A${R} ${R} 0 0 1 ${sweepEnd.x} ${sweepEnd.y} Z`} fill={`url(#${gradientId})`} />
          <line x1={C} y1={C} x2={C} y2={C - R} className="stroke-signal" strokeWidth="1.5" />
        </g>
      ) : null}

      {/* Leads. */}
      <g className={cn("transition-opacity duration-300", scanning && "opacity-40")}>
        {/* Hairlines from fanned-out markers to their true spot, and that spot. */}
        {markers.some((m) => m.groupSize > 1) ? (
          <g aria-hidden="true">
            {markers
              .filter((m) => m.groupSize > 1)
              .map((m) => (
                <line key={`l-${m.id}`} x1={m.anchorX} y1={m.anchorY} x2={m.x} y2={m.y} className="stroke-foreground/25" strokeWidth="0.75" />
              ))}
            {[...new Map(markers.filter((m) => m.groupSize > 1).map((m) => [`${m.anchorX.toFixed(1)},${m.anchorY.toFixed(1)}`, m])).values()].map((m) => (
              <circle key={`a-${m.id}`} cx={m.anchorX} cy={m.anchorY} r="1.5" className="fill-foreground/50" />
            ))}
          </g>
        ) : null}
        {drawOrder.map(({ p, i, m }) => {
          const { x, y } = m
          const band = scoreBand(p.score)
          const size = band === "strong" ? 4.5 : band === "good" ? 3.5 : 2.75
          const delay = { animationDelay: `${Math.min(i, 12) * 90}ms` }
          return (
            <g key={p.id}>
              <title>{`${p.name}, ${kmText(p.distanceKm)} km${p.bearing !== null ? ` ${compassPoint(p.bearing)}` : ""}, score ${p.score}${p.bearing === null ? " (simulated)" : ""}${m.groupSize > 1 ? `, one of ${m.groupSize} at this spot` : ""}`}</title>
              {p.fresh ? <circle cx={x} cy={y} r={size} className="radar-ping fill-none stroke-signal" style={delay} /> : null}
              {/* Simulated leads are hollow, so they never read as real places on a real bearing. */}
              <circle
                cx={x}
                cy={y}
                r={size}
                style={p.fresh ? delay : undefined}
                strokeWidth={p.bearing === null ? 1.25 : m.groupSize > 1 ? 1 : undefined}
                className={cn(
                  p.fresh && "territory-lead",
                  p.bearing === null
                    ? cn("fill-background", band === "strong" ? "stroke-signal" : band === "good" ? "stroke-foreground/65" : "stroke-foreground/40")
                    : cn(
                        band === "strong" ? "fill-signal" : band === "good" ? "fill-foreground/65" : "fill-foreground/30",
                        // A thin outline keeps touching neighbours apart.
                        m.groupSize > 1 && "stroke-background",
                      ),
                )}
              />
            </g>
          )
        })}
      </g>

      {/* The rep. */}
      <circle cx={C} cy={C} r="7" className="fill-background stroke-foreground/30" />
      <circle cx={C} cy={C} r="3" className="fill-foreground" />
    </svg>
  )
}
