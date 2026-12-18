import "server-only"

import { backendConfig } from "@/lib/backend/config"

/**
 * Thin server-side client for the Amplify Gen 3 `/auth` endpoints.
 *
 * Sign-in runs on the server so the session lives in an HTTP-only cookie on the
 * app's own host, which server components and the proxy can read. That works the
 * same against the local stack and a deployed backend on another host.
 */

export type AuthResult<T = unknown> = {
  ok: boolean
  status: number
  code: string | null
  data: T | null
  setCookies: string[]
}

export type SessionCookie = {
  name: string
  value: string
  options: {
    httpOnly: true
    secure: boolean
    sameSite: "lax"
    path: "/"
    maxAge?: number
  }
}

/** Every name the backend's session cookie can have (local, deployed, cross-subdomain). */
export const SESSION_COOKIE_NAMES = [
  "amplifygen3.session_token",
  "__Host-amplifygen3.session_token",
  "__Secure-amplifygen3.session_token",
] as const

export async function authPost<T = unknown>(
  path: string,
  body: Record<string, unknown>,
  init: { cookie?: string } = {},
): Promise<AuthResult<T>> {
  const { url, publishableKey, authUrl } = backendConfig()
  const headers: Record<string, string> = {
    apikey: publishableKey,
    "content-type": "application/json",
    // Server-to-backend calls present the backend's own origin, which it always trusts.
    origin: new URL(url).origin,
  }
  if (init.cookie) headers.cookie = init.cookie

  let response: Response
  try {
    response = await fetch(`${authUrl}${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      cache: "no-store",
    })
  } catch {
    return { ok: false, status: 0, code: "NETWORK_ERROR", data: null, setCookies: [] }
  }

  const text = await response.text()
  let data: unknown = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = null
  }
  const code =
    !response.ok && data && typeof data === "object" && "code" in data
      ? String((data as { code: unknown }).code)
      : response.ok
        ? null
        : `HTTP_${response.status}`

  return {
    ok: response.ok,
    status: response.status,
    code,
    data: data as T | null,
    setCookies: response.headers.getSetCookie(),
  }
}

/**
 * Picks the backend's session cookie out of a sign-in answer.
 * A deployed backend first clears stale variants (empty value, Max-Age=0): skip those.
 * The value arrives percent-encoded and Next.js encodes it again, so decode it here.
 */
export function sessionCookieFrom(setCookies: string[]): SessionCookie | null {
  for (const line of setCookies) {
    const [pair, ...attributes] = line.split(";")
    const eq = pair.indexOf("=")
    if (eq < 0) continue
    const name = pair.slice(0, eq).trim()
    const value = pair.slice(eq + 1).trim()
    if (!name.endsWith("amplifygen3.session_token") || !value) continue
    const maxAgeAttr = attributes.find((a) => a.trim().toLowerCase().startsWith("max-age="))
    const maxAge = maxAgeAttr ? Number(maxAgeAttr.split("=")[1]) : undefined
    return {
      name,
      value: decodeURIComponent(value),
      options: {
        httpOnly: true,
        secure: name.startsWith("__"),
        sameSite: "lax",
        path: "/",
        maxAge: Number.isFinite(maxAge) && maxAge! > 0 ? maxAge : undefined,
      },
    }
  }
  return null
}
