import type { Metadata } from "next"
import { Suspense } from "react"

import { StepBody, StepHeading, StepSkeleton } from "../step-page"

export const metadata: Metadata = { title: "Your business" }

export default function Page() {
  return (
    <>
      <StepHeading step="business" />
      <Suspense fallback={<StepSkeleton step="business" />}>
        <StepBody step="business" />
      </Suspense>
    </>
  )
}
