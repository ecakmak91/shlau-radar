import type { Metadata } from "next"
import { Suspense } from "react"

import { StepBody, StepHeading, StepSkeleton } from "../step-page"

export const metadata: Metadata = { title: "Your territory" }

export default function Page() {
  return (
    <>
      <StepHeading step="territory" />
      <Suspense fallback={<StepSkeleton step="territory" />}>
        <StepBody step="territory" />
      </Suspense>
    </>
  )
}
