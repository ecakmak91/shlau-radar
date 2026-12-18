"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"

import { getCurrentUser } from "@/lib/auth/session"
import { getUserBackend } from "@/lib/backend/user-client"
import { getMyProfile } from "@/lib/profile/data"
import { guardOperation } from "@/lib/guard"
import { liveAccountEmail } from "@/lib/live-access"

export type VerifiedLeadState = {
  status: "idle" | "error" | "done"
  message?: string
  fieldErrors?: Partial<Record<"businessName" | "website" | "reason" | "sources" | "email" | "score", string>>
}

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

function str(form: FormData, key: string, max: number): string | null {
  const v = form.get(key)
  if (typeof v !== "string") return null
  const t = v.trim().replace(/\s+/g, " ")
  return t ? t.slice(0, max) : null
}

/** An https URL with a dotted host and no credentials, or null. */
function httpsUrl(raw: string | null): URL | null {
  if (!raw) return null
  try {
    const url = new URL(raw.includes("://") ? raw : `https://${raw}`)
    if (url.protocol !== "https:" || url.username || url.password || !url.hostname.includes(".")) return null
    return url
  } catch {
    return null
  }
}

const host = (u: URL) => u.hostname.toLowerCase().replace(/^www\./, "")

/**
 * Adds one lead from information the rep verified on the business's own
 * website and other permitted sources. Only for reps on the live test list.
 * Nothing here comes from Amazon Location: the form has no place for
 * coordinates, place ids or listing data, and the database refuses them on a
 * verified lead.
 */
export async function addVerifiedLeadAction(_prev: VerifiedLeadState, form: FormData): Promise<VerifiedLeadState> {
  const user = await getCurrentUser()
  if (!user) redirect("/sign-in?next=%2Fdashboard%2Fleads")
  if (!(await liveAccountEmail())) return { status: "error", message: "Adding verified leads is only open to live test accounts." }
  const guard = await guardOperation("verified-lead", user.id)
  if (!guard.ok) return { status: "error", message: guard.message }
  const profile = await getMyProfile("/dashboard/leads")

  const businessName = str(form, "businessName", 300)
  const website = httpsUrl(str(form, "website", 500))
  const reason = str(form, "reason", 4000)
  const email = str(form, "email", 200)
  const scoreRaw = str(form, "score", 3)
  const score = scoreRaw === null ? null : Number(scoreRaw)
  const sourceLines = (typeof form.get("sources") === "string" ? (form.get("sources") as string) : "")
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 5)
  const sources = sourceLines.map((line) => {
    const [url, ...title] = line.split(/\s+/)
    return { url: httpsUrl(url), title: title.join(" ").slice(0, 500) || null }
  })

  const fieldErrors: VerifiedLeadState["fieldErrors"] = {}
  if (!businessName) fieldErrors.businessName = "Enter the business name as its website shows it."
  if (!website) fieldErrors.website = "Enter the business’s own website, starting with https://."
  if (!reason) fieldErrors.reason = "Say why this business could need what you sell."
  if (email && !EMAIL.test(email)) fieldErrors.email = "Enter a valid email address, or leave it empty."
  if (score !== null && (!Number.isInteger(score) || score < 0 || score > 100)) fieldErrors.score = "Enter a whole number from 0 to 100."
  if (!sources.length || sources.some((s) => !s.url)) fieldErrors.sources = "List 1 to 5 https links, one per line."
  else if (website && !sources.some((s) => s.url && host(s.url) === host(website)))
    fieldErrors.sources = "Include at least one page on the business’s own website."
  if (Object.keys(fieldErrors).length) return { status: "error", fieldErrors }

  const ctx = await getUserBackend()
  if (!ctx) redirect("/sign-in?next=%2Fdashboard%2Fleads")
  const services = (str(form, "services", 1200) ?? "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 10)
  const { error } = await ctx.backend.rpc("add_verified_lead", {
    p_lead: {
      business_name: businessName,
      website: (website as URL).origin + ((website as URL).pathname === "/" ? "" : (website as URL).pathname),
      category: str(form, "category", 200),
      address: str(form, "address", 500),
      phone: str(form, "phone", 50),
      email,
      opportunity_score: score,
      opportunity_reason: reason,
      buying_signal: str(form, "signal", 500),
      matched_services: services,
      sales_approach: str(form, "approach", 2000),
      location_label: profile?.location?.slice(0, 300) || "Verified leads",
    },
    p_sources: sources.map((s) => ({ url: (s.url as URL).toString(), title: s.title, source_type: host(s.url as URL) === host(website as URL) ? "website" : "other" })),
  })
  if (error) {
    if (error.code === "23505" || error.code === "WRITE_CONFLICT") return { status: "error", message: "This business is already one of your verified leads." }
    console.error("[leads] verified lead not saved", { code: error.code })
    return { status: "error", message: "The lead couldn’t be saved. Check the details and try again." }
  }
  revalidatePath("/dashboard/leads")
  return { status: "done", message: `${businessName} was added as a verified lead.` }
}
