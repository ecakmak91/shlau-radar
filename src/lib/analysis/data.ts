import "server-only"

import { redirect } from "next/navigation"

import { getUserBackend } from "@/lib/backend/user-client"
import type { Json } from "@/lib/db.types"
import type { BusinessAnalysisProvider } from "./provider"
import { type BusinessAnalysis, parseBusinessAnalysis, profileListsOf } from "./schema"

export type StoredAnalysis = {
  analysis: BusinessAnalysis
  provider: string
  model: string | null
  simulated: boolean
  website: string
  version: number
  analyzedAt: string
  editedAt: string | null
}

export class AnalysisUnavailableError extends Error {}

/** The signed-in rep's analysis, or null if they have none yet. Read through RLS. */
export async function getMyAnalysis(next: string): Promise<StoredAnalysis | null> {
  const ctx = await getUserBackend()
  if (!ctx) redirect(`/sign-in?next=${encodeURIComponent(next)}`)
  const { data, error } = await ctx.backend
    .from("business_analyses")
    .select("provider, model, website, result, version, analyzed_at, edited_at")
    .eq("owner_id", ctx.userId)
    .maybeSingle()
  if (error) throw new AnalysisUnavailableError(`Could not read the analysis (${error.code ?? "unknown"}).`)
  if (!data) return null

  // Stored jsonb is checked on the way out too.
  const analysis = parseBusinessAnalysis(data.result)
  if (!analysis) {
    console.error("[analysis] stored result failed validation; treating as missing")
    return null
  }
  return {
    analysis,
    provider: data.provider,
    model: data.model,
    simulated: data.provider === "mock",
    website: data.website,
    version: data.version,
    analyzedAt: data.analyzed_at,
    editedAt: data.edited_at,
  }
}

export type StoreResult = { ok: true } | { ok: false; reason: "signed-out" | "stale" | "failed" }

/** Saves a new analysis and copies its services and customer industries to the profile, in one transaction. */
export async function storeGeneratedAnalysis(
  provider: BusinessAnalysisProvider,
  website: string,
  analysis: BusinessAnalysis,
): Promise<StoreResult> {
  const ctx = await getUserBackend()
  if (!ctx) return { ok: false, reason: "signed-out" }
  const lists = profileListsOf(analysis)
  const { error } = await ctx.backend.rpc("save_business_analysis", {
    p_provider: provider.id,
    p_model: provider.model,
    p_website: website,
    p_result: analysis as unknown as Json,
    p_services: lists.services,
    p_target_customers: lists.targetCustomers,
  })
  if (error) {
    console.error("[analysis] save failed", { code: error.code })
    return { ok: false, reason: "failed" }
  }
  return { ok: true }
}

/** Saves the rep's corrections, unless the analysis was regenerated since they loaded it. */
export async function storeCorrectedAnalysis(analysis: BusinessAnalysis, expectedVersion: number): Promise<StoreResult> {
  const ctx = await getUserBackend()
  if (!ctx) return { ok: false, reason: "signed-out" }
  const lists = profileListsOf(analysis)
  const { error } = await ctx.backend.rpc("correct_business_analysis", {
    p_result: analysis as unknown as Json,
    p_services: lists.services,
    p_target_customers: lists.targetCustomers,
    p_expected_version: expectedVersion,
  })
  if (error) {
    // P0002: the row moved on (regenerated) or is gone.
    if (error.code === "P0002") return { ok: false, reason: "stale" }
    console.error("[analysis] correction failed", { code: error.code })
    return { ok: false, reason: "failed" }
  }
  return { ok: true }
}

export type RunReservation = { ok: true; left: number } | { ok: false; reason: "signed-out" | "limit" | "failed" }

/**
 * Reserves one real (paid) analysis for the signed-in rep before the model is
 * called: 10 in any 24 hours. Mock analyses don't need one.
 */
export async function startAnalysisRun(provider: BusinessAnalysisProvider): Promise<RunReservation> {
  const ctx = await getUserBackend()
  if (!ctx) return { ok: false, reason: "signed-out" }
  const { data, error } = await ctx.backend.rpc("start_analysis_run", { p_provider: provider.id, p_model: provider.model })
  if (error) {
    if (error.code === "SR429") return { ok: false, reason: "limit" }
    console.error("[analysis] run reservation failed", { code: error.code })
    return { ok: false, reason: "failed" }
  }
  return { ok: true, left: typeof data === "number" ? data : 0 }
}
