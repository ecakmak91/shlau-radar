"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"

import { getMyAnalysis } from "@/lib/analysis/data"
import { getCurrentUser } from "@/lib/auth/session"
import { LIVE_LIMIT_MESSAGE, reserveLiveSpend } from "@/lib/live-spend"
import { ProviderNotConfiguredError } from "@/lib/analysis/provider"
import { getMyLeadResearch } from "@/lib/enrichment/data"
import { getMyProfile } from "@/lib/profile/data"

import { StrategyResponseError } from "./bedrock-provider"
import { StrategyBudgetError } from "./bedrock-strategy"
import { applyEdits, carryEdits, checkStrategy, StrategyRejectedError } from "./check"
import { beginStrategy, finishStrategy, getLatestStrategy, getLeadForStrategy, getStrategy, saveStrategyEdit } from "./data"
import { buildFacts, type StrategyContext } from "./facts"
import { DAILY_STRATEGY_LIMIT, getSalesStrategyProvider } from "./index"
import type { SalesStrategy } from "./schema"
import { guardOperation } from "@/lib/guard"
import { liveAccountEmail } from "@/lib/live-access"

export type PrepareState = { status: "idle" | "error" | "done"; message?: string; leadId?: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const AGAIN = "Something went wrong. Reload the page and try again."
const signIn = (): never => redirect("/sign-in?next=%2Fdashboard%2Fleads")

/**
 * "Prepare outreach": writes a sales strategy for one lead from the rep's
 * business analysis, the lead's listing and its website research. One lead
 * at a time, on request. Nothing is sent anywhere.
 */
export async function prepareOutreachAction(_prev: PrepareState, formData: FormData): Promise<PrepareState> {
  const leadId = formData.get("leadId")
  if (typeof leadId !== "string" || !UUID.test(leadId)) return { status: "error", message: AGAIN }
  const keepEdits = formData.get("keepEdits") !== "off"

  const lead = await getLeadForStrategy(leadId)
  if (lead === "signed-out") return signIn()
  if (lead === "not-found") return { status: "error", leadId, message: "This lead no longer exists. Reload the page." }
  if (lead === "failed") return { status: "error", leadId, message: "The lead couldn’t be read. Try again in a moment." }

  const [profile, stored, research, previous] = await Promise.all([
    getMyProfile("/dashboard/leads"),
    getMyAnalysis("/dashboard/leads"),
    getMyLeadResearch([leadId]),
    getLatestStrategy(leadId),
  ])
  if (!stored || !profile?.companyName) {
    return { status: "error", leadId, message: "Run your business analysis on the overview first: the plan is built on what you sell." }
  }
  const analysis = stored.analysis
  const trusted = (c: string) => c === "confirmed" || c === "high" || c === "medium"
  const services = analysis.services.filter((s) => trusted(s.confidence)).map((s) => s.text)
  const context: StrategyContext = {
    lead,
    research: research[leadId]?.result?.status === "complete" ? research[leadId].result : null,
    rep: {
      fullName: profile.fullName,
      companyName: profile.companyName,
      website: profile.website,
      location: profile.location,
      services: (services.length ? services : analysis.services.map((s) => s.text)).slice(0, 6),
      strengths: analysis.uniqueSellingPoints.filter((s) => s.confidence === "confirmed" || s.confidence === "high").map((s) => s.text),
      language: analysis.language,
    },
  }
  if (!context.rep.services.length) return { status: "error", leadId, message: "Your business analysis lists no services yet. Add one on the overview first." }
  const facts = buildFacts(context)

  const user = await getCurrentUser()
  if (!user) signIn()
  const provider = getSalesStrategyProvider(await liveAccountEmail())
  const guard = await guardOperation("strategy", user!.id, !provider.simulated)
  if (!guard.ok) return { status: "error", leadId, message: guard.message }
  if (!provider.simulated) {
    const spend = await reserveLiveSpend("strategy")
    if (!spend.ok) {
      if (spend.reason === "signed-out") signIn()
      return { status: "error", leadId, message: spend.reason === "limit" ? LIVE_LIMIT_MESSAGE : "Preparing couldn’t start. Try again in a moment." }
    }
  }
  const begun = await beginStrategy(leadId, provider.id, provider.model)
  if (!begun.ok) {
    if (begun.reason === "signed-out") signIn()
    const message = {
      limit: `You’ve prepared ${DAILY_STRATEGY_LIMIT} outreach plans today. Try again after 00:00 UTC.`,
      tokens: "Today’s AI budget for outreach plans is used up. Try again after 00:00 UTC.",
      "not-found": "This lead no longer exists. Reload the page.",
      failed: "Preparing couldn’t start. Try again in a moment.",
      "signed-out": "",
    }[begun.reason]
    return { status: "error", leadId, message }
  }

  // A real call that failed without telling us its usage is charged its whole budget.
  let usage = { inputTokens: 0, outputTokens: 0 }
  let failure: string | null = null
  let message = "The plan didn’t finish. Try again."
  let strategy: SalesStrategy | null = null
  try {
    const generated = await provider.generate({ context, facts }, { signal: AbortSignal.timeout(30_000) })
    usage = generated.usage
    strategy = checkStrategy(generated.draft, context, facts)
    if (keepEdits && previous?.strategy) strategy = carryEdits(previous.strategy, strategy)
  } catch (error) {
    if (error instanceof StrategyResponseError) {
      usage = error.usage
      failure = `model-${error.reason}`
    } else if (error instanceof StrategyRejectedError) {
      failure = "rejected"
      message = "The plan came back incomplete. Try again."
    } else if (error instanceof StrategyBudgetError) {
      failure = "budget"
      message = "There’s too much information about this lead to fit in one request."
    } else if (error instanceof ProviderNotConfiguredError) {
      failure = "unconfigured"
      message = "Outreach plans aren’t available yet. Try again later."
    } else {
      failure = (error as Error)?.name === "TimeoutError" ? "timeout" : "error"
      if (!provider.simulated) usage = { inputTokens: 7_000, outputTokens: 3_000 }
    }
    console.error("[strategy] generation failed", { provider: provider.id, failure })
  }

  const saved = await finishStrategy(begun.id, strategy ? { strategy } : { failed: failure ?? "error" }, usage)
  revalidatePath("/dashboard/leads")
  if (!strategy) return { status: "error", leadId, message }
  if (!saved) return { status: "error", leadId, message: "The plan couldn’t be saved. Try again in a moment." }
  return { status: "done", leadId }
}

/* ----------------------------------------------------------------- edits */

export type EditState = {
  status: "idle" | "error" | "saved"
  message?: string
  errors?: Partial<Record<string, string>>
}

const text = (formData: FormData, name: string) => {
  const v = formData.get(name)
  return typeof v === "string" ? v : ""
}

/** Saves the rep's rewrite of the editable parts, unless the plan changed since they opened it. */
export async function editStrategyAction(_prev: EditState, formData: FormData): Promise<EditState> {
  const id = formData.get("id")
  const version = Number(formData.get("version"))
  if (typeof id !== "string" || !UUID.test(id) || !Number.isInteger(version) || version < 1) return { status: "error", message: AGAIN }

  const current = await getStrategy(id)
  if (!current?.strategy) return { status: "error", message: "This plan no longer exists. Reload the page." }
  if (current.version !== version) return { status: "error", message: "This plan changed in another tab. Reload the page to see it." }

  const result = applyEdits(current.strategy, {
    angle: text(formData, "angle"),
    valueProposition: text(formData, "valueProposition"),
    callToAction: text(formData, "callToAction"),
    emailSubject: text(formData, "emailSubject"),
    emailBody: text(formData, "emailBody"),
    imageConcept: text(formData, "imageConcept"),
    imageScene: text(formData, "imageScene"),
    imageText: text(formData, "imageText"),
    imageStyle: text(formData, "imageStyle"),
    sceneVisual: formData.getAll("sceneVisual").map((v) => (typeof v === "string" ? v : "")),
    sceneVoiceover: formData.getAll("sceneVoiceover").map((v) => (typeof v === "string" ? v : "")),
  })
  if (!result.ok) return { status: "error", message: "Check the highlighted fields.", errors: result.errors }

  const saved = await saveStrategyEdit(id, result.strategy, version)
  if (!saved.ok) {
    if (saved.reason === "signed-out") signIn()
    return { status: "error", message: saved.reason === "stale" ? "This plan changed in another tab. Reload the page to see it." : "Your changes couldn’t be saved. Try again in a moment." }
  }
  revalidatePath("/dashboard/leads")
  return { status: "saved" }
}
