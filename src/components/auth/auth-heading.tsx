export function AuthHeading({ title, description }: { title: string; description?: React.ReactNode }) {
  return (
    <div className="mb-8 grid gap-2">
      <h1 className="text-[1.625rem] leading-tight font-semibold tracking-[-0.02em]">{title}</h1>
      {description ? <p className="text-[0.9375rem] leading-relaxed text-muted-foreground">{description}</p> : null}
    </div>
  )
}

export function FormSkeleton({ fields = 2 }: { fields?: number }) {
  return (
    <div className="grid gap-5" aria-hidden="true">
      {Array.from({ length: fields }, (_, i) => (
        <div key={i} className="grid gap-2">
          <div className="h-4 w-20 rounded bg-muted" />
          <div className="h-11 rounded-lg border bg-muted/40 sm:h-10" />
        </div>
      ))}
      <div className="h-11 rounded-lg bg-muted sm:h-10" />
    </div>
  )
}
