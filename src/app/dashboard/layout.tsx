import Link from "next/link"
import { Suspense } from "react"

import { Logo } from "@/components/brand/logo"
import { ThemeToggle } from "@/components/theme-toggle"
import { MainNav } from "./main-nav"
import { UserMenu } from "./user-menu"
import { getCurrentUser } from "@/lib/auth/session"
import { liveAccountEmail } from "@/lib/live-access"

export default function DashboardLayout({ children }: LayoutProps<"/dashboard">) {
  return (
    <div className="flex min-h-dvh flex-1 flex-col">
      <header className="sticky top-0 z-20 border-b bg-background/95 backdrop-blur-[2px] supports-[backdrop-filter]:bg-background/85">
        <div className="mx-auto flex h-14 w-full max-w-6xl items-center gap-3 px-4 sm:gap-6 sm:px-6">
          <Link
            href="/dashboard"
            className="-m-1 rounded-md p-1 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <Logo wordmarkClassName="max-sm:sr-only" />
          </Link>
          <MainNav />
          <div className="ml-auto flex items-center gap-1">
            <ThemeToggle />
            <Suspense fallback={<div className="size-9 rounded-full bg-muted" aria-hidden="true" />}>
              <HeaderUser />
            </Suspense>
          </div>
        </div>
      </header>
      <Suspense fallback={null}>
        <DemoNotice />
      </Suspense>
      <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6 sm:py-12">
        {children}
      </main>
    </div>
  )
}

async function HeaderUser() {
  const user = await getCurrentUser()
  if (!user) return null
  return <UserMenu name={user.name} email={user.email} />
}

/**
 * Says plainly, on every page, that this is a demo: for everyone not on the
 * live list (judges and visitors included), every feature runs on sample
 * data, costs nothing and contacts no one.
 */
async function DemoNotice() {
  if (await liveAccountEmail()) return null
  return (
    <div role="note" className="border-b bg-muted/60">
      <p className="mx-auto w-full max-w-6xl px-4 py-2 text-[0.8125rem] text-muted-foreground sm:px-6">
        <span className="font-medium text-foreground">Demo mode.</span> Business analysis, lead scans, research, outreach plans and videos use
        simulated data. Nothing here costs money, and no business is contacted.
      </p>
    </div>
  )
}
