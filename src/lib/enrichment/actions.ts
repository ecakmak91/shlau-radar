"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"

import { getMyAnalysis } from "@/lib/analysis/data"
import { getCurrentUser } from "@/lib/auth/session"

import { beginResearch, finishResearch, getLeadForResearch } from "./data"
import { DAILY_RESEARCH_LIMIT, getLeadEnrichmentProvider } from "./index"
import { emptyEnrichment, parseEnrichment } from "./schema"
import { guardOperation } from "@/lib/guard"
import { liveAccountEmail } from "@/lib/live-access"

export type ResearchState = { status: "idle" | "error" | "done"; message?: string; leadId?: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * "Research this business": reads one lead's own website (or, in mock mode,
 * simulates it) and stores what was found. One lead at a time, on request.
 */
export async function researchLeadAction(_prev: ResearchState, formData: FormData): Promise<ResearchState> {
  const leadId = formData.get("leadId")
  if (typeof leadId !== "string" || !UUID.test(leadId)) return { status: "error", message: "Something went wrong. Reload the page and try again." }

  const lead = await getLeadForResearch(leadId)
  if (lead === "signed-out") redirect("/sign-in?next=%2Fdashboard%2Fleads")
  if (lead === "not-found") return { status: "error", leadId, message: "This lead no longer exists. Reload the page." }
  if (lead === "failed") return { status: "error", leadId, message: "The lead couldn’t be read. Try again in a moment." }

  const user = await getCurrentUser()
  if (!user) redirect("/sign-in?next=%2Fdashboard%2Fleads")
  const provider = getLeadEnrichmentProvider(await liveAccountEmail())
  const guard = await guardOperation("research", user.id)
  if (!guard.ok) return { status: "error", leadId, message: guard.message }
  const begun = await beginResearch(lead.id, provider.id)
  if (!begun.ok) {
    if (begun.reason === "signed-out") redirect("/sign-in?next=%2Fdashboard%2Fleads")
    if (begun.reason === "limit") return { status: "error", leadId, message: `You’ve researched ${DAILY_RESEARCH_LIMIT} businesses today. Try again after 00:00 UTC.` }
    if (begun.reason === "not-found") return { status: "error", leadId, message: "This lead no longer exists. Reload the page." }
    return { status: "error", leadId, message: "Research couldn’t start. Try again in a moment." }
  }

  const stored = await getMyAnalysis("/dashboard/leads")
  const sellerServices = (stored?.analysis.services ?? []).map((s) => s.text).filter(Boolean).slice(0, 10)

  let result
  try {
    result = parseEnrichment(
      await provider.enrich(
        {
          lead: { businessName: lead.businessName, industry: lead.industry, placeCategory: lead.placeCategory, website: lead.website, isSimulated: lead.isSimulated },
          sellerServices,
        },
        { signal: AbortSignal.timeout(25_000) },
      ),
    )
  } catch (error) {
    console.error("[research] provider failed", { provider: provider.id, name: (error as Error)?.name })
    result = null
  }
  const saved = await finishResearch(begun.id, result ?? emptyEnrichment("failed", lead.website, "timeout"))
  if (!saved) return { status: "error", leadId, message: "The research couldn’t be saved. Try again in a moment." }

  revalidatePath("/dashboard/leads")
  return { status: "done", leadId }
}
