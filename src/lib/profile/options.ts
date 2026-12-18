/** Fixed choices and limits for a rep's profile. Shared by the forms and the server checks. */

export const RADIUS_OPTIONS = [5, 10, 25, 50, 100] as const
export type RadiusKm = (typeof RADIUS_OPTIONS)[number]
export const DEFAULT_RADIUS: RadiusKm = 10

export const DAILY_LEAD_TARGETS = [5, 10] as const
export type DailyLeadTarget = (typeof DAILY_LEAD_TARGETS)[number]
export const DEFAULT_DAILY_TARGET: DailyLeadTarget = 5

export const LIMITS = {
  name: 200,
  company: 200,
  website: 2048,
  location: 300,
} as const

/** ISO 3166-1 alpha-2 codes. Names come from Intl.DisplayNames on the server. */
export const COUNTRY_CODES = (
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ " +
  "CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR " +
  "GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO " +
  "JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR " +
  "MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO " +
  "RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV " +
  "TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW"
).split(" ")

const COUNTRY_SET = new Set(COUNTRY_CODES)
export const isCountryCode = (code: string) => COUNTRY_SET.has(code)

export type CountryOption = { code: string; name: string }

/**
 * Countries sorted by English name. Build this on the server and pass it down,
 * so the browser's own ICU data can't change the names and break hydration.
 */
export function countryOptions(): CountryOption[] {
  const names = new Intl.DisplayNames(["en"], { type: "region" })
  const collator = new Intl.Collator("en")
  return COUNTRY_CODES.map((code) => ({ code, name: names.of(code) ?? code })).sort((a, b) =>
    collator.compare(a.name, b.name),
  )
}

export function countryName(code: string | null | undefined) {
  if (!code) return null
  return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code
}
