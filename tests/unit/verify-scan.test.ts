import assert from "node:assert/strict"
import { afterEach, describe, test } from "node:test"

import { type FetchSiteOptions, type SiteSnapshot, WebsiteFetchError } from "@/lib/analysis/website-fetcher"
import type { LeadCandidate } from "@/lib/leads/core"
import { leadDiscoverySimulated } from "@/lib/leads/index"
import { buildVerifiedLead, nameWords, siteShowsName, verifyCandidates } from "@/lib/leads/verify-scan"

/** A listing as the live provider returns it: everything here is Amazon Location data. */
function candidate(name: string, website: string | null, over: Partial<LeadCandidate> = {}): LeadCandidate {
  return {
    businessName: name,
    industry: "Fitness studios",
    website,
    address: "Listed Street 1, 10000 Listed Town",
    externalPlaceId: `place-${name}`,
    distanceKm: 2.4,
    latitude: 48.12,
    longitude: 9.34,
    bearingDeg: 120,
    placeCategory: "Gym",
    phone: "+49 30 111111",
    email: "listed@listing.example",
    opportunityScore: 78,
    buyingSignal: "",
    whyFit: "Listed as Gym on Amazon Location. 2.4 km south-east of Listed Town.",
    matchedServices: ["Social media content", "Ad campaigns"],
    salesApproach: "Visit in person: 2.4 km away.",
    dataProvider: "amazon-location",
    isSimulated: false,
    sources: [{ url: website ?? "https://none.example", title: "Website listed for this business", sourceType: "website", isSimulated: false }],
    ...over,
  }
}

const page = (url: string, title: string, text: string, html = `<html><body><main>${text}</main></body></html>`) => ({ url, title, text, truncated: false, instructionLike: false, html })

/** Websites keyed by the address asked for. */
function web(sites: Record<string, SiteSnapshot | Error>) {
  const asked: string[] = []
  const fetchSite = async (website: string, options: FetchSiteOptions): Promise<SiteSnapshot> => {
    options.signal?.throwIfAborted()
    asked.push(website)
    const site = sites[website]
    if (!site) throw new WebsiteFetchError("unreachable")
    if (site instanceof Error) throw site
    return site
  }
  return { fetchSite, asked }
}

const birke: SiteSnapshot = {
  skipped: 0,
  pages: [
    page("https://birke-training.example/", "Startseite - Birke Personal Training", "Mara Birke Personal Training. Stark. Persönlich. Individuell. Telefon: 030 5550100 E-Mail: info@birke-training.example"),
    page("https://birke-training.example/impressum", "Impressum", "Mara Birke Birke Training Musterweg 7 10000 Musterstadt"),
  ],
}

const deps = (sites: Record<string, SiteSnapshot | Error>, existing: string[] = []) => {
  const w = web(sites)
  return { w, deps: { fetchSite: w.fetchSite, sellerServices: ["Social media content", "Ad campaigns"], existingKeys: new Set(existing) } }
}

describe("matching the name on the website", () => {
  test("ignores legal forms, punctuation and accents", () => {
    assert.deepEqual(nameWords("Café Nero GmbH & Co. KG"), ["cafe", "nero"])
    assert.deepEqual(nameWords("Kuaför Şebnem Ltd. Şti."), ["kuafor", "sebnem"])
  })

  test("finds the words in order, allowing a few words between them", () => {
    assert.equal(siteShowsName("Birke Training", birke), true)
    assert.equal(siteShowsName("Birke Personal Training", birke), true)
    assert.equal(siteShowsName("Training Birke", { skipped: 0, pages: [page("https://a.example/", "", "Birke is here. Some more words here and there. Then Training.")] }), false)
    assert.equal(siteShowsName("Other Studio", birke), false)
    assert.equal(siteShowsName("GmbH", birke), false)
  })
})

describe("a verified lead from the website", () => {
  test("keeps only what the website says, and nothing from the listing", () => {
    const lead = buildVerifiedLead(candidate("Birke Training", "http://birke-training.example"), birke, ["Social media content", "Ad campaigns"])!
    assert.ok(lead)
    assert.equal(lead.lead.website, "https://birke-training.example")
    assert.equal(lead.lead.business_name, "Birke Training")
    assert.equal(lead.lead.category, "Fitness studios")
    assert.equal(lead.lead.opportunity_score, 78)
    assert.deepEqual(lead.lead.matched_services, ["Social media content", "Ad campaigns"])
    assert.deepEqual(
      lead.sources.map((s) => s.url),
      ["https://birke-training.example/", "https://birke-training.example/impressum"],
    )
    assert.ok(lead.sources.every((s) => s.source_type === "website"))
    // No listing data: coordinates, place id, category, distance, listed address/phone/email or listing notes.
    const text = JSON.stringify(lead)
    for (const listed of ["place-Birke Training", "48.12", "9.34", "Gym", "2.4", "Listed Street", "111111", "listed@listing.example", "Amazon Location", "south-east", "in person"]) {
      assert.ok(!text.includes(listed), `kept listing data: ${listed}`)
    }
    for (const key of ["latitude", "longitude", "external_place_id", "place_category", "distance_km", "bearing_deg"]) {
      assert.ok(!(key in lead.lead), key)
    }
    if (lead.lead.email) assert.equal(lead.lead.email, "info@birke-training.example")
  })

  test("needs an https website", () => {
    const plain: SiteSnapshot = { skipped: 0, pages: birke.pages.map((p) => ({ ...p, url: p.url.replace("https:", "http:") })) }
    assert.equal(buildVerifiedLead(candidate("Birke Training", "http://birke-training.example"), plain, []), null)
  })
})

describe("verifying scan candidates", () => {
  test("drops businesses without a website, unreadable sites, http-only sites and sites without the name", async () => {
    const { w, deps: d } = deps({
      "https://birke-training.example": birke,
      "https://no-name.example": { skipped: 0, pages: [page("https://no-name.example/", "Welcome", "A gym somewhere.")] },
      "https://plain.example": { skipped: 0, pages: [page("http://plain.example/", "Plain Gym", "Plain Gym")] },
      "https://down.example": new WebsiteFetchError("timeout"),
    })
    const { leads, stats } = await verifyCandidates(
      [
        candidate("No Site Gym", null),
        candidate("Down Gym", "https://down.example"),
        candidate("Plain Gym", "https://plain.example"),
        candidate("Mystery Gym", "https://no-name.example"),
        candidate("Birke Training", "https://birke-training.example"),
      ],
      d,
      { limit: 5, maxSites: 10 },
    )
    assert.deepEqual(leads.map((l) => l.lead.business_name), ["Birke Training"])
    assert.deepEqual(stats, { checked: 4, noWebsite: 1, known: 0, unreadable: 1, notHttps: 1, nameMissing: 1, verified: 1 })
    assert.equal(w.asked.length, 4)
  })

  test("skips websites the rep already has and reads each website once", async () => {
    const { w, deps: d } = deps({ "https://birke-training.example": birke }, ["web:birke-training.example"])
    const { leads, stats } = await verifyCandidates(
      [candidate("Birke Training", "https://birke-training.example"), candidate("Birke Training 2", "https://www.birke-training.example/kontakt")],
      d,
      { limit: 5, maxSites: 10 },
    )
    assert.equal(leads.length, 0)
    assert.equal(stats.known, 2)
    assert.equal(w.asked.length, 0)
  })

  test("stops at the limit and at the website budget, and keeps the ranking", async () => {
    const sites: Record<string, SiteSnapshot> = {}
    const list: LeadCandidate[] = []
    for (let i = 0; i < 12; i++) {
      const name = `Studio ${String.fromCharCode(65 + i)}`
      const url = `https://studio-${i}.example`
      sites[url] = { skipped: 0, pages: [page(`${url}/`, name, `${name} welcomes you.`)] }
      list.push(candidate(name, url, { opportunityScore: 90 - i }))
    }
    const limited = await verifyCandidates(list, deps(sites).deps, { limit: 3, maxSites: 12, concurrency: 3 })
    assert.deepEqual(limited.leads.map((l) => l.lead.business_name), ["Studio A", "Studio B", "Studio C"])
    assert.ok(limited.stats.checked <= 5)

    const budget = deps(sites)
    const capped = await verifyCandidates(list, budget.deps, { limit: 10, maxSites: 4, concurrency: 2 })
    assert.equal(budget.w.asked.length, 4)
    assert.equal(capped.leads.length, 4)
  })

  test("stops reading when the deadline passes", async () => {
    const controller = new AbortController()
    controller.abort()
    const { w, deps: d } = deps({ "https://birke-training.example": birke })
    const { leads } = await verifyCandidates([candidate("Birke Training", "https://birke-training.example")], d, { limit: 1, maxSites: 3, signal: controller.signal })
    assert.equal(leads.length, 0)
    assert.equal(w.asked.length, 0)
  })
})

describe("live discovery is per account", () => {
  const saved = { provider: process.env.LEAD_DISCOVERY_PROVIDER, emails: process.env.LIVE_TEST_EMAILS }
  afterEach(() => {
    process.env.LEAD_DISCOVERY_PROVIDER = saved.provider
    process.env.LIVE_TEST_EMAILS = saved.emails
    if (saved.provider === undefined) delete process.env.LEAD_DISCOVERY_PROVIDER
    if (saved.emails === undefined) delete process.env.LIVE_TEST_EMAILS
  })

  test("only accounts in LIVE_TEST_EMAILS scan live", () => {
    process.env.LEAD_DISCOVERY_PROVIDER = "amazon-location"
    process.env.LIVE_TEST_EMAILS = "live@example.com"
    assert.equal(leadDiscoverySimulated("live@example.com"), false)
    assert.equal(leadDiscoverySimulated("LIVE@example.com"), false)
    assert.equal(leadDiscoverySimulated("other@example.com"), true)
    assert.equal(leadDiscoverySimulated(null), true)
    process.env.LEAD_DISCOVERY_PROVIDER = "mock"
    assert.equal(leadDiscoverySimulated("live@example.com"), true)
  })
})
