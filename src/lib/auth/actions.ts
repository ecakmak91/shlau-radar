"use server"

import { cookies, headers } from "next/headers"
import { redirect } from "next/navigation"

import { authPost, SESSION_COOKIE_NAMES, sessionCookieFrom } from "@/lib/auth/backend-auth"
import { DEMO_EMAIL_DOMAIN, isDemoEmail } from "@/lib/demo/identity"
import { getAppControls, peekGuard, SIGNUPS_PAUSED, takeGuard } from "@/lib/guard"
import type { GuardAction } from "@/lib/guard/policy"
import {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  type FieldErrors,
  type FormState,
} from "@/lib/auth/form-state"

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function text(formData: FormData, key: string) {
  const value = formData.get(key)
  return typeof value === "string" ? value.trim() : ""
}

function rawText(formData: FormData, key: string) {
  const value = formData.get(key)
  return typeof value === "string" ? value : ""
}

/** Only same-site paths; never `//host` or absolute URLs. */
function safeNext(value: string | null | undefined) {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) {
    return "/dashboard"
  }
  return value
}

/** The app's own origin, for links in auth emails. The backend refuses untrusted origins. */
async function appOrigin() {
  const h = await headers()
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000"
  const proto =
    h.get("x-forwarded-proto") ??
    (host.startsWith("localhost") || host.startsWith("127.0.0.1") ? "http" : "https")
  return `${proto}://${host}`
}

function checkEmail(email: string, errors: FieldErrors) {
  if (!email) errors.email = "Enter your work email."
  else if (!EMAIL_PATTERN.test(email)) errors.email = "Enter an email address like name@company.com."
}

function checkNewPassword(password: string, errors: FieldErrors) {
  if (password.length < MIN_PASSWORD_LENGTH) {
    errors.password = `Use at least ${MIN_PASSWORD_LENGTH} characters.`
  } else if (password.length > MAX_PASSWORD_LENGTH) {
    errors.password = `Use at most ${MAX_PASSWORD_LENGTH} characters.`
  }
}

/**
 * The app's own limits on auth requests, before the backend is asked. The
 * backend limits per client address, but every request reaches it from this
 * server's address, so these limits (per email, per client address and
 * app-wide, kept in the database) are what stop guessing and email floods.
 */
async function authGuard(action: GuardAction, email?: string): Promise<string | null> {
  const outcome = await takeGuard(action, { email, failOpen: action === "sign-in" })
  return outcome.ok ? null : outcome.message
}

function networkOrGeneric(code: string | null) {
  if (code === "NETWORK_ERROR") return "Can’t reach the sign-in service. Check that the backend is running, then try again."
  if (code === "over_request_rate_limit" || code === "HTTP_429")
    return "Too many attempts. Wait a minute, then try again."
  return "Something went wrong on our side. Try again in a moment."
}

// ---------------------------------------------------------------------------
// Sign in
// ---------------------------------------------------------------------------

export async function signInAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const email = text(formData, "email").toLowerCase()
  const password = rawText(formData, "password")
  const next = safeNext(text(formData, "next"))

  const fieldErrors: FieldErrors = {}
  checkEmail(email, fieldErrors)
  if (!password) fieldErrors.password = "Enter your password."
  if (Object.keys(fieldErrors).length) {
    return { status: "error", fieldErrors, values: { email } }
  }

  const limited = await authGuard("sign-in", email)
  if (limited) return { status: "error", message: limited, values: { email } }

  // A sign-in refused as unverified makes the backend send the link again.
  // An address that already had today's resend is refused here, so repeated
  // sign-ins can't spend the app's email allowance.
  const resent = await peekGuard("unverified-sign-in", { email, failOpen: true })
  if (!resent.ok) {
    return {
      status: "error",
      message: `Verify your email before signing in, using the link we sent to ${email}. Check your spam folder; a new link can be sent tomorrow.`,
      values: { email },
    }
  }

  const result = await authPost("/sign-in/email", { email, password })

  if (!result.ok) {
    if (result.code === "EMAIL_NOT_VERIFIED") {
      await takeGuard("unverified-sign-in", { email, failOpen: true })
      await takeGuard("auth-email", { failOpen: true })
      return {
        status: "error",
        message: `Verify your email before signing in. We sent a new link to ${email}.`,
        values: { email },
      }
    }
    if (result.code === "INVALID_EMAIL_OR_PASSWORD" || result.status === 401) {
      return {
        status: "error",
        message: "That email and password don’t match. Check both, or reset your password.",
        values: { email },
      }
    }
    return { status: "error", message: networkOrGeneric(result.code), values: { email } }
  }

  const session = sessionCookieFrom(result.setCookies)
  if (!session) {
    return { status: "error", message: networkOrGeneric(null), values: { email } }
  }
  const store = await cookies()
  store.set(session.name, session.value, session.options)

  redirect(next)
}

// ---------------------------------------------------------------------------
// Sign up (email verification required by amplify.jsonc)
// ---------------------------------------------------------------------------

export async function signUpAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const name = text(formData, "name")
  const email = text(formData, "email").toLowerCase()
  const password = rawText(formData, "password")

  const fieldErrors: FieldErrors = {}
  if (!name) fieldErrors.name = "Enter your name."
  else if (name.length > 120) fieldErrors.name = "Use 120 characters or fewer."
  checkEmail(email, fieldErrors)
  checkNewPassword(password, fieldErrors)
  if (Object.keys(fieldErrors).length) {
    return { status: "error", fieldErrors, values: { name, email } }
  }

  if (isDemoEmail(email)) {
    return { status: "error", fieldErrors: { email: `Addresses at ${DEMO_EMAIL_DOMAIN} are reserved for demo accounts.` }, values: { name, email } }
  }
  const controls = await getAppControls()
  if (!controls.signupsEnabled) return { status: "error", message: SIGNUPS_PAUSED, values: { name, email } }
  const limited = await authGuard("sign-up", email)
  if (limited) return { status: "error", message: limited, values: { name, email } }

  const origin = await appOrigin()
  const result = await authPost("/sign-up/email", {
    name,
    email,
    password,
    callbackURL: `${origin}/sign-in?verified=1`,
  })

  if (!result.ok) {
    if (result.code === "PASSWORD_TOO_SHORT" || result.code === "PASSWORD_TOO_LONG") {
      return {
        status: "error",
        fieldErrors: { password: `Use ${MIN_PASSWORD_LENGTH} to ${MAX_PASSWORD_LENGTH} characters.` },
        values: { name, email },
      }
    }
    if (result.code === "INVALID_EMAIL") {
      return { status: "error", fieldErrors: { email: "Enter a valid email address." }, values: { name, email } }
    }
    return { status: "error", message: networkOrGeneric(result.code), values: { name, email } }
  }

  // With verification on, a new and an existing address get the same answer,
  // so this page never reveals whether an account exists.
  redirect(`/verify-email?email=${encodeURIComponent(email)}`)
}

// ---------------------------------------------------------------------------
// Resend verification email
// ---------------------------------------------------------------------------

export async function resendVerificationAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const email = text(formData, "email").toLowerCase()
  const fieldErrors: FieldErrors = {}
  checkEmail(email, fieldErrors)
  if (Object.keys(fieldErrors).length) return { status: "error", fieldErrors, values: { email } }

  // Demo accounts have no mailbox: nothing is sent, and the answer is the same as for anyone.
  const limited = isDemoEmail(email) ? null : await authGuard("verification-email", email)
  if (limited) return { status: "error", message: limited, values: { email } }
  if (isDemoEmail(email)) {
    return { status: "success", message: `If ${email} still needs verifying, a new link is on its way. Links can be sent once a minute.`, values: { email } }
  }

  const origin = await appOrigin()
  const result = await authPost("/send-verification-email", {
    email,
    callbackURL: `${origin}/sign-in?verified=1`,
  })
  if (!result.ok && result.code !== "EMAIL_ALREADY_VERIFIED") {
    return { status: "error", message: networkOrGeneric(result.code), values: { email } }
  }
  return {
    status: "success",
    message: `If ${email} still needs verifying, a new link is on its way. Links can be sent once a minute.`,
    values: { email },
  }
}

// ---------------------------------------------------------------------------
// Password reset
// ---------------------------------------------------------------------------

export async function requestPasswordResetAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const email = text(formData, "email").toLowerCase()
  const fieldErrors: FieldErrors = {}
  checkEmail(email, fieldErrors)
  if (Object.keys(fieldErrors).length) return { status: "error", fieldErrors, values: { email } }

  const limited = isDemoEmail(email) ? null : await authGuard("password-reset-email", email)
  if (limited) return { status: "error", message: limited, values: { email } }
  if (isDemoEmail(email)) {
    return { status: "success", message: `If an account uses ${email}, we sent it a link to choose a new password.`, values: { email } }
  }

  const origin = await appOrigin()
  const result = await authPost("/request-password-reset", {
    email,
    redirectTo: `${origin}/reset-password`,
  })
  if (!result.ok) {
    return { status: "error", message: networkOrGeneric(result.code), values: { email } }
  }
  // Same answer for registered and unknown addresses.
  return {
    status: "success",
    message: `If an account uses ${email}, we sent it a link to choose a new password.`,
    values: { email },
  }
}

export async function resetPasswordAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const token = text(formData, "token")
  const password = rawText(formData, "password")
  const confirmPassword = rawText(formData, "confirmPassword")

  if (!token) {
    return { status: "error", message: "This reset link is incomplete." }
  }
  const fieldErrors: FieldErrors = {}
  checkNewPassword(password, fieldErrors)
  if (!fieldErrors.password && password !== confirmPassword) {
    fieldErrors.confirmPassword = "The passwords don’t match."
  }
  if (Object.keys(fieldErrors).length) return { status: "error", fieldErrors }

  const limited = await authGuard("password-reset")
  if (limited) return { status: "error", message: limited }

  const result = await authPost("/reset-password", { token, newPassword: password })
  if (!result.ok) {
    if (result.code === "INVALID_TOKEN" || result.status === 400) {
      return {
        status: "error",
        message: "This reset link has expired or was already used.",
      }
    }
    return { status: "error", message: networkOrGeneric(result.code) }
  }

  redirect("/sign-in?reset=1")
}

// ---------------------------------------------------------------------------
// Sign out
// ---------------------------------------------------------------------------

export async function signOutAction() {
  const store = await cookies()
  const cookieHeader = store
    .getAll()
    .filter((c) => (SESSION_COOKIE_NAMES as readonly string[]).includes(c.name))
    .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
    .join("; ")

  if (cookieHeader) {
    // Ends the session on the backend too, so a copied cookie stops working.
    await authPost("/sign-out", {}, { cookie: cookieHeader })
  }
  for (const name of SESSION_COOKIE_NAMES) {
    if (store.has(name)) store.delete({ name, path: "/" })
  }
  redirect("/sign-in?signedOut=1")
}
