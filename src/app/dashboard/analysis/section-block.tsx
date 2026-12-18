"use client"

import { useActionState, useEffect, useId, useRef, useState } from "react"
import { BadgeCheck, Pencil, Plus, X } from "lucide-react"

import { FormMessage, SubmitButton, useActionSubmit } from "@/components/auth/form-parts"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { correctSectionAction, type CorrectionState } from "@/lib/analysis/actions"
import { type AnalysisItem, type Confidence, LIMITS, type SectionKey, SECTIONS } from "@/lib/analysis/schema"
import { cn } from "@/lib/utils"

const initial: CorrectionState = { status: "idle" }

/**
 * One section of the analysis: the findings, and an editor to correct them.
 * `variant="lead"` is the company description, set larger.
 */
export function SectionBlock({
  section,
  items,
  version,
  variant = "default",
}: {
  section: SectionKey
  items: AnalysisItem[]
  version: number
  variant?: "default" | "lead"
}) {
  const meta = SECTIONS[section]
  const [editing, setEditing] = useState(false)
  const editRef = useRef<HTMLButtonElement>(null)
  const headingId = useId()

  return (
    <div className="grid content-start gap-3" aria-labelledby={headingId} role="group">
      <div className="flex items-center justify-between gap-3">
        <h3 id={headingId} className="text-[0.8125rem] font-medium text-muted-foreground">
          {meta.title}
          {meta.kind === "list" ? <span className="ml-1.5 tabular-nums">{items.length}</span> : null}
        </h3>
        {!editing ? (
          <Button
            ref={editRef}
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setEditing(true)}
            aria-label={`Correct ${meta.title.toLocaleLowerCase("en")}`}
            className="-my-1.5 -mr-2 h-9 px-2 text-muted-foreground sm:h-8"
          >
            <Pencil aria-hidden="true" />
            <span className="max-sm:sr-only">Correct</span>
          </Button>
        ) : null}
      </div>

      {editing ? (
        <SectionEditor
          section={section}
          items={items}
          version={version}
          onDone={() => {
            setEditing(false)
            requestAnimationFrame(() => editRef.current?.focus())
          }}
        />
      ) : items.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing found. Use Correct to add your own.</p>
      ) : meta.kind === "single" ? (
        <Finding item={items[0]} lead={variant === "lead"} />
      ) : (
        <ul className="grid divide-y">
          {items.map((item) => (
            <li key={item.text} className="py-2.5 first:pt-0 last:pb-0">
              <Finding item={item} />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function Finding({ item, lead = false }: { item: AnalysisItem; lead?: boolean }) {
  return (
    <div className="grid gap-1">
      <div className="flex items-start justify-between gap-3">
        <p className={cn("min-w-0 break-words", lead ? "text-[0.9375rem] leading-relaxed" : "text-sm font-medium")}>
          {item.text}
        </p>
        {!lead ? <ConfidenceTag level={item.confidence} /> : null}
      </div>
      {item.detail ? <p className="text-[0.8125rem] leading-snug text-muted-foreground">{item.detail}</p> : null}
      {item.evidence ? (
        <blockquote className="border-l-2 border-border pl-2.5 text-[0.8125rem] leading-snug text-muted-foreground">
          <span className="sr-only">Quote from the page: </span>“{item.evidence}”
        </blockquote>
      ) : null}
      {lead || item.source ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {lead ? <ConfidenceTag level={item.confidence} /> : null}
          {item.source ? <SourceLink url={item.source} /> : null}
        </div>
      ) : null}
    </div>
  )
}

const CONFIDENCE: Record<Confidence, { label: string; bars: number }> = {
  high: { label: "High", bars: 3 },
  medium: { label: "Medium", bars: 2 },
  low: { label: "Low", bars: 1 },
  confirmed: { label: "Confirmed", bars: 3 },
}

/** Confidence as a three-bar meter and a word, so it doesn't rely on color. */
export function ConfidenceTag({ level }: { level: Confidence }) {
  const { label, bars } = CONFIDENCE[level]
  if (level === "confirmed") {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 text-[0.75rem] text-signal" title="Confirmed by you">
        <BadgeCheck className="size-3.5" aria-hidden="true" />
        {label}
      </span>
    )
  }
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-[0.75rem] text-muted-foreground" title={`${label} confidence`}>
      <span className="flex items-end gap-[2px]" aria-hidden="true">
        {[1, 2, 3].map((n) => (
          <span
            key={n}
            className={cn("w-[3px] rounded-[1px]", n <= bars ? "bg-foreground/70" : "bg-border")}
            style={{ height: 4 + n * 2.5 }}
          />
        ))}
      </span>
      {label}
      <span className="sr-only"> confidence</span>
    </span>
  )
}

function SourceLink({ url }: { url: string }) {
  let label = url
  try {
    const u = new URL(url)
    label = u.pathname === "/" ? u.hostname : u.pathname
  } catch {}
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className="max-w-full truncate text-[0.75rem] text-muted-foreground underline decoration-border underline-offset-2 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <span className="sr-only">Source: </span>
      {label}
    </a>
  )
}

type Row = { key: number; origin: number; text: string; detail: string }

function SectionEditor({
  section,
  items,
  version,
  onDone,
}: {
  section: SectionKey
  items: AnalysisItem[]
  version: number
  onDone: () => void
}) {
  const meta = SECTIONS[section]
  const [state, formAction, pending] = useActionState(correctSectionAction, initial)
  const submit = useActionSubmit(formAction)
  const nextKey = useRef(items.length)
  const formRef = useRef<HTMLFormElement>(null)
  const [rows, setRows] = useState<Row[]>(() =>
    items.map((item, i) => ({ key: i, origin: i, text: item.text, detail: item.detail ?? "" })),
  )

  // Focus the first field on open, and the first invalid row after a failed save.
  useEffect(() => {
    formRef.current?.querySelector<HTMLElement>('[name="text"]')?.focus()
  }, [])
  const onDoneRef = useRef(onDone)
  useEffect(() => {
    onDoneRef.current = onDone
  })
  // Runs once per server answer (a new state object), not on every render.
  useEffect(() => {
    if (state.status === "success") onDoneRef.current()
    if (state.status === "error") formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
  }, [state])

  const update = (key: number, patch: Partial<Row>) =>
    setRows((list) => list.map((r) => (r.key === key ? { ...r, ...patch } : r)))

  function addRow() {
    const key = nextKey.current++
    setRows((list) => [...list, { key, origin: -1, text: "", detail: "" }])
    requestAnimationFrame(() => formRef.current?.querySelector<HTMLInputElement>(`[data-row="${key}"]`)?.focus())
  }

  const multiline = section === "companyDescription"

  return (
    <form
      ref={formRef}
      onSubmit={submit}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault()
          onDone()
        }
      }}
      noValidate
      className="grid gap-3"
    >
      <input type="hidden" name="section" value={section} />
      <input type="hidden" name="version" value={version} />
      {state.status === "error" && state.message ? <FormMessage tone="error">{state.message}</FormMessage> : null}

      <ul className="grid gap-3">
        {rows.map((row, index) => {
          const error = state.rowErrors?.[index]
          return (
            <li key={row.key} className="grid gap-1.5">
              <input type="hidden" name="origin" value={row.origin} />
              <div className="flex gap-2">
                <div className="grid min-w-0 flex-1 gap-1.5">
                  {multiline ? (
                    <textarea
                      name="text"
                      data-row={row.key}
                      value={row.text}
                      onChange={(e) => update(row.key, { text: e.target.value })}
                      rows={4}
                      maxLength={meta.textMax}
                      aria-label={meta.textLabel}
                      aria-invalid={error ? true : undefined}
                      className={TEXTAREA}
                    />
                  ) : (
                    <Input
                      name="text"
                      data-row={row.key}
                      value={row.text}
                      onChange={(e) => update(row.key, { text: e.target.value })}
                      maxLength={meta.textMax}
                      aria-label={meta.kind === "list" ? `${meta.textLabel} ${index + 1}` : meta.textLabel}
                      aria-invalid={error ? true : undefined}
                      className="h-10 px-3 sm:h-9"
                    />
                  )}
                  {meta.detailLabel ? (
                    <textarea
                      name="detail"
                      value={row.detail}
                      onChange={(e) => update(row.key, { detail: e.target.value })}
                      rows={2}
                      maxLength={LIMITS.detail}
                      placeholder={`${meta.detailLabel}…`}
                      aria-label={`${meta.detailLabel}${meta.kind === "list" ? ` ${index + 1}` : ""}`}
                      className={TEXTAREA}
                    />
                  ) : (
                    <input type="hidden" name="detail" value="" />
                  )}
                </div>
                {meta.kind === "list" ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => setRows((list) => list.filter((r) => r.key !== row.key))}
                    aria-label={`Remove ${row.text || `row ${index + 1}`}`}
                    className="size-10 shrink-0 text-muted-foreground sm:size-9"
                  >
                    <X aria-hidden="true" />
                  </Button>
                ) : null}
              </div>
              {error ? <p className="text-[0.8125rem] text-destructive">{error}</p> : null}
            </li>
          )
        })}
      </ul>

      {meta.kind === "list" && rows.length < LIMITS.items ? (
        <Button type="button" variant="outline" size="sm" onClick={addRow} className="h-9 w-fit sm:h-8">
          <Plus aria-hidden="true" />
          Add
        </Button>
      ) : null}

      <div className="flex items-center justify-end gap-2 pt-1">
        <Button type="button" variant="ghost" size="sm" onClick={onDone} className="h-9 sm:h-8">
          Cancel
        </Button>
        <SubmitButton pending={pending} pendingLabel="Saving…" className="h-9 w-auto px-3 text-sm sm:h-8">
          Save
        </SubmitButton>
      </div>
    </form>
  )
}

const TEXTAREA =
  "w-full min-w-0 resize-y rounded-lg border border-input bg-transparent px-3 py-2 text-base leading-snug outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30"
