import "server-only"

import { cache } from "react"
import { io } from "next/cache"
import { cookies } from "next/headers"
import { redirect } from "next/navigation"
import { createServerAuth } from "@aws-amplifygen3/auth-js/server"

import { backendConfig } from "@/lib/backend/config"

export type CurrentUser = {
  id: string
  email: string | null
  name: string | null
  emailVerified: boolean
}

/**
 * The signed-in user of this request, validated by the backend
 * (`GET /auth/get-session`), or null. Never trust the cookie alone.
 * Deduplicated per request with React `cache`.
 */
export const getCurrentUser = cache(async function getCurrentUser(): Promise<CurrentUser | null> {
  // Request-time only: these suspend during prerendering, so nothing below runs at build.
  const cookieStore = await cookies()
  // A session check is IO (it reads the clock and calls the backend).
  await io()
  const { authUrl, publishableKey } = backendConfig()
  const auth = createServerAuth({ baseUrl: authUrl, publishableKey, cookies: cookieStore })
  const { data, error } = await auth.getUser()
  if (error || !data.user) return null
  const user = data.user as {
    id: string
    email?: string | null
    name?: string | null
    emailVerified?: boolean | null
  }
  return {
    id: user.id,
    email: user.email ?? null,
    name: user.name ?? null,
    emailVerified: Boolean(user.emailVerified),
  }
})

/** For protected pages: the user, or a redirect to sign-in. */
export async function requireUser(next = "/dashboard"): Promise<CurrentUser> {
  const user = await getCurrentUser()
  if (!user) redirect(`/sign-in?next=${encodeURIComponent(next)}`)
  return user
}
