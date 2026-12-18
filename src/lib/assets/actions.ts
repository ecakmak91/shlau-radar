"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"

import { getCurrentUser } from "@/lib/auth/session"
import { guardOperation } from "@/lib/guard"
import { liveAccountEmail } from "@/lib/live-access"
import { LIVE_LIMIT_MESSAGE, reserveLiveSpend } from "@/lib/live-spend"
import { applyEdits } from "@/lib/strategy/check"
import { getLatestStrategy, getStrategy, saveStrategyEdit } from "@/lib/strategy/data"

import {
  acceptLeadVideo,
  beginLeadVideo,
  cancelLeadVideo,
  claimLinkRefresh,
  claimPoll,
  getLeadForVideo,
  getLeadVideoState,
  getStoredVideoRequest,
  getVideo,
  getVideoRequestId,
  getVideoSeller,
  getVideoUsage,
  noteSendError,
  recordPollFailure,
  recordStatus,
  refreshLinks,
  startSubmission,
  type StoredVideo,
  type VideoUsage,
} from "./data"
import { editsOf, insertVideoLink } from "./email-link"
import { DAILY_VIDEO_LIMIT, getMediaGenerationProvider, mediaConfigured, mediaProviderFor } from "./index"
import { AgencyError, agencyErrorMessage, isVideoLanguage, type MediaGenerationProvider, nextAssetStatus } from "./provider"
import { buildVideoRequest, missingSellerInfo, type StoredVideoRequest, withIdempotencyKey } from "./request"

export type VideoResult = { ok: true; video: StoredVideo | null; usage: VideoUsage } | { ok: false; message: string; video?: StoredVideo | null; usage?: VideoUsage }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const NEXT = "/dashboard/leads"
const AGAIN = "Something went wrong. Reload the page and try again."
const signIn = (): never => redirect("/sign-in?next=%2Fdashboard%2Fleads")

const SEND_TIMEOUT_MS = 20_000
const POLL_TIMEOUT_MS = 8_000

const MSG = {
  unconfirmed: "Shlau Agency didn’t confirm the request. It may still be running. Send it again (it can’t make a second video) or give it up.",
  retry: "Shlau Agency didn’t take the request yet, so nothing was made. Send it again in a minute, or give it up.",
  unsaved: "The request was sent, but its answer couldn’t be saved. Send it again to pick it up (it can’t make a second video).",
  rejected: "Shlau Agency refused the request, so no video was made. Check your profile details and try again.",
  failed: "Shlau Agency couldn’t make this video.",
}

/** The rep's message for an Agency failure: by its code, else the Agency's cleaned text, else ours. */
const failureMessage = (code: string | null, error: string | null) => agencyErrorMessage(code, error ? `${MSG.failed} ${error}` : MSG.failed)

/**
 * Sends a stored request (first try or a resend), always with the asset id
 * as its idempotency key and the stored body unchanged, and records the
 * outcome. Requests are idempotent per key, so a resend after a lost answer returns the same request, never a second
 * video:
 * - accepted (QUEUED or further): the video is in progress;
 * - answered FAILED (a replay of a refused request): the video failed;
 * - refused (400, 401, 403, 404, 409, …): failed, nothing is being made;
 * - turned away before it was read (429, 503 PARTNER_DISABLED): nothing
 *   was made; it stays pending, to be sent again or given up;
 * - no usable answer (network, timeout, 5xx): unconfirmed, the same.
 */
async function send(id: string, request: StoredVideoRequest, provider: MediaGenerationProvider): Promise<string | null> {
  const started = await startSubmission(id)
  if (!started.ok) {
    if (started.reason === "signed-out") signIn()
    return {
      "in-flight": "This video is being sent right now. Wait a moment.",
      "no-sends-left": "This request was sent 3 times without a confirmation. Give it up, then generate a new video.",
      "not-waiting": "This video is no longer waiting to be sent. Reload the page.",
      failed: "The request couldn’t be sent. Try again in a moment.",
      "signed-out": "",
    }[started.reason]
  }
  try {
    const submission = await provider.createLeadVideo(withIdempotencyKey(id, request), { signal: AbortSignal.timeout(SEND_TIMEOUT_MS) })
    if (submission.status === "FAILED") {
      console.error("[video] request answered failed", { provider: provider.id, code: submission.errorCode })
      const message = failureMessage(submission.errorCode, submission.error)
      await noteSendError(id, message, true)
      return message
    }
    const status = submission.status === "QUEUED" ? "queued" : "processing"
    if (await acceptLeadVideo(id, submission.requestId, status, submission.stage)) return null
    await noteSendError(id, MSG.unsaved, false)
    return MSG.unsaved
  } catch (error) {
    const e = error instanceof AgencyError ? error : null
    const kind = e?.kind ?? "unconfirmed"
    console.error("[video] send failed", { provider: provider.id, kind, status: e?.httpStatus ?? null, code: e?.code ?? null })
    if (kind === "rejected") {
      const message = agencyErrorMessage(e?.code, MSG.rejected)
      await noteSendError(id, message, true)
      return message
    }
    const message = kind === "retry-later" ? agencyErrorMessage(e?.code, MSG.retry) : MSG.unconfirmed
    await noteSendError(id, message, false)
    return message
  }
}

async function result(id: string, message: string | null): Promise<VideoResult> {
  const [video, usage] = await Promise.all([getVideo(id), getVideoUsage()])
  revalidatePath(NEXT)
  return message ? { ok: false, message, video, usage } : { ok: true, video, usage }
}

/**
 * "Generate personalized video": after the rep reviewed what is shared and
 * approved it. Reserves the video (1 in progress, 3 a day, both enforced by
 * the database), then sends the request to the configured provider.
 */
export async function generateLeadVideoAction(input: { leadId: string; language: string; approved: boolean }): Promise<VideoResult> {
  const { leadId, language } = input ?? {}
  if (typeof leadId !== "string" || !UUID.test(leadId) || !isVideoLanguage(language)) return { ok: false, message: AGAIN }
  if (input.approved !== true) return { ok: false, message: "Review what is shared with Shlau Agency and approve it first." }

  const { seller, profile, analysis } = await getVideoSeller(NEXT)
  const [lead, strategy] = await Promise.all([getLeadForVideo(leadId, profile?.countryCode ?? null), getLatestStrategy(leadId)])
  if (lead === "signed-out") return signIn()
  if (lead === "not-found") return { ok: false, message: "This lead no longer exists. Reload the page." }
  if (lead === "failed") return { ok: false, message: "The lead couldn’t be read. Try again in a moment." }
  if (!analysis) return { ok: false, message: "Run your business analysis on the overview first: the video presents what you sell." }
  if (!strategy?.strategy) return { ok: false, message: "Prepare the outreach plan for this lead first." }
  const missing = missingSellerInfo(seller)
  if (missing.length) return { ok: false, message: `Add ${missing.join(", ")} to your profile first.` }

  const user = await getCurrentUser()
  if (!user) return signIn()
  const provider = getMediaGenerationProvider(await liveAccountEmail())
  if (!provider.simulated) {
    if (lead.isSimulated || analysis.simulated) return { ok: false, message: "Simulated leads and simulated analyses are never sent to Shlau Agency." }
    if (!mediaConfigured(provider.id)) return { ok: false, message: "Video generation isn’t set up on this server yet. Nothing was sent." }
  }

  const guard = await guardOperation("video", user.id, !provider.simulated)
  if (!guard.ok) return { ok: false, message: guard.message }

  const request = buildVideoRequest(seller, lead, language)
  const begun = await beginLeadVideo(leadId, provider.id, language, request)
  if (!begun.ok) {
    if (begun.reason === "signed-out") signIn()
    const message = {
      busy: "A video is already being made. Wait for it to finish, or give it up if it’s stuck.",
      limit: `You’ve used today’s ${DAILY_VIDEO_LIMIT === 1 ? "video" : `${DAILY_VIDEO_LIMIT} videos`}. Try again after 00:00 UTC.`,
      simulated: "Simulated leads and simulated analyses are never sent to Shlau Agency.",
      "not-found": "This lead no longer exists. Reload the page.",
      failed: "The video couldn’t be started. Try again in a moment.",
      "signed-out": "",
    }[begun.reason]
    return { ok: false, message, usage: await getVideoUsage() }
  }
  // A live video reserves its worst-case cost first; refused, it ends here unsent.
  if (!provider.simulated) {
    const spend = await reserveLiveSpend("video")
    if (!spend.ok) {
      if (spend.reason === "signed-out") signIn()
      const message = spend.reason === "limit" ? LIVE_LIMIT_MESSAGE : "The video couldn’t be started. Nothing was sent."
      await noteSendError(begun.id, message, true)
      return result(begun.id, message)
    }
  }
  return result(begun.id, await send(begun.id, request, provider))
}

/** Sends an unconfirmed request again: same body, same idempotency key, so the Agency can't make a second video. */
export async function resendLeadVideoAction(assetId: string): Promise<VideoResult> {
  if (typeof assetId !== "string" || !UUID.test(assetId)) return { ok: false, message: AGAIN }
  const video = await getVideo(assetId)
  if (!video) return { ok: false, message: "This video no longer exists. Reload the page." }
  if (!video.unconfirmed) return { ok: false, message: "This video isn’t waiting to be sent again.", video }
  const request = await getStoredVideoRequest(assetId)
  if (!request) return { ok: false, message: AGAIN, video }
  if (!mediaConfigured(video.provider)) return { ok: false, message: "Video generation isn’t set up on this server yet. Nothing was sent.", video }
  // A live request goes out again only while this rep may still use live providers.
  if (video.provider !== "mock" && !(await liveAccountEmail())) return { ok: false, message: "Live video generation is off right now. Nothing was sent.", video }
  return result(assetId, await send(assetId, request, mediaProviderFor(video.provider)))
}

/** Gives up a request the Agency never confirmed. The day's count stays used. */
export async function cancelLeadVideoAction(assetId: string): Promise<VideoResult> {
  if (typeof assetId !== "string" || !UUID.test(assetId)) return { ok: false, message: AGAIN }
  const ok = await cancelLeadVideo(assetId)
  return result(assetId, ok ? null : "This video can’t be given up now. Reload the page.")
}

/**
 * Polls the lead's videos in progress (the rep's own, under RLS), at most
 * every 5 seconds each (the database books the next poll), and returns the
 * newest video. A poll that fails, gets an answer outside the contract, or
 * a SUCCEEDED answer without the video, leaves the video in progress and
 * waits longer next time. The Agency's FAILED marks it failed; so does the
 * database, 150 minutes after the last send or after 6 SUCCEEDED answers
 * without files in a row, so polling always ends.
 */
export async function refreshPendingAssetsForLead(leadId: string): Promise<VideoResult> {
  if (typeof leadId !== "string" || !UUID.test(leadId)) return { ok: false, message: AGAIN }
  const state = await getLeadVideoState(leadId)
  if (!state) return signIn()
  let changed = false
  for (const item of state.polling.slice(0, 2)) {
    if (!(await claimPoll(item.id))) continue
    try {
      const report = await mediaProviderFor(item.provider).getLeadVideo(item.requestId, { signal: AbortSignal.timeout(POLL_TIMEOUT_MS) })
      if (report.missingFiles) {
        console.error("[video] succeeded without files", { provider: item.provider })
        await recordPollFailure(item.id, true)
        changed = true
        continue
      }
      const status = nextAssetStatus(item.status, report.status)
      if (status === "pending" || status === "cancelled") continue
      const links = report.video ? { url: report.video.mp4Url, shareUrl: report.video.shareUrl, thumbnailUrl: report.video.thumbnailUrl } : { url: null, shareUrl: null, thumbnailUrl: null }
      const error = status === "failed" ? failureMessage(report.errorCode, report.error) : null
      if (await recordStatus(item.id, status, report.stage, links, error)) changed = true
      else await recordPollFailure(item.id)
    } catch (error) {
      console.error("[video] poll failed", { provider: item.provider, kind: error instanceof AgencyError ? error.kind : "error", status: error instanceof AgencyError ? error.httpStatus : null, code: error instanceof AgencyError ? error.code : null })
      await recordPollFailure(item.id)
      changed = true
    }
  }
  const [after, usage] = await Promise.all([changed ? getLeadVideoState(leadId) : Promise.resolve(state), getVideoUsage()])
  return { ok: true, video: after?.latest ?? null, usage }
}

/**
 * Fresh MP4 and thumbnail links for a ready video. The Agency signs them
 * for 1 hour and signs new ones on every status answer, so this asks for
 * the status once the stored links are 40 minutes old, or sooner (force)
 * when the player couldn't load them; at most every 30 seconds per video
 * (the database books it). The share link, which doesn't expire and is the
 * one in outreach emails, is never replaced. A refresh that fails leaves
 * the video ready; the rep can still copy its share link.
 */
export async function refreshVideoLinksAction(input: { assetId: string; force?: boolean }): Promise<VideoResult> {
  const { assetId } = input ?? {}
  if (typeof assetId !== "string" || !UUID.test(assetId)) return { ok: false, message: AGAIN }
  const target = await getVideoRequestId(assetId)
  if (!target) return { ok: false, message: "This video no longer exists. Reload the page." }
  if (target.status === "succeeded" && (await claimLinkRefresh(assetId, input.force === true))) {
    try {
      const report = await mediaProviderFor(target.provider).getLeadVideo(target.requestId, { signal: AbortSignal.timeout(POLL_TIMEOUT_MS) })
      if (report.status === "SUCCEEDED" && report.video) {
        if (report.video.shareUrl !== target.shareUrl) console.warn("[video] the Agency answered another share link; the stored one is kept", { provider: target.provider })
        await refreshLinks(assetId, report.video.mp4Url, report.video.thumbnailUrl)
      } else {
        console.error("[video] no fresh links", { provider: target.provider, status: report.status, missingFiles: report.missingFiles })
      }
    } catch (error) {
      console.error("[video] link refresh failed", { provider: target.provider, kind: error instanceof AgencyError ? error.kind : "error", status: error instanceof AgencyError ? error.httpStatus : null })
    }
  }
  const [video, usage] = await Promise.all([getVideo(assetId), getVideoUsage()])
  return { ok: true, video, usage }
}

/* -------------------------------------------------------------- email */

export type AddToEmailResult = { ok: true; added: boolean } | { ok: false; message: string }

/**
 * "Add video to email": puts the video's share link (never the MP4 link)
 * into the plan's email draft, keeping everything the rep wrote. Saved as
 * the rep's edit, by version. Nothing is sent.
 */
export async function addVideoToEmailAction(input: { strategyId: string; version: number; assetId: string }): Promise<AddToEmailResult> {
  const { strategyId, version, assetId } = input ?? {}
  if (typeof strategyId !== "string" || !UUID.test(strategyId) || typeof assetId !== "string" || !UUID.test(assetId) || !Number.isInteger(version)) {
    return { ok: false, message: AGAIN }
  }
  const [current, video] = await Promise.all([getStrategy(strategyId), getVideo(assetId)])
  if (!current?.strategy) return { ok: false, message: "This plan no longer exists. Reload the page." }
  if (current.version !== version) return { ok: false, message: "This plan changed in another tab. Reload the page to see it." }
  if (!video || video.leadId !== current.leadId || video.status !== "succeeded" || !video.shareUrl) return { ok: false, message: "This video isn’t ready to share. Reload the page." }

  const state = await getLeadVideoState(current.leadId)
  const inserted = insertVideoLink(current.strategy.email.body, video.shareUrl, current.strategy.language.code, state?.shareUrls ?? [])
  if (!inserted.ok) return { ok: false, message: "The email is too long to add the link. Shorten it first." }
  if (!inserted.changed) return { ok: true, added: false }

  const edited = applyEdits(current.strategy, editsOf(current.strategy, { emailBody: inserted.body }))
  if (!edited.ok) return { ok: false, message: AGAIN }
  const saved = await saveStrategyEdit(strategyId, edited.strategy, version)
  if (!saved.ok) {
    if (saved.reason === "signed-out") signIn()
    return { ok: false, message: saved.reason === "stale" ? "This plan changed in another tab. Reload the page to see it." : "The link couldn’t be added. Try again in a moment." }
  }
  revalidatePath(NEXT)
  return { ok: true, added: true }
}
