"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"

import { getCurrentUser } from "@/lib/auth/session"
import { LIVE_LIMIT_MESSAGE, reserveLiveSpend } from "@/lib/live-spend"
import { getMyProfile, nextOnboardingHref } from "@/lib/profile/data"
import { getBusinessAnalysisProvider } from "./index"
import { getMyAnalysis, startAnalysisRun, type StoreResult, storeCorrectedAnalysis, storeGeneratedAnalysis } from "./data"
import { ProviderNotConfiguredError } from "./provider"
import {
  type AnalysisItem,
  type BusinessAnalysis,
  cleanText,
  dismissedAfterEdit,
  isSectionKey,
  LIMITS,
  type ListSectionKey,
  mergeCorrections,
  parseBusinessAnalysis,
  SECTIONS,
} from "./schema"
import { type FetchFailure, WebsiteFetchError } from "./website-fetcher"
import { guardOperation } from "@/lib/guard"
import { liveAccountEmail } from "@/lib/live-access"

export type AnalyzeState = {
  status: "idle" | "error" | "success"
  message?: string
}

const FETCH_MESSAGES: Record<FetchFailure, string> = {
  blocked: "isn’t a public website we can read",
  unreachable: "couldn’t be reached",
  timeout: "took too long to respond",
  "not-html": "didn’t return a web page",
  "http-error": "returned an error",
  "too-many-redirects": "redirected too many times",
  empty: "has too little text to analyze (it may need JavaScript to show its content)",
}

function hostOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "")
  } catch {
    return "your website"
  }
}

export type CorrectionState = {
  status: "idle" | "error" | "success"
  message?: string
  /** Per row, by its position in the submitted form. */
  rowErrors?: Record<number, string>
}

function failure(result: Extract<StoreResult, { ok: false }>, stale: string) {
  if (result.reason === "signed-out") redirect("/sign-in?next=%2Fdashboard")
  return result.reason === "stale" ? stale : "We couldn’t save the analysis. Try again in a moment."
}

/**
 * Runs the configured provider on the rep's website and territory and stores
 * the result, keeping the rep's corrections. Everything happens on the server;
 * the browser only sees the outcome.
 */
export async function analyzeBusinessAction(): Promise<AnalyzeState> {
  const profile = await getMyProfile("/dashboard")
  if (!profile?.onboardingCompletedAt) redirect(nextOnboardingHref(profile))
  if (!profile.website || !profile.companyName || !profile.location || !profile.countryCode) {
    return { status: "error", message: "Add your website and territory on the profile page first." }
  }

  const existing = await getMyAnalysis("/dashboard")
  const user = await getCurrentUser()
  if (!user) redirect("/sign-in?next=%2Fdashboard")
  const provider = getBusinessAnalysisProvider(await liveAccountEmail())
  const guard = await guardOperation("analysis", user.id, !provider.simulated)
  if (!guard.ok) return { status: "error", message: guard.message }

  // A real analysis costs money: reserve one of the rep's daily runs first.
  if (!provider.simulated) {
    // The live test budget first: refused, nothing is reserved or called.
    const spend = await reserveLiveSpend("analysis")
    if (!spend.ok) {
      if (spend.reason === "signed-out") redirect("/sign-in?next=%2Fdashboard")
      return { status: "error", message: spend.reason === "limit" ? LIVE_LIMIT_MESSAGE : "The analysis didn’t start. Try again in a moment." }
    }
    const run = await startAnalysisRun(provider)
    if (!run.ok) {
      if (run.reason === "signed-out") redirect("/sign-in?next=%2Fdashboard")
      return {
        status: "error",
        message:
          run.reason === "limit"
            ? "You’ve run 10 analyses in the last 24 hours. Try again tomorrow."
            : "The analysis didn’t start. Try again in a moment.",
      }
    }
  }

  let raw: BusinessAnalysis
  try {
    raw = await provider.analyze(
      {
        website: profile.website,
        companyName: profile.companyName,
        location: profile.location,
        countryCode: profile.countryCode,
        attempt: (existing?.version ?? 0) + 1,
      },
      { signal: AbortSignal.timeout(45_000) },
    )
  } catch (error) {
    if (error instanceof ProviderNotConfiguredError) {
      return { status: "error", message: "Business analysis isn’t available yet. Try again later." }
    }
    if (error instanceof WebsiteFetchError) {
      const detail = error.reason === "http-error" && error.status ? ` (HTTP ${error.status})` : ""
      return {
        status: "error",
        message: `We couldn’t read ${hostOf(profile.website)}: it ${FETCH_MESSAGES[error.reason]}${detail}. Check the address on your profile, or try again later.`,
      }
    }
    console.error("[analysis] provider failed", { provider: provider.id, name: (error as Error)?.name })
    return { status: "error", message: "The analysis didn’t finish. Try again." }
  }

  // Provider output is untrusted until it passes the same checks as stored data.
  const generated = parseBusinessAnalysis(raw)
  if (!generated) return { status: "error", message: "The analysis came back incomplete. Try again." }
  // Keep what the rep corrected, removed or added, unless they've moved to another website.
  const analysis = existing && existing.website === profile.website ? mergeCorrections(existing.analysis, generated) : generated

  const result = await storeGeneratedAnalysis(provider, profile.website, analysis)
  if (!result.ok) return { status: "error", message: failure(result, "") }

  revalidatePath("/dashboard", "layout")
  return { status: "success" }
}

/**
 * Saves the rep's corrections to one section. Rows the rep didn't change keep
 * their confidence and source; changed and new rows are marked confirmed.
 */
export async function correctSectionAction(_prev: CorrectionState, formData: FormData): Promise<CorrectionState> {
  const section = formData.get("section")
  const version = Number(formData.get("version"))
  if (!isSectionKey(section) || !Number.isInteger(version) || version < 1) {
    return { status: "error", message: "Something went wrong. Reload the page and try again." }
  }
  const meta = SECTIONS[section]

  const current = await getMyAnalysis("/dashboard")
  if (!current) return { status: "error", message: "There’s no analysis to correct. Run one first." }
  if (current.version !== version) {
    return { status: "error", message: "This analysis was regenerated. Reload the page to see the new one." }
  }

  const texts = formData.getAll("text")
  const details = formData.getAll("detail")
  const origins = formData.getAll("origin")
  const before: AnalysisItem[] =
    meta.kind === "single" ? [current.analysis[section as keyof BusinessAnalysis] as AnalysisItem] : (current.analysis[section as keyof BusinessAnalysis] as AnalysisItem[])

  const rowErrors: Record<number, string> = {}
  const items: AnalysisItem[] = []
  texts.forEach((rawText, row) => {
    const rawDetail = typeof details[row] === "string" ? (details[row] as string) : ""
    if (typeof rawText !== "string") return
    if (rawText.trim().length > meta.textMax) {
      rowErrors[row] = `Use ${meta.textMax} characters or fewer.`
      return
    }
    if (rawDetail.trim().length > LIMITS.detail) {
      rowErrors[row] = `Keep the second line to ${LIMITS.detail} characters or fewer.`
      return
    }
    const text = cleanText(rawText, meta.textMax)
    const detail = meta.detailLabel ? cleanText(rawDetail, LIMITS.detail) : ""
    if (!text) {
      if (meta.kind === "single") rowErrors[row] = `Enter the ${meta.textLabel.toLocaleLowerCase("en")}.`
      return // an emptied list row is a removal
    }
    const originIndex = Number(origins[row])
    const original = Number.isInteger(originIndex) && originIndex >= 0 ? before[originIndex] : undefined
    const unchanged = original && original.text === text && (original.detail ?? "") === detail
    items.push(
      unchanged
        ? original
        : { text, ...(detail ? { detail } : {}), confidence: "confirmed" },
    )
  })

  if (Object.keys(rowErrors).length > 0) return { status: "error", message: "Check the highlighted rows.", rowErrors }
  if (meta.kind === "single" && items.length !== 1) return { status: "error", message: `Enter the ${meta.textLabel.toLocaleLowerCase("en")}.` }
  if (items.length > LIMITS.items) return { status: "error", message: `Keep it to ${LIMITS.items} items or fewer.` }
  const seen = new Set<string>()
  if (items.some((i) => seen.size === seen.add(i.text.toLocaleLowerCase("en")).size)) {
    return { status: "error", message: "Two rows say the same thing. Remove one." }
  }

  // Removed and rewritten findings are remembered, so a new analysis doesn't bring them back.
  const dismissed =
    meta.kind === "list"
      ? {
          ...current.analysis.dismissed,
          [section]: dismissedAfterEdit(before, items, current.analysis.dismissed?.[section as ListSectionKey]),
        }
      : current.analysis.dismissed
  const updated = parseBusinessAnalysis({
    ...current.analysis,
    [section]: meta.kind === "single" ? items[0] : items,
    dismissed,
  })
  if (!updated) return { status: "error", message: "Something went wrong. Reload the page and try again." }

  const result = await storeCorrectedAnalysis(updated, version)
  if (!result.ok) {
    return { status: "error", message: failure(result, "This analysis was regenerated. Reload the page to see the new one.") }
  }
  revalidatePath("/dashboard", "layout")
  return { status: "success" }
}
