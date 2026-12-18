"use client"

import { useActionState, useState, useTransition } from "react"
import { BadgeCheck, Check, Clapperboard, Copy, Crosshair, Globe, Image as ImageIcon, Lightbulb, Link2, Loader2, Mail, MapPin, PenLine, Phone, Search } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import type { StoredStrategy } from "@/lib/strategy/data"
import { editStrategyAction, type EditState, prepareOutreachAction, type PrepareState } from "@/lib/strategy/actions"
import { CHANNEL_LABELS, type Channel, type Claim, FACT_KIND_LABELS, type SalesStrategy, STRATEGY_LIMITS, videoSeconds } from "@/lib/strategy/schema"
import type { LeadRow } from "@/lib/leads/core"
import { addVideoToEmailAction } from "@/lib/assets/actions"
import type { StoredVideo } from "@/lib/assets/data"
import { defaultVideoLanguage } from "@/lib/assets/request"

import { Detail, DetailGroup, SimulatedTag, SourceUrl } from "./detail-parts"
import { LeadVideo, useLeadVideo, type VideoContext } from "./lead-video"

const CHANNEL_ICONS: Record<Channel, typeof Mail> = { email: Mail, phone: Phone, "contact-form": Globe, visit: MapPin, "find-contact": Search }

/**
 * The outreach plan for one lead, prepared on request. Every point says
 * what it rests on: the facts it cites (listing, their website, your
 * business analysis), or that it's the AI's assumption, or that you wrote
 * it. Drafts are for the rep to use: nothing is sent. A personalised video
 * can be made by Shlau Agency on request (lead-video.tsx); no image is made.
 */
export function LeadOutreach({ row, stored, canPrepare, researched, video: videoContext }: { row: LeadRow; stored?: StoredStrategy; canPrepare: boolean; researched: boolean; video?: VideoContext }) {
  const [state, action, pending] = useActionState<PrepareState, FormData>(prepareOutreachAction, { status: "idle" })
  const videoState = useLeadVideo(row.id, videoContext?.videos[row.id], videoContext?.usage)
  const [editing, setEditing] = useState(false)
  const strategy = stored?.strategy ?? null
  const sim = stored?.simulated ?? false
  const prefix = `out-${row.id.slice(0, 8)}`

  return (
    <section aria-label={`Outreach plan for ${row.businessName}`} className="grid gap-4 border-t pt-5 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold">Outreach plan</h3>
            {stored && sim ? <SimulatedTag /> : null}
          </div>
          <p className="max-w-[62ch] text-[0.75rem] leading-snug text-muted-foreground">
            {stored?.status === "complete" && strategy
              ? `Prepared ${formatWhen(stored.at)}${sim ? " in mock mode, from templates" : ""}${stored.editedAt ? `, edited ${formatWhen(stored.editedAt)}` : ""}. Nothing is sent from Shlau Radar.`
              : researched
                ? "A plan for the first contact, built from your business analysis, the listing and their website."
                : "A plan for the first contact, built from your business analysis and the listing. Research their website first for a more personal plan."}
          </p>
        </div>
        {editing ? null : (
          <div className="flex flex-wrap items-center gap-2">
            {strategy ? (
              <Button type="button" variant="ghost" size="sm" className="min-h-9" onClick={() => setEditing(true)} disabled={pending}>
                <PenLine className="size-3.5" aria-hidden="true" />
                Edit
              </Button>
            ) : null}
            <form action={action} className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <input type="hidden" name="leadId" value={row.id} />
              {strategy?.edited.length ? <KeepEdits /> : null}
              <Button type="submit" variant="outline" size="sm" disabled={pending || !canPrepare} className="min-h-9">
                {pending ? <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Crosshair className="size-3.5" aria-hidden="true" />}
                {pending ? "Preparing…" : stored ? "Prepare again" : "Prepare outreach"}
              </Button>
            </form>
          </div>
        )}
      </div>

      <p aria-live="polite" className="sr-only">
        {pending ? "Preparing the outreach plan." : state.status === "done" ? "Outreach plan ready." : ""}
      </p>
      {!canPrepare ? <p className="text-[0.8125rem] text-muted-foreground">Run your business analysis on the overview first: the plan is built on what you sell.</p> : null}
      {state.status === "error" && state.message ? (
        <p role="alert" className="text-[0.8125rem] text-destructive">
          {state.message}
        </p>
      ) : null}

      {strategy && stored ? (
        editing ? (
          <EditPlan stored={stored} strategy={strategy} onDone={() => setEditing(false)} />
        ) : (
          <>
            <Plan strategy={strategy} sim={sim} prefix={prefix} stored={stored} video={videoState.video} />
            {videoContext ? <LeadVideo row={row} context={videoContext} languageCode={defaultVideoLanguage(strategy.language.code)} state={videoState} /> : null}
          </>
        )
      ) : stored?.status === "failed" ? (
        <p className="text-muted-foreground">The last attempt didn’t finish, and nothing was saved from it. Prepare again to retry.</p>
      ) : null}
    </section>
  )
}

function KeepEdits() {
  const [keep, setKeep] = useState(true)
  return (
    <label className="inline-flex min-h-9 cursor-pointer items-center gap-2 text-[0.8125rem] text-muted-foreground">
      <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} className="size-4 accent-foreground" />
      Keep my rewrites
      <input type="hidden" name="keepEdits" value={keep ? "on" : "off"} />
    </label>
  )
}

/* -------------------------------------------------------------- the plan */

function Plan({ strategy: s, sim, prefix, stored, video }: { strategy: SalesStrategy; sim: boolean; prefix: string; stored: StoredStrategy; video: StoredVideo | null }) {
  const channel = s.channel
  const cited = new Set([s.whyCustomer, s.offer.reason, s.angle, s.valueProposition, ...s.painPoints].flatMap((c) => c.facts))
  if (channel.toFact) cited.add(channel.toFact)
  if (s.email.toFact) cited.add(s.email.toFact)
  const used = s.facts.filter((f) => cited.has(f.id))
  const others = s.facts.filter((f) => !cited.has(f.id))
  const ChannelIcon = CHANNEL_ICONS[channel.channel]
  return (
    <div className="grid gap-6">
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] lg:gap-10">
        <div className="grid content-start gap-4">
          <DetailGroup
            title="The case"
            tag={sim ? <SimulatedTag /> : null}
            note="Each point names the facts it rests on. Points marked AI assumption rest on none: check them before you use them."
          />
          <Detail title="Why they could buy">
            <ClaimText claim={s.whyCustomer} prefix={prefix} />
          </Detail>
          <Detail title="What to offer">
            <span className="mb-1.5 flex w-fit rounded-md border bg-background px-2 py-0.5 text-[0.8125rem] font-medium">{s.offer.service}</span>
            <ClaimText claim={s.offer.reason} prefix={prefix} />
          </Detail>
          <Detail title="Sales angle">
            <ClaimText claim={s.angle} prefix={prefix} />
          </Detail>
          {s.painPoints.length ? (
            <Detail title="Pain points to listen for">
              <ul className="grid gap-1.5">
                {s.painPoints.map((p) => (
                  <li key={p.text}>
                    <ClaimText claim={p} prefix={prefix} />
                  </li>
                ))}
              </ul>
            </Detail>
          ) : null}
          <Detail title="Value proposition">
            <ClaimText claim={s.valueProposition} prefix={prefix} />
          </Detail>
        </div>

        <div className="grid content-start gap-4">
          <DetailGroup title="Facts it uses" tag={sim ? <SimulatedTag /> : <FactsTag />} note="From the listing, their website and your business analysis. Nothing else counts as a fact." />
          <FactList facts={used} sim={sim} prefix={prefix} />
          {others.length ? (
            <details className="group grid gap-2">
              <summary className="w-fit cursor-pointer rounded-sm text-[0.8125rem] text-muted-foreground underline decoration-border underline-offset-2 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
                {others.length} more {others.length === 1 ? "fact" : "facts"} the plan doesn’t cite
              </summary>
              <div className="pt-2.5">
                <FactList facts={others} sim={sim} prefix={prefix} />
              </div>
            </details>
          ) : null}
          {s.assumptions.length ? (
            <Detail title="What the AI assumed">
              <ul className="grid list-disc gap-1 pl-4 marker:text-muted-foreground">
                {s.assumptions.map((a) => (
                  <li key={a}>{a}</li>
                ))}
              </ul>
            </Detail>
          ) : null}
          {s.notes.length ? (
            <Detail title="Checks applied">
              <ul className="grid gap-1 text-[0.8125rem] leading-snug text-muted-foreground">
                {s.notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            </Detail>
          ) : null}
        </div>
      </div>

      <div className="grid gap-6 border-t border-dashed pt-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] lg:gap-10">
        <div className="grid content-start gap-4">
          <DetailGroup title="First contact" tag={s.edited.includes("email") || s.edited.includes("callToAction") ? <YoursTag /> : null} />
          <Detail title="Channel">
            <span className="flex items-start gap-1.5">
              <ChannelIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span>
                <span className="font-medium">{CHANNEL_LABELS[channel.channel]}</span>
                {channel.to ? <span className="break-all">: {channel.to}</span> : null}
                {channel.toFact ? <FactRefs ids={[channel.toFact]} prefix={prefix} /> : null}
                <span className="block text-[0.8125rem] text-muted-foreground">{channel.reason}</span>
              </span>
            </span>
          </Detail>
          <Detail title="Call to action">{s.callToAction}</Detail>
          <EmailDraft strategy={s} prefix={prefix} stored={stored} video={video} />
        </div>

        <div className="grid content-start gap-4">
          <DetailGroup title="Creative briefs" tag={<DraftTag />} note="Briefs for you to use or adapt. The personalized video below is made by Shlau Agency from your approved details, not from this script." />
          <Detail title="Image">
            <span className="flex items-start gap-1.5">
              <ImageIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="grid gap-1">
                <span>{s.imageBrief.concept}</span>
                {s.imageBrief.scene ? <span className="text-[0.8125rem] text-muted-foreground">Scene: {s.imageBrief.scene}</span> : null}
                {s.imageBrief.onImageText ? <span className="text-[0.8125rem] text-muted-foreground">Text on the image: “{s.imageBrief.onImageText}”</span> : null}
                {s.imageBrief.style ? <span className="text-[0.8125rem] text-muted-foreground">Style: {s.imageBrief.style}</span> : null}
                {s.imageBrief.avoid.length ? <span className="text-[0.8125rem] text-muted-foreground">Avoid: {s.imageBrief.avoid.join("; ")}</span> : null}
              </span>
            </span>
          </Detail>
          <Detail title={`Video script, ${videoSeconds(s.video.scenes)} seconds`}>
            <ol className="grid gap-2.5">
              {timeline(s.video.scenes).map(({ from, to, scene }) => (
                <li key={from} className="grid grid-cols-[3.75rem_minmax(0,1fr)] gap-x-2">
                  <span className="flex items-start gap-1 pt-px text-[0.75rem] whitespace-nowrap text-muted-foreground tabular-nums">
                    <Clapperboard className="mt-px size-3 shrink-0" aria-hidden="true" />
                    {from}–{to}s
                  </span>
                  <span className="grid gap-0.5">
                    <span className="text-[0.8125rem] text-muted-foreground">{scene.visual}</span>
                    {scene.voiceover ? <span>“{scene.voiceover}”</span> : null}
                  </span>
                </li>
              ))}
            </ol>
          </Detail>
        </div>
      </div>
    </div>
  )
}

function FactList({ facts, sim, prefix }: { facts: SalesStrategy["facts"]; sim: boolean; prefix: string }) {
  return (
    <ol className="grid gap-2.5">
      {facts.map((f) => (
        <li key={f.id} id={`${prefix}-${f.id}`} className="grid scroll-mt-24 grid-cols-[2rem_minmax(0,1fr)] gap-x-2 rounded-md target:bg-signal-soft">
          <span className="pt-px text-[0.75rem] font-medium text-muted-foreground tabular-nums">{f.id}</span>
          <span className="grid gap-0.5">
            <span className="text-[0.75rem] text-muted-foreground">
              {f.label}, {FACT_KIND_LABELS[f.kind].toLocaleLowerCase("en")}
            </span>
            <span className="break-words">{f.kind === "signal" ? `“${f.text}”` : f.text}</span>
            {f.source && f.label !== "Website" && f.label !== "Contact page" ? <SourceUrl url={f.source} simulated={sim} /> : null}
          </span>
        </li>
      ))}
    </ol>
  )
}

function EmailDraft({ strategy: s, prefix, stored, video }: { strategy: SalesStrategy; prefix: string; stored: StoredStrategy; video: StoredVideo | null }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`${s.email.subject}\n\n${s.email.body}`)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      setCopied(false)
    }
  }
  return (
    <div className="grid gap-1">
      <h3 className="text-[0.8125rem] font-medium text-muted-foreground">Email draft{s.language.code !== "en" ? `, in ${s.language.name}` : ""}</h3>
      <div className="grid overflow-hidden rounded-lg border bg-background">
        <dl className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-2 gap-y-1 border-b px-3 py-2 text-[0.8125rem]">
          <dt className="text-muted-foreground">To</dt>
          <dd className="min-w-0 break-all">
            {s.email.to ? (
              <>
                {s.email.to}
                {s.email.toFact ? <FactRefs ids={[s.email.toFact]} prefix={prefix} /> : null}
              </>
            ) : (
              <span className="text-muted-foreground">No verified address. Find one yourself, or use it on their contact page.</span>
            )}
          </dd>
          <dt className="text-muted-foreground">Subject</dt>
          <dd className="min-w-0 font-medium">{s.email.subject}</dd>
        </dl>
        <p className="px-3 py-3 leading-relaxed break-words whitespace-pre-wrap">{s.email.body}</p>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2">
          <span className="text-[0.75rem] text-muted-foreground">Copy it into your own email. Shlau Radar never sends it.</span>
          <Button type="button" variant="ghost" size="sm" onClick={copy} className="min-h-9">
            {copied ? <Check className="size-3.5" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
            {copied ? "Copied" : "Copy email"}
          </Button>
          <span aria-live="polite" className="sr-only">
            {copied ? "Email copied." : ""}
          </span>
        </div>
        {video?.status === "succeeded" && video.shareUrl ? <AddVideoLink stored={stored} video={video} inBody={s.email.body.includes(video.shareUrl)} /> : null}
      </div>
    </div>
  )
}

/** Puts the video's share link into the draft (saved as the rep's edit). Nothing is sent. */
function AddVideoLink({ stored, video, inBody }: { stored: StoredStrategy; video: StoredVideo; inBody: boolean }) {
  const [pending, start] = useTransition()
  const [message, setMessage] = useState<string | null>(null)
  const add = () =>
    start(async () => {
      setMessage(null)
      try {
        const r = await addVideoToEmailAction({ strategyId: stored.id, version: stored.version, assetId: video.id })
        if (!r.ok) setMessage(r.message)
      } catch {
        setMessage("Something went wrong. Reload the page and try again.")
      }
    })
  return (
    <div className="grid gap-1 border-t border-dashed px-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 text-[0.75rem] text-muted-foreground">
          {inBody ? "The email links to your video." : `Your video is ready. Add its share link${video.simulated ? " (a simulated placeholder)" : ""} to the email.`}
        </span>
        {inBody ? (
          <span className="inline-flex min-h-9 items-center gap-1.5 px-2.5 text-[0.8125rem] text-muted-foreground">
            <Check className="size-3.5" aria-hidden="true" />
            Video in email
          </span>
        ) : (
          <Button type="button" variant="ghost" size="sm" onClick={add} disabled={pending} className="min-h-9">
            {pending ? <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Link2 className="size-3.5" aria-hidden="true" />}
            {pending ? "Adding…" : "Add video to email"}
          </Button>
        )}
      </div>
      <span className="sr-only" aria-live="polite">{inBody ? "Video link added to the email." : ""}</span>
      {message ? (
        <p role="alert" className="text-[0.8125rem] text-destructive">
          {message}
        </p>
      ) : null}
    </div>
  )
}

function ClaimText({ claim, prefix }: { claim: Claim; prefix: string }) {
  return (
    <span>
      {claim.text}{" "}
      {claim.basis === "fact" ? <FactRefs ids={claim.facts} prefix={prefix} /> : claim.basis === "edited" ? <YoursTag inline /> : <AssumptionTag />}
    </span>
  )
}

function FactRefs({ ids, prefix }: { ids: string[]; prefix: string }) {
  return (
    <span className="ml-1 inline-flex flex-wrap gap-1 align-[0.1em]">
      {ids.map((id) => (
        <a
          key={id}
          href={`#${prefix}-${id}`}
          aria-label={`Fact ${id.slice(1)}`}
          className="inline-flex h-4 items-center rounded border border-foreground/25 px-1 text-[0.6875rem] leading-none text-foreground/80 tabular-nums no-underline outline-none hover:border-foreground/50 focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {id}
        </a>
      ))}
    </span>
  )
}

function AssumptionTag() {
  return (
    <span className="ml-1 inline-flex h-4 items-center gap-0.5 rounded bg-muted px-1 align-[0.1em] text-[0.6875rem] leading-none whitespace-nowrap text-muted-foreground">
      <Lightbulb className="size-2.5" aria-hidden="true" />
      AI assumption
    </span>
  )
}

function YoursTag({ inline = false }: { inline?: boolean }) {
  return (
    <span
      className={
        inline
          ? "ml-1 inline-flex h-4 items-center gap-0.5 rounded border border-signal/40 px-1 align-[0.1em] text-[0.6875rem] leading-none whitespace-nowrap text-foreground/80"
          : "inline-flex h-5 items-center gap-1 rounded-full border border-signal/40 px-1.5 text-[0.6875rem] text-foreground/80"
      }
    >
      <PenLine className={inline ? "size-2.5" : "size-3"} aria-hidden="true" />
      Your words
    </span>
  )
}

function FactsTag() {
  return (
    <span className="inline-flex h-5 items-center gap-1 rounded-full border border-foreground/25 px-1.5 text-[0.6875rem] text-foreground/80">
      <BadgeCheck className="size-3" aria-hidden="true" />
      Verified
    </span>
  )
}

function DraftTag() {
  return (
    <span className="inline-flex h-5 items-center rounded-full border border-dashed border-foreground/25 px-1.5 text-[0.6875rem] text-muted-foreground">
      Not produced
    </span>
  )
}

/* ----------------------------------------------------------------- edit */

const TEXTAREA =
  "w-full min-w-0 resize-y rounded-lg border border-input bg-transparent px-3 py-2 text-base leading-snug outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30"

function EditPlan({ stored, strategy: s, onDone }: { stored: StoredStrategy; strategy: SalesStrategy; onDone: () => void }) {
  const [state, action, pending] = useActionState<EditState, FormData>(async (prev, formData) => {
    const result = await editStrategyAction(prev, formData)
    if (result.status === "saved") onDone()
    return result
  }, { status: "idle" })
  const err = state.errors ?? {}
  const id = (name: string) => `edit-${stored.id.slice(0, 8)}-${name}`

  return (
    <form action={action} className="grid gap-5" aria-label="Edit the outreach plan">
      <input type="hidden" name="id" value={stored.id} />
      <input type="hidden" name="version" value={stored.version} />
      <p className="text-[0.8125rem] text-muted-foreground">What you change is marked as your words. The facts and the AI’s reasoning stay as they were.</p>
      {state.status === "error" && state.message ? (
        <p role="alert" className="text-[0.8125rem] text-destructive">
          {state.message}
        </p>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] lg:gap-10">
        <div className="grid content-start gap-4">
          <Field id={id("angle")} label="Sales angle" error={err.angle}>
            <textarea id={id("angle")} name="angle" defaultValue={s.angle.text} rows={2} maxLength={STRATEGY_LIMITS.claim} aria-invalid={err.angle ? true : undefined} className={TEXTAREA} />
          </Field>
          <Field id={id("value")} label="Value proposition" error={err.valueProposition}>
            <textarea id={id("value")} name="valueProposition" defaultValue={s.valueProposition.text} rows={2} maxLength={STRATEGY_LIMITS.claim} aria-invalid={err.valueProposition ? true : undefined} className={TEXTAREA} />
          </Field>
          <Field id={id("cta")} label="Call to action" error={err.callToAction}>
            <Input id={id("cta")} name="callToAction" defaultValue={s.callToAction} maxLength={STRATEGY_LIMITS.callToAction} aria-invalid={err.callToAction ? true : undefined} className="h-10 px-3 sm:h-9" />
          </Field>
          <Field id={id("subject")} label="Email subject" error={err.emailSubject}>
            <Input id={id("subject")} name="emailSubject" defaultValue={s.email.subject} maxLength={STRATEGY_LIMITS.subject} aria-invalid={err.emailSubject ? true : undefined} className="h-10 px-3 sm:h-9" />
          </Field>
          <Field id={id("body")} label="Email" error={err.emailBody}>
            <textarea id={id("body")} name="emailBody" defaultValue={s.email.body} rows={12} maxLength={STRATEGY_LIMITS.body} aria-invalid={err.emailBody ? true : undefined} className={TEXTAREA} />
          </Field>
        </div>

        <div className="grid content-start gap-4">
          <Field id={id("concept")} label="Image concept" error={err.imageConcept}>
            <textarea id={id("concept")} name="imageConcept" defaultValue={s.imageBrief.concept} rows={2} maxLength={STRATEGY_LIMITS.imageField} aria-invalid={err.imageConcept ? true : undefined} className={TEXTAREA} />
          </Field>
          <Field id={id("scene")} label="Image scene" error={err.imageScene}>
            <textarea id={id("scene")} name="imageScene" defaultValue={s.imageBrief.scene} rows={2} maxLength={STRATEGY_LIMITS.imageField} className={TEXTAREA} />
          </Field>
          <Field id={id("text")} label="Text on the image" error={err.imageText}>
            <Input id={id("text")} name="imageText" defaultValue={s.imageBrief.onImageText} maxLength={STRATEGY_LIMITS.onImageText} className="h-10 px-3 sm:h-9" />
          </Field>
          <Field id={id("style")} label="Image style" error={err.imageStyle}>
            <Input id={id("style")} name="imageStyle" defaultValue={s.imageBrief.style} maxLength={STRATEGY_LIMITS.imageField} className="h-10 px-3 sm:h-9" />
          </Field>
          <fieldset className="grid gap-3">
            <legend className="mb-1 text-[0.8125rem] font-medium text-muted-foreground">Video script, {videoSeconds(s.video.scenes)} seconds</legend>
            {timeline(s.video.scenes).map(({ from, to, scene }, i) => (
              <div key={from} className="grid gap-1.5 rounded-lg border border-dashed p-3">
                <span className="text-[0.75rem] text-muted-foreground tabular-nums">
                  Scene {i + 1}, {from}–{to}s
                </span>
                <Input name="sceneVisual" defaultValue={scene.visual} maxLength={STRATEGY_LIMITS.visual} aria-label={`Scene ${i + 1}: what it shows`} className="h-10 px-3 sm:h-9" />
                <textarea name="sceneVoiceover" defaultValue={scene.voiceover} rows={2} maxLength={STRATEGY_LIMITS.voiceover} aria-label={`Scene ${i + 1}: what is said`} className={TEXTAREA} />
              </div>
            ))}
            {err.sceneVisual ? <p className="text-[0.8125rem] text-destructive">{err.sceneVisual}</p> : null}
          </fieldset>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={pending} className="min-h-9">
          {pending ? <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}
          {pending ? "Saving…" : "Save changes"}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onDone} disabled={pending} className="min-h-9">
          Cancel
        </Button>
      </div>
    </form>
  )
}

function Field({ id, label, error, children }: { id: string; label: string; error?: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="text-[0.8125rem] font-medium text-muted-foreground">
        {label}
      </label>
      {children}
      {error ? <p className="text-[0.8125rem] text-destructive">{error}</p> : null}
    </div>
  )
}

/* ------------------------------------------------------------------ util */

function timeline(scenes: SalesStrategy["video"]["scenes"]) {
  let t = 0
  return scenes.map((scene) => {
    const from = t
    t += scene.seconds
    return { from, to: t, scene }
  })
}

function formatWhen(iso: string) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return "earlier"
  return d.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC"
}
