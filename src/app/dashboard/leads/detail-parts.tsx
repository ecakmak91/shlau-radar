import { FlaskConical, Lightbulb } from "lucide-react"

/* Small building blocks shared by a lead's details and its website research. */

export function DetailGroup({ title, tag, note }: { title: string; tag: React.ReactNode; note?: string }) {
  return (
    <div className="grid gap-1 border-b pb-2">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        {tag}
      </div>
      {note ? <p className="text-[0.75rem] leading-snug text-muted-foreground">{note}</p> : null}
    </div>
  )
}

export function InferredTag() {
  return (
    <span className="inline-flex h-5 items-center gap-1 rounded-full bg-muted px-1.5 text-[0.6875rem] text-muted-foreground">
      <Lightbulb className="size-3" aria-hidden="true" />
      Inferred
    </span>
  )
}

export function Detail({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1">
      <h3 className="text-[0.8125rem] font-medium text-muted-foreground">{title}</h3>
      <div className="leading-relaxed">{children}</div>
    </div>
  )
}

export function SimulatedTag() {
  return (
    <span className="inline-flex h-5 items-center gap-1 rounded-full border border-dashed border-foreground/25 px-1.5 text-[0.6875rem] text-muted-foreground">
      <FlaskConical className="size-3" aria-hidden="true" />
      Simulated
    </span>
  )
}

/** Simulated URLs are shown, not linked: they're invented and lead nowhere. */
export function SourceUrl({ url, simulated }: { url: string; simulated: boolean }) {
  const label = url.replace(/^https?:\/\//, "").replace(/\/$/, "")
  if (simulated) {
    return (
      <span className="text-[0.8125rem] break-all text-muted-foreground" title="Simulated address, not a real page">
        {label}
      </span>
    )
  }
  return (
    <a href={url} target="_blank" rel="noopener noreferrer nofollow" className="text-[0.8125rem] break-all underline decoration-border underline-offset-2 outline-none hover:decoration-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
      {label}
    </a>
  )
}
