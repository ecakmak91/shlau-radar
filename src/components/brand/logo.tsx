import { cn } from "@/lib/utils"

/** The mark: a search radius around a point, with one plotted lead. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={cn("size-6 shrink-0", className)}
    >
      <circle cx="12" cy="12" r="10.25" stroke="currentColor" strokeWidth="1.5" opacity="0.35" />
      <circle cx="12" cy="12" r="5.75" stroke="currentColor" strokeWidth="1.5" />
      <circle cx="12" cy="12" r="1.75" fill="currentColor" />
      <circle cx="18.4" cy="6.6" r="2" className="fill-signal" />
    </svg>
  )
}

export function Logo({ className, wordmarkClassName }: { className?: string; wordmarkClassName?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2 text-foreground", className)}>
      <LogoMark />
      <span className={cn("text-[0.9375rem] font-semibold tracking-[-0.01em] whitespace-nowrap", wordmarkClassName)}>
        Shlau Radar
      </span>
    </span>
  )
}
