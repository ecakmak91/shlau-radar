"use client"

import { useEffect, useId, useRef, useState, useTransition } from "react"
import { useFormStatus } from "react-dom"
import { CircleAlert, CircleCheck, Eye, EyeOff, Loader2, Info } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { cn } from "@/lib/utils"

/** After a failed submit, move focus to the first invalid field (WCAG 3.3.1). */
export function useFocusFirstError(state: { status: string; fieldErrors?: object }) {
  const ref = useRef<HTMLFormElement>(null)
  useEffect(() => {
    if (state.status !== "error" || !state.fieldErrors) return
    ref.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
  }, [state])
  return ref
}

/** A labelled field with helper text and an error tied to the input for screen readers. */
export function Field({
  label,
  name,
  error,
  hint,
  aside,
  className,
  ...inputProps
}: React.ComponentProps<"input"> & {
  label: string
  name: string
  error?: string
  hint?: string
  aside?: React.ReactNode
}) {
  const id = useId()
  const hintId = hint && !error ? `${id}-hint` : undefined
  const errorId = error ? `${id}-error` : undefined
  return (
    <div className={cn("grid gap-2", className)}>
      <div className="flex items-baseline justify-between gap-4">
        <Label htmlFor={id}>{label}</Label>
        {aside}
      </div>
      {inputProps.type === "password" ? (
        <PasswordInput
          id={id}
          name={name}
          invalid={Boolean(error)}
          describedBy={[errorId, hintId]}
          {...inputProps}
        />
      ) : (
        <Input
          id={id}
          name={name}
          aria-invalid={error ? true : undefined}
          aria-describedby={[errorId, hintId].filter(Boolean).join(" ") || undefined}
          className="h-11 px-3 sm:h-10"
          {...inputProps}
        />
      )}
      {error ? (
        <p id={errorId} className="text-[0.8125rem] text-destructive">
          {error}
        </p>
      ) : hint ? (
        <p id={hintId} className="text-[0.8125rem] text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  )
}

function PasswordInput({
  invalid,
  describedBy,
  ...props
}: React.ComponentProps<"input"> & { invalid: boolean; describedBy: (string | undefined)[] }) {
  const [visible, setVisible] = useState(false)
  return (
    <div className="relative">
      <Input
        {...props}
        type={visible ? "text" : "password"}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy.filter(Boolean).join(" ") || undefined}
        className="h-11 pr-11 pl-3 sm:h-10"
      />
      <button
        type="button"
        onClick={() => setVisible((v) => !v)}
        aria-label={visible ? "Hide password" : "Show password"}
        aria-pressed={visible}
        className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-lg text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {visible ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </button>
    </div>
  )
}

export function SubmitButton({
  children,
  pendingLabel,
  className,
  pending: pendingProp,
}: {
  children: React.ReactNode
  pendingLabel: string
  className?: string
  /** For forms submitted through a transition, where useFormStatus can't see the request. */
  pending?: boolean
}) {
  const status = useFormStatus()
  const pending = pendingProp ?? status.pending
  return (
    <Button type="submit" size="xl" className={cn("w-full", className)} disabled={pending} aria-disabled={pending}>
      {pending ? (
        <>
          <Loader2 className="animate-spin" aria-hidden="true" />
          {pendingLabel}
        </>
      ) : (
        children
      )}
    </Button>
  )
}

/**
 * Submits a form to a server action inside a transition instead of through the
 * form's `action` prop. React resets a form after an `action` submission, which
 * puts controlled radios and checkboxes back to their first-rendered state; this
 * keeps every field as the user left it, which matters after a validation error.
 */
export function useActionSubmit(formAction: (formData: FormData) => void) {
  const [, startTransition] = useTransition()
  return (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const formData = new FormData(event.currentTarget)
    startTransition(() => formAction(formData))
  }
}

/** Form-level message. Announced politely; errors assertively. */
export function FormMessage({ tone, children }: { tone: "error" | "success" | "info"; children: React.ReactNode }) {
  const Icon = tone === "error" ? CircleAlert : tone === "info" ? Info : CircleCheck
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={cn(
        "flex gap-2.5 rounded-lg border px-3 py-2.5 text-sm leading-snug",
        tone === "error" && "border-destructive/30 bg-destructive/5 text-destructive",
        tone === "success" && "border-signal/30 bg-signal-soft text-foreground",
        tone === "info" && "border-border bg-muted text-foreground",
      )}
    >
      <Icon
        className={cn("mt-px size-4 shrink-0", tone === "success" && "text-signal", tone === "info" && "text-muted-foreground")}
        aria-hidden="true"
      />
      <p>{children}</p>
    </div>
  )
}
