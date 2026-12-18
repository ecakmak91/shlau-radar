/**
 * Persistence, duplicate prevention and user isolation, end to end against
 * the LOCAL Amplify Gen 3 stack (http://localhost:3001) through the Data API,
 * acting as real signed-in users with their own tokens, so RLS applies.
 *
 * Needs `aws amplifygen3 local run`. Skipped when the stack isn't reachable.
 * Creates throwaway verified users with random passwords (never printed) and
 * deletes them afterwards. Run with: pnpm test:integration
 */
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { after, before, describe, test } from "node:test"

import { generateMockAnalysis } from "@/lib/analysis/mock-provider"
import { profileListsOf } from "@/lib/analysis/schema"
import { dedupeKeyOf, type LeadCandidate } from "@/lib/leads/core"
import { MockLeadDiscoveryProvider, mockTerritoryPool } from "@/lib/leads/mock-provider"

const API = process.env.LOCAL_BACKEND_URL ?? "http://localhost:3001"
const KEY = process.env.LOCAL_PUBLISHABLE_KEY ?? "hpk_v1.local"
const RUN = randomBytes(4).toString("hex")

const reachable = await fetch(`${API}/auth/ok`, { signal: AbortSignal.timeout(2000) }).then(
  () => true,
  () => false,
)

type User = { email: string; id: string; jwt: string }
type Res = { status: number; body: any } // eslint-disable-line @typescript-eslint/no-explicit-any

async function call(method: string, path: string, body?: unknown, jwt?: string, prefer: string | null = "return=representation"): Promise<Res> {
  const headers: Record<string, string> = { apikey: KEY, "content-type": "application/json" }
  if (jwt) headers.authorization = `Bearer ${jwt}`
  if (prefer && path.startsWith("/rest")) headers.prefer = prefer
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

const created: string[] = []

async function makeUser(label: string): Promise<User> {
  const email = `it-${label}-${RUN}@shlau-radar-qa.dev`
  const password = randomBytes(18).toString("base64url")
  cli(["backend", "user", "create", "--email", email, "--name", `IT ${label}`, "--email-verified"], `${password}\n`)
  created.push(email)
  const signIn = await fetch(`${API}/auth/sign-in/email`, {
    method: "POST",
    headers: { apikey: KEY, "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  })
  assert.equal(signIn.status, 200, `sign-in ${label}`)
  const id = ((await signIn.json()) as { user: { id: string } }).user.id
  const cookie = signIn.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ")
  const token = await fetch(`${API}/auth/token`, { headers: { apikey: KEY, cookie } })
  const jwt = ((await token.json()) as { token: string }).token
  assert.ok(jwt, `token ${label}`)
  return { email, id, jwt }
}

const deleteUser = (email: string) => {
  try {
    cli(["backend", "user", "delete", "--email", email, "--yes"])
  } catch {}
}

/* ------------------------------------------------------------- fixtures */

const PROFILE = { website: "https://moda-creative.example", companyName: "Moda Creative", location: "Kadıköy, Istanbul", countryCode: "TR" }
const analysis = generateMockAnalysis({ ...PROFILE, attempt: 1 })
const provider = new MockLeadDiscoveryProvider(dedupeKeyOf)

async function createProfile(u: User) {
  const r = await call(
    "POST",
    "/rest/profiles?on_conflict=owner_id",
    {
      owner_id: u.id, full_name: "Rep", company_name: PROFILE.companyName, website: PROFILE.website,
      country_code: PROFILE.countryCode, location_label: PROFILE.location, search_radius_km: 10, daily_lead_target: 10,
    },
    u.jwt,
    "return=representation,resolution=merge-duplicates",
  )
  assert.equal(r.status === 200 || r.status === 201, true, `profile: ${r.status}`)
}

const saveAnalysis = (u: User, overrides: Record<string, unknown> = {}) => {
  const lists = profileListsOf(analysis)
  return call("POST", "/rest/rpc/save_business_analysis", {
    p_provider: "mock", p_model: "mock-archetypes-v1", p_website: PROFILE.website, p_result: analysis,
    p_services: lists.services, p_target_customers: lists.targetCustomers, ...overrides,
  }, u.jwt, null)
}

const leadJson = (l: LeadCandidate) => ({
  business_name: l.businessName, category: l.industry, address: l.address, website: l.website,
  external_place_id: l.externalPlaceId ?? null, distance_km: l.distanceKm, opportunity_score: l.opportunityScore,
  opportunity_reason: l.whyFit, buying_signal: l.buyingSignal, matched_services: l.matchedServices,
  sales_approach: l.salesApproach, is_simulated: l.isSimulated,
  sources: l.sources.map((s) => ({ url: s.url, title: s.title, source_type: s.sourceType, excerpt: s.excerpt ?? null, is_simulated: s.isSimulated })),
})

const campaignJson = (target: number) => ({
  name: "Kadıköy, 10 km", website: PROFILE.website, services: analysis.services.map((s) => s.text),
  location_label: PROFILE.location, radius_km: 10, target_lead_count: target, provider: "mock", analysis_version: 1,
})

const recordScan = (u: User, leads: LeadCandidate[] | unknown[], target = 10, jwt = u.jwt) =>
  call("POST", "/rest/rpc/record_lead_scan", { p_campaign: campaignJson(target), p_leads: (leads as LeadCandidate[]).map((l) => ("businessName" in l ? leadJson(l) : l)) }, jwt, null)

async function discover(u: User, limit: number) {
  const keys = await call("GET", "/rest/leads?select=dedupe_key", undefined, u.jwt)
  return provider.discover({
    territory: { location: PROFILE.location, countryCode: PROFILE.countryCode, radiusKm: 10 },
    seller: { companyName: PROFILE.companyName, website: PROFILE.website },
    analysis,
    limit,
    excludeKeys: new Set((keys.body as { dedupe_key: string }[]).map((k) => k.dedupe_key)),
  })
}

/* ---------------------------------------------------------------- tests */

describe("local backend: analysis and lead isolation", { skip: reachable ? false : `local stack not reachable at ${API}` }, () => {
  let A: User
  let B: User

  before(async () => {
    A = await makeUser("a")
    B = await makeUser("b")
  })
  after(() => created.forEach(deleteUser))

  describe("business analysis", () => {
    test("the save function needs a profile", async () => {
      const r = await saveAnalysis(A)
      assert.ok(r.status >= 400, `${r.status}`)
      await createProfile(A)
      await createProfile(B)
    })

    test("saving and regenerating versions the analysis and syncs the profile", async () => {
      const first = await saveAnalysis(A)
      assert.equal(first.status, 200)
      assert.equal(first.body.version, 1)
      const profile = await call("GET", "/rest/profiles?select=services,target_customers", undefined, A.jwt)
      assert.deepEqual(profile.body[0].services, profileListsOf(analysis).services)
      const second = await saveAnalysis(A)
      assert.equal(second.body.version, 2)
      assert.equal(second.body.edited_at, null)
    })

    test("corrections need the current version", async () => {
      const args = { p_result: analysis, p_services: ["Edited"], p_target_customers: ["Cafés"] }
      const stale = await call("POST", "/rest/rpc/correct_business_analysis", { ...args, p_expected_version: 1 }, A.jwt, null)
      assert.ok(stale.status >= 400 && JSON.stringify(stale.body).includes("P0002"))
      const ok = await call("POST", "/rest/rpc/correct_business_analysis", { ...args, p_expected_version: 2 }, A.jwt, null)
      assert.equal(ok.status, 200)
      assert.ok(ok.body.edited_at)
    })

    test("another user can't read, change or delete it", async () => {
      assert.deepEqual((await call("GET", "/rest/business_analyses?select=owner_id", undefined, B.jwt)).body, [])
      const patch = await call("PATCH", `/rest/business_analyses?owner_id=eq.${A.id}`, { website: "https://evil.example" }, B.jwt)
      assert.ok(patch.status >= 400 || (Array.isArray(patch.body) && patch.body.length === 0))
      const del = await call("DELETE", `/rest/business_analyses?owner_id=eq.${A.id}`, undefined, B.jwt)
      assert.ok(del.status >= 400 || (Array.isArray(del.body) && del.body.length === 0))
      const insert = await call("POST", "/rest/business_analyses", { owner_id: A.id, provider: "mock", website: "https://x.example", result: analysis }, B.jwt)
      assert.ok(insert.status >= 400)
      const own = await call("GET", "/rest/business_analyses?select=website,version", undefined, A.jwt)
      assert.deepEqual(own.body, [{ website: PROFILE.website, version: 2 }])
    })

    test("constraints hold", async () => {
      assert.ok((await saveAnalysis(B, { p_website: "javascript:alert(1)" })).status >= 400)
      assert.ok((await saveAnalysis(B, { p_provider: "openai" })).status >= 400)
      assert.ok((await saveAnalysis(B, { p_result: [1, 2] })).status >= 400)
      assert.ok((await saveAnalysis(B, { p_result: { big: "x".repeat(70_000) } })).status >= 400)
    })
  })

  describe("paid analysis runs", () => {
    const start = (u: User, provider = "bedrock") =>
      call("POST", "/rest/rpc/start_analysis_run", { p_provider: provider, p_model: "eu.amazon.nova-2-lite-v1:0" }, u.jwt, null)

    test("10 runs a day per rep, counted down, then refused", async () => {
      for (let i = 0; i < 10; i++) {
        const r = await start(A)
        assert.equal(r.status, 200, `run ${i + 1}`)
        assert.equal(r.body, 9 - i)
      }
      const refused = await start(A)
      assert.notEqual(refused.status, 200)
      assert.equal(refused.body?.code, "SR429")
    })

    test("one rep's runs don't count against another's, or show to them", async () => {
      assert.equal((await start(B)).status, 200)
      const seen = await call("GET", "/rest/analysis_runs?select=owner_id", undefined, B.jwt)
      assert.deepEqual(seen.body, [{ owner_id: B.id }])
    })

    test("a rep can't reset the count: no deletes, no updates, no back-dated or foreign rows", async () => {
      const del = await call("DELETE", "/rest/analysis_runs?owner_id=eq." + A.id, undefined, A.jwt)
      assert.notEqual(del.status, 200)
      const upd = await call("PATCH", "/rest/analysis_runs?owner_id=eq." + A.id, { started_at: "2000-01-01T00:00:00Z" }, A.jwt)
      assert.notEqual(upd.status, 200)
      const backdated = await call("POST", "/rest/analysis_runs", { provider: "bedrock", model: "x", started_at: "2000-01-01T00:00:00Z" }, A.jwt)
      assert.notEqual(backdated.status, 201)
      const foreign = await call("POST", "/rest/analysis_runs", { provider: "bedrock", model: "x", owner_id: B.id }, A.jwt)
      assert.notEqual(foreign.status, 201)
      assert.equal((await call("GET", "/rest/analysis_runs?select=id", undefined, A.jwt)).body.length, 10)
      assert.equal((await start(A)).body?.code, "SR429")
    })

    test("only real providers, and only signed in", async () => {
      assert.notEqual((await start(B, "mock")).status, 200)
      const anon = await call("POST", "/rest/rpc/start_analysis_run", { p_provider: "bedrock", p_model: "x" }, undefined, null)
      assert.notEqual(anon.status, 200)
    })
  })

  describe("live test budget and verified leads", () => {
    let C: User
    let D: User
    before(async () => {
      C = await makeUser("live-c")
      D = await makeUser("live-d")
    })
    const reserve = (u: User | null, operation: string) => call("POST", "/rest/rpc/reserve_live_spend", { p_operation: operation }, u?.jwt, null)

    test("paid operations reserve fixed worst-case amounts, refused past $4.99", async () => {
      assert.equal((await reserve(C, "analysis")).body, 4.96)
      assert.equal((await reserve(C, "strategy")).body, 4.93)
      assert.equal((await reserve(C, "video")).body, 0.03)
      const over = await reserve(C, "video")
      assert.equal(over.body?.code, "SR402", "a second video would pass the cap")
      assert.equal((await reserve(C, "analysis")).body, 0, "the last cent still fits")
      assert.equal((await reserve(C, "strategy")).body?.code, "SR402")
      assert.equal((await reserve(C, "other")).body?.code, "22023")
      assert.ok((await reserve(null, "analysis")).status >= 400, "signed out can't reserve")
    })

    test("the budget can't be lowered or undercut, and is per rep", async () => {
      assert.notEqual((await call("DELETE", `/rest/live_spend?owner_id=eq.${C.id}`, undefined, C.jwt)).status, 200)
      assert.deepEqual((await call("PATCH", `/rest/live_spend?owner_id=eq.${C.id}`, { reserved_usd: 0.01 }, C.jwt)).body?.length ?? 0, 0)
      const cheap = await call("POST", "/rest/live_spend", { operation: "video", reserved_usd: 0.01 }, D.jwt)
      assert.ok(cheap.status >= 400, "a row must hold the operation's fixed price")
      assert.equal((await reserve(D, "video")).body, 0.09, "C's spending doesn't count against D")
      assert.deepEqual((await call("GET", "/rest/live_spend?select=owner_id", undefined, D.jwt)).body, [{ owner_id: D.id }])
    })

    const LEAD = {
      business_name: "Örnek Mimarlık",
      website: "https://ornek-mimarlik.example",
      category: "Architecture studio",
      opportunity_reason: "Publishes projects but no video.",
      location_label: "Ankara",
      matched_services: ["Video production"],
    }
    const add = (u: User | null, lead: object, sources: object[]) => call("POST", "/rest/rpc/add_verified_lead", { p_lead: lead, p_sources: sources }, u?.jwt, null)

    test("a verified lead is real, carries no listing data, and needs a source on its own site", async () => {
      assert.equal((await add(C, LEAD, [{ url: "https://elsewhere.example/a" }])).body?.code, "22023", "a source on its own website is required")
      assert.equal((await add(C, { ...LEAD, website: "http://ornek-mimarlik.example" }, [{ url: "http://ornek-mimarlik.example" }])).body?.code, "22023", "https only")
      const ok = await add(C, LEAD, [{ url: "https://www.ornek-mimarlik.example/hakkimizda", title: "Hakkımızda" }])
      assert.equal(ok.status, 200, JSON.stringify(ok.body))
      const [row] = (await call("GET", `/rest/leads?id=eq.${ok.body}&select=data_provider,is_simulated,latitude,external_place_id,lead_sources(source_type,is_simulated)`, undefined, C.jwt)).body
      assert.deepEqual(row, { data_provider: "verified", is_simulated: false, latitude: null, external_place_id: null, lead_sources: [{ source_type: "website", is_simulated: false }] })
      assert.ok(["23505", "WRITE_CONFLICT"].includes((await add(C, LEAD, [{ url: "https://ornek-mimarlik.example" }])).body?.code), "once per business")
      const patched = await call("PATCH", `/rest/leads?id=eq.${ok.body}`, { latitude: 39.9 }, C.jwt)
      assert.ok(patched.status >= 400, "a verified lead can't be given map coordinates")
      assert.equal((await call("GET", "/rest/leads?select=id&data_provider=eq.verified", undefined, D.jwt)).body.length, 0, "RLS: D doesn't see C's lead")
      assert.ok((await add(null, LEAD, [{ url: "https://ornek-mimarlik.example" }])).status >= 400, "signed out can't add leads")
    })

    const addScanned = (u: User | null, lead: object, sources: object[]) =>
      call("POST", "/rest/rpc/add_scanned_verified_lead", { p_lead: lead, p_sources: sources }, u?.jwt, null)
    const quotaOf = async (u: User) => (await call("POST", "/rest/rpc/lead_quota_state", {}, u.jwt, null)).body

    test("a website-verified scan lead counts towards today's target and stops when it's met", async () => {
      await createProfile(D)
      assert.equal((await call("PATCH", `/rest/profiles?owner_id=eq.${D.id}`, { daily_lead_target: 5 }, D.jwt)).status < 300, true)
      const before = await quotaOf(D)
      const site = (i: number) => ({ ...LEAD, business_name: `Studio ${i}`, website: `https://studio-${i}-${D.id.slice(0, 6)}.example` })
      const src = (i: number) => [{ url: `https://studio-${i}-${D.id.slice(0, 6)}.example/`, title: "Home" }]

      const first = await addScanned(D, site(0), src(0))
      assert.equal(first.status, 200, JSON.stringify(first.body))
      const after = await quotaOf(D)
      assert.equal(after.used, before.used + 1, "one lead used")
      const [row] = (await call("GET", `/rest/leads?id=eq.${first.body}&select=data_provider,is_simulated,latitude,external_place_id`, undefined, D.jwt)).body
      assert.deepEqual(row, { data_provider: "verified", is_simulated: false, latitude: null, external_place_id: null })

      const again = await addScanned(D, site(0), src(0))
      assert.ok(["23505", "WRITE_CONFLICT"].includes(again.body?.code), "same website twice")
      assert.equal((await quotaOf(D)).used, after.used, "a refused lead uses nothing")
      assert.equal((await addScanned(D, { ...site(9), latitude: 1 }, [{ url: "https://elsewhere.example/" }])).body?.code, "22023", "same rules as a verified lead")

      for (let i = 1; (await quotaOf(D)).remaining > 0; i++) assert.equal((await addScanned(D, site(i), src(i))).status, 200)
      const full = await addScanned(D, site(99), src(99))
      assert.equal(full.body?.code, "SR430", "nothing left of today's target")
      assert.equal((await call("GET", `/rest/leads?select=id&website=eq.${encodeURIComponent(site(99).website)}`, undefined, D.jwt)).body.length, 0)
      assert.ok((await addScanned(null, site(98), src(98))).status >= 400, "signed out can't add leads")
      assert.equal((await call("GET", "/rest/leads?select=id&business_name=like.Studio*", undefined, C.jwt)).body.length, 0, "RLS: C doesn't see D's leads")
    })
  })

  describe("lead discovery", () => {
    let firstScan: LeadCandidate[]
    const quota = async (u: User) => (await call("POST", "/rest/rpc/lead_quota_state", {}, u.jwt, null)).body
    const begin = (u: User, jwt: string | undefined = u.jwt) => call("POST", "/rest/rpc/begin_lead_scan", { p_provider: "mock" }, jwt, null)
    const count = async (u: User, table: string) => (await call("GET", `/rest/${table}?select=id`, undefined, u.jwt)).body.length
    const pool = mockTerritoryPool({
      territory: { location: PROFILE.location, countryCode: PROFILE.countryCode, radiusKm: 10 },
      seller: { companyName: PROFILE.companyName, website: PROFILE.website },
      analysis,
    })

    test("a scan is reserved before any provider call", async () => {
      const r = await begin(A)
      assert.equal(r.status, 200, JSON.stringify(r.body))
      assert.equal(r.body.target, 10)
      assert.equal(r.body.remaining, 10)
      assert.equal(r.body.scans_used, 1)
      const q = await quota(A)
      assert.equal(q.scans_used, 1)
      assert.ok(new Date(q.resets_at).getUTCHours() === 0, "the day ends at 00:00 UTC")
    })

    test("a scan of 10 is stored with its campaign and simulated sources", async () => {
      firstScan = await discover(A, 10)
      assert.equal(firstScan.length, 10)
      const r = await recordScan(A, firstScan)
      assert.equal(r.status, 200, JSON.stringify(r.body))
      assert.equal(r.body.leads_found, 10)
      assert.equal(r.body.skipped, 0)
      assert.equal(r.body.remaining, 0)

      const campaigns = await call("GET", "/rest/campaigns?select=id,status,provider,leads_found,target_lead_count,completed_at", undefined, A.jwt)
      assert.equal(campaigns.body.length, 1)
      assert.equal(campaigns.body[0].status, "completed")
      assert.equal(campaigns.body[0].provider, "mock")
      assert.ok(campaigns.body[0].completed_at)

      const leads = await call("GET", "/rest/leads?select=business_name,dedupe_key,is_simulated,data_provider,bearing_deg,distance_km,matched_services,sales_approach,lead_sources(url,is_simulated)", undefined, A.jwt)
      assert.equal(leads.body.length, 10)
      for (const row of leads.body) {
        assert.equal(row.is_simulated, true)
        assert.equal(row.data_provider, "mock")
        assert.equal(row.bearing_deg, null, "simulated leads have no real bearing")
        assert.ok(row.lead_sources.length >= 2 && row.lead_sources.every((s: { is_simulated: boolean }) => s.is_simulated))
        assert.ok(row.matched_services.length >= 1 && row.sales_approach)
      }
      // The app's dedupe key matches the database's generated column.
      const keys = new Set(leads.body.map((r: { dedupe_key: string }) => r.dedupe_key))
      assert.deepEqual(keys, new Set(firstScan.map(dedupeKeyOf)))
    })

    test("the daily target counts all scans together: once met, no new scan starts and nothing more is stored", async () => {
      const q = await quota(A)
      assert.deepEqual([q.target, q.used, q.remaining], [10, 10, 0])
      const refused = await begin(A)
      assert.ok(refused.status >= 400 && JSON.stringify(refused.body).includes("SR430"), JSON.stringify(refused.body))

      const next = await discover(A, 10)
      const r = await recordScan(A, next)
      assert.equal(r.status, 200)
      assert.equal(r.body.leads_found, 0)
      assert.equal(r.body.over_quota, 10)
      assert.equal(await count(A, "leads"), 10)
    })

    test("the target comes from the profile, not from the caller", async () => {
      const r = await recordScan(A, await discover(A, 5), 10)
      assert.equal(r.body.leads_found, 0, "a client claiming a higher target gets nothing extra")
    })

    test("deleting leads or campaigns doesn't give today's quota back", async () => {
      const lead = (await call("GET", "/rest/leads?select=id&limit=1", undefined, A.jwt)).body[0]
      const del = await call("DELETE", `/rest/leads?id=eq.${lead.id}`, undefined, A.jwt)
      assert.equal(del.status, 200)
      assert.equal((await quota(A)).remaining, 0)
      assert.ok((await begin(A)).status >= 400)
    })

    test("a rep can't reset or forge the usage log", async () => {
      const row = (await call("GET", "/rest/lead_usage?select=id,owner_id&limit=1", undefined, A.jwt)).body[0]
      assert.ok(row && row.owner_id === A.id)
      const patch = await call("PATCH", `/rest/lead_usage?id=eq.${row.id}`, { kind: "scan" }, A.jwt)
      assert.ok(patch.status >= 400 || patch.body.length === 0)
      const del = await call("DELETE", `/rest/lead_usage?id=eq.${row.id}`, undefined, A.jwt)
      assert.ok(del.status >= 400 || del.body.length === 0)
      const forged = await call("POST", "/rest/lead_usage", { kind: "lead", provider: "mock", owner_id: B.id }, A.jwt)
      assert.ok(forged.status >= 400, "can't write into another rep's log")
      const backdated = await call("POST", "/rest/lead_usage", { kind: "lead", provider: "mock", created_at: "2000-01-01T00:00:00Z" }, A.jwt)
      assert.ok(backdated.status >= 400, "can't choose the timestamp")
      assert.deepEqual((await call("GET", "/rest/lead_usage?select=id", undefined, B.jwt)).body, [], "B can't see A's log")
    })

    test("duplicates are per rep and don't use up the target; the target caps a mixed scan", async () => {
      const target = await call("PATCH", `/rest/profiles?owner_id=eq.${B.id}`, { daily_lead_target: 5 }, B.jwt)
      assert.equal(target.status, 200)
      // A's businesses are new to B.
      const first = await recordScan(B, firstScan.slice(0, 3), 5)
      assert.equal(first.body.leads_found, 3)
      // 3 known + 3 new, with 2 left today: 3 skipped, 2 stored, 1 over the target.
      const mixed = await recordScan(B, [...firstScan.slice(0, 3), ...firstScan.slice(3, 6)], 5)
      assert.deepEqual([mixed.body.skipped, mixed.body.leads_found, mixed.body.over_quota, mixed.body.remaining], [3, 2, 1, 0])
      assert.equal(await count(B, "leads"), 5)
    })

    test("a scan can't record more than 10 leads", async () => {
      const r = await recordScan(B, [...firstScan, firstScan[0]])
      assert.ok(r.status >= 400, `${r.status}`)
    })

    test("leads are private to their owner", async () => {
      const aLead = (await call("GET", "/rest/leads?select=id,campaign_id&limit=1", undefined, A.jwt)).body[0]
      for (const table of ["campaigns", "leads", "lead_sources"]) {
        const ids = new Set((await call("GET", `/rest/${table}?select=id`, undefined, B.jwt)).body.map((r: { id: string }) => r.id))
        assert.ok(![...ids].includes(aLead.id) && ![...ids].includes(aLead.campaign_id), table)
      }
      assert.deepEqual((await call("GET", `/rest/leads?id=eq.${aLead.id}&select=id`, undefined, B.jwt)).body, [])
      const patch = await call("PATCH", `/rest/leads?id=eq.${aLead.id}`, { status: "archived" }, B.jwt)
      assert.ok(patch.status >= 400 || patch.body.length === 0)
      const del = await call("DELETE", `/rest/leads?id=eq.${aLead.id}`, undefined, B.jwt)
      assert.ok(del.status >= 400 || del.body.length === 0)
      const intoCampaign = await call("POST", "/rest/leads", { campaign_id: aLead.campaign_id, business_name: "Spy", owner_id: B.id }, B.jwt)
      assert.ok(intoCampaign.status >= 400, "can't add a lead to another rep's campaign")
      const source = await call("POST", "/rest/lead_sources", { lead_id: aLead.id, url: "https://spy.example/", owner_id: B.id }, B.jwt)
      assert.ok(source.status >= 400, "can't attach a source to another rep's lead")
      const still = await call("GET", `/rest/leads?id=eq.${aLead.id}&select=status`, undefined, A.jwt)
      assert.deepEqual(still.body, [{ status: "new" }])
    })

    test("the owner can change a lead's status; invalid statuses are refused", async () => {
      const aLead = (await call("GET", "/rest/leads?select=id&limit=1", undefined, A.jwt)).body[0]
      const ok = await call("PATCH", `/rest/leads?id=eq.${aLead.id}`, { status: "qualified" }, A.jwt)
      assert.equal(ok.body[0].status, "qualified")
      const bad = await call("PATCH", `/rest/leads?id=eq.${aLead.id}`, { status: "won" }, A.jwt)
      assert.ok(bad.status >= 400)
    })

    test("signed-out requests are refused", async () => {
      const read = await call("GET", "/rest/leads?select=id")
      assert.ok(read.status >= 400 || (Array.isArray(read.body) && read.body.length === 0))
      assert.ok((await call("POST", "/rest/rpc/record_lead_scan", { p_campaign: campaignJson(5), p_leads: [] })).status >= 400)
      assert.ok((await call("POST", "/rest/rpc/begin_lead_scan", { p_provider: "mock" })).status >= 400)
      assert.ok((await call("POST", "/rest/rpc/lead_quota_state", {})).status >= 400)
    })

    test("at most 20 scans a day", async () => {
      const campaigns = await count(B, "campaigns")
      for (let i = campaigns; i < 20; i++) assert.equal((await recordScan(B, [], 5)).status, 200)
      const over = await recordScan(B, [], 5)
      assert.ok(over.status >= 400 && JSON.stringify(over.body).includes("SR429"), JSON.stringify(over.body))
    })

    describe("real leads and concurrent scans", () => {
      let C: User
      before(async () => {
        C = await makeUser("c")
        await createProfile(C)
      })

      const realLead = (i: number, over: Record<string, unknown> = {}) => ({
        business_name: `Real Business ${i}`, category: "Cafés", address: `Moda Caddesi ${i}, Kadıköy`, website: null,
        external_place_id: `AQAAA-it-${RUN}-${i}`, distance_km: 1.2, opportunity_score: 70, opportunity_reason: "Listed as Coffee Shop.",
        buying_signal: null, matched_services: [], sales_approach: "Visit.", is_simulated: false, data_provider: "amazon-location",
        latitude: 40.99, longitude: 29.03, bearing_deg: 45, place_category: "Coffee Shop", phone: "+90 216 555 01 23",
        email: "hello@real.example", sources: [], ...over,
      })
      const recordRaw = (u: User, leads: unknown[]) =>
        call("POST", "/rest/rpc/record_lead_scan", { p_campaign: { ...campaignJson(10), provider: "amazon-location" }, p_leads: leads }, u.jwt, null)

      test("begin_lead_scan allows 20 scans a day, then refuses before any provider call", async () => {
        for (let i = 0; i < 20; i++) {
          const r = await begin(C)
          assert.equal(r.status, 200, `scan ${i + 1}: ${JSON.stringify(r.body)}`)
        }
        const over = await begin(C)
        assert.ok(over.status >= 400 && JSON.stringify(over.body).includes("SR429"), JSON.stringify(over.body))
        assert.equal((await quota(C)).remaining, 10, "reserving scans doesn't use the lead target")
      })

      test("real listing data is stored and read back as real", async () => {
        const r = await recordRaw(C, [realLead(1)])
        assert.equal(r.status, 200, JSON.stringify(r.body))
        assert.equal(r.body.leads_found, 1)
        const row = (await call("GET", "/rest/leads?select=is_simulated,data_provider,latitude,longitude,bearing_deg,place_category,phone,email,dedupe_key", undefined, C.jwt)).body[0]
        assert.deepEqual(row, {
          is_simulated: false, data_provider: "amazon-location", latitude: 40.99, longitude: 29.03, bearing_deg: 45,
          place_category: "Coffee Shop", phone: "+90 216 555 01 23", email: "hello@real.example", dedupe_key: `place:AQAAA-it-${RUN}-1`,
        })
      })

      test("a lead can't be real and mock at once, or have an impossible bearing; the whole scan is refused", async () => {
        for (const bad of [{ data_provider: "mock" }, { is_simulated: true }, { bearing_deg: 360 }, { latitude: 91 }, { email: "not-an-email" }]) {
          const r = await recordRaw(C, [realLead(2), realLead(3, bad)])
          assert.ok(r.status >= 400, `${JSON.stringify(bad)}: ${r.status}`)
        }
        assert.equal(await count(C, "leads"), 1, "nothing from the refused scans was stored")
        assert.equal((await quota(C)).used, 1)
      })

      test("concurrent scans never store more than the daily target", async () => {
        // 9 left today; three scans finish at the same moment with 15 different businesses.
        const batches = [pool.slice(0, 5), pool.slice(5, 10), pool.slice(10, 15)]
        const results = await Promise.all(batches.map((b) => recordScan(C, b)))
        for (const r of results) assert.equal(r.status, 200, JSON.stringify(r.body))
        const found = results.reduce((n, r) => n + r.body.leads_found, 0)
        const over = results.reduce((n, r) => n + r.body.over_quota, 0)
        assert.equal(found, 9)
        assert.equal(over, 6)
        assert.equal(await count(C, "leads"), 10)
        const q = await quota(C)
        assert.deepEqual([q.used, q.remaining], [10, 0])
      })

      test("concurrent scans of the same businesses store each one once", async () => {
        const target = await call("PATCH", `/rest/profiles?owner_id=eq.${C.id}`, { daily_lead_target: 10 }, C.jwt)
        assert.equal(target.status, 200)
        // The target is met, so prove the dedupe on another rep with room left.
        const D = await makeUser("d")
        await createProfile(D)
        const same = pool.slice(20, 26)
        const results = await Promise.all([recordScan(D, same), recordScan(D, same), recordScan(D, same)])
        assert.equal(results.reduce((n, r) => n + r.body.leads_found, 0), 6)
        assert.equal(results.reduce((n, r) => n + r.body.skipped, 0), 12)
        assert.equal(await count(D, "leads"), 6)
      })
    })

    describe("lead research (website enrichment)", () => {
      const firstLead = async (u: User) => (await call("GET", "/rest/leads?select=id&order=created_at.asc&limit=1", undefined, u.jwt)).body[0].id as string
      const begin = (u: User, leadId: string, provider = "mock") => call("POST", "/rest/rpc/begin_lead_enrichment", { p_lead_id: leadId, p_provider: provider }, u.jwt, null)
      const finish = (u: User, id: string, result: object = { version: 1, status: "complete" }) =>
        call("POST", "/rest/rpc/finish_lead_enrichment", { p_id: id, p_status: "complete", p_result: result }, u.jwt, null)
      let aRun = ""
      let aLead = ""

      test("a rep researches their own lead: reserved, then completed once", async () => {
        aLead = await firstLead(A)
        const r = await begin(A, aLead)
        assert.equal(r.status, 200, JSON.stringify(r.body))
        aRun = r.body
        const rows = await call("GET", `/rest/lead_enrichments?select=status,provider,is_simulated&id=eq.${aRun}`, undefined, A.jwt)
        assert.deepEqual(rows.body, [{ status: "pending", provider: "mock", is_simulated: true }])
        assert.equal((await finish(A, aRun)).status, 204)
        assert.ok((await finish(A, aRun)).status >= 400, "a finished run can't be overwritten")
        const done = await call("GET", `/rest/lead_enrichments?select=status,completed_at&id=eq.${aRun}`, undefined, A.jwt)
        assert.equal(done.body[0].status, "complete")
        assert.ok(done.body[0].completed_at)
      })

      test("another rep can't see, start, finish, change or forge research on it", async () => {
        assert.deepEqual((await call("GET", "/rest/lead_enrichments?select=id", undefined, B.jwt)).body, [])
        assert.ok((await begin(B, aLead)).status >= 400, "B can't research A's lead")
        const bRun = await begin(B, await firstLead(B))
        assert.equal(bRun.status, 200)
        assert.ok((await finish(B, aRun)).status >= 400, "B can't finish A's run")
        const patch = await call("PATCH", `/rest/lead_enrichments?id=eq.${aRun}`, { status: "failed" }, B.jwt)
        assert.deepEqual(patch.body, [], "RLS hides A's row from B's update")
        const forged = await call("POST", "/rest/lead_enrichments", { lead_id: aLead, provider: "website", is_simulated: false }, B.jwt)
        assert.ok(forged.status >= 400, `B can't attach research to A's lead: ${forged.status}`)
        const unauth = await call("GET", "/rest/lead_enrichments?select=id", undefined, undefined)
        assert.ok(unauth.status >= 400 || (Array.isArray(unauth.body) && unauth.body.length === 0), "signed out sees nothing")
        await finish(B, bRun.body)
      })

      test("research can't be deleted or marked real when it was simulated", async () => {
        const del = await call("DELETE", `/rest/lead_enrichments?id=eq.${aRun}`, undefined, A.jwt)
        assert.ok(del.status >= 400, `no delete grant: ${del.status}`)
        const lie = await call("POST", "/rest/lead_enrichments", { lead_id: aLead, provider: "mock", is_simulated: false }, A.jwt)
        assert.ok(lie.status >= 400, "simulated research is always marked simulated")
      })

      test("at most 30 research runs per rep per day, counted under a lock", async () => {
        const lead = await firstLead(B)
        // B used 1 above; 29 more fit, run concurrently; then the limit holds.
        const results = await Promise.all(Array.from({ length: 31 }, () => begin(B, lead)))
        assert.equal(results.filter((r) => r.status === 200).length, 29)
        const refused = results.filter((r) => r.status !== 200)
        assert.equal(refused.length, 2)
        assert.ok(refused.every((r) => JSON.stringify(r.body).includes("SR429")), JSON.stringify(refused[0].body))
      })
    })

    describe("outreach plans (sales strategies)", () => {
      const firstLead = async (u: User) => (await call("GET", "/rest/leads?select=id&order=created_at.asc&limit=1", undefined, u.jwt)).body[0].id as string
      const begin = (u: User, leadId: string, provider = "mock") =>
        call("POST", "/rest/rpc/begin_sales_strategy", { p_lead_id: leadId, p_provider: provider, p_model: provider === "mock" ? "mock-template-v1" : "eu.amazon.nova-2-lite-v1:0" }, u.jwt, null)
      const finish = (u: User, id: string, tokens: [number, number] = [0, 0], status = "complete") =>
        call("POST", "/rest/rpc/finish_sales_strategy", { p_id: id, p_status: status, p_result: { version: 1 }, p_input_tokens: tokens[0], p_output_tokens: tokens[1] }, u.jwt, null)
      const edit = (u: User, id: string, version: number) => call("POST", "/rest/rpc/edit_sales_strategy", { p_id: id, p_result: { version: 1, edited: ["email"] }, p_expected_version: version }, u.jwt, null)
      const row = async (u: User, id: string) =>
        (await call("GET", `/rest/sales_strategies?select=status,provider,is_simulated,version,input_tokens,output_tokens,charged_tokens,edited_at&id=eq.${id}`, undefined, u.jwt)).body[0]
      let aRun = ""
      let aLead = ""

      test("a rep prepares a plan for their own lead: reserved, finished once, then edited by version", async () => {
        aLead = await firstLead(A)
        const r = await begin(A, aLead)
        assert.equal(r.status, 200, JSON.stringify(r.body))
        aRun = r.body
        assert.deepEqual(await row(A, aRun), { status: "pending", provider: "mock", is_simulated: true, version: 1, input_tokens: 0, output_tokens: 0, charged_tokens: 0, edited_at: null })
        assert.ok((await edit(A, aRun, 1)).status >= 400, "a pending plan can't be edited")
        assert.equal((await finish(A, aRun)).status, 204)
        assert.ok((await finish(A, aRun)).status >= 400, "a finished plan can't be finished again")

        const saved = await edit(A, aRun, 1)
        assert.equal(saved.status, 200, JSON.stringify(saved.body))
        assert.equal(saved.body, 2)
        const stale = await edit(A, aRun, 1)
        assert.equal(stale.body?.code, "P0002", "an edit from an older version is refused")
        const after = await row(A, aRun)
        assert.equal(after.version, 2)
        assert.ok(after.edited_at)
      })

      test("a finished plan keeps its outcome and token counts", async () => {
        for (const patch of [{ input_tokens: 0, output_tokens: 1 }, { status: "failed" }, { status: "pending", completed_at: null }]) {
          const r = await call("PATCH", `/rest/sales_strategies?id=eq.${aRun}`, patch, A.jwt)
          assert.ok(r.status >= 400, `${JSON.stringify(patch)}: ${r.status}`)
        }
        const del = await call("DELETE", `/rest/sales_strategies?id=eq.${aRun}`, undefined, A.jwt)
        assert.ok(del.status >= 400, `no delete grant: ${del.status}`)
        const lie = await call("POST", "/rest/sales_strategies", { lead_id: aLead, provider: "mock", model: "x", is_simulated: false }, A.jwt)
        assert.ok(lie.status >= 400, "simulated plans are always marked simulated")
      })

      test("another rep can't see, start, finish, edit or forge plans on someone else's lead", async () => {
        assert.deepEqual((await call("GET", "/rest/sales_strategies?select=id", undefined, B.jwt)).body, [])
        assert.equal((await begin(B, aLead)).body?.code, "22023", "B can't prepare a plan for A's lead")
        const bLead = await firstLead(B)
        const bRun = await begin(B, bLead)
        assert.equal(bRun.status, 200)
        assert.ok((await finish(B, aRun)).status >= 400, "B can't finish A's plan")
        assert.equal((await edit(B, aRun, 2)).body?.code, "P0002", "B can't edit A's plan")
        const patch = await call("PATCH", `/rest/sales_strategies?id=eq.${aRun}`, { result: { hacked: true } }, B.jwt)
        assert.deepEqual(patch.body, [], "RLS hides A's plan from B's update")
        const forged = await call("POST", "/rest/sales_strategies", { lead_id: aLead, provider: "bedrock", model: "x", is_simulated: false }, B.jwt)
        assert.ok(forged.status >= 400, `B can't attach a plan to A's lead: ${forged.status}`)
        const anon = await call("POST", "/rest/rpc/begin_sales_strategy", { p_lead_id: bLead, p_provider: "mock", p_model: "x" }, undefined, null)
        assert.ok(anon.status >= 400, "signed out can't prepare plans")
        assert.equal((await finish(B, bRun.body)).status, 204)
        assert.equal((await row(A, aRun)).version, 2, "A's plan is unchanged")
      })

      test("real requests are held to 100,000 tokens a day, reserved in full while they run", async () => {
        const lead = await firstLead(B)
        // 10 concurrent real requests reserve 10 × 10,000 tokens; the 11th is over budget.
        const results = await Promise.all(Array.from({ length: 11 }, () => begin(B, lead, "bedrock")))
        const ok = results.filter((r) => r.status === 200)
        assert.equal(ok.length, 10, JSON.stringify(results.map((r) => r.status)))
        assert.equal(results.find((r) => r.status !== 200)?.body?.code, "SR431")
        // Two finish having used 2,000 tokens each: 8 × 10,000 reserved + 4,000 used leaves room for one more.
        for (const r of ok.slice(0, 2)) {
          const done = await finish(B, r.body, [1500, 500])
          assert.equal(done.status, 204, JSON.stringify(done.body))
        }
        assert.equal((await row(B, ok[0].body)).charged_tokens, 2000)
        const again = await begin(B, lead, "bedrock")
        assert.equal(again.status, 200, JSON.stringify(again.body))
        assert.equal((await begin(B, lead, "bedrock")).body?.code, "SR431")
        assert.equal((await begin(B, lead, "mock")).status, 200, "mock plans use no tokens")
      })

      test("at most 20 plans per rep per day, counted under a lock", async () => {
        const lead = await firstLead(B)
        // B has 13 today (1 + 10 + 1 real, 1 mock); 7 more fit.
        const results = await Promise.all(Array.from({ length: 9 }, () => begin(B, lead)))
        assert.equal(results.filter((r) => r.status === 200).length, 7)
        assert.ok(results.filter((r) => r.status !== 200).every((r) => r.body?.code === "SR429"))
      })
    })

    describe("personalized videos (assets)", () => {
      const nthLead = async (u: User, n: number) => (await call("GET", `/rest/leads?select=id&order=created_at.asc&limit=1&offset=${n}`, undefined, u.jwt)).body[0].id as string
      const REQ = { rep: { email: "rep@example.com", name: "Rep" }, seller: { companyName: "Moda Creative", website: PROFILE.website, services: ["Branding", "Packaging"] }, lead: { externalId: "x", name: "Lead", website: null, category: null, countryCode: "TR", city: null, opportunityReason: null }, language: "en" }
      const rpc = (u: User | null, name: string, args: Record<string, unknown>) => call("POST", `/rest/rpc/${name}`, args, u?.jwt, null)
      const vBegin = (u: User | null, leadId: string, provider = "mock", language = "en") => rpc(u, "begin_lead_video", { p_lead_id: leadId, p_provider: provider, p_language: language, p_request: REQ })
      const vStart = (u: User, id: string) => rpc(u, "start_lead_video_submission", { p_id: id })
      const vAccept = (u: User, id: string, req: string, status = "queued", stage = "QUEUED") => rpc(u, "accept_lead_video", { p_id: id, p_request_id: req, p_status: status, p_stage: stage })
      const vNote = (u: User, id: string, final = false) => rpc(u, "note_lead_video_send_error", { p_id: id, p_message: "Shlau Agency didn’t confirm the request.", p_final: final })
      const vCancel = (u: User, id: string) => rpc(u, "cancel_lead_video", { p_id: id })
      const vClaim = (u: User, id: string) => rpc(u, "claim_lead_video_poll", { p_id: id })
      const vFail = (u: User, id: string, missingFiles?: boolean) => rpc(u, "record_lead_video_poll_failure", missingFiles === undefined ? { p_id: id } : { p_id: id, p_missing_files: missingFiles })
      const vClaimLinks = (u: User, id: string, force = false) => rpc(u, "claim_lead_video_link_refresh", { p_id: id, p_force: force })
      const vRelink = (u: User, id: string, url: string | null, thumb: string | null = null) => rpc(u, "refresh_lead_video_links", { p_id: id, p_url: url, p_thumbnail_url: thumb })
      // Test-only clock moves, as the local database admin: the day's count, and a video's age (the guard trigger
      // would refuse moving submitted_at back, so it's off for that one statement, in a transaction).
      const freeDay = (u: User) => cli(["db", "query", `update public.lead_video_requests set created_at = created_at - interval '1 day' where owner_id = '${u.id}'`])
      const age = (id: string, minutes: number) =>
        cli(["db", "query", `begin; alter table public.assets disable trigger assets_guard; update public.assets set submitted_at = submitted_at - interval '${minutes} minutes', created_at = created_at - interval '${minutes} minutes' where id = '${id}'; alter table public.assets enable trigger assets_guard; commit;`])
      const TIMEOUT = "Shlau Agency didn’t finish this video within 2½ hours, so Radar stopped waiting for it. Generate a new one."
      const vRecord = (u: User, id: string, status: string, stage: string, links: (string | null)[] = [null, null, null], error: string | null = null) =>
        rpc(u, "record_lead_video_status", { p_id: id, p_status: status, p_stage: stage, p_url: links[0], p_share_url: links[1], p_thumbnail_url: links[2], p_error: error })
      const vRow = async (u: User, id: string) =>
        (await call("GET", `/rest/assets?select=status,provider,language,prompt,external_job_id,external_stage,url,share_url,thumbnail_url,links_refreshed_at,error_message,submit_attempts,poll_failures,next_poll_at,completed_at&id=eq.${id}`, undefined, u.jwt)).body[0]
      const job = async (u: User, id: string) => (await call("GET", `/rest/jobs?select=type,status,attempts,result&type=eq.generate_asset&payload->>asset_id=eq.${id}`, undefined, u.jwt)).body[0]
      const LINKS = ["https://cdn.shlau.example/v/1.mp4", "https://share.shlau.example/v/1", "https://cdn.shlau.example/v/1.jpg"]
      const ids: string[] = []

      test("a video is reserved with its request, sent once, polled no faster than every 5 s, then stored with its links", async () => {
        const lead = await nthLead(A, 1)
        const r = await vBegin(A, lead)
        assert.equal(r.status, 200, JSON.stringify(r.body))
        const id = r.body as string
        ids.push(id)
        const fresh = await vRow(A, id)
        assert.equal(fresh.status, "pending")
        assert.equal(fresh.language, "en")
        assert.deepEqual(JSON.parse(fresh.prompt), REQ, "the exact request body is kept for resends")
        assert.deepEqual(await job(A, id), { type: "generate_asset", status: "queued", attempts: 0, result: null })
        assert.ok((await call("GET", "/rest/lead_video_requests?select=asset_id", undefined, A.jwt)).body.some((x: { asset_id: string }) => x.asset_id === id))

        assert.equal((await vStart(A, id)).body, 1)
        assert.equal((await vAccept(A, id, "req_it_1")).status, 204)
        assert.equal((await vRow(A, id)).external_job_id, "req_it_1")
        assert.equal((await vClaim(A, id)).body, false, "not before 5 seconds")
        await new Promise((r) => setTimeout(r, 5200))
        assert.equal((await vClaim(A, id)).body, true)
        assert.equal((await vClaim(A, id)).body, false, "the next poll is booked 5 seconds out")

        assert.equal((await vRecord(A, id, "processing", "RENDERING")).status, 204)
        assert.equal((await job(A, id)).status, "running")
        assert.equal((await vRecord(A, id, "succeeded", "SUCCEEDED", ["http://evil.example/x.mp4", LINKS[1], null])).body?.code, "23514", "http media links are refused")
        assert.equal((await vRecord(A, id, "succeeded", "SUCCEEDED", [LINKS[0], "javascript:alert(1)", null])).body?.code, "23514")
        assert.equal((await vRecord(A, id, "succeeded", "SUCCEEDED", [LINKS[0], "https://u:p@share.shlau.example/v/1", null])).body?.code, "23514", "no credentials in links")
        assert.equal((await vRecord(A, id, "succeeded", "SUCCEEDED", [LINKS[0], null, null])).body?.code, "23514", "a ready video needs its share link")
        assert.equal((await vRecord(A, id, "succeeded", "SUCCEEDED", LINKS)).status, 204)
        const done = await vRow(A, id)
        assert.deepEqual([done.status, done.external_stage, done.url, done.share_url, done.thumbnail_url], ["succeeded", "SUCCEEDED", ...LINKS])
        assert.ok(done.completed_at)
        assert.deepEqual(await job(A, id), { type: "generate_asset", status: "succeeded", attempts: 1, result: { url: LINKS[0], share_url: LINKS[1], thumbnail_url: LINKS[2] } })
        assert.ok(done.links_refreshed_at, "its links count as signed now")
        assert.equal((await vRecord(A, id, "failed", "FAILED", undefined, "x")).body?.code, "22023", "a finished video doesn't change")
        assert.ok((await call("PATCH", `/rest/assets?id=eq.${id}`, { share_url: "https://other.example/v" }, A.jwt)).status >= 400)
      })

      test("a ready video gets freshly signed MP4 and thumbnail links, at most every 30 s; its share link and everything else stay", async () => {
        const id = ids[0]
        const booked = Date.parse((await vRow(A, id)).next_poll_at)
        await new Promise((r) => setTimeout(r, Math.max(booked - Date.now(), 0) + 300)) // the last status poll's booking
        assert.equal((await vClaimLinks(A, id)).body, false, "fresh links aren't re-signed")
        assert.equal((await vClaimLinks(A, id, true)).body, true, "the player couldn't load them")
        assert.equal((await vClaimLinks(A, id, true)).body, false, "not again within 30 seconds")
        const before = await vRow(A, id)
        const fresh = ["https://cdn.shlau.example/v/1.mp4?sig=2", "https://cdn.shlau.example/v/1.jpg?sig=2"]
        assert.equal((await vRelink(A, id, fresh[0], fresh[1])).status, 204)
        const after = await vRow(A, id)
        assert.deepEqual([after.status, after.url, after.thumbnail_url, after.share_url], ["succeeded", fresh[0], fresh[1], LINKS[1]])
        assert.ok(Date.parse(after.links_refreshed_at) >= Date.parse(before.links_refreshed_at))
        assert.equal((await vRelink(A, id, null)).body?.code, "22023", "a ready video keeps a file link")
        assert.equal((await vRelink(A, id, "http://evil.example/x.mp4")).body?.code, "23514", "the same link rules")
        for (const patch of [{ url: "https://cdn.shlau.example/other.mp4" }, { share_url: "https://share.shlau.example/v/2" }, { status: "failed" }, { error_message: "x" }, { links_refreshed_at: "2000-01-01T00:00:00Z" }]) {
          const p = await call("PATCH", `/rest/assets?id=eq.${id}`, patch, A.jwt)
          assert.ok(p.status >= 400, `${JSON.stringify(patch)}: ${p.status}`)
        }
        assert.equal((await vRelink(B, id, fresh[0])).body?.code, "22023", "another rep can't touch it")
        assert.equal((await vClaimLinks(B, id, true)).body, false)
      })

      test("status only moves forward, the request id is set once, polls can't be pulled earlier, and nothing is deleted", async () => {
        freeDay(A)
        const r = await vBegin(A, await nthLead(A, 1))
        assert.equal(r.status, 200, JSON.stringify(r.body))
        const id = r.body as string
        ids.push(id)
        await vStart(A, id)
        assert.equal((await vAccept(A, id, "req_it_2", "processing", "SELLER_ONBOARDING")).status, 204)
        for (const patch of [{ status: "queued" }, { status: "pending" }, { status: "cancelled" }, { external_job_id: "req_other" }, { next_poll_at: "2000-01-01T00:00:00Z" }, { submit_attempts: 0 }, { prompt: "{}" }, { provider: "shlau" }]) {
          const p = await call("PATCH", `/rest/assets?id=eq.${id}`, patch, A.jwt)
          assert.ok(p.status >= 400, `${JSON.stringify(patch)}: ${p.status}`)
        }
        assert.ok((await call("DELETE", `/rest/assets?id=eq.${id}`, undefined, A.jwt)).status >= 400, "no delete grant on assets")
        assert.ok((await call("DELETE", `/rest/lead_video_requests?asset_id=eq.${id}`, undefined, A.jwt)).status >= 400, "the request log only grows")

        const before = Date.now()
        assert.equal((await vFail(A, id)).status, 204, "a failed poll")
        const after = await vRow(A, id)
        assert.equal(after.status, "processing", "a failed poll never fails the video")
        assert.equal(after.poll_failures, 1)
        assert.ok(Date.parse(after.next_poll_at) >= before + 9_000, "the next poll waits longer after a failure")
        assert.equal((await vClaim(A, id)).body, false)
        assert.equal((await vClaimLinks(A, id, true)).body, false, "links are re-signed only for ready videos")
        assert.equal((await vRelink(A, id, LINKS[0])).body?.code, "22023")

        assert.equal((await vRecord(A, id, "failed", "FAILED", undefined, null)).status, 204)
        const failed = await vRow(A, id)
        assert.equal(failed.status, "failed")
        assert.ok(failed.error_message, "a failure always has a reason")
        assert.equal((await job(A, id)).status, "failed")
      })

      test("a lost answer keeps the request: resent with the same key at most 3 times, or given up", async () => {
        freeDay(A)
        const r = await vBegin(A, await nthLead(A, 2))
        assert.equal(r.status, 200, JSON.stringify(r.body))
        const id = r.body as string
        ids.push(id)
        assert.equal((await vStart(A, id)).body, 1)
        assert.equal((await vStart(A, id)).body?.code, "SR409", "no second send while one is in flight")
        assert.equal((await vCancel(A, id)).body?.code, "22023", "can't give up a send in flight")
        assert.equal((await vNote(A, id)).status, 204)
        const lost = await vRow(A, id)
        assert.deepEqual([lost.status, lost.external_job_id, lost.submit_attempts], ["pending", null, 1])
        assert.ok(lost.error_message)
        assert.equal((await vStart(A, id)).body, 2)
        await vNote(A, id)
        assert.equal((await vStart(A, id)).body, 3)
        await vNote(A, id)
        assert.equal((await vStart(A, id)).body?.code, "SR429", "at most 3 sends")
        assert.equal((await vAccept(A, id, "req_it_3", "succeeded", "SUCCEEDED")).body?.code, "22023", "a confirmation is queued or processing")
        assert.equal((await vCancel(A, id)).status, 204)
        assert.equal((await vRow(A, id)).status, "cancelled")
        assert.equal((await job(A, id)).status, "cancelled")
        assert.equal((await vNote(A, id)).body?.code, "22023")
      })

      test("1 video per rep per day; deleting a lead doesn't give it back", async () => {
        assert.equal((await vBegin(A, await nthLead(A, 3))).body?.code, "SR429")
        const del = await call("DELETE", `/rest/leads?id=eq.${await nthLead(A, 1)}`, undefined, A.jwt)
        assert.ok(del.status < 300, `lead delete: ${del.status}`)
        assert.equal((await call("GET", `/rest/assets?select=id&id=in.(${ids.slice(0, 2).join(",")})`, undefined, A.jwt)).body.length, 0, "its videos went with it")
        assert.equal((await vBegin(A, await nthLead(A, 2))).body?.code, "SR429", "the day's count stays")
      })

      test("no polling forever: past the deadline a poll, a failed poll or the next video ends it", async () => {
        const sent = async () => {
          freeDay(A)
          const r = await vBegin(A, await nthLead(A, 1))
          assert.equal(r.status, 200, JSON.stringify(r.body))
          const id = r.body as string
          await vStart(A, id)
          assert.equal((await vAccept(A, id, `req_late_${id.slice(0, 8)}`, "processing", "RENDERING")).status, 204)
          return id
        }
        const ended = async (id: string) => {
          const row = await vRow(A, id)
          assert.deepEqual([row.status, row.external_stage, row.error_message], ["failed", "FAILED", TIMEOUT])
          assert.ok(row.completed_at)
          assert.equal((await job(A, id)).status, "failed")
        }

        const polled = await sent()
        age(polled, 149)
        assert.equal((await vRecord(A, polled, "processing", "RENDERING")).status, 204)
        assert.equal((await vRow(A, polled)).status, "processing", "still inside the deadline")
        age(polled, 2)
        assert.equal((await vRecord(A, polled, "processing", "RENDERING")).status, 204)
        await ended(polled)

        const unanswered = await sent()
        age(unanswered, 151)
        assert.equal((await vFail(A, unanswered)).status, 204)
        await ended(unanswered)

        const abandoned = await sent()
        age(abandoned, 151)
        freeDay(A)
        const next = await vBegin(A, await nthLead(A, 2))
        assert.equal(next.status, 200, `an abandoned video doesn't hold the slot: ${JSON.stringify(next.body)}`)
        await ended(abandoned)
        await vStart(A, next.body as string)
        await vNote(A, next.body as string, true)
      })

      test("a SUCCEEDED answer without its files is retried, then fails after 6 in a row", async () => {
        freeDay(A)
        const r = await vBegin(A, await nthLead(A, 1))
        assert.equal(r.status, 200, JSON.stringify(r.body))
        const id = r.body as string
        await vStart(A, id)
        await vAccept(A, id, "req_nofiles", "processing", "RENDERING")
        for (let i = 1; i <= 5; i++) {
          assert.equal((await vFail(A, id, true)).status, 204)
          const row = await vRow(A, id)
          assert.deepEqual([row.status, row.poll_failures], ["processing", i], `problem poll ${i}`)
        }
        assert.equal((await vFail(A, id, true)).status, 204)
        const row = await vRow(A, id)
        assert.equal(row.status, "failed")
        assert.match(row.error_message, /didn’t deliver its file/)
        assert.equal(row.url, null, "nothing is stored as ready")
      })

      test("one video in progress per rep, even under concurrent requests and direct inserts; reps are isolated", async () => {
        const bLead = await nthLead(B, 0)
        const results = await Promise.all(Array.from({ length: 6 }, () => vBegin(B, bLead)))
        const ok = results.filter((r) => r.status === 200)
        assert.equal(ok.length, 1, JSON.stringify(results.map((r) => r.status)))
        assert.ok(results.filter((r) => r.status !== 200).every((r) => r.body?.code === "SR409"))
        const bId = ok[0].body as string
        const direct = await call("POST", "/rest/assets", { lead_id: bLead, kind: "video", provider: "mock", language: "en" }, B.jwt)
        assert.equal(direct.body?.code, "SR409", "a direct insert is held to the same limits")

        const mine = (await call("GET", "/rest/assets?select=id", undefined, B.jwt)).body as { id: string }[]
        assert.deepEqual(mine.map((x) => x.id), [bId], "B sees only their own videos")
        const aId = ids[2]
        assert.equal((await vStart(B, aId)).body?.code, "22023")
        assert.equal((await vCancel(B, aId)).body?.code, "22023")
        assert.equal((await vRecord(B, aId, "processing", "RENDERING")).body?.code, "22023")
        assert.equal((await vClaim(B, aId)).body, false)
        assert.deepEqual((await call("PATCH", `/rest/assets?id=eq.${aId}`, { error_message: "x" }, B.jwt)).body, [], "RLS hides A's video from B")
        assert.equal((await vBegin(B, await nthLead(A, 2))).body?.code, "22023", "B can't make a video for A's lead")
        assert.ok((await vBegin(null, bLead)).status >= 400, "signed out can't request videos")
        assert.equal((await call("GET", "/rest/lead_video_requests?select=id", undefined, B.jwt)).body.length, 1)

        assert.equal((await vBegin(B, bLead, "shlau")).body?.code, "SR403", "a simulated lead is never sent to the live Agency")
        await vStart(B, bId)
        assert.equal((await vNote(B, bId, true)).status, 204, "a refused request fails")
        assert.equal((await vRow(B, bId)).status, "failed")
        const directOk = await call("POST", "/rest/assets", { lead_id: bLead, kind: "video", provider: "mock", language: "en", status: "succeeded", url: LINKS[0] }, B.jwt)
        assert.ok(directOk.status >= 400, "a direct insert can't set its status or links")
        assert.equal((await call("POST", "/rest/assets", { lead_id: bLead, kind: "video", provider: "mock", language: "en" }, B.jwt)).body?.code, "SR429", "a direct insert counts against the day too")
        freeDay(B)
        const plain = await call("POST", "/rest/assets", { lead_id: bLead, kind: "video", provider: "mock", language: "en" }, B.jwt)
        assert.equal(plain.status, 201, JSON.stringify(plain.body))
        assert.equal(plain.body[0].status, "pending")
        assert.equal((await call("GET", "/rest/lead_video_requests?select=id", undefined, B.jwt)).body.length, 2, "and it counts against the day")
      })
    })

    test("deleting a rep deletes their campaigns, leads, sources, usage log, research, outreach plans and videos", async () => {
      deleteUser(A.email)
      const rows = JSON.parse(
        cli(["db", "query", `select (select count(*) from public.leads where owner_id = '${A.id}') + (select count(*) from public.campaigns where owner_id = '${A.id}') + (select count(*) from public.lead_sources where owner_id = '${A.id}') + (select count(*) from public.business_analyses where owner_id = '${A.id}') + (select count(*) from public.lead_usage where owner_id = '${A.id}') + (select count(*) from public.lead_enrichments where owner_id = '${A.id}') + (select count(*) from public.sales_strategies where owner_id = '${A.id}') + (select count(*) from public.assets where owner_id = '${A.id}') + (select count(*) from public.jobs where owner_id = '${A.id}') + (select count(*) from public.lead_video_requests where owner_id = '${A.id}') as n`]),
      )
      assert.equal(Number(rows[0].n), 0)
      assert.equal(await count(B, "leads"), 5, "B's leads are untouched")
    })
  })
})
