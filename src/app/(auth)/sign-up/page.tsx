import type { Metadata } from "next"

import { AuthHeading } from "@/components/auth/auth-heading"
import { DemoAccess } from "@/components/auth/demo-access"
import { SignUpForm } from "./sign-up-form"

export const metadata: Metadata = { title: "Create account" }

export default function SignUpPage() {
  return (
    <>
      <AuthHeading
        title="Create your account"
        description="Set up your territory and find your first qualified leads."
      />
      <SignUpForm />
      <p className="mt-6 text-[0.8125rem] leading-relaxed text-muted-foreground">
        This is a hackathon demo. Every feature runs on simulated data: it costs nothing and contacts no businesses. You’ll get one email to
        verify your address.
      </p>
      <DemoAccess />
    </>
  )
}
