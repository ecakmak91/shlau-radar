import "server-only"

import { getMyAnalysis, type StoredAnalysis } from "@/lib/analysis/data"
import { getUserBackend } from "@/lib/backend/user-client"
import { getMyProfile, type Profile } from "@/lib/profile/data"
import type { Json } from "@/lib/db.types"

import { DAILY_VIDEO_LIMIT } from "./index"
import type { AgencyStage, AssetStatus, MediaProviderId, VideoLanguage } from "./provider"
import { COLUMNS, type StoredVideo, toStoredVideo, VIDEO_DEADLINE_MS, type VideoUsage } from "./stored"
import { parseStoredRequest, type StoredVideoRequest, type VideoLead, type VideoSeller } from "./request"

export type { StoredVideo, VideoUsage }

/** Newest video per lead, for the rep's leads list. */
export async function getMyLeadVideos(leadIds: string[]): Promise<Record<string, StoredVideo>> {
  const out: Record<string, StoredVideo> = {}
  if (!leadIds.length) return out
  const ctx = await getUserBackend()
  if (!ctx) return out
  const { data, error } = await ctx.backend
    .from("assets")
    .select(COLUMNS)
    .eq("owner_id", ctx.userId)
    .eq("kind", "video")
    .in("lead_id", leadIds.slice(0, 200))
    .order("created_at", { ascending: false })
    .limit(400)
  if (error) {
    console.error("[video] read failed", { code: error.code })
    return out
  }
  for (const row of data ?? []) if (!out[row.lead_id]) out[row.lead_id] = toStoredVideo(row)
  return out
}

/** One video by id, under RLS. */
export async function getVideo(id: string): Promise<StoredVideo | null> {
  const ctx = await getUserBackend()
  if (!ctx) return null
  const { data } = await ctx.backend.from("assets").select(COLUMNS).eq("id", id).eq("owner_id", ctx.userId).eq("kind", "video").maybeSingle()
  return data ? toStoredVideo(data) : null
}

/** What a link refresh needs: the Agency's request id and the stored share link. Server-side only. */
export async function getVideoRequestId(id: string): Promise<{ provider: MediaProviderId; status: AssetStatus; requestId: string; shareUrl: string | null } | null> {
  const ctx = await getUserBackend()
  if (!ctx) return null
  const { data } = await ctx.backend.from("assets").select("provider, status, external_job_id, share_url").eq("id", id).eq("owner_id", ctx.userId).eq("kind", "video").maybeSingle()
  if (!data?.external_job_id) return null
  return { provider: data.provider === "shlau" ? "shlau" : "mock", status: data.status as AssetStatus, requestId: data.external_job_id, shareUrl: data.share_url }
}

/** The lead's newest video plus the Agency request ids of its videos in progress (for polling). */
export async function getLeadVideoState(leadId: string): Promise<{ latest: StoredVideo | null; polling: { id: string; provider: MediaProviderId; status: AssetStatus; requestId: string }[]; shareUrls: string[] } | null> {
  const ctx = await getUserBackend()
  if (!ctx) return null
  const { data, error } = await ctx.backend
    .from("assets")
    .select(COLUMNS)
    .eq("owner_id", ctx.userId)
    .eq("kind", "video")
    .eq("lead_id", leadId)
    .order("created_at", { ascending: false })
    .limit(20)
  if (error) {
    console.error("[video] read failed", { code: error.code })
    return { latest: null, polling: [], shareUrls: [] }
  }
  const rows = data ?? []
  return {
    latest: rows[0] ? toStoredVideo(rows[0]) : null,
    polling: rows
      .filter((r) => (r.status === "queued" || r.status === "processing") && r.external_job_id)
      .map((r) => ({ id: r.id, provider: r.provider === "shlau" ? "shlau" : "mock", status: r.status as AssetStatus, requestId: r.external_job_id as string })),
    shareUrls: rows.map((r) => r.share_url).filter((u): u is string => Boolean(u)),
  }
}

/**
 * Today's (UTC) video requests, and whether one is in progress. A video
 * past its deadline doesn't count as in progress: the database fails it
 * when the next one is reserved.
 */
export async function getVideoUsage(): Promise<VideoUsage> {
  const empty = { usedToday: 0, limit: DAILY_VIDEO_LIMIT, busy: false }
  const ctx = await getUserBackend()
  if (!ctx) return empty
  const since = new Date()
  since.setUTCHours(0, 0, 0, 0)
  const [used, active] = await Promise.all([
    ctx.backend.from("lead_video_requests").select("id", { count: "exact", head: true }).eq("owner_id", ctx.userId).gte("created_at", since.toISOString()),
    ctx.backend.from("assets").select("status, submitted_at, created_at").eq("owner_id", ctx.userId).eq("kind", "video").in("status", ["pending", "queued", "processing"]).limit(5),
  ])
  const now = Date.now()
  const busy = (active.data ?? []).some((r) => r.status === "pending" || now - Date.parse(r.submitted_at ?? r.created_at) < VIDEO_DEADLINE_MS)
  return { usedToday: used.count ?? 0, limit: DAILY_VIDEO_LIMIT, busy }
}

/** The lead's details a video request shares, read under RLS (only the rep's own lead). */
export async function getLeadForVideo(leadId: string, countryCode: string | null): Promise<"signed-out" | "not-found" | "failed" | (VideoLead & { isSimulated: boolean })> {
  const ctx = await getUserBackend()
  if (!ctx) return "signed-out"
  const { data, error } = await ctx.backend
    .from("leads")
    .select("id, business_name, category, website, opportunity_reason, is_simulated")
    .eq("id", leadId)
    .eq("owner_id", ctx.userId)
    .maybeSingle()
  if (error) return "failed"
  if (!data) return "not-found"
  return {
    id: data.id,
    businessName: data.business_name,
    website: data.website,
    category: data.category && data.category !== "Other" ? data.category : null,
    countryCode,
    city: null,
    opportunityReason: data.opportunity_reason,
    isSimulated: data.is_simulated,
  }
}

/** The request body stored with a video, for a resend. */
export async function getStoredVideoRequest(id: string): Promise<StoredVideoRequest | null> {
  const ctx = await getUserBackend()
  if (!ctx) return null
  const { data } = await ctx.backend.from("assets").select("prompt").eq("id", id).eq("owner_id", ctx.userId).eq("kind", "video").maybeSingle()
  return parseStoredRequest(data?.prompt ?? null)
}

/**
 * Who the video is from, as shared with the Agency: the rep's name and
 * sign-in email, their company and website (profile) and the services of
 * their business analysis (confirmed, high or medium confidence first).
 */
export function videoSellerFrom(profile: Profile | null, analysis: StoredAnalysis | null, email: string | null): VideoSeller {
  const services = analysis?.analysis.services ?? []
  const trusted = services.filter((s) => s.confidence === "confirmed" || s.confidence === "high" || s.confidence === "medium")
  return {
    repName: profile?.fullName ?? null,
    repEmail: email,
    companyName: profile?.companyName ?? null,
    website: profile?.website ?? null,
    services: (trusted.length ? trusted : services).map((s) => s.text),
  }
}

export async function getVideoSeller(next: string): Promise<{ seller: VideoSeller; profile: Profile | null; analysis: StoredAnalysis | null }> {
  const [ctx, profile, analysis] = await Promise.all([getUserBackend(), getMyProfile(next), getMyAnalysis(next)])
  return { seller: videoSellerFrom(profile, analysis, ctx?.email ?? null), profile, analysis }
}

/* ---------------------------------------------------------- write path */

type Fail<R extends string> = { ok: false; reason: R }

export async function beginLeadVideo(
  leadId: string,
  provider: MediaProviderId,
  language: VideoLanguage,
  request: StoredVideoRequest,
): Promise<{ ok: true; id: string } | Fail<"signed-out" | "busy" | "limit" | "simulated" | "not-found" | "failed">> {
  const ctx = await getUserBackend()
  if (!ctx) return { ok: false, reason: "signed-out" }
  const { data, error } = await ctx.backend.rpc("begin_lead_video", { p_lead_id: leadId, p_provider: provider, p_language: language, p_request: request as unknown as Json })
  if (error) {
    const reason = ({ SR409: "busy", SR429: "limit", SR403: "simulated", "22023": "not-found" } as const)[error.code as "SR409"]
    if (!reason) console.error("[video] begin failed", { code: error.code })
    return { ok: false, reason: reason ?? "failed" }
  }
  return typeof data === "string" ? { ok: true, id: data } : { ok: false, reason: "failed" }
}

export async function startSubmission(id: string): Promise<{ ok: true } | Fail<"signed-out" | "in-flight" | "no-sends-left" | "not-waiting" | "failed">> {
  const ctx = await getUserBackend()
  if (!ctx) return { ok: false, reason: "signed-out" }
  const { error } = await ctx.backend.rpc("start_lead_video_submission", { p_id: id })
  if (error) {
    const reason = ({ SR409: "in-flight", SR429: "no-sends-left", "22023": "not-waiting" } as const)[error.code as "SR409"]
    if (!reason) console.error("[video] send start failed", { code: error.code })
    return { ok: false, reason: reason ?? "failed" }
  }
  return { ok: true }
}

async function rpcOk(name: string, fn: () => PromiseLike<{ error: { code?: string } | null }>): Promise<boolean> {
  const { error } = await fn()
  if (error) console.error(`[video] ${name} failed`, { code: error.code })
  return !error
}

export async function acceptLeadVideo(id: string, requestId: string, status: "queued" | "processing", stage: AgencyStage): Promise<boolean> {
  const ctx = await getUserBackend()
  if (!ctx) return false
  return rpcOk("accept", () => ctx.backend.rpc("accept_lead_video", { p_id: id, p_request_id: requestId, p_status: status, p_stage: stage }))
}

export async function noteSendError(id: string, message: string, final: boolean): Promise<boolean> {
  const ctx = await getUserBackend()
  if (!ctx) return false
  return rpcOk("note", () => ctx.backend.rpc("note_lead_video_send_error", { p_id: id, p_message: message.slice(0, 500), p_final: final }))
}

export async function cancelLeadVideo(id: string): Promise<boolean> {
  const ctx = await getUserBackend()
  if (!ctx) return false
  return rpcOk("cancel", () => ctx.backend.rpc("cancel_lead_video", { p_id: id }))
}

/** True when the video may be polled now (at most every 5 s, longer after failures). */
export async function claimPoll(id: string): Promise<boolean> {
  const ctx = await getUserBackend()
  if (!ctx) return false
  const { data, error } = await ctx.backend.rpc("claim_lead_video_poll", { p_id: id })
  if (error) console.error("[video] claim failed", { code: error.code })
  return data === true
}

export async function recordStatus(
  id: string,
  status: Exclude<AssetStatus, "pending" | "cancelled">,
  stage: AgencyStage,
  links: { url: string | null; shareUrl: string | null; thumbnailUrl: string | null },
  error: string | null,
): Promise<boolean> {
  const ctx = await getUserBackend()
  if (!ctx) return false
  return rpcOk("record", () =>
    ctx.backend.rpc("record_lead_video_status", {
      p_id: id,
      p_status: status,
      p_stage: stage,
      p_url: links.url as string,
      p_share_url: links.shareUrl as string,
      p_thumbnail_url: links.thumbnailUrl as string,
      p_error: error as string,
    }),
  )
}

/** A poll without a usable answer; missingFiles when the Agency said SUCCEEDED without the video. */
export async function recordPollFailure(id: string, missingFiles = false): Promise<boolean> {
  const ctx = await getUserBackend()
  if (!ctx) return false
  return rpcOk("poll failure", () => ctx.backend.rpc("record_lead_video_poll_failure", { p_id: id, p_missing_files: missingFiles }))
}

/** True when a ready video's signed links may be re-signed now (40 minutes old, or forced; 30 s apart). */
export async function claimLinkRefresh(id: string, force: boolean): Promise<boolean> {
  const ctx = await getUserBackend()
  if (!ctx) return false
  const { data, error } = await ctx.backend.rpc("claim_lead_video_link_refresh", { p_id: id, p_force: force })
  if (error) console.error("[video] link claim failed", { code: error.code })
  return data === true
}

/** Stores freshly signed MP4 and thumbnail links. The share link isn't touched. */
export async function refreshLinks(id: string, url: string, thumbnailUrl: string | null): Promise<boolean> {
  const ctx = await getUserBackend()
  if (!ctx) return false
  return rpcOk("link refresh", () => ctx.backend.rpc("refresh_lead_video_links", { p_id: id, p_url: url, p_thumbnail_url: thumbnailUrl as string }))
}
