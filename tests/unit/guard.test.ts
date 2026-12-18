import assert from "node:assert/strict"
import { describe, test } from "node:test"

import { clientAddressFrom, hashIdentity } from "@/lib/guard/identity"
import { bucketsFor, GUARD_POLICY, PAID_DAILY_LIMIT, refusalMessage, type GuardAction } from "@/lib/guard/policy"
import { isLiveUser, liveChoice } from "@/lib/live"

const headersOf = (entries: Record<string, string>) => new Headers(entries)

describe("guard policy", () => {
  test("every action has an app-wide limit, so no single feature is unbounded", () => {
    for (const [action, rules] of Object.entries(GUARD_POLICY)) {
      // A per-address marker, not a feature: its emails count against the shared "auth-email" budget.
      if (action !== "unverified-sign-in") assert.ok(rules.some((r) => r.scope === "global"), `${action} has no global limit`)
      for (const r of rules) {
        assert.ok(r.limit > 0, `${action}: limit`)
        assert.ok(r.windowSeconds >= 60 && r.windowSeconds <= 86_400, `${action}: window must fit guard_take (1 s to 1 day)`)
      }
    }
  })

  test("auth emails stay under the backend's 100 a day, across sign-up, verification and reset", () => {
    const emailActions: GuardAction[] = ["sign-up", "verification-email", "password-reset-email"]
    const shared = emailActions.map((a) => GUARD_POLICY[a].find((r) => r.bucket === "auth-email"))
    assert.ok(shared.every(Boolean), "each email-sending action counts against the shared budget")
    assert.ok(shared.every((r) => r!.limit < 100 && r!.windowSeconds === 86_400))
  })

  test("sign-in is limited per email address and per client address", () => {
    const scopes = GUARD_POLICY["sign-in"].map((r) => r.scope)
    assert.ok(scopes.includes("email") && scopes.includes("ip"))
  })

  test("buckets: per account, per address, per email and app-wide, never with raw identities", () => {
    const who = { userId: hashIdentity("user-1"), ip: hashIdentity("203.0.113.9"), email: hashIdentity("rep@example.com") }
    const { buckets, limits, windows, rules } = bucketsFor("analysis", who)
    assert.equal(buckets.length, 3)
    assert.deepEqual(buckets, [`analysis:user:${who.userId}`, `analysis-day:user:${who.userId}`, "analysis:global:all"])
    assert.equal(limits.length, 3)
    assert.equal(windows.length, 3)
    assert.equal(rules.length, 3)
    assert.ok(buckets.every((b) => !b.includes("203.0.113.9") && !b.includes("rep@example.com") && !b.includes("user-1")))
  })

  test("a paid request also takes from the app-wide paid budget", () => {
    const { buckets, limits } = bucketsFor("strategy", { userId: "u" }, [PAID_DAILY_LIMIT])
    assert.ok(buckets.includes("paid:global:all"))
    assert.equal(limits[buckets.indexOf("paid:global:all")], PAID_DAILY_LIMIT.limit)
  })

  test("missing identities: account and email scopes are dropped, an unknown address still shares one bucket", () => {
    const { buckets, rules } = bucketsFor("sign-in", {})
    assert.ok(!buckets.some((b) => b.includes(":email:")))
    assert.ok(buckets.includes("sign-in:ip:unknown"))
    assert.equal(rules.length, buckets.length, "rules line up with buckets, so a refusal names the right limit")
  })

  test("refusal messages name the kind of limit without revealing the numbers", () => {
    assert.match(refusalMessage("sign-in", "email"), /Too many attempts/)
    assert.match(refusalMessage("sign-up", "global"), /today’s limit for new accounts/)
    assert.match(refusalMessage("video", "global"), /today’s usage limit/)
    for (const action of Object.keys(GUARD_POLICY) as GuardAction[]) {
      for (const scope of ["user", "ip", "email", "global"] as const) assert.doesNotMatch(refusalMessage(action, scope), /\d/)
    }
  })
})

describe("guard identities", () => {
  test("hashes are stable, case-insensitive and don't contain the input", () => {
    assert.equal(hashIdentity("Rep@Example.com"), hashIdentity("rep@example.com "))
    assert.notEqual(hashIdentity("a@example.com"), hashIdentity("b@example.com"))
    assert.match(hashIdentity("rep@example.com"), /^[0-9a-f]{32}$/)
  })

  test("client address: CloudFront's viewer address first, then X-Forwarded-For, then X-Real-IP", () => {
    assert.equal(clientAddressFrom(headersOf({ "cloudfront-viewer-address": "203.0.113.9:4431", "x-forwarded-for": "198.51.100.1" })), "203.0.113.9")
    assert.equal(clientAddressFrom(headersOf({ "cloudfront-viewer-address": "[2001:db8::1]:443" })), "2001:db8::1")
    assert.equal(clientAddressFrom(headersOf({ "x-forwarded-for": "198.51.100.1, 10.0.0.1" })), "198.51.100.1")
    assert.equal(clientAddressFrom(headersOf({ "x-real-ip": "192.0.2.4" })), "192.0.2.4")
    assert.equal(clientAddressFrom(headersOf({})), null)
  })
})

describe("live access", () => {
  test("nobody is live without an allowlist, whatever the provider settings say", () => {
    assert.equal(isLiveUser("rep@example.com", undefined), false)
    assert.equal(isLiveUser("rep@example.com", ""), false)
    assert.equal(liveChoice("bedrock", "bedrock", null), false)
  })

  test("the provider choice gets no email when the live check fails, so it stays mock", () => {
    // liveAccountEmail() returns null for unverified, unlisted or paused accounts; the choice then stays mock.
    const saved = process.env.LIVE_TEST_EMAILS
    process.env.LIVE_TEST_EMAILS = "rep@example.com"
    try {
      assert.equal(liveChoice("bedrock", "bedrock", null), false)
      assert.equal(liveChoice("mock", "bedrock", "rep@example.com"), false)
      assert.equal(liveChoice("bedrock", "bedrock", "rep@example.com"), true)
    } finally {
      if (saved === undefined) delete process.env.LIVE_TEST_EMAILS
      else process.env.LIVE_TEST_EMAILS = saved
    }
  })
})

describe("demo accounts and unverified sign-ins", () => {
  test("demo addresses use the reserved .invalid domain, are random, and are recognised case-insensitively", async () => {
    const { DEMO_EMAIL_DOMAIN, isDemoEmail, newDemoCredentials } = await import("@/lib/demo/identity")
    assert.match(DEMO_EMAIL_DOMAIN, /\.invalid$/)
    const a = newDemoCredentials()
    const b = newDemoCredentials()
    assert.notEqual(a.email, b.email)
    assert.ok(isDemoEmail(a.email) && isDemoEmail(a.email.toUpperCase()))
    assert.ok(a.password.length >= 24)
    assert.equal(isDemoEmail("rep@example.com"), false)
    assert.equal(isDemoEmail(`rep@x${DEMO_EMAIL_DOMAIN}`), false)
    assert.equal(isDemoEmail(null), false)
  })

  test("an unverified address gets one resend a day, counted against the shared email budget", () => {
    assert.deepEqual(GUARD_POLICY["unverified-sign-in"], [{ scope: "email", limit: 1, windowSeconds: 86_400 }])
    assert.equal(GUARD_POLICY["auth-email"][0].bucket, "auth-email")
  })

  test("worst case auth emails a day stay under the backend's 100", () => {
    const signUps = GUARD_POLICY["sign-up"].find((r) => r.scope === "global" && !r.bucket)!.limit
    const shared = GUARD_POLICY["sign-up"].find((r) => r.bucket === "auth-email")!.limit
    // Shared budget (sign-ups, resends, resets) plus one unrecorded resend per unverified account.
    assert.ok(shared + signUps < 100, `${shared} + ${signUps}`)
  })

  test("demo accounts are limited per client address and app-wide", () => {
    const scopes = GUARD_POLICY.demo.map((r) => r.scope)
    assert.deepEqual(scopes.sort(), ["global", "ip"])
  })
})
