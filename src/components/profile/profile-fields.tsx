"use client"

import { useId, useState } from "react"
import { ChevronDown } from "lucide-react"

import { Field } from "@/components/auth/form-parts"
import { Label } from "@/components/ui/label"
import {
  type CountryOption,
  DAILY_LEAD_TARGETS,
  LIMITS,
  RADIUS_OPTIONS,
} from "@/lib/profile/options"
import type { ProfileFieldErrors, ProfileFormState } from "@/lib/profile/validation"
import { cn } from "@/lib/utils"

/** What the forms start from: the saved profile, with the rep's last submission over it. */
export type ProfileDefaults = {
  fullName: string
  companyName: string
  website: string
  countryCode: string
  location: string
  radiusKm: number
  dailyLeadTarget: number
}

export function withEcho(base: ProfileDefaults, echo: ProfileFormState["values"]): ProfileDefaults {
  if (!echo) return base
  const text = (k: keyof ProfileDefaults) => (typeof echo[k as keyof typeof echo] === "string" ? (echo[k as keyof typeof echo] as string) : undefined)
  return {
    fullName: text("fullName") ?? base.fullName,
    companyName: text("companyName") ?? base.companyName,
    website: text("website") ?? base.website,
    countryCode: text("countryCode") ?? base.countryCode,
    location: text("location") ?? base.location,
    radiusKm: Number(text("radiusKm")) || base.radiusKm,
    dailyLeadTarget: Number(text("dailyLeadTarget")) || base.dailyLeadTarget,
  }
}

type GroupProps = { defaults: ProfileDefaults; errors?: ProfileFieldErrors }

/* -------------------------------------------------------------------------- */
/* Step 1: the rep and the business they sell for                            */
/* -------------------------------------------------------------------------- */

export function BusinessFields({ defaults, errors }: GroupProps) {
  return (
    <div className="grid gap-5">
      <Field
        label="Full name"
        name="fullName"
        autoComplete="name"
        required
        maxLength={LIMITS.name}
        defaultValue={defaults.fullName}
        error={errors?.fullName}
      />
      <Field
        label="Company name"
        name="companyName"
        autoComplete="organization"
        required
        maxLength={LIMITS.company}
        defaultValue={defaults.companyName}
        error={errors?.companyName}
        hint="The business you sell for."
      />
      <Field
        label="Business website"
        name="website"
        type="text"
        inputMode="url"
        autoComplete="url"
        autoCapitalize="none"
        spellCheck={false}
        required
        maxLength={LIMITS.website}
        placeholder="acme.com"
        defaultValue={defaults.website}
        error={errors?.website}
        hint="Used to write emails that sound like your business."
      />
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/* Step 2: where to search and how much                                       */
/* -------------------------------------------------------------------------- */

export function TerritoryFields({ defaults, errors, countries }: GroupProps & { countries: CountryOption[] }) {
  const [radius, setRadius] = useState(defaults.radiusKm)
  const [location, setLocation] = useState(defaults.location)
  const countryId = useId()
  const countryErrorId = `${countryId}-error`

  return (
    <div className="grid gap-7">
      <div className="grid gap-5">
        <div className="grid gap-2">
          <Label htmlFor={countryId}>Country</Label>
          <div className="relative">
            <select
              id={countryId}
              name="countryCode"
              required
              defaultValue={defaults.countryCode}
              autoComplete="country"
              aria-invalid={errors?.countryCode ? true : undefined}
              aria-describedby={errors?.countryCode ? countryErrorId : undefined}
              className={cn(
                "h-11 w-full appearance-none rounded-lg border border-input bg-background pr-10 pl-3 text-base text-foreground outline-none sm:h-10 md:text-sm dark:bg-input/30",
                "focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
                "aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50",
                "[&>option]:bg-popover [&>option]:text-popover-foreground",
              )}
            >
              <option value="" disabled>
                Choose a country
              </option>
              {countries.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name}
                </option>
              ))}
            </select>
            <ChevronDown
              className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
          </div>
          {errors?.countryCode ? (
            <p id={countryErrorId} className="text-[0.8125rem] text-destructive">
              {errors.countryCode}
            </p>
          ) : null}
        </div>
        <Field
          label="City or street address"
          name="location"
          autoComplete="street-address"
          required
          maxLength={LIMITS.location}
          placeholder="e.g. Kadıköy, Istanbul…"
          defaultValue={defaults.location}
          onChange={(e) => setLocation(e.target.value)}
          error={errors?.location}
          hint="The center of your search. A neighborhood, a city or your office address."
        />
      </div>

      <fieldset className="grid gap-3">
        <legend className="mb-2 text-sm leading-none font-medium">Search radius</legend>
        <div className="grid grid-cols-5 gap-1 rounded-lg bg-muted p-1">
          {RADIUS_OPTIONS.map((km, i) => (
            <label
              key={km}
              className={cn(
                "flex h-10 cursor-pointer items-center justify-center rounded-md text-sm font-medium whitespace-nowrap text-muted-foreground tabular-nums transition-colors select-none hover:text-foreground sm:h-9",
                "has-checked:bg-background has-checked:text-foreground has-checked:shadow-xs has-checked:ring-1 has-checked:ring-border",
                "has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
              )}
            >
              <input
                type="radio"
                name="radiusKm"
                value={km}
                checked={radius === km}
                onChange={() => setRadius(km)}
                aria-invalid={errors?.radiusKm && i === 0 ? true : undefined}
                className="sr-only"
              />
              {km}&nbsp;km
            </label>
          ))}
        </div>
        {errors?.radiusKm ? <p className="text-[0.8125rem] text-destructive">{errors.radiusKm}</p> : null}
        <RadiusPreview radius={radius} location={location} />
      </fieldset>

      <fieldset className="grid gap-3">
        <legend className="mb-2 text-sm leading-none font-medium">Daily lead target</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {DAILY_LEAD_TARGETS.map((n, i) => (
            <label
              key={n}
              className={cn(
                "group/choice flex cursor-pointer gap-3 rounded-lg border p-3.5 transition-colors",
                "hover:border-foreground/30 has-checked:border-foreground/70 has-checked:bg-foreground/[0.03] dark:has-checked:bg-foreground/[0.06]",
                "has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
              )}
            >
              <input
                type="radio"
                name="dailyLeadTarget"
                value={n}
                defaultChecked={defaults.dailyLeadTarget === n}
                aria-invalid={errors?.dailyLeadTarget && i === 0 ? true : undefined}
                className="sr-only"
              />
              <span
                aria-hidden="true"
                className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border border-foreground/40 group-has-checked/choice:border-foreground"
              >
                <span className="size-2 rounded-full bg-foreground opacity-0 group-has-checked/choice:opacity-100" />
              </span>
              <span className="grid gap-0.5">
                <span className="text-sm font-medium tabular-nums">{n} leads a day</span>
                <span className="text-[0.8125rem] leading-snug text-muted-foreground">
                  {n === 5 ? "Time to research and tailor each one." : "Cover more of your territory each week."}
                </span>
              </span>
            </label>
          ))}
        </div>
        {errors?.dailyLeadTarget ? (
          <p className="text-[0.8125rem] text-destructive">{errors.dailyLeadTarget}</p>
        ) : null}
      </fieldset>
    </div>
  )
}

/**
 * The radar, scaled to the chosen radius: every option is a ring, the chosen one
 * is drawn in the signal color. Rings use a square-root scale so 5 km and 100 km
 * both stay readable.
 */
function RadiusPreview({ radius, location }: { radius: number; location: string }) {
  const max = Math.sqrt(RADIUS_OPTIONS[RADIUS_OPTIONS.length - 1])
  const r = (km: number) => 8 + (Math.sqrt(km) / max) * 34
  const place = location.trim()
  return (
    <div className="flex items-center gap-4 rounded-lg border border-dashed px-3.5 py-3">
      <svg viewBox="0 0 88 88" className="size-[4.5rem] shrink-0" aria-hidden="true">
        <line x1="44" y1="2" x2="44" y2="86" className="stroke-grid" strokeDasharray="2 3" />
        <line x1="2" y1="44" x2="86" y2="44" className="stroke-grid" strokeDasharray="2 3" />
        {RADIUS_OPTIONS.map((km) => (
          <circle
            key={km}
            cx="44"
            cy="44"
            r={r(km)}
            fill="none"
            className={km === radius ? "stroke-signal" : "stroke-border"}
            strokeWidth={km === radius ? 1.75 : 1}
            style={{ transition: "stroke 150ms ease-out, stroke-width 150ms ease-out" }}
          />
        ))}
        <circle cx="44" cy="44" r={r(radius)} className="fill-signal/10" style={{ transition: "r 200ms ease-out" }} />
        <circle cx="44" cy="44" r="2.5" className="fill-foreground" />
      </svg>
      <p className="min-w-0 text-sm leading-snug text-muted-foreground">
        Leads within <span className="font-medium text-foreground tabular-nums">{radius}&nbsp;km</span> of{" "}
        <span className="font-medium break-words text-foreground">{place || "your address"}</span>.
      </p>
    </div>
  )
}
