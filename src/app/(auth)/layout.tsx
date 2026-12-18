import Link from "next/link"

import { Logo } from "@/components/brand/logo"
import { TerritoryMap } from "@/components/brand/territory-map"
import { ThemeToggle } from "@/components/theme-toggle"

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid min-h-dvh flex-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
      <div className="flex flex-col px-5 pt-4 pb-8 sm:px-10 sm:pt-6">
        <header className="flex items-center justify-between">
          <Link href="/" className="-m-1 rounded-md p-1 outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
            <Logo />
          </Link>
          <ThemeToggle />
        </header>

        <main id="main" className="flex flex-1 items-start justify-center pt-10 sm:items-center sm:pt-0">
          <div className="w-full max-w-[23rem]">{children}</div>
        </main>
      </div>

      <aside
        aria-label="What Shlau Radar does"
        className="hidden items-center justify-center border-l bg-muted/60 px-12 py-16 lg:flex"
      >
        <TerritoryMap />
      </aside>
    </div>
  )
}
