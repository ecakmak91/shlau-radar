import { randomBytes } from "node:crypto"

/**
 * Demo accounts ("Try the demo") use addresses under a reserved domain that
 * has no mailbox (.invalid can never be registered), so no email is ever sent
 * to them and nobody can take one over through a password reset.
 */
export const DEMO_EMAIL_DOMAIN = "demo.shlau-radar.invalid"

export const isDemoEmail = (email: string | null | undefined) =>
  typeof email === "string" && email.trim().toLowerCase().endsWith(`@${DEMO_EMAIL_DOMAIN}`)

/** A fresh demo identity: a random address and a random password nobody ever sees. */
export function newDemoCredentials() {
  return {
    email: `visitor-${randomBytes(8).toString("hex")}@${DEMO_EMAIL_DOMAIN}`,
    password: randomBytes(24).toString("base64url"),
  }
}
