import {
  DAILY_LEAD_TARGETS,
  type DailyLeadTarget,
  isCountryCode,
  LIMITS,
  RADIUS_OPTIONS,
  type RadiusKm,
} from "./options"

/** Every field the profile form collects, in the order the forms show them. */
export type ProfileField =
  | "fullName"
  | "companyName"
  | "website"
  | "countryCode"
  | "location"
  | "radiusKm"
  | "dailyLeadTarget"

export type ProfileValues = {
  fullName: string
  companyName: string
  website: string
  countryCode: string
  location: string
  radiusKm: RadiusKm
  dailyLeadTarget: DailyLeadTarget
}

export type ProfileFieldErrors = Partial<Record<ProfileField, string>>

export type ProfileFormState = {
  status: "idle" | "error" | "success"
  message?: string
  fieldErrors?: ProfileFieldErrors
  /** What the rep typed, echoed back so the form keeps it after an error. */
  values?: Partial<Record<ProfileField, string>>
}

export const initialProfileFormState: ProfileFormState = { status: "idle" }

export const STEP_FIELDS = {
  business: ["fullName", "companyName", "website"],
  territory: ["countryCode", "location", "radiusKm", "dailyLeadTarget"],
} as const satisfies Record<string, readonly ProfileField[]>

export type StepKey = keyof typeof STEP_FIELDS

/** Collapse runs of whitespace and trim. Control characters go too. */
function clean(value: FormDataEntryValue | null) {
  return typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim() : ""
}

/**
 * A website as the rep might type it ("acme.com", "www.acme.com/about") made into
 * an https URL. Returns null when it isn't a public web address.
 */
export function normalizeWebsite(input: string): string | null {
  const trimmed = input.trim()
  if (!trimmed || trimmed.length > LIMITS.website) return null
  const withScheme = /^[a-z][a-z\d+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  let url: URL
  try {
    url = new URL(withScheme)
  } catch {
    return null
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null
  if (url.username || url.password) return null
  const host = url.hostname
  // A public name: at least one dot, a letter-only top-level label, not an IP address.
  if (!/^(?=.{1,253}$)([a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z]{2,63}$/i.test(host)) return null
  url.hash = ""
  const href = url.pathname === "/" && !url.search ? url.origin : url.href
  return href.length <= LIMITS.website ? href : null
}

/**
 * Validates the given fields of a submitted form. Only those fields are read,
 * so each wizard step checks its own fields and the edit page checks them all.
 */
export function parseProfileFields<F extends ProfileField>(
  formData: FormData,
  fields: readonly F[],
): { ok: true; values: Pick<ProfileValues, F> } | { ok: false; errors: ProfileFieldErrors; echo: ProfileFormState["values"] } {
  const want = new Set<ProfileField>(fields)
  const errors: ProfileFieldErrors = {}
  const values: Partial<ProfileValues> = {}
  const echo: NonNullable<ProfileFormState["values"]> = {}

  if (want.has("fullName")) {
    const v = clean(formData.get("fullName"))
    echo.fullName = v
    if (!v) errors.fullName = "Enter your full name."
    else if (v.length > LIMITS.name) errors.fullName = `Use ${LIMITS.name} characters or fewer.`
    else values.fullName = v
  }

  if (want.has("companyName")) {
    const v = clean(formData.get("companyName"))
    echo.companyName = v
    if (!v) errors.companyName = "Enter the name of the company you sell for."
    else if (v.length > LIMITS.company) errors.companyName = `Use ${LIMITS.company} characters or fewer.`
    else values.companyName = v
  }

  if (want.has("website")) {
    const raw = clean(formData.get("website"))
    echo.website = raw
    const url = normalizeWebsite(raw)
    if (!raw) errors.website = "Enter your company’s website."
    else if (!url) errors.website = "Enter a web address such as acme.com or https://acme.com."
    else values.website = url
  }

  if (want.has("countryCode")) {
    const v = clean(formData.get("countryCode")).toUpperCase()
    echo.countryCode = v
    if (!v) errors.countryCode = "Choose the country you sell in."
    else if (!isCountryCode(v)) errors.countryCode = "Choose a country from the list."
    else values.countryCode = v
  }

  if (want.has("location")) {
    const v = clean(formData.get("location"))
    echo.location = v
    if (v.length < 2) errors.location = "Enter a city or street address to search around."
    else if (v.length > LIMITS.location) errors.location = `Use ${LIMITS.location} characters or fewer.`
    else values.location = v
  }

  if (want.has("radiusKm")) {
    const v = Number(clean(formData.get("radiusKm")))
    echo.radiusKm = String(v || "")
    if (!(RADIUS_OPTIONS as readonly number[]).includes(v)) errors.radiusKm = "Choose a search radius."
    else values.radiusKm = v as RadiusKm
  }

  if (want.has("dailyLeadTarget")) {
    const v = Number(clean(formData.get("dailyLeadTarget")))
    echo.dailyLeadTarget = String(v || "")
    if (!(DAILY_LEAD_TARGETS as readonly number[]).includes(v)) errors.dailyLeadTarget = "Choose 5 or 10 leads a day."
    else values.dailyLeadTarget = v as DailyLeadTarget
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors, echo }
  return { ok: true, values: values as Pick<ProfileValues, F> }
}
