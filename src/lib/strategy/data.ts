import "server-only"

import { getUserBackend } from "@/lib/backend/user-client"
import type { Json } from "@/lib/db.types"

import type { StrategyLead } from "./facts"
import type { SalesStrategyProviderId } from "./provider"
import { parseSalesStrategy, type SalesStrategy } from "./schema"

/** The newest strategy of a lead, as the rep sees it. */
export type StoredStrategy = {
  id: string
  leadId: string
  provider: SalesStrategyProviderId
  model: string
  simulated: boolean
  status: "complete" | "failed"
  /** null when the generation failed (or the stored value no longer parses). */
  strategy: SalesStrategy | null
  version: number
  at: string
  editedAt: string | null
}

/** The lead's details a strategy needs, read under RLS (only the rep's own lead). */
export async function getLeadForStrategy(leadId: string): Promise<"signed-out" | "not-found" | "failed" | ({ id: string } & StrategyLead)> {
  const ctx = await getUserBackend()
  if (!ctx) return "signed-out"
  const { data, error } = await ctx.backend
    .from("leads")
    .select("id, business_name, category, place_category, address, website, phone, email, is_simulated, buying_signal, matched_services")
    .eq("id", leadId)
    .eq("owner_id", ctx.userId)
    .maybeSingle()
  if (error) return "failed"
  if (!data) return "not-found"
  return {
    id: data.id,
    businessName: data.business_name,
    industry: data.category ?? "Business",
    placeCategory: data.place_category,
    address: data.address,
    website: data.website,
    phone: data.phone,
    email: data.email,
    isSimulated: data.is_simulated,
    buyingSignal: data.buying_signal,
    matchedServices: data.matched_services ?? [],
  }
}

const toStored = (row: {
  id: string
  lead_id: string
  provider: string
  model: string
  is_simulated: boolean
  status: string
  result: Json
  version: number
  completed_at: string | null
  edited_at: string | null
}): StoredStrategy => ({
  id: row.id,
  leadId: row.lead_id,
  provider: row.provider as SalesStrategyProviderId,
  model: row.model,
  simulated: row.is_simulated,
  status: row.status === "complete" ? "complete" : "failed",
  strategy: row.status === "complete" ? parseSalesStrategy(row.result) : null,
  version: row.version,
  at: row.completed_at ?? "",
  editedAt: row.edited_at,
})

const COLUMNS = "id, lead_id, provider, model, is_simulated, status, result, version, completed_at, edited_at"

/** Newest finished strategy per lead, for the rep's leads list. */
export async function getMyStrategies(leadIds: string[]): Promise<Record<string, StoredStrategy>> {
  const out: Record<string, StoredStrategy> = {}
  if (!leadIds.length) return out
  const ctx = await getUserBackend()
  if (!ctx) return out
  const { data, error } = await ctx.backend
    .from("sales_strategies")
    .select(COLUMNS)
    .eq("owner_id", ctx.userId)
    .in("lead_id", leadIds.slice(0, 200))
    .neq("status", "pending")
    .order("created_at", { ascending: false })
    .limit(400)
  if (error) {
    console.error("[strategy] read failed", { code: error.code })
    return out
  }
  for (const row of data ?? []) if (!out[row.lead_id]) out[row.lead_id] = toStored(row)
  return out
}

/** The newest finished strategy of one lead, to carry the rep's edits into a new one. */
export async function getLatestStrategy(leadId: string): Promise<StoredStrategy | null> {
  const ctx = await getUserBackend()
  if (!ctx) return null
  const { data } = await ctx.backend
    .from("sales_strategies")
    .select(COLUMNS)
    .eq("owner_id", ctx.userId)
    .eq("lead_id", leadId)
    .eq("status", "complete")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle()
  return data ? toStored(data) : null
}

/** One strategy by id, under RLS. */
export async function getStrategy(id: string): Promise<StoredStrategy | null> {
  const ctx = await getUserBackend()
  if (!ctx) return null
  const { data } = await ctx.backend.from("sales_strategies").select(COLUMNS).eq("id", id).eq("owner_id", ctx.userId).maybeSingle()
  return data ? toStored(data) : null
}

export type BeginStrategy = { ok: true; id: string } | { ok: false; reason: "signed-out" | "limit" | "tokens" | "not-found" | "failed" }

/** Reserves a generation (the database counts requests and tokens under a lock). */
export async function beginStrategy(leadId: string, provider: SalesStrategyProviderId, model: string): Promise<BeginStrategy> {
  const ctx = await getUserBackend()
  if (!ctx) return { ok: false, reason: "signed-out" }
  const { data, error } = await ctx.backend.rpc("begin_sales_strategy", { p_lead_id: leadId, p_provider: provider, p_model: model })
  if (error) {
    if (error.code === "SR429") return { ok: false, reason: "limit" }
    if (error.code === "SR431") return { ok: false, reason: "tokens" }
    if (error.code === "22023") return { ok: false, reason: "not-found" }
    console.error("[strategy] begin failed", { code: error.code })
    return { ok: false, reason: "failed" }
  }
  return typeof data === "string" ? { ok: true, id: data } : { ok: false, reason: "failed" }
}

/** Stores a finished generation. Only checked strategies get here as "complete". */
export async function finishStrategy(id: string, outcome: { strategy: SalesStrategy } | { failed: string }, usage: { inputTokens: number; outputTokens: number }): Promise<boolean> {
  const ctx = await getUserBackend()
  if (!ctx) return false
  const clamp = (n: number, max: number) => Math.min(Math.max(Math.round(n) || 0, 0), max)
  const { error } = await ctx.backend.rpc("finish_sales_strategy", {
    p_id: id,
    p_status: "strategy" in outcome ? "complete" : "failed",
    p_result: ("strategy" in outcome ? outcome.strategy : { failure: outcome.failed }) as unknown as Json,
    p_input_tokens: clamp(usage.inputTokens, 20_000),
    p_output_tokens: clamp(usage.outputTokens, 8_000),
  })
  if (error) console.error("[strategy] finish failed", { code: error.code })
  return !error
}

export type SaveEdit = { ok: true; version: number } | { ok: false; reason: "signed-out" | "stale" | "failed" }

export async function saveStrategyEdit(id: string, strategy: SalesStrategy, expectedVersion: number): Promise<SaveEdit> {
  const ctx = await getUserBackend()
  if (!ctx) return { ok: false, reason: "signed-out" }
  const { data, error } = await ctx.backend.rpc("edit_sales_strategy", { p_id: id, p_result: strategy as unknown as Json, p_expected_version: expectedVersion })
  if (error) {
    if (error.code === "P0002") return { ok: false, reason: "stale" }
    console.error("[strategy] edit failed", { code: error.code })
    return { ok: false, reason: "failed" }
  }
  return { ok: true, version: typeof data === "number" ? data : expectedVersion + 1 }
}
