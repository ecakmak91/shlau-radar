"use client"

import { useCallback, useEffect, useRef, useState, useTransition } from "react"
import { AlertTriangle, Check, Clapperboard, Copy, Download, ExternalLink, FlaskConical, Loader2, RefreshCw, RotateCcw, Send, Video, X } from "lucide-react"

import { Button } from "@/components/ui/button"
import { cancelLeadVideoAction, generateLeadVideoAction, refreshPendingAssetsForLead, refreshVideoLinksAction, resendLeadVideoAction, type VideoResult } from "@/lib/assets/actions"
import type { StoredVideo, VideoUsage } from "@/lib/assets/data"
import { LINKS_EXPIRED_MS, LINKS_REFRESH_MS } from "@/lib/assets/stored"
import { VIDEO_LANGUAGE_LABELS, VIDEO_LANGUAGES, VIDEO_STEPS, type VideoLanguage, videoStepIndex } from "@/lib/assets/provider"
import { buildVideoRequest, missingSellerInfo, type VideoSeller } from "@/lib/assets/request"
import type { LeadRow } from "@/lib/leads/core"
import { countryName } from "@/lib/profile/options"

import { DetailGroup, SimulatedTag } from "./detail-parts"

/** Shared by every lead on the page: the newest video per lead, today's usage, and who a video is from. */
export type VideoContext = {
  videos: Record<string, StoredVideo>
  usage: VideoUsage
  seller: VideoSeller
  countryCode: string | null
  /** True when videos are simulated (mock mode): nothing is sent or rendered. */
  simulated: boolean
}

const inFlight = (v: StoredVideo | null) => Boolean(v && (v.status === "queued" || v.status === "processing" || (v.status === "pending" && !v.unconfirmed)))

/**
 * The lead's video, polled while it's being made: every 5–8 seconds while
 * this lead's details are open and the tab is visible; longer after failed
 * polls; never once it's finished. Once it's ready, its signed MP4 and
 * thumbnail links (valid 1 hour) are re-signed when they're 40 minutes old,
 * or right away when the player can't load them. Shared with the email
 * draft (the share link, which never expires, goes into it).
 */
export function useLeadVideo(leadId: string, initial: StoredVideo | undefined, initialUsage: VideoUsage | undefined) {
  const [video, setVideo] = useState<StoredVideo | null>(initial ?? null)
  const [usage, setUsage] = useState<VideoUsage | undefined>(initialUsage)
  const [seen, setSeen] = useState({ initial, initialUsage })
  // Newer server data (after an action or reload) replaces what we have.
  if (seen.initial !== initial || seen.initialUsage !== initialUsage) {
    setSeen({ initial, initialUsage })
    if (initial && (!video || initial.id !== video.id || initial.status !== video.status)) setVideo(initial)
    if (initialUsage) setUsage(initialUsage)
  }

  const polling = inFlight(video)
  useEffect(() => {
    if (!polling) return
    let stopped = false
    let failures = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const schedule = (ms?: number) => {
      clearTimeout(timer)
      const base = 5_000 + Math.random() * 3_000
      timer = setTimeout(tick, ms ?? (failures ? Math.min(base * 2 ** failures, 60_000) : base))
    }
    const tick = async () => {
      if (stopped || document.visibilityState !== "visible") return
      try {
        const r = await refreshPendingAssetsForLead(leadId)
        if (stopped) return
        if (r.ok) {
          failures = 0
          if (r.video) setVideo(r.video)
          setUsage(r.usage)
        } else failures++
      } catch {
        failures++
      }
      if (!stopped) schedule()
    }
    const onVisibility = () => (document.visibilityState === "visible" ? schedule(800) : clearTimeout(timer))
    document.addEventListener("visibilitychange", onVisibility)
    schedule(1_500)
    return () => {
      stopped = true
      clearTimeout(timer)
      document.removeEventListener("visibilitychange", onVisibility)
    }
  }, [leadId, polling])

  // Signed links: re-sign at 40 minutes, treat as expired at 55 (they last 60).
  const readyId = video?.status === "succeeded" ? video.id : null
  const signedAt = video?.linksSignedAt ?? null
  const [relinking, setRelinking] = useState(false)
  const [expiredFor, setExpiredFor] = useState<string | null>(null)
  const busy = useRef(false)
  const relink = useCallback(async (assetId: string, force: boolean) => {
    if (busy.current) return
    busy.current = true
    setRelinking(true)
    try {
      const r = await refreshVideoLinksAction({ assetId, force })
      if (r.ok && r.video) setVideo(r.video)
    } catch {
      // The video stays ready; its share link still works.
    } finally {
      busy.current = false
      setRelinking(false)
    }
  }, [])
  useEffect(() => {
    if (!readyId) return
    const age = signedAt ? Date.now() - Date.parse(signedAt) : Number.POSITIVE_INFINITY
    const refresh = setTimeout(() => void relink(readyId, false), Math.max(LINKS_REFRESH_MS - age, 0) + 250)
    const expire = setTimeout(() => setExpiredFor(signedAt ?? readyId), Math.max(LINKS_EXPIRED_MS - age, 0))
    return () => {
      clearTimeout(refresh)
      clearTimeout(expire)
    }
  }, [readyId, signedAt, relink])
  const linksExpired = Boolean(readyId) && (Boolean(video?.linksExpired) || expiredFor === (signedAt ?? readyId))

  const apply = (r: VideoResult) => {
    if (r.video !== undefined && r.video) setVideo(r.video)
    if (r.usage) setUsage(r.usage)
  }
  const refreshLinks = useCallback((force: boolean) => {
    if (readyId) void relink(readyId, force)
  }, [readyId, relink])
  return { video, usage, apply, linksExpired, relinking, refreshLinks }
}

type Panel = "idle" | "review"

export function LeadVideo({
  row,
  context,
  languageCode,
  state,
}: {
  row: LeadRow
  context: VideoContext
  languageCode: VideoLanguage
  state: ReturnType<typeof useLeadVideo>
}) {
  const { video, usage, apply, linksExpired, relinking, refreshLinks } = state
  const [panel, setPanel] = useState<Panel>("idle")
  const [message, setMessage] = useState<string | null>(null)
  const [pending, start] = useTransition()
  const sim = video ? video.simulated : context.simulated
  const left = usage ? Math.max(usage.limit - usage.usedToday, 0) : null

  const run = (fn: () => Promise<VideoResult>, after?: () => void) =>
    start(async () => {
      setMessage(null)
      try {
        const r = await fn()
        apply(r)
        if (!r.ok) setMessage(r.message)
        else after?.()
      } catch {
        setMessage("Something went wrong. Reload the page and try again.")
      }
    })

  const busyElsewhere = Boolean(usage?.busy) && !inFlight(video) && !video?.unconfirmed
  const canStart = left !== 0 && !busyElsewhere && !pending

  return (
    <section aria-label={`Personalized video for ${row.businessName}`} className="grid gap-4 border-t border-dashed pt-5">
      <DetailGroup
        title="Personalized video"
        tag={sim ? <SimulatedTag /> : null}
        note={`A vertical video by Shlau Agency that presents your services to ${row.businessName}. It’s made from the details you approve, not from the script above.`}
      />
      <div className="grid gap-5 sm:grid-cols-[10rem_minmax(0,1fr)] sm:gap-6 lg:grid-cols-[11rem_minmax(0,1fr)]">
        <VideoFrame video={video} businessName={row.businessName} linksExpired={linksExpired} relinking={relinking} onPlaybackError={() => refreshLinks(true)} />

        <div className="grid min-w-0 content-start gap-4">
          {panel === "review" ? (
            <Review
              row={row}
              context={context}
              defaultLanguage={video?.language ?? languageCode}
              replacing={video?.status === "succeeded"}
              left={left}
              limit={usage?.limit ?? 1}
              pending={pending}
              onCancel={() => setPanel("idle")}
              onApprove={(language) => run(() => generateLeadVideoAction({ leadId: row.id, language, approved: true }), () => setPanel("idle"))}
            />
          ) : !video || video.status === "cancelled" ? (
            <Empty left={left} limit={usage?.limit ?? 1} busy={busyElsewhere} canStart={canStart} onStart={() => setPanel("review")} />
          ) : video.unconfirmed ? (
            <Unconfirmed video={video} pending={pending} onResend={() => run(() => resendLeadVideoAction(video.id))} onGiveUp={() => run(() => cancelLeadVideoAction(video.id))} />
          ) : inFlight(video) ? (
            <Progress video={video} />
          ) : video.status === "failed" ? (
            <Failed video={video} left={left} limit={usage?.limit ?? 1} canStart={canStart} onRetry={() => setPanel("review")} />
          ) : (
            <Ready video={video} left={left} limit={usage?.limit ?? 1} canStart={canStart} linksExpired={linksExpired} relinking={relinking} onRefreshLinks={() => refreshLinks(true)} onRegenerate={() => setPanel("review")} />
          )}
          {message ? (
            <p role="alert" className="text-[0.8125rem] text-destructive">
              {message}
            </p>
          ) : null}
        </div>
      </div>
    </section>
  )
}

/* ---------------------------------------------------------------- frame */

function VideoFrame({
  video,
  businessName,
  linksExpired,
  relinking,
  onPlaybackError,
}: {
  video: StoredVideo | null
  businessName: string
  linksExpired: boolean
  relinking: boolean
  onPlaybackError: () => void
}) {
  const frame = "relative aspect-[9/16] w-36 overflow-hidden rounded-xl border sm:w-full"
  if (video?.status === "succeeded" && !video.simulated && video.url && !linksExpired) {
    return (
      <div className={`${frame} bg-black`}>
        {/* The thumbnail is the poster; nothing loads until the rep presses play. A link that no longer loads is re-signed. */}
        <video
          key={video.url}
          src={video.url}
          poster={video.thumbnailUrl ?? undefined}
          controls
          playsInline
          preload="none"
          onError={onPlaybackError}
          aria-label={`Personalized video for ${businessName}`}
          className="size-full object-contain"
        />
      </div>
    )
  }
  if (video?.status === "succeeded" && !video.simulated) {
    return (
      <div className={`${frame} grid place-items-center bg-muted/40 p-3 text-center`} aria-hidden="true">
        <span className="grid justify-items-center gap-1.5 text-[0.75rem] leading-snug text-muted-foreground">
          {relinking ? <Loader2 className="size-5 animate-spin text-foreground/70 motion-reduce:animate-none" /> : <Video className="size-5 text-foreground/70" />}
          {relinking ? "Refreshing the preview…" : "Preview link expired"}
        </span>
      </div>
    )
  }
  if (video?.status === "succeeded") {
    return (
      <div className={`${frame} grid place-items-center border-dashed bg-signal-soft/60 p-3 text-center`}>
        <span className="grid justify-items-center gap-1.5 text-[0.75rem] leading-snug text-muted-foreground">
          <FlaskConical className="size-5 text-foreground/70" aria-hidden="true" />
          <span className="font-medium text-foreground">Simulated video</span>
          Nothing was rendered in mock mode.
        </span>
      </div>
    )
  }
  if (inFlight(video) && video) {
    const step = VIDEO_STEPS[videoStepIndex(video.stage, video.status)]
    return (
      <div className={`${frame} grid place-items-center bg-muted/40`} aria-hidden="true">
        <span className="video-sweep absolute -inset-1/2 rounded-full" />
        <span className="relative grid justify-items-center gap-1.5 px-3 text-center text-[0.75rem] leading-snug text-muted-foreground">
          <Video className="size-5 text-foreground/70" />
          {video.status === "pending" ? "Sending…" : step.label}
        </span>
      </div>
    )
  }
  const failed = video?.status === "failed" || video?.unconfirmed
  return (
    <div className={`${frame} grid place-items-center border-dashed p-3 text-center`} aria-hidden="true">
      <span className="grid justify-items-center gap-1.5 text-[0.75rem] leading-snug text-muted-foreground">
        {failed ? <AlertTriangle className="size-5" /> : <Clapperboard className="size-5" />}
        {failed ? "No video" : "9:16 video"}
      </span>
    </div>
  )
}

/* --------------------------------------------------------------- states */

function UsageLine({ left, limit }: { left: number | null; limit: number }) {
  if (left === null) return null
  return (
    <p className="text-[0.75rem] text-muted-foreground tabular-nums">
      {left === 0
        ? `You’ve used today’s ${limit === 1 ? "video" : "videos"}. More after 00:00 UTC.`
        : limit === 1
          ? "1 video a day while videos are being tested."
          : `${left} of ${limit} videos left today.`}
    </p>
  )
}

function Empty({ left, limit, busy, canStart, onStart }: { left: number | null; limit: number; busy: boolean; canStart: boolean; onStart: () => void }) {
  return (
    <div className="grid gap-3">
      <p className="max-w-[60ch] leading-relaxed">No video yet. You’ll see exactly what’s shared with Shlau Agency before anything is sent.</p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button type="button" size="sm" className="min-h-9" onClick={onStart} disabled={!canStart}>
          <Video className="size-3.5" aria-hidden="true" />
          Generate personalized video
        </Button>
        <UsageLine left={left} limit={limit} />
      </div>
      {busy ? <p className="text-[0.8125rem] text-muted-foreground">Another lead’s video is being made. One video at a time: try again when it’s done.</p> : null}
    </div>
  )
}

function Progress({ video }: { video: StoredVideo }) {
  const current = video.status === "pending" ? -1 : videoStepIndex(video.stage, video.status)
  const note = video.overdue
    ? "This is taking much longer than usual. Radar stops waiting 2½ hours after the request was sent."
    : video.stage === "SELLER_ONBOARDING"
      ? "Shlau Agency is building your business profile from your website. For a company new to Shlau this adds up to 10 minutes."
      : null
  return (
    <div className="grid gap-3">
      <p className="leading-relaxed">
        {video.status === "pending" ? "Sending the request to Shlau Agency…" : "Shlau Agency is making the video. You can close this lead or leave the page: it keeps going."}
      </p>
      <ol className="grid gap-2" aria-label="Progress">
        {VIDEO_STEPS.map((s, i) => {
          const done = i < current
          const now = i === current
          return (
            <li key={s.stage} aria-current={now ? "step" : undefined} className={`flex items-center gap-2 text-[0.8125rem] ${done || now ? "text-foreground" : "text-muted-foreground"}`}>
              <span className={`grid size-5 shrink-0 place-items-center rounded-full border ${done ? "border-signal bg-signal text-signal-foreground" : now ? "border-signal" : "border-border"}`}>
                {done ? <Check className="size-3" aria-hidden="true" /> : now ? <Loader2 className="size-3 animate-spin text-signal motion-reduce:animate-none" aria-hidden="true" /> : null}
              </span>
              <span className={now ? "font-medium" : undefined}>{s.label}</span>
              <span className="sr-only">{done ? "(done)" : now ? "(in progress)" : ""}</span>
            </li>
          )
        })}
      </ol>
      {note ? <p className="max-w-[60ch] text-[0.75rem] leading-snug text-muted-foreground">{note}</p> : null}
      <p aria-live="polite" className="sr-only">
        {current >= 0 ? VIDEO_STEPS[current].label : "Sending"}
      </p>
    </div>
  )
}

function Unconfirmed({ video, pending, onResend, onGiveUp }: { video: StoredVideo; pending: boolean; onResend: () => void; onGiveUp: () => void }) {
  return (
    <div className="grid gap-3">
      <p className="flex items-start gap-2 leading-relaxed">
        <AlertTriangle className="mt-1 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span>{video.error}</span>
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {video.sendsLeft > 0 ? (
          <Button type="button" size="sm" variant="outline" className="min-h-9" onClick={onResend} disabled={pending}>
            {pending ? <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Send className="size-3.5" aria-hidden="true" />}
            Send again
          </Button>
        ) : null}
        <Button type="button" size="sm" variant="ghost" className="min-h-9" onClick={onGiveUp} disabled={pending}>
          <X className="size-3.5" aria-hidden="true" />
          Give up
        </Button>
      </div>
      <p className="text-[0.75rem] text-muted-foreground">
        {video.sendsLeft > 0 ? `Sending again uses the same request, so it can’t make a second video. ${video.sendsLeft} ${video.sendsLeft === 1 ? "try" : "tries"} left.` : "No tries left."} Giving up frees your slot for another video; today’s count stays the same.
      </p>
    </div>
  )
}

function Failed({ video, left, limit, canStart, onRetry }: { video: StoredVideo; left: number | null; limit: number; canStart: boolean; onRetry: () => void }) {
  return (
    <div className="grid gap-3">
      <p className="flex items-start gap-2 leading-relaxed">
        <AlertTriangle className="mt-1 size-3.5 shrink-0 text-destructive" aria-hidden="true" />
        <span>
          The video wasn’t made. <span className="text-muted-foreground">{video.error}</span>
        </span>
      </p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button type="button" size="sm" variant="outline" className="min-h-9" onClick={onRetry} disabled={!canStart}>
          <RotateCcw className="size-3.5" aria-hidden="true" />
          Try again
        </Button>
        <UsageLine left={left} limit={limit} />
      </div>
    </div>
  )
}

function Ready({
  video,
  left,
  limit,
  canStart,
  linksExpired,
  relinking,
  onRefreshLinks,
  onRegenerate,
}: {
  video: StoredVideo
  left: number | null
  limit: number
  canStart: boolean
  linksExpired: boolean
  relinking: boolean
  onRefreshLinks: () => void
  onRegenerate: () => void
}) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const copy = async () => {
    if (!video.shareUrl) return
    try {
      await navigator.clipboard.writeText(video.shareUrl)
      setCopied(true)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setCopied(false), 2000)
    } catch {
      setCopied(false)
    }
  }
  const link = "inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2.5 text-[0.8125rem] font-medium outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
  return (
    <div className="grid gap-3">
      <p className="flex items-center gap-2 leading-relaxed">
        <span className="grid size-5 shrink-0 place-items-center rounded-full bg-signal text-signal-foreground">
          <Check className="size-3" aria-hidden="true" />
        </span>
        <span>
          Video ready, in {VIDEO_LANGUAGE_LABELS[video.language]}.{video.completedAt ? <span className="text-muted-foreground"> Made {formatWhen(video.completedAt)}.</span> : null}
        </span>
      </p>
      {video.shareUrl ? (
        <p className="min-w-0 text-[0.8125rem] break-all text-muted-foreground" title={video.simulated ? "Simulated link, not a real page" : undefined}>
          {video.shareUrl.replace(/^https?:\/\//, "")}
        </p>
      ) : null}
      <div className="-ml-2.5 flex flex-wrap items-center gap-1">
        <Button type="button" variant="ghost" size="sm" className="min-h-9" onClick={copy} disabled={!video.shareUrl}>
          {copied ? <Check className="size-3.5" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
          {copied ? "Copied" : "Copy share link"}
        </Button>
        {video.simulated || !video.url ? null : linksExpired ? (
          <Button type="button" variant="ghost" size="sm" className="min-h-9" onClick={onRefreshLinks} disabled={relinking}>
            {relinking ? <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <RefreshCw className="size-3.5" aria-hidden="true" />}
            {relinking ? "Refreshing preview…" : "Refresh preview"}
          </Button>
        ) : (
          <>
            <a href={video.url} target="_blank" rel="noopener noreferrer" className={link}>
              <ExternalLink className="size-3.5" aria-hidden="true" />
              Open video<span className="sr-only"> (opens in a new tab)</span>
            </a>
            <a href={video.url} download target="_blank" rel="noopener noreferrer" className={link}>
              <Download className="size-3.5" aria-hidden="true" />
              Download
            </a>
          </>
        )}
        <span aria-live="polite" className="sr-only">
          {copied ? "Share link copied." : ""}
        </span>
      </div>
      {video.simulated ? (
        <p className="text-[0.75rem] text-muted-foreground">Simulated: the link is a placeholder and there’s no file to open or download.</p>
      ) : linksExpired ? (
        <p className="text-[0.75rem] text-muted-foreground">The preview and download links last an hour. The share link doesn’t expire, so it’s the one to send.</p>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t pt-3">
        <Button type="button" variant="outline" size="sm" className="min-h-9" onClick={onRegenerate} disabled={!canStart}>
          <RotateCcw className="size-3.5" aria-hidden="true" />
          Make a new video
        </Button>
        <UsageLine left={left} limit={limit} />
      </div>
    </div>
  )
}

/* --------------------------------------------------------------- review */

function Review({
  row,
  context,
  defaultLanguage,
  replacing,
  left,
  limit,
  pending,
  onCancel,
  onApprove,
}: {
  row: LeadRow
  context: VideoContext
  defaultLanguage: VideoLanguage
  replacing: boolean
  left: number | null
  limit: number
  pending: boolean
  onCancel: () => void
  onApprove: (language: VideoLanguage) => void
}) {
  const [language, setLanguage] = useState<VideoLanguage>(defaultLanguage)
  const missing = missingSellerInfo(context.seller)
  const lead = {
    id: row.id,
    businessName: row.businessName,
    website: row.website,
    category: row.industry === "Other" ? null : row.industry,
    countryCode: context.countryCode,
    city: null,
    opportunityReason: row.whyFit,
  }
  const r = buildVideoRequest(context.seller, lead, language)
  const name = `video-lang-${row.id.slice(0, 8)}`
  const none = <span className="text-muted-foreground">Not shared</span>

  return (
    <form
      className="grid gap-4"
      aria-label="Review what is shared with Shlau Agency"
      onSubmit={(e) => {
        e.preventDefault()
        onApprove(language)
      }}
    >
      <div className="grid gap-1">
        <h4 className="font-medium">{replacing ? "Make a new video" : "Review before it’s sent"}</h4>
        <p className="max-w-[62ch] text-[0.8125rem] leading-snug text-muted-foreground">
          {context.simulated
            ? "Mock mode: nothing is sent and no video is rendered. This is what a real request would share with Shlau Agency."
            : "This is everything Shlau Agency receives. It doesn’t get your outreach plan or the email draft."}
          {replacing ? " The current video keeps working at its link." : ""}
        </p>
      </div>

      <dl className="grid grid-cols-1 gap-x-4 gap-y-2.5 rounded-lg border bg-background px-3 py-3 text-[0.8125rem] sm:grid-cols-[7.5rem_minmax(0,1fr)]">
        <dt className="text-muted-foreground">From</dt>
        <dd className="min-w-0 break-words">
          {r.rep.name || none}
          {r.rep.email ? <span className="block break-all text-muted-foreground">{r.rep.email}</span> : null}
        </dd>
        <dt className="text-muted-foreground">Your company</dt>
        <dd className="min-w-0 break-words">
          {r.seller.companyName || none}
          <span className="block break-all text-muted-foreground">{r.seller.website ? r.seller.website.replace(/^https?:\/\//, "") : "No website"}</span>
        </dd>
        <dt className="text-muted-foreground">Services</dt>
        <dd className="min-w-0 break-words">{r.seller.services.length ? r.seller.services.join(", ") : none}</dd>
        <dt className="border-t pt-2.5 text-muted-foreground sm:border-t">For</dt>
        <dd className="min-w-0 break-words sm:border-t sm:pt-2.5">
          {r.lead.name}
          {r.lead.website ? <span className="block break-all text-muted-foreground">{r.lead.website.replace(/^https?:\/\//, "")}</span> : null}
          <span className="block text-muted-foreground">{[r.lead.category, r.lead.countryCode ? countryName(r.lead.countryCode) : null].filter(Boolean).join(", ") || "No category or country"}</span>
        </dd>
        <dt className="text-muted-foreground">Why them</dt>
        <dd className="min-w-0 break-words">{r.lead.opportunityReason ?? none}</dd>
      </dl>

      <fieldset className="grid gap-2">
        <legend className="mb-1 text-[0.8125rem] font-medium text-muted-foreground">Video language</legend>
        <div className="flex flex-wrap gap-2">
          {VIDEO_LANGUAGES.map((code) => (
            <label
              key={code}
              className="inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-lg border px-3 text-[0.8125rem] has-checked:border-foreground/60 has-checked:bg-muted has-focus-visible:ring-3 has-focus-visible:ring-ring/50"
            >
              <input type="radio" name={name} value={code} checked={language === code} onChange={() => setLanguage(code)} className="size-3.5 accent-foreground" />
              {VIDEO_LANGUAGE_LABELS[code]}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="grid gap-1.5 text-[0.8125rem] leading-snug">
        <p className="font-medium text-muted-foreground">{context.simulated ? "What Shlau Agency would do with it" : "What Shlau Agency does with it"}</p>
        <ul className="grid max-w-[62ch] list-disc gap-1 pl-4 text-muted-foreground marker:text-border">
          <li>Shlau Agency is a separate service. It uses the details above to make the video for {r.lead.name}, under its own terms.</li>
          <li>It may refuse a request it can’t match to your company. Radar then shows why.</li>
          <li>Radar never sends it your email draft, outreach plan or video script.</li>
        </ul>
      </div>

      {missing.length ? (
        <p role="alert" className="text-[0.8125rem] text-destructive">
          Add {missing.join(", ")} to your profile first.
        </p>
      ) : null}

      <div className="grid gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" size="sm" className="min-h-9" disabled={pending || missing.length > 0 || left === 0}>
            {pending ? <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Check className="size-3.5" aria-hidden="true" />}
            {pending ? "Sending…" : context.simulated ? "Approve and simulate" : "Approve and generate"}
          </Button>
          <Button type="button" variant="ghost" size="sm" className="min-h-9" onClick={onCancel} disabled={pending}>
            Cancel
          </Button>
        </div>
        <p className="text-[0.75rem] text-muted-foreground tabular-nums">
          {limit === 1 ? "Uses today’s video (1 a day while videos are being tested)." : `Uses 1 of your ${limit} videos today${left !== null ? ` (${left} left)` : ""}.`} One video is made at a time.
        </p>
      </div>
    </form>
  )
}

function formatWhen(iso: string) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return "earlier"
  return d.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC"
}
