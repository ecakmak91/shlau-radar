import assert from "node:assert/strict"
import { describe, test } from "node:test"

import { generateMockAnalysis } from "@/lib/analysis/mock-provider"
import type { BusinessAnalysis } from "@/lib/analysis/schema"
import {
  dedupeKeyOf,
  filterAndSortLeads,
  type LeadCandidate,
  type LeadRow,
  parseLeadCandidate,
  scanReadiness,
  selectNewLeads,
} from "@/lib/leads/core"
import { categoryOf, MockLeadDiscoveryProvider, mockTerritoryPool, signalFits, slugify } from "@/lib/leads/mock-provider"
import type { LeadDiscoveryInput } from "@/lib/leads/provider"

/* Three different businesses, analysed by the mock analysis provider. */
const PROFILES = {
  creative: { website: "https://moda-creative.example", companyName: "Moda Creative", location: "Kadıköy, Istanbul", countryCode: "TR" },
  software: { website: "https://brightcode-software.example", companyName: "BrightCode", location: "Manchester", countryCode: "GB" },
  coffee: { website: "https://ember-coffee-roasters.example", companyName: "Ember Roasters", location: "Kreuzberg, Berlin", countryCode: "DE" },
} as const

const analysisOf = (key: keyof typeof PROFILES) => generateMockAnalysis({ ...PROFILES[key], attempt: 1 })

function inputFor(key: keyof typeof PROFILES, radiusKm = 25, limit = 10, analysis?: BusinessAnalysis): LeadDiscoveryInput {
  const p = PROFILES[key]
  return {
    territory: { location: p.location, countryCode: p.countryCode, radiusKm },
    seller: { companyName: p.companyName, website: p.website },
    analysis: analysis ?? analysisOf(key),
    limit,
    excludeKeys: new Set(),
  }
}

const provider = new MockLeadDiscoveryProvider(dedupeKeyOf)

describe("mock lead discovery", () => {
  test("is deterministic for the same territory and analysis", async () => {
    assert.deepEqual(await provider.discover(inputFor("creative")), await provider.discover(inputFor("creative")))
  })

  test("follows the business profile: every lead is in one of the rep's customer industries", async () => {
    for (const key of Object.keys(PROFILES) as (keyof typeof PROFILES)[]) {
      const analysis = analysisOf(key)
      const industries = new Set(analysis.customerIndustries.map((i) => i.text))
      const services = new Set(analysis.services.map((i) => i.text))
      const leads = await provider.discover(inputFor(key))
      assert.equal(leads.length, 10, key)
      for (const lead of leads) {
        assert.ok(industries.has(lead.industry), `${key}: ${lead.industry}`)
        assert.ok(lead.matchedServices.length >= 1 && lead.matchedServices.every((s) => services.has(s)), key)
      }
    }
  })

  test("different businesses get different leads", async () => {
    const names = async (key: keyof typeof PROFILES) => new Set((await provider.discover(inputFor(key))).map((l) => l.businessName))
    const [a, b, c] = await Promise.all([names("creative"), names("software"), names("coffee")])
    assert.notDeepEqual(a, b)
    assert.notDeepEqual(b, c)
    assert.notDeepEqual(a, c)
  })

  test("follows the rep's corrections: an added customer industry is searched", async () => {
    const corrected = analysisOf("creative")
    corrected.customerIndustries = [{ text: "Wedding venues", confidence: "confirmed" }]
    const leads = mockTerritoryPool(inputFor("creative", 25, 10, corrected))
    assert.ok(leads.length > 0)
    assert.ok(leads.every((l) => l.industry === "Wedding venues"))
    assert.equal(categoryOf("Wedding venues")?.id, "venue")
  })

  test("returns exactly the daily target: 5 or 10, best first", async () => {
    for (const limit of [5, 10]) {
      const leads = await provider.discover(inputFor("software", 25, limit))
      assert.equal(leads.length, limit)
      for (let i = 1; i < leads.length; i++) assert.ok(leads[i - 1].opportunityScore >= leads[i].opportunityScore)
    }
  })

  test("every lead is complete, valid and marked simulated", async () => {
    const leads = await provider.discover(inputFor("creative", 10))
    for (const lead of leads) {
      assert.deepEqual(parseLeadCandidate(lead), lead, lead.businessName)
      assert.ok(lead.businessName && lead.industry && lead.address && lead.buyingSignal && lead.whyFit && lead.salesApproach)
      assert.match(lead.website ?? "", /^https:\/\/[a-z0-9-]+\.example\/$/, "websites use the reserved .example domain")
      assert.ok(lead.distanceKm > 0 && lead.distanceKm <= 10)
      assert.ok(lead.opportunityScore >= 0 && lead.opportunityScore <= 100)
      assert.equal(lead.isSimulated, true)
      assert.ok(lead.sources.length >= 2)
      for (const s of lead.sources) {
        assert.equal(s.isSimulated, true)
        assert.match(new URL(s.url).hostname, /\.example$/)
      }
    }
    assert.match(leads[0].address, /No: \d+, Kadıköy, Istanbul$/, "Turkish address format")
  })

  test("the radius bounds distance and pool size", () => {
    const small = mockTerritoryPool(inputFor("coffee", 5))
    const large = mockTerritoryPool(inputFor("coffee", 100))
    assert.ok(small.every((l) => l.distanceKm <= 5))
    assert.ok(large.length > small.length)
  })

  test("repeated scans never repeat a business, then run out", async () => {
    const pool = mockTerritoryPool(inputFor("creative", 5))
    const known = new Set<string>()
    let scans = 0
    while (true) {
      const leads = await provider.discover({ ...inputFor("creative", 5), excludeKeys: known })
      if (leads.length === 0) break
      for (const lead of leads) {
        const key = dedupeKeyOf(lead)
        assert.ok(!known.has(key), `duplicate ${key}`)
        known.add(key)
      }
      scans++
      assert.ok(scans < 20, "pool should run out")
    }
    assert.equal(known.size, pool.length)
    assert.equal(new Set(pool.map(dedupeKeyOf)).size, pool.length, "pool has no internal duplicates")
  })

  test("only cites an ideal customer profile related to the lead's industry", () => {
    for (const key of Object.keys(PROFILES) as (keyof typeof PROFILES)[]) {
      const analysis = analysisOf(key)
      for (const lead of mockTerritoryPool(inputFor(key, 50))) {
        const cited = lead.whyFit.match(/ideal customer “([^”]+)”/)?.[1]
        if (!cited) continue
        const profile = analysis.idealCustomerProfiles.find((p) => p.text === cited)
        assert.ok(profile, cited)
        const text = `${profile.text} ${profile.detail ?? ""}`.toLocaleLowerCase("en")
        const words = [...(categoryOf(lead.industry)?.keys ?? []), ...lead.industry.toLocaleLowerCase("en").split(/[^\p{L}]+/u).filter((w) => w.length > 3)]
        assert.ok(words.some((w) => text.includes(w)), `${lead.industry} cites unrelated “${cited}”`)
      }
    }
  })

  test("buying signals fit the kind of business and vary", () => {
    assert.equal(signalFits("Seasonal menu or collection change", "property"), false)
    assert.equal(signalFits("Seasonal menu or collection change", "food"), true)
    assert.equal(signalFits("Recently opened or renovated", "property"), true)
    for (const key of Object.keys(PROFILES) as (keyof typeof PROFILES)[]) {
      const pool = mockTerritoryPool(inputFor(key, 50))
      const analysis = analysisOf(key)
      for (const lead of pool) {
        const signal = analysis.buyingSignals.find((s) => lead.buyingSignal.startsWith(`${s.text}.`))
        assert.ok(signal, lead.buyingSignal)
        const fitting = analysis.buyingSignals.filter((s) => signalFits(s.text, categoryOf(lead.industry)?.id))
        if (fitting.length) assert.ok(signalFits(signal.text, categoryOf(lead.industry)?.id), `${lead.industry}: ${signal.text}`)
      }
      const top = pool.slice(0, 10).map((l) => l.buyingSignal.split(".")[0])
      assert.ok(new Set(top).size >= 2, `${key}: top leads share one signal`)
    }
  })

  test("no business is a renamed copy of another", () => {
    for (const key of Object.keys(PROFILES) as (keyof typeof PROFILES)[]) {
      const names = mockTerritoryPool(inputFor(key, 100)).map((l) => l.businessName)
      assert.equal(new Set(names).size, names.length, key)
      for (const a of names) for (const b of names) if (a !== b) assert.ok(!b.startsWith(`${a} `), `${key}: “${b}” copies “${a}”`)
    }
  })

  test("slugs are ASCII so they make valid hostnames", () => {
    assert.equal(slugify("Çınar Café & Co Kadıköy"), "cinar-cafe-and-co-kadikoy")
  })
})

describe("duplicate keys", () => {
  const base = { businessName: "Corner Café", address: "1 High St" }
  test("mirror the database's dedupe_key", () => {
    assert.equal(dedupeKeyOf({ ...base, website: null, externalPlaceId: " AWS-123 " }), "place:AWS-123")
    assert.equal(dedupeKeyOf({ ...base, website: "HTTPS://WWW.Corner-Cafe.example:443/menu?x=1" }), "web:corner-cafe.example")
    assert.equal(dedupeKeyOf({ ...base, website: "corner-cafe.example" }), "web:corner-cafe.example")
    assert.equal(dedupeKeyOf({ businessName: "  Corner   Café ", address: " 1  High St ", website: null }), "name:corner café|1 high st")
  })
})

describe("selecting new leads from provider output", () => {
  const lead = (name: string, score: number, website: string | null): Partial<LeadCandidate> => ({
    businessName: name,
    industry: "Cafés",
    address: "1 High St",
    website,
    distanceKm: 1,
    opportunityScore: score,
    sources: [],
  })

  test("drops invalid, known and repeated businesses; sorts; caps", () => {
    const out = selectNewLeads(
      [
        lead("A", 60, "https://a.example/"),
        lead("A again", 90, "https://www.a.example/other"), // same host as A
        lead("Known", 99, "https://known.example/"),
        { businessName: "", address: "x", distanceKm: 1, opportunityScore: 50 }, // invalid
        lead("B", 70, "https://b.example/"),
        lead("C", 65, null),
        lead("D", 40, "https://d.example/"),
      ],
      new Set(["web:known.example"]),
      3,
    )
    assert.deepEqual(out.map((l) => l.businessName), ["A again", "B", "C"])
  })

  test("cleans hostile provider output", () => {
    const parsed = parseLeadCandidate({
      ...lead("X", 150, "javascript:alert(1)"),
      whyFit: "y".repeat(5000),
      matchedServices: ["Video", "Video", "", 7],
      sources: [{ url: "ftp://x.example" }, { url: "https://x.example/", sourceType: "bogus" }],
    })
    assert.ok(parsed)
    assert.equal(parsed.website, null)
    assert.equal(parsed.opportunityScore, 100)
    assert.equal(parsed.whyFit.length, 4000)
    assert.deepEqual(parsed.matchedServices, ["Video"])
    assert.equal(parsed.sources.length, 1)
    assert.equal(parsed.sources[0].sourceType, "other")
    assert.equal(parsed.isSimulated, true, "unmarked data counts as simulated")
    assert.equal(parseLeadCandidate({ ...lead("Far", 50, null), distanceKm: 900 }), null)
  })
})

describe("scan readiness", () => {
  const profile = { website: "https://a.example", location: "Kadıköy", countryCode: "TR" }
  const analysis = analysisOf("creative")
  test("needs a current analysis with industries and services", () => {
    assert.deepEqual(scanReadiness({ ...profile, location: null }, null), { ready: false, reason: "no-territory" })
    assert.deepEqual(scanReadiness(profile, null), { ready: false, reason: "no-analysis" })
    assert.deepEqual(scanReadiness(profile, { website: "https://old.example", analysis }), { ready: false, reason: "stale-analysis" })
    assert.deepEqual(scanReadiness(profile, { website: profile.website, analysis: { ...analysis, customerIndustries: [] } }), { ready: false, reason: "no-industries" })
    assert.deepEqual(scanReadiness(profile, { website: profile.website, analysis: { ...analysis, services: [] } }), { ready: false, reason: "no-services" })
    const ok = scanReadiness(profile, { website: profile.website, analysis })
    assert.equal(ok.ready, true)
  })
})

describe("lead list sorting and filters", () => {
  const row = (id: string, score: number, distance: number, industry: string, status: LeadRow["status"], createdAt: string): LeadRow => ({
    id, businessName: `Biz ${id}`, industry, website: null, address: null, distanceKm: distance, opportunityScore: score,
    buyingSignal: null, whyFit: null, matchedServices: [], salesApproach: null, status, isSimulated: true,
    dataProvider: "mock", bearingDeg: null, placeCategory: null, phone: null, email: null,
    campaignId: "c", createdAt, sources: [],
  })
  const rows = [
    row("a", 90, 8, "Cafés", "new", "2026-12-17T10:00:00Z"),
    row("b", 55, 1, "Hotels", "contacted", "2026-12-17T11:00:00Z"),
    row("c", 75, 3, "Cafés", "archived", "2026-12-16T09:00:00Z"),
    row("d", 86, 2, "Hotels", "disqualified", "2026-12-17T12:00:00Z"),
  ]
  const ids = (r: LeadRow[]) => r.map((x) => x.id)

  test("sorts by score, distance, name and newest", () => {
    const all = { minScore: 0, industry: "all", status: "all" } as const
    assert.deepEqual(ids(filterAndSortLeads(rows, all, "score")), ["a", "d", "c", "b"])
    assert.deepEqual(ids(filterAndSortLeads(rows, all, "distance")), ["b", "d", "c", "a"])
    assert.deepEqual(ids(filterAndSortLeads(rows, all, "name")), ["a", "b", "c", "d"])
    assert.deepEqual(ids(filterAndSortLeads(rows, all, "newest")), ["d", "b", "a", "c"])
  })

  test("filters by minimum score, industry and status", () => {
    assert.deepEqual(ids(filterAndSortLeads(rows, { minScore: 85, industry: "all", status: "all" }, "score")), ["a", "d"])
    assert.deepEqual(ids(filterAndSortLeads(rows, { minScore: 0, industry: "Cafés", status: "all" }, "score")), ["a", "c"])
    assert.deepEqual(ids(filterAndSortLeads(rows, { minScore: 0, industry: "all", status: "open" }, "score")), ["a", "b"])
    assert.deepEqual(ids(filterAndSortLeads(rows, { minScore: 0, industry: "all", status: "contacted" }, "score")), ["b"])
    assert.deepEqual(ids(filterAndSortLeads(rows, { minScore: 70, industry: "Hotels", status: "open" }, "score")), [])
  })
})
