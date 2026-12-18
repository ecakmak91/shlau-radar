import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, test } from "node:test"

import { generateMockAnalysis } from "@/lib/analysis/mock-provider"
import { businessKeyOf, dedupeKeyOf, knownLeadKeys, parseLeadCandidate, selectNewLeads } from "@/lib/leads/core"
import { bearingDeg, compassPoint, compassWord, destination, distanceKm, fromLngLat, toLngLat } from "@/lib/leads/geo"
import {
  AmazonLocationLeadDiscoveryProvider,
  categoriesFor,
  type GeocodeRequest,
  type PlacesApi,
  type PlacesSearchResponse,
  planSearches,
  type SearchNearbyRequest,
  type SearchTextRequest,
  websiteFrom,
} from "@/lib/leads/location-provider"
import { LeadProviderNotConfiguredError, type LeadDiscoveryInput, TerritoryNotFoundError } from "@/lib/leads/provider"

/* Every Amazon Location response here is a recorded-shape fixture. Nothing calls AWS. */
const fixture = <T,>(name: string): T => JSON.parse(readFileSync(new URL(`../fixtures/location/${name}`, import.meta.url), "utf8")) as T
const NEARBY = fixture<PlacesSearchResponse>("search-nearby-cafes.json")
const TEXT = fixture<PlacesSearchResponse>("search-text-breweries.json")
const GEOCODE = fixture<Awaited<ReturnType<PlacesApi["geocode"]>>>("geocode-kadikoy.json")

const CENTER = { lat: 40.99, lng: 29.03 }

type Calls = { geocode: GeocodeRequest[]; nearby: SearchNearbyRequest[]; text: SearchTextRequest[] }

/** A fake geo-places API that answers from fixtures and records every request. */
function fakeApi(overrides: Partial<PlacesApi> = {}): { api: PlacesApi; calls: Calls } {
  const calls: Calls = { geocode: [], nearby: [], text: [] }
  const api: PlacesApi = {
    geocode: async (r) => (calls.geocode.push(r), structuredClone(GEOCODE)),
    searchNearby: async (r) => (calls.nearby.push(r), structuredClone(NEARBY)),
    searchText: async (r) => (calls.text.push(r), structuredClone(TEXT)),
  }
  for (const [k, fn] of Object.entries(overrides) as [keyof PlacesApi, PlacesApi[keyof PlacesApi]][]) {
    const original = fn as (r: never, s?: AbortSignal) => Promise<unknown>
    ;(api as Record<string, unknown>)[k] = async (r: never, s?: AbortSignal) => {
      if (k === "geocode") calls.geocode.push(r)
      if (k === "searchNearby") calls.nearby.push(r)
      if (k === "searchText") calls.text.push(r)
      return original(r, s)
    }
  }
  return { api, calls }
}

const baseAnalysis = generateMockAnalysis({ website: "https://moda-creative.example", companyName: "Moda Creative", location: "Kadıköy, Istanbul", countryCode: "TR", attempt: 1 })

function inputWith(industries: string[], over: Partial<LeadDiscoveryInput> = {}): LeadDiscoveryInput {
  return {
    territory: { location: "Kadıköy, Istanbul", countryCode: "TR", radiusKm: 10, center: CENTER },
    seller: { companyName: "Moda Creative", website: "https://moda-creative.example" },
    analysis: {
      ...baseAnalysis,
      customerIndustries: industries.map((text) => ({ text, confidence: "high" as const })),
      services: [
        { text: "Coffee shop photography", confidence: "high" as const, detail: "Menu and interior photos for cafés" },
        { text: "Brand identity", confidence: "medium" as const },
      ],
      buyingSignals: [{ text: "Opened recently", confidence: "high" as const }],
    },
    limit: 10,
    excludeKeys: new Set(),
    ...over,
  }
}

/* ---------------------------------------------------------------- geo math */

describe("geographic calculations", () => {
  test("haversine distance matches known values", () => {
    // Istanbul (Sultanahmet) to Ankara (Kızılay): about 350 km great-circle.
    const d = distanceKm({ lat: 41.0082, lng: 28.9784 }, { lat: 39.9208, lng: 32.8541 })
    assert.ok(Math.abs(d - 350.5) < 2, `${d}`)
    assert.equal(distanceKm(CENTER, CENTER), 0)
    // One degree of latitude is about 111.2 km everywhere.
    assert.ok(Math.abs(distanceKm({ lat: 10, lng: 5 }, { lat: 11, lng: 5 }) - 111.2) < 0.1)
  })

  test("bearings: cardinal directions, round trips and wrap-around", () => {
    assert.equal(bearingDeg(CENTER, { lat: CENTER.lat + 0.1, lng: CENTER.lng }), 0)
    assert.equal(bearingDeg(CENTER, { lat: CENTER.lat - 0.1, lng: CENTER.lng }), 180)
    assert.equal(bearingDeg({ lat: 0, lng: 0 }, { lat: 0, lng: 1 }), 90)
    assert.equal(bearingDeg({ lat: 0, lng: 0 }, { lat: 0, lng: -1 }), 270)
    for (const [b, km] of [[45, 1.2], [137.5, 7], [300, 25], [359.9, 0.5]] as const) {
      const p = destination(CENTER, b, km)
      assert.ok(Math.abs(distanceKm(CENTER, p) - km) < 1e-6, `distance ${b}`)
      assert.ok(Math.abs(bearingDeg(CENTER, p) - b) <= 0.1, `bearing ${b}: ${bearingDeg(CENTER, p)}`)
    }
    // 359.96° rounds to 0, never 360 (the database refuses 360).
    const almostNorth = destination(CENTER, 359.97, 5)
    assert.equal(bearingDeg(CENTER, almostNorth), 0)
  })

  test("compass labels", () => {
    assert.equal(compassPoint(0), "N")
    assert.equal(compassPoint(44), "NE")
    assert.equal(compassPoint(200), "S")
    assert.equal(compassPoint(337.6), "N")
    assert.equal(compassWord(135), "southeast")
  })

  test("Amazon Location positions are [longitude, latitude]", () => {
    assert.deepEqual(fromLngLat([29.03, 40.99]), { lat: 40.99, lng: 29.03 })
    assert.deepEqual(toLngLat(CENTER), [29.03, 40.99])
    assert.equal(fromLngLat([200, 10]), null)
    assert.equal(fromLngLat(["x", 1]), null)
    assert.equal(fromLngLat(undefined), null)
  })
})

/* ------------------------------------------------------- categories, plan */

describe("search plan from the business analysis", () => {
  test("customer industries map to published category ids", () => {
    assert.deepEqual(categoriesFor("Independent cafés and coffee shops"), ["coffee_shop", "cafeteria"])
    assert.deepEqual(categoriesFor("Wedding venues"), ["event_spaces"])
    assert.deepEqual(categoriesFor("Dental clinics"), ["dentist-dental_office", "medical_services-clinics"])
    assert.deepEqual(categoriesFor("Craft breweries"), [], "no category: searched by name instead")
    assert.ok(categoriesFor("Hotels, cafés, restaurants, salons, gyms, shops, schools, law firms").length <= 10)
  })

  test("one search per industry, best first, no repeated category sets, capped", () => {
    const plans = planSearches(["Coffee shops", "Cafés", "Craft breweries", "  ", "Hotels", "Wedding venues"], 3)
    assert.deepEqual(plans.map((p) => [p.industry, p.priority, p.categoryIds.length > 0]), [
      ["Coffee shops", 0, true],
      ["Craft breweries", 1, false],
      ["Hotels", 2, true],
    ])
  })

  test("listing websites without a scheme are accepted; others are refused", () => {
    assert.equal(websiteFrom("www.firin-ustasi.example"), "https://www.firin-ustasi.example/")
    assert.equal(websiteFrom("http://moda-bira.example/"), "http://moda-bira.example/")
    assert.equal(websiteFrom("javascript:alert(1)"), null)
    assert.equal(websiteFrom("ftp://x.example"), null)
    assert.equal(websiteFrom("not a url"), null)
    assert.equal(websiteFrom("localhost"), null)
    assert.equal(websiteFrom(undefined), null)
  })
})

/* ----------------------------------------------------------------- locate */

describe("geocoding the territory", () => {
  test("asks for one stored result in the rep's country", async () => {
    const { api, calls } = fakeApi()
    const provider = new AmazonLocationLeadDiscoveryProvider(api)
    const center = await provider.locate({ location: "  Kadıköy,   Istanbul ", countryCode: "TR", radiusKm: 10 })
    assert.deepEqual(center, { lat: 40.99, lng: 29.03 })
    assert.deepEqual(calls.geocode, [{ QueryText: "Kadıköy, Istanbul", MaxResults: 1, Filter: { IncludeCountries: ["TR"] }, IntendedUse: "Storage" }])
    assert.equal(provider.lastStats.requests, 1)
    assert.deepEqual(provider.lastStats.pricingBuckets, { Stored: 1 })
  })

  test("refuses a country or region, no match, or a weak match", async () => {
    const answer = (item: object | null) => fakeApi({ geocode: async () => ({ ResultItems: item ? [item as never] : [] }) }).api
    const territory = { location: "Somewhere", countryCode: "TR", radiusKm: 10 }
    const reason = async (api: PlacesApi) => {
      try {
        await new AmazonLocationLeadDiscoveryProvider(api).locate(territory)
        return "resolved"
      } catch (e) {
        return e instanceof TerritoryNotFoundError ? e.reason : String(e)
      }
    }
    assert.equal(await reason(answer({ PlaceType: "Country", Position: [35, 39] })), "too-broad")
    assert.equal(await reason(answer({ PlaceType: "Region", Position: [29, 41] })), "too-broad")
    assert.equal(await reason(answer(null)), "not-found")
    assert.equal(await reason(answer({ PlaceType: "Locality", Position: [29, 41], MatchScores: { Overall: 0.2 } })), "not-found")
    assert.equal(await reason(answer({ PlaceType: "Locality" })), "not-found")
  })

  test("without an API client the provider is not configured", async () => {
    const provider = new AmazonLocationLeadDiscoveryProvider(null)
    await assert.rejects(provider.locate({ location: "Kadıköy", countryCode: "TR", radiusKm: 10 }), LeadProviderNotConfiguredError)
    await assert.rejects(provider.discover(inputWith(["Cafés"])), LeadProviderNotConfiguredError)
  })
})

/* --------------------------------------------------------------- discover */

describe("discovering businesses", () => {
  test("SearchNearby requests: spread points, radius in metres, categories, contacts, storage", async () => {
    const { api, calls } = fakeApi()
    await new AmazonLocationLeadDiscoveryProvider(api).discover(inputWith(["Cafés"]))
    assert.equal(calls.geocode.length, 0, "a cached centre is not geocoded again")
    assert.equal(calls.nearby.length, 6, "the whole budget goes to search points")
    // The centre, with a smaller circle; ceil(100 candidates / 6 requests) results each.
    assert.deepEqual(calls.nearby[0], {
      QueryPosition: [29.03, 40.99],
      QueryRadius: 4_000,
      Filter: { IncludeCategories: ["coffee_shop", "cafeteria"], IncludeCountries: ["TR"] },
      MaxResults: 17,
      AdditionalFeatures: ["Contact"],
      IntendedUse: "Storage",
    })
    // Then a ring of five 6.5 km out, first due north.
    for (const [i, r] of calls.nearby.slice(1).entries()) {
      const p = fromLngLat(r.QueryPosition)!
      assert.ok(Math.abs(distanceKm(CENTER, p) - 6.5) < 0.01)
      assert.ok(Math.abs(bearingDeg(CENTER, p) - i * 72) <= 0.1)
      assert.equal(r.QueryRadius, 6_211, "reaches the territory's edge between ring points")
      assert.equal("NextToken" in r, false)
    }
  })

  test("industries without a category use SearchText inside a circle", async () => {
    const { api, calls } = fakeApi()
    const leads = await new AmazonLocationLeadDiscoveryProvider(api).discover(inputWith(["Craft breweries"]))
    assert.equal(calls.nearby.length, 0)
    assert.equal(calls.text.length, 6)
    assert.deepEqual(calls.text[0], {
      QueryText: "Craft breweries",
      Filter: { Circle: { Center: [29.03, 40.99], Radius: 4_000 }, IncludeCountries: ["TR"] },
      MaxResults: 17,
      AdditionalFeatures: ["Contact"],
      IntendedUse: "Storage",
    })
    assert.deepEqual(leads.map((l) => l.businessName), ["Moda Bira Atölyesi"])
    assert.match(leads[0].whyFit, /^Found by searching for “Craft breweries”/)
  })

  test("keeps only usable businesses inside the radius, once each", async () => {
    const { api } = fakeApi()
    const leads = await new AmazonLocationLeadDiscoveryProvider(api).discover(inputWith(["Cafés"], { limit: 4 }))
    const names = leads.map((l) => l.businessName).sort()
    // Out: 10.6 km away (radius 10), a street, no position, only a country for an address,
    // the same PlaceId twice, and the same business under another PlaceId.
    assert.deepEqual(names, ["Fırın Ustası", "Kare Kahve Evi", "Lokanta Deniz", "Zincir Coffee Kadıköy"])
    assert.ok(leads.every((l) => l.distanceKm <= 10))
  })

  test("real distance and bearing from the centre, and the real position", async () => {
    const { api } = fakeApi()
    const leads = await new AmazonLocationLeadDiscoveryProvider(api).discover(inputWith(["Cafés"]))
    const by = Object.fromEntries(leads.map((l) => [l.businessName, l]))
    assert.equal(by["Kare Kahve Evi"].distanceKm, 1.2)
    assert.ok(Math.abs((by["Kare Kahve Evi"].bearingDeg ?? -1) - 45) <= 0.1)
    assert.equal(by["Lokanta Deniz"].distanceKm, 3.4)
    assert.ok(Math.abs((by["Lokanta Deniz"].bearingDeg ?? -1) - 180) <= 0.1)
    assert.ok(Math.abs((by["Fırın Ustası"].bearingDeg ?? -1) - 300) <= 0.1)
    const pos = NEARBY.ResultItems?.[0].Position ?? []
    assert.deepEqual([by["Kare Kahve Evi"].longitude, by["Kare Kahve Evi"].latitude], pos)
    assert.match(by["Kare Kahve Evi"].whyFit, /1\.2 km northeast of Kadıköy\./)
  })

  test("contact details are passed through exactly, and never invented", async () => {
    const { api } = fakeApi()
    const leads = await new AmazonLocationLeadDiscoveryProvider(api).discover(inputWith(["Cafés"]))
    const by = Object.fromEntries(leads.map((l) => [l.businessName, l]))
    const kare = by["Kare Kahve Evi"]
    assert.equal(kare.phone, "+90 216 555 01 23")
    assert.equal(kare.email, "merhaba@kare-kahve.example")
    assert.equal(kare.website, "https://kare-kahve.example/")
    assert.deepEqual(kare.sources, [{ url: "https://kare-kahve.example/", title: "Website listed for this business", sourceType: "website", isSimulated: false }])

    const lokanta = by["Lokanta Deniz"] // no Contacts at all
    assert.equal(lokanta.website, null)
    assert.equal("phone" in lokanta, false)
    assert.equal("email" in lokanta, false)
    assert.deepEqual(lokanta.sources, [])

    const firin = by["Fırın Ustası"] // address built from parts, website without scheme, junk phone
    assert.equal(firin.address, "Güneşli Bahçe Sokak 7, Kadıköy, İstanbul, Türkiye")
    assert.equal(firin.website, "https://www.firin-ustasi.example/")
    assert.equal("phone" in firin, false, "a phone value without digits is dropped")

    assert.equal(by["Zincir Coffee Kadıköy"].website, null, "a javascript: website is refused")
  })

  test("verified listing data and inferred opportunity are kept apart", async () => {
    const { api } = fakeApi()
    const leads = await new AmazonLocationLeadDiscoveryProvider(api).discover(inputWith(["Cafés"]))
    for (const lead of leads) {
      assert.equal(lead.isSimulated, false)
      assert.equal(lead.dataProvider, "amazon-location")
      assert.equal(lead.buyingSignal, "", "listings carry no buying signal, so none is invented")
      assert.ok(lead.opportunityScore >= 0 && lead.opportunityScore <= 95)
      assert.deepEqual(parseLeadCandidate(lead), lead, "survives validation unchanged")
      assert.doesNotMatch(lead.whyFit + lead.salesApproach, /\.example\/|review|job ad|opened/i, "no invented evidence")
    }
    const by = Object.fromEntries(leads.map((l) => [l.businessName, l]))
    assert.equal(by["Kare Kahve Evi"].placeCategory, "Coffee Shop")
    assert.equal(by["Kare Kahve Evi"].industry, "Cafés")
    assert.deepEqual(by["Kare Kahve Evi"].matchedServices, ["Coffee shop photography"], "a service that mentions the industry")
    assert.match(by["Zincir Coffee Kadıköy"].whyFit, /part of the Zincir Coffee chain/)
    // Closer, better-matched and reachable scores higher than the same category further away without contacts.
    assert.ok(by["Kare Kahve Evi"].opportunityScore > by["Lokanta Deniz"].opportunityScore)
  })

  test("businesses the rep already has are skipped, by place id or by name and address", async () => {
    const { api } = fakeApi()
    const existing = new Set([
      ...knownLeadKeys({ dedupeKey: "place:AQAAAFixture-cafe-2", businessName: "Lokanta Deniz", address: "x" }),
      // Same business stored earlier under another place id and slightly different spelling.
      ...knownLeadKeys({ dedupeKey: "place:OLD-ID", businessName: "Kare Kahve Evi", address: "Moda Caddesi 12, 34710 Kadıköy/İstanbul, Türkiye" }),
    ])
    const leads = await new AmazonLocationLeadDiscoveryProvider(api).discover(inputWith(["Cafés"], { excludeKeys: existing }))
    const names = leads.map((l) => l.businessName)
    assert.ok(!names.includes("Lokanta Deniz"))
    assert.ok(!names.some((n) => /kare kahve/i.test(n)), "neither PlaceId of Kare Kahve comes back")
  })

  test("normalized business keys match across spelling, case, accents and legal form", () => {
    const a = businessKeyOf({ businessName: "Kare Kahve Evi", address: "Moda Caddesi 12, Kadıköy" })
    const b = businessKeyOf({ businessName: "KARE  KAHVE EVİ Ltd.", address: "moda caddesi 12 kadikoy" })
    assert.equal(a, b)
    assert.notEqual(a, businessKeyOf({ businessName: "Kare Kahve Evi", address: "Moda Caddesi 14, Kadıköy" }))
    assert.equal(businessKeyOf({ businessName: "Kare", address: null }), null)
  })

  test("the request budget is never exceeded, and no further pages are fetched", async () => {
    const many = ["Cafés", "Hotels", "Wedding venues", "Dental clinics", "Craft breweries"]
    const capped = fakeApi()
    const p = new AmazonLocationLeadDiscoveryProvider(capped.api, { maxSearchRequests: 2 })
    await p.discover(inputWith(many))
    // One shared category search and one text search.
    assert.equal(capped.calls.nearby.length, 1)
    assert.equal(capped.calls.text.length, 1)
    assert.equal(p.lastStats.requests, 2)
    assert.deepEqual(capped.calls.nearby[0].Filter.IncludeCategories.slice(0, 3), ["coffee_shop", "cafeteria", "hotel"])

    const full = fakeApi()
    const q = new AmazonLocationLeadDiscoveryProvider(full.api)
    await q.discover(inputWith(many, { limit: 10 }))
    assert.equal(full.calls.nearby.length + full.calls.text.length, 6)
    assert.ok([...full.calls.nearby, ...full.calls.text].every((r) => !("NextToken" in r)))
  })

  test("contacts can be turned off; config is clamped to safe limits", async () => {
    const { api, calls } = fakeApi()
    const p = new AmazonLocationLeadDiscoveryProvider(api, { includeContacts: false, maxSearchRequests: 99 })
    await p.discover(inputWith(["Cafés"], { limit: 1 }))
    assert.equal("AdditionalFeatures" in calls.nearby[0], false)
    assert.equal(calls.nearby.length, 10, "at most 10 requests")
    assert.equal(calls.nearby[0].MaxResults, 10, "100 candidates over 10 requests")

    const one = fakeApi()
    await new AmazonLocationLeadDiscoveryProvider(one.api, { maxSearchRequests: 1, maxResultsPerRequest: 500, maxCandidates: 500 }).discover(inputWith(["Cafés"]))
    assert.equal(one.calls.nearby[0].MaxResults, 100)
    assert.equal(one.calls.nearby[0].QueryRadius, 10_000, "one request searches the whole territory")
  })

  test("logs request count and an estimated cost from the pricing bucket", async () => {
    const { api } = fakeApi()
    const p = new AmazonLocationLeadDiscoveryProvider(api)
    await p.discover(inputWith(["Cafés", "Craft breweries"], { limit: 2 }))
    assert.equal(p.lastStats.requests, 6)
    assert.deepEqual(p.lastStats.pricingBuckets, { Stored: 6 })
    assert.equal(p.lastStats.estimatedCostUsd, 0.024)
  })

  test("a zero limit makes no request", async () => {
    const { api, calls } = fakeApi()
    assert.deepEqual(await new AmazonLocationLeadDiscoveryProvider(api).discover(inputWith(["Cafés"], { limit: 0 })), [])
    assert.equal(calls.nearby.length + calls.text.length + calls.geocode.length, 0)
  })

  test("geocodes when no centre is cached", async () => {
    const { api, calls } = fakeApi()
    const input = inputWith(["Cafés"])
    delete input.territory.center
    await new AmazonLocationLeadDiscoveryProvider(api).discover(input)
    assert.equal(calls.geocode.length, 1)
  })
})

/* ---------------------------------------------------------- failures */

describe("failures and timeouts", () => {
  const named = (name: string) => Object.assign(new Error(name), { name })

  test("one failed search doesn't sink the scan", async () => {
    const { api } = fakeApi({ searchText: async () => Promise.reject(named("ThrottlingException")) })
    const p = new AmazonLocationLeadDiscoveryProvider(api)
    const leads = await p.discover(inputWith(["Cafés", "Craft breweries"]))
    assert.ok(leads.length > 0)
    assert.equal(p.lastStats.failed, 3, "the three text searches")
  })

  test("all searches failing is an error, not an empty result", async () => {
    const { api } = fakeApi({ searchNearby: async () => Promise.reject(named("InternalServerException")) })
    await assert.rejects(new AmazonLocationLeadDiscoveryProvider(api).discover(inputWith(["Cafés"])), { name: "InternalServerException" })
  })

  test("missing permissions stop at the first request", async () => {
    const { api, calls } = fakeApi({ searchNearby: async () => Promise.reject(named("AccessDeniedException")) })
    await assert.rejects(new AmazonLocationLeadDiscoveryProvider(api).discover(inputWith(["Cafés", "Hotels"])), { name: "AccessDeniedException" })
    assert.equal(calls.nearby.length, 1)
  })

  test("each request has its own deadline", async () => {
    const hang: PlacesApi["searchNearby"] = (_r, signal) =>
      new Promise((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason)))
    const { api } = fakeApi({ searchNearby: hang })
    const started = Date.now()
    await assert.rejects(new AmazonLocationLeadDiscoveryProvider(api, { requestTimeoutMs: 1_000 }).discover(inputWith(["Cafés"])), { name: "TimeoutError" })
    // The first request alone, then the rest together: about two deadlines.
    assert.ok(Date.now() - started < 4_000)
  })

  test("the scan's own deadline aborts everything", async () => {
    const { api } = fakeApi()
    const controller = new AbortController()
    controller.abort(Object.assign(new Error("stop"), { name: "AbortError" }))
    await assert.rejects(new AmazonLocationLeadDiscoveryProvider(api).discover(inputWith(["Cafés"]), { signal: controller.signal }), { name: "AbortError" })
  })
})

/* -------------------------------------------------------- daily target */

describe("daily target in the app", () => {
  test("a scan never selects more than what's left of today's target", async () => {
    const { api } = fakeApi()
    const candidates = await new AmazonLocationLeadDiscoveryProvider(api).discover(inputWith(["Cafés", "Craft breweries"]))
    assert.ok(candidates.length >= 4)
    assert.equal(selectNewLeads(candidates, new Set(), 2).length, 2)
    assert.equal(selectNewLeads(candidates, new Set(), 0).length, 0)
    // Fewer real businesses than the target: fewer leads, never padded.
    assert.equal(selectNewLeads(candidates.slice(0, 1), new Set(), 10).length, 1)
  })

  test("dedupe keys of real leads are their place ids", async () => {
    const { api } = fakeApi()
    const [lead] = await new AmazonLocationLeadDiscoveryProvider(api).discover(inputWith(["Cafés"], { limit: 1 }))
    assert.match(dedupeKeyOf(lead), /^place:AQAAAFixture-/)
  })
})
