import "server-only"

import { getUserBackend } from "@/lib/backend/user-client"
import type { Json } from "@/lib/db.types"

import type { EnrichmentProviderId } from "./provider"
import { type Enrichment, parseEnrichment } from "./schema"

/** The newest research of a lead, as the rep sees it. */
export type LeadResearch = {
  leadId: string
  provider: EnrichmentProviderId
  simulated: boolean
  /** null while it runs (or if a run never finished). */
  result: Enrichment | null
  at: string
}

/** The lead's own details a research run needs, read under RLS (only the rep's own lead). */
export async function getLeadForResearch(leadId: string) {
  const ctx = await getUserBackend()
  if (!ctx) return "signed-out" as const
  const { data, error } = await ctx.backend
    .from("leads")
    .select("id, business_name, category, place_category, website, is_simulated")
    .eq("id", leadId)
    .eq("owner_id", ctx.userId)
    .maybeSingle()
  if (error) return "failed" as const
  if (!data) return "not-found" as const
  return {
    id: data.id,
    businessName: data.business_name,
    industry: data.category ?? "Business",
    placeCategory: data.place_category,
    website: data.website,
    isSimulated: data.is_simulated,
  }
}

/** Newest finished research per lead, for the rep's leads list. */
export async function getMyLeadResearch(leadIds: string[]): Promise<Record<string, LeadResearch>> {
  const out: Record<string, LeadResearch> = {}
  if (!leadIds.length) return out
  const ctx = await getUserBackend()
  if (!ctx) return out
  const { data, error } = await ctx.backend
    .from("lead_enrichments")
    .select("lead_id, provider, is_simulated, status, result, completed_at")
    .eq("owner_id", ctx.userId)
    .in("lead_id", leadIds.slice(0, 200))
    .neq("status", "pending")
    .order("created_at", { ascending: false })
    .limit(400)
  if (error) {
    console.error("[research] read failed", { code: error.code })
    return out
  }
  for (const row of data ?? []) {
    if (out[row.lead_id]) continue // newest first
    out[row.lead_id] = {
      leadId: row.lead_id,
      provider: row.provider as EnrichmentProviderId,
      simulated: row.is_simulated,
      result: parseEnrichment(row.result),
      at: row.completed_at ?? "",
    }
  }
  return out
}

export type BeginResearch = { ok: true; id: string } | { ok: false; reason: "signed-out" | "limit" | "not-found" | "failed" }

/** Reserves a research run (the database counts the daily limit under a lock). */
export async function beginResearch(leadId: string, provider: EnrichmentProviderId): Promise<BeginResearch> {
  const ctx = await getUserBackend()
  if (!ctx) return { ok: false, reason: "signed-out" }
  const { data, error } = await ctx.backend.rpc("begin_lead_enrichment", { p_lead_id: leadId, p_provider: provider })
  if (error) {
    if (error.code === "SR429") return { ok: false, reason: "limit" }
    if (error.code === "22023") return { ok: false, reason: "not-found" }
    console.error("[research] begin failed", { code: error.code })
    return { ok: false, reason: "failed" }
  }
  return typeof data === "string" ? { ok: true, id: data } : { ok: false, reason: "failed" }
}

/** Stores a finished run. Only validated results get here. */
export async function finishResearch(id: string, result: Enrichment): Promise<boolean> {
  const ctx = await getUserBackend()
  if (!ctx) return false
  const { error } = await ctx.backend.rpc("finish_lead_enrichment", { p_id: id, p_status: result.status, p_result: result as unknown as Json })
  if (error) console.error("[research] finish failed", { code: error.code })
  return !error
}
