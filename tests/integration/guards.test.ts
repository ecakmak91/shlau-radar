/**
 * Abuse guards against the local stack (`aws amplifygen3 local run`):
 * public.app_controls and public.guard_take are reachable only by the
 * server's service_role client, never by visitors (anon) or signed-in users,
 * and guard_take enforces its limits all-or-nothing.
 *
 * Skipped when the local backend isn't running.
 */
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { after, before, describe, test } from "node:test"

import { createClient } from "@aws-amplifygen3/backend-client-js"

const API = process.env.LOCAL_BACKEND_URL ?? "http://localhost:3001"
const KEY = process.env.LOCAL_PUBLISHABLE_KEY ?? "hpk_v1.local"
const RUN = randomBytes(4).toString("hex")

const reachable = await fetch(`${API}/auth/ok`, { signal: AbortSignal.timeout(2000) }).then(
  () => true,
  () => false,
)

type Res = { status: number; body: unknown }

async function call(method: string, path: string, body?: unknown, jwt?: string): Promise<Res> {
  const headers: Record<string, string> = { apikey: KEY, "content-type": "application/json" }
  if (jwt) headers.authorization = `Bearer ${jwt}`
  const res = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await res.text()
  let parsed: unknown = text
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {}
  return { status: res.status, body: parsed }
}

const cli = (args: string[], input?: string) =>
  execFileSync("aws", ["amplifygen3", "local", ...args], { input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] })

// The local stack signs a service client with placeholder credentials; the provider is never called.
const service = () => createClient(API, { awsCredentialsProvider: async () => ({ accessKeyId: "local", secretAccessKey: "local" }) })

const take = (buckets: string[], limits: number[], windows: number[]) =>
  service().rpc("guard_take", { p_buckets: buckets, p_limits: limits, p_window_seconds: windows })

describe("local backend: abuse guards", { skip: reachable ? false : `local stack not reachable at ${API}` }, () => {
  const email = `it-guard-${RUN}@shlau-radar-qa.dev`
  let jwt = ""

  before(async () => {
    const password = randomBytes(18).toString("base64url")
    cli(["backend", "user", "create", "--email", email, "--name", "IT guard", "--email-verified"], `${password}\n`)
    const signIn = await fetch(`${API}/auth/sign-in/email`, {
      method: "POST",
      headers: { apikey: KEY, "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    })
    assert.equal(signIn.status, 200)
    const cookie = signIn.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ")
    const token = await fetch(`${API}/auth/token`, { headers: { apikey: KEY, cookie } })
    jwt = ((await token.json()) as { token: string }).token
    assert.ok(jwt)
  })

  after(() => {
    try {
      cli(["backend", "user", "delete", "--email", email, "--yes"])
    } catch {}
  })

  test("visitors and signed-in users can't read, change or reset the switches and limits", async () => {
    for (const who of [undefined, jwt]) {
      for (const [method, path, body] of [
        ["GET", "/rest/app_controls?select=*", undefined],
        ["PATCH", "/rest/app_controls?id=eq.true", { paid_enabled: true }],
        ["GET", "/rest/guard_hits?select=*", undefined],
        ["POST", "/rest/guard_hits", { bucket: "x" }],
        ["DELETE", "/rest/guard_hits?bucket=neq.none", undefined],
        ["POST", "/rest/rpc/guard_take", { p_buckets: ["x"], p_limits: [1], p_window_seconds: [60] }],
      ] as const) {
        const r = await call(method, path, body, who)
        assert.ok(r.status >= 400, `${who ? "user" : "anon"} ${method} ${path}: ${r.status}`)
      }
    }
  })

  test("paid operations are off until the operator turns them on", async () => {
    const { data, error } = await service().from("app_controls").select("paid_enabled, operations_enabled, signups_enabled").single()
    assert.equal(error, null)
    assert.equal(data?.paid_enabled, false)
    assert.equal(data?.operations_enabled, true)
    assert.equal(data?.signups_enabled, true)
  })

  test("guard_take counts within the window and refuses once a bucket is full", async () => {
    const bucket = `it:${RUN}:count`
    for (let i = 0; i < 3; i++) assert.equal((await take([bucket], [3], [60])).data, 0, `hit ${i + 1}`)
    assert.equal((await take([bucket], [3], [60])).data, 1)
  })

  test("guard_take is all-or-nothing: a full bucket records nothing in the others", async () => {
    const free = `it:${RUN}:free`
    const full = `it:${RUN}:full`
    assert.equal((await take([full], [1], [60])).data, 0)
    assert.equal((await take([free, full], [5, 1], [60, 60])).data, 2)
    const { count } = await service().from("guard_hits").select("id", { count: "exact", head: true }).eq("bucket", free)
    assert.equal(count, 0)
  })

  test("guard_take refuses malformed limits", async () => {
    for (const [b, l, w] of [
      [[], [], []],
      [["a"], [1, 2], [60]],
      [["a"], [-1], [60]],
      [["a"], [1], [0]],
      [["a"], [1], [86_401]],
      [Array.from({ length: 9 }, (_, i) => `b${i}`), Array(9).fill(1), Array(9).fill(60)],
    ] as [string[], number[], number[]][]) {
      const { error } = await take(b, l, w)
      assert.ok(error, `refused: ${JSON.stringify([b.length, l, w])}`)
    }
  })

  after(async () => {
    await service().from("guard_hits").delete().like("bucket", `it:${RUN}:%`)
  })
})

describe("local backend: guard_peek", { skip: reachable ? false : `local stack not reachable at ${API}` }, () => {
  test("peek reports a full bucket without recording a hit, and is closed to visitors", async () => {
    const bucket = `it:${RUN}:peek`
    const peek = () => service().rpc("guard_peek", { p_buckets: [bucket], p_limits: [1], p_window_seconds: [60] })
    assert.equal((await peek()).data, 0)
    assert.equal((await peek()).data, 0, "peeking records nothing")
    assert.equal((await take([bucket], [1], [60])).data, 0)
    assert.equal((await peek()).data, 1)
    const anon = await call("POST", "/rest/rpc/guard_peek", { p_buckets: [bucket], p_limits: [1], p_window_seconds: [60] })
    assert.ok(anon.status >= 400)
    await service().from("guard_hits").delete().eq("bucket", bucket)
  })
})
