import "server-only"

import { cache } from "react"
import { io } from "next/cache"
import { cookies } from "next/headers"
import { createServerAuth } from "@aws-amplifygen3/auth-js/server"
import { createClient } from "@aws-amplifygen3/backend-client-js"

import { backendConfig } from "@/lib/backend/config"
import type { Database } from "@/lib/db.types"

/**
 * A Data API client that acts as the signed-in user of this request, or null when
 * the request has no live session.
 *
 * The backend mints the user's JWT from their session cookie (`GET /auth/token`)
 * and every query carries it, so row level security limits it to that user's
 * rows. Nothing here bypasses RLS. Deduplicated per request.
 */
export const getUserBackend = cache(async function getUserBackend() {
  const cookieStore = await cookies()
  await io()
  const { url, authUrl, publishableKey } = backendConfig()
  const auth = createServerAuth({ baseUrl: authUrl, publishableKey, cookies: cookieStore })
  const { data, error } = await auth.getSession()
  const session = data.session
  if (error || !session?.access_token) return null

  const token = session.access_token
  const backend = createClient<Database>(url, publishableKey, { webTokenProvider: () => token })
  return { backend, userId: session.user.id, email: typeof session.user.email === "string" ? session.user.email : null }
})
