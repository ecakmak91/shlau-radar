import type { Metadata } from "next"

import { AuthHeading } from "@/components/auth/auth-heading"
import { ForgotPasswordForm } from "./forgot-password-form"

export const metadata: Metadata = { title: "Reset password" }

export default function ForgotPasswordPage() {
  return (
    <>
      <AuthHeading
        title="Reset your password"
        description="Enter the email you sign in with. We’ll send you a link to choose a new password."
      />
      <ForgotPasswordForm />
    </>
  )
}
