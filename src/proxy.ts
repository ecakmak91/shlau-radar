import { NextResponse, type NextRequest } from "next/server"

const SESSION_COOKIE = /^(__Host-|__Secure-)?amplifygen3\.session_token$/

/**
 * Optimistic gate for protected routes: a request with no session cookie at all
 * goes straight to sign-in. It does not validate the session; the dashboard
 * and onboarding pages check it with the backend on every request.
 */
export function proxy(request: NextRequest) {
  const hasSessionCookie = request.cookies.getAll().some((c) => SESSION_COOKIE.test(c.name) && c.value)
  if (hasSessionCookie) return NextResponse.next()

  const url = request.nextUrl.clone()
  url.pathname = "/sign-in"
  url.search = `?next=${encodeURIComponent(request.nextUrl.pathname)}`
  return NextResponse.redirect(url)
}

export const config = {
  matcher: ["/dashboard/:path*", "/onboarding/:path*", "/onboarding"],
}
