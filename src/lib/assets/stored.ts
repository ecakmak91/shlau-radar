/** Stored lead videos (assets rows) as the app reads them. Pure. */
import { AGENCY_STAGES, type AgencyStage, type AssetStatus, isVideoLanguage, type MediaProviderId, type VideoLanguage } from "./provider"

/** Times one request may be sent (the first try and resends with the same key). The database enforces it. */
const VIDEO_SEND_LIMIT = 3

/** A send with no outcome after this long counts as unconfirmed (as in the database). */
const STUCK_MS = 2 * 60_000

/**
 * A confirmed video still in progress this long after its last send fails
 * as timed out (the database's lead_video_deadline()). The Agency gives up
 * at 2 hours (LEAD_VIDEO_STALE), so this only catches an Agency that never
 * answers.
 */
export const VIDEO_DEADLINE_MS = 150 * 60_000

/**
 * The Agency's MP4 and thumbnail links are signed for 1 hour. Links older
 * than LINKS_REFRESH_MS are re-signed when the video is shown (the
 * database allows it from 40 minutes on); older than LINKS_EXPIRED_MS they
 * aren't used at all until they are. The share link never expires.
 */
export const LINKS_REFRESH_MS = 40 * 60_000
export const LINKS_EXPIRED_MS = 55 * 60_000

/** A lead's newest video, as the rep sees it. */
export type StoredVideo = {
  id: string
  leadId: string
  provider: MediaProviderId
  simulated: boolean
  status: AssetStatus
  stage: AgencyStage | null
  language: VideoLanguage
  url: string | null
  shareUrl: string | null
  thumbnailUrl: string | null
  /** Why it failed, or why the last send is unconfirmed. Clean text only. */
  error: string | null
  /** Pending, never confirmed by the Agency, and no send in flight: can be sent again or given up. */
  unconfirmed: boolean
  /** In progress past the deadline: the next poll (or the next new video) fails it. */
  overdue: boolean
  /** When the MP4 and thumbnail links were signed (ready videos). */
  linksSignedAt: string | null
  /** Ready, and the signed links should be re-signed before they're used. */
  linksStale: boolean
  /** Ready, and the signed links have (nearly) expired: don't use them until re-signed. */
  linksExpired: boolean
  sendsLeft: number
  createdAt: string
  completedAt: string | null
}

export type VideoUsage = { usedToday: number; limit: number; busy: boolean }

export const COLUMNS =
  "id, lead_id, provider, status, external_job_id, external_stage, language, url, share_url, thumbnail_url, links_refreshed_at, error_message, submit_attempts, submitted_at, created_at, completed_at"

type Row = {
  id: string
  lead_id: string
  provider: string
  status: string
  external_job_id: string | null
  external_stage: string | null
  language: string | null
  url: string | null
  share_url: string | null
  thumbnail_url: string | null
  links_refreshed_at: string | null
  error_message: string | null
  submit_attempts: number
  submitted_at: string | null
  created_at: string
  completed_at: string | null
}

export function toStoredVideo(row: Row, now = Date.now()): StoredVideo {
  const status = row.status as AssetStatus
  const lastSend = Date.parse(row.submitted_at ?? row.created_at)
  const unconfirmed = status === "pending" && !row.external_job_id && (Boolean(row.error_message) || now - lastSend >= STUCK_MS)
  const overdue = (status === "queued" || status === "processing") && now - lastSend >= VIDEO_DEADLINE_MS
  const signedAt = status === "succeeded" ? (row.links_refreshed_at ?? row.completed_at) : null
  const linksAge = signedAt ? now - Date.parse(signedAt) : Number.POSITIVE_INFINITY
  return {
    id: row.id,
    leadId: row.lead_id,
    provider: row.provider === "shlau" ? "shlau" : "mock",
    simulated: row.provider !== "shlau",
    status,
    stage: (AGENCY_STAGES as readonly string[]).includes(row.external_stage ?? "") ? (row.external_stage as AgencyStage) : null,
    language: isVideoLanguage(row.language) ? row.language : "en",
    url: row.url,
    shareUrl: row.share_url,
    thumbnailUrl: row.thumbnail_url,
    error: row.error_message ?? (unconfirmed ? "Shlau Agency didn’t confirm the request." : null),
    unconfirmed,
    overdue,
    linksSignedAt: signedAt,
    linksStale: status === "succeeded" && !(linksAge < LINKS_REFRESH_MS),
    linksExpired: status === "succeeded" && !(linksAge < LINKS_EXPIRED_MS),
    sendsLeft: Math.max(VIDEO_SEND_LIMIT - row.submit_attempts, 0),
    createdAt: row.created_at,
    completedAt: row.completed_at,
  }
}

