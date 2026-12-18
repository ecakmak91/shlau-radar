import "server-only"

import { getUserBackend } from "@/lib/backend/user-client"

export type LiveOperation = "analysis" | "strategy" | "video"

export type SpendReservation = { ok: true; left: number } | { ok: false; reason: "limit" | "signed-out" | "failed" }

/** Shown when a live operation would pass the rep's spending cap. */
export const LIVE_LIMIT_MESSAGE = "The live test budget is used up, so nothing was sent. Ask an admin to raise it."

/**
 * Reserves the worst-case cost of one paid operation in the database
 * (reserve_live_spend) before it runs. Refused once the rep's total would pass
 * the cap; the amounts and the cap live in the migration, not here. Call it
 * only for live providers: mock operations cost nothing and reserve nothing.
 */
export async function reserveLiveSpend(operation: LiveOperation): Promise<SpendReservation> {
  const ctx = await getUserBackend()
  if (!ctx) return { ok: false, reason: "signed-out" }
  const { data, error } = await ctx.backend.rpc("reserve_live_spend", { p_operation: operation })
  if (error) {
    if (error.code === "SR402") return { ok: false, reason: "limit" }
    console.error("[live] spend reservation failed", { operation, code: error.code })
    return { ok: false, reason: "failed" }
  }
  return { ok: true, left: Number(data ?? 0) }
}
