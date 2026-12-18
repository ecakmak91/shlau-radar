import type { StepKey } from "./validation"

/** The onboarding wizard's three steps, in order. */
export const ONBOARDING_STEPS: { key: StepKey; href: string; title: string }[] = [
  { key: "business", href: "/onboarding/business", title: "Your business" },
  { key: "territory", href: "/onboarding/territory", title: "Your territory" },
]
