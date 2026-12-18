import Link from "next/link"
import { LogOut } from "lucide-react"

import { Logo } from "@/components/brand/logo"
import { TerritoryMap } from "@/components/brand/territory-map"
import { ThemeToggle } from "@/components/theme-toggle"
import { Button } from "@/components/ui/button"
import { signOutAction } from "@/lib/auth/actions"
import { StepProgress } from "./step-progress"

export default function OnboardingLayout({ children }: LayoutProps<"/onboarding">) {
  return (
    <div className="grid min-h-dvh flex-1 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
      <div className="flex flex-col px-5 pt-4 pb-10 sm:px-10 sm:pt-6">
        <header className="flex items-center justify-between gap-4">
          <Link href="/dashboard" className="-m-1 rounded-md p-1 outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
            <Logo />
          </Link>
          <div className="flex items-center gap-1">
            <ThemeToggle />
            <form action={signOutAction}>
              <Button type="submit" variant="ghost" className="h-10 text-muted-foreground sm:h-9">
                <LogOut aria-hidden="true" />
                Sign out
              </Button>
            </form>
          </div>
        </header>

        <main id="main" className="flex flex-1 justify-center pt-8 sm:pt-14">
          <div className="w-full max-w-[30rem]">
            <StepProgress />
            {children}
          </div>
        </main>
      </div>

      <aside
        aria-label="What Shlau Radar does"
        className="hidden items-center justify-center border-l bg-muted/60 px-12 py-16 lg:sticky lg:top-0 lg:flex lg:h-dvh"
      >
        <TerritoryMap />
      </aside>
    </div>
  )
}
