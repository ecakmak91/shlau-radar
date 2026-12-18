/**
 * A quiet illustration of what the product does: a search radius around the
 * rep's location, with nearby businesses plotted and scored. Static SVG; the
 * only motion is the leads appearing once, which reduced-motion disables.
 */

type Lead = { x: number; y: number; score: number; name?: string }

const LEADS: Lead[] = [
  { x: 276, y: 146, score: 82, name: "Moda Coffee Roasters" },
  { x: 150, y: 96, score: 64 },
  { x: 118, y: 214, score: 71 },
  { x: 292, y: 246, score: 48 },
  { x: 212, y: 300, score: 77 },
  { x: 84, y: 150, score: 39 },
  { x: 318, y: 176, score: 58 },
]

const CENTER = 200
const RINGS = [
  { r: 56, label: "1\u00a0km" },
  { r: 112, label: "2.5\u00a0km" },
  { r: 168, label: "5\u00a0km" },
]

export function TerritoryMap() {
  const [featured, ...rest] = LEADS
  return (
    <figure className="flex w-full max-w-[26rem] flex-col gap-6">
      <svg
        viewBox="0 0 400 400"
        role="img"
        aria-labelledby="territory-title territory-desc"
        className="w-full text-foreground"
      >
        <title id="territory-title">Example territory</title>
        <desc id="territory-desc">
          Seven businesses plotted within a 5 kilometre radius. The strongest
          opportunity, Moda Coffee Roasters, scores 82 out of 100.
        </desc>

        {/* Grid */}
        <g stroke="var(--grid)" strokeWidth="1">
          <line x1="0" y1={CENTER} x2="400" y2={CENTER} strokeDasharray="2 6" />
          <line x1={CENTER} y1="0" x2={CENTER} y2="400" strokeDasharray="2 6" />
        </g>

        {/* Radius rings */}
        <g fill="none" stroke="var(--grid)" strokeWidth="1">
          {RINGS.map((ring) => (
            <circle key={ring.r} cx={CENTER} cy={CENTER} r={ring.r} />
          ))}
        </g>
        <g className="fill-muted-foreground" fontSize="10.5" style={{ fontVariantNumeric: "tabular-nums" }}>
          {RINGS.map((ring) => (
            <text key={ring.label} x={CENTER - 6} y={CENTER - ring.r - 5} textAnchor="end">
              {ring.label}
            </text>
          ))}
        </g>

        {/* The rep */}
        <circle cx={CENTER} cy={CENTER} r="9" className="fill-foreground/10" />
        <circle cx={CENTER} cy={CENTER} r="4" className="fill-foreground" />

        {/* Leads: size and contrast follow the score */}
        {rest.map((lead, i) => (
          <circle
            key={`${lead.x}-${lead.y}`}
            cx={lead.x}
            cy={lead.y}
            r={3 + lead.score / 30}
            className="territory-lead fill-signal"
            style={{ opacity: 0.25 + lead.score / 160, animationDelay: `${120 + i * 70}ms` }}
          />
        ))}

        {/* The strongest lead, labelled */}
        <g className="territory-lead" style={{ animationDelay: "620ms" }}>
          <circle cx={featured.x} cy={featured.y} r="14" className="fill-signal/15" />
          <circle cx={featured.x} cy={featured.y} r="6" className="fill-signal" />
          <line
            x1={featured.x + 5}
            y1={featured.y - 8}
            x2={featured.x + 14}
            y2={featured.y - 36}
            stroke="var(--grid)"
            strokeWidth="1"
          />
          <g transform={`translate(${featured.x - 58} ${featured.y - 78})`}>
            <rect width="168" height="40" rx="7" className="fill-card stroke-border" strokeWidth="1" />
            <text x="12" y="17" fontSize="11.5" fontWeight="600" className="fill-foreground">
              {featured.name}
            </text>
            <text x="12" y="31" fontSize="10.5" className="fill-muted-foreground">
              Fit score
            </text>
            <text
              x="156"
              y="31"
              fontSize="10.5"
              fontWeight="600"
              textAnchor="end"
              className="fill-signal"
              style={{ fontVariantNumeric: "tabular-nums" }}
            >
              {featured.score} / 100
            </text>
          </g>
        </g>
      </svg>
      <figcaption className="max-w-[34ch] text-sm leading-relaxed text-muted-foreground">
        Pick a location and a radius. Shlau Radar finds the businesses nearby,
        scores each one for fit and shows you why.
      </figcaption>
    </figure>
  )
}
