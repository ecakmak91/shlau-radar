import assert from "node:assert/strict"
import { describe, test } from "node:test"

import { generateMockAnalysis } from "@/lib/analysis/mock-provider"
import { type LeadCandidate, selectNewLeads } from "@/lib/leads/core"
import { bearingDeg, compassPoint, destination, distanceKm, fromLngLat, kmText, type LatLng, toLngLat } from "@/lib/leads/geo"
import {
  allocateRequests,
  AmazonLocationLeadDiscoveryProvider,
  brandKeyOf,
  looksLikeBranch,
  type PlaceItem,
  type PlacesApi,
  type SearchNearbyRequest,
  searchPoints,
  siteKeyOf,
  spreadRanking,
} from "@/lib/leads/location-provider"
import type { LeadDiscoveryInput } from "@/lib/leads/provider"
import { layoutRadar, RADAR } from "@/lib/leads/radar-layout"
import { liveResultStorageAllowed } from "@/lib/leads/storage-policy"

/*
 * A simulated Amazon Location: a fictional set of places and a fake
 * SearchNearby that behaves like the real one where it matters here. It
 * returns places inside the query circle, nearest first, up to MaxResults,
 * filtered by category and excluded chain ids. Nothing calls AWS.
 */

const ANKARA: LatLng = { lat: 39.92121, lng: 32.85391 }

type Place = {
  id: string
  name: string
  at: LatLng
  primary: string
  secondary?: string[]
  phone?: string
  website?: string
  email?: string
  chain?: { Name?: string; Id?: string }
  street?: string
  number?: string
}

function toItem(p: Place): PlaceItem {
  return {
    PlaceId: p.id,
    PlaceType: "PointOfInterest",
    Title: p.name,
    Position: toLngLat(p.at),
    Address: {
      Label: `${p.name}, ${p.street ?? "Fictional Street"} ${p.number ?? ""}, Çankaya/Ankara, Türkiye`.replace(/\s+,/g, ","),
      Street: p.street ?? "Fictional Street",
      ...(p.number ? { AddressNumber: p.number } : {}),
      PostalCode: "06420",
      Locality: "Ankara",
      Country: { Code2: "TR", Name: "Türkiye" },
    },
    Categories: [{ Id: p.primary, Name: p.primary, Primary: true }, ...(p.secondary ?? []).map((Id) => ({ Id, Name: Id, Primary: false }))],
    ...(p.chain ? { BusinessChains: [p.chain] } : {}),
    Contacts: {
      ...(p.phone ? { Phones: [{ Value: p.phone }] } : {}),
      ...(p.website ? { Websites: [{ Value: p.website }] } : {}),
      ...(p.email ? { Emails: [{ Value: p.email }] } : {}),
    },
  }
}

function world(places: Place[]): { api: PlacesApi; nearby: SearchNearbyRequest[] } {
  const nearby: SearchNearbyRequest[] = []
  const api: PlacesApi = {
    geocode: async () => ({ PricingBucket: "Stored", ResultItems: [{ PlaceType: "Locality", Position: toLngLat(ANKARA) }] }),
    searchNearby: async (r) => {
      nearby.push(r)
      const at = fromLngLat(r.QueryPosition)!
      const cats = new Set(r.Filter.IncludeCategories)
      const excluded = new Set(r.Filter.ExcludeBusinessChains ?? [])
      const hits = places
        .filter((p) => cats.has(p.primary) || (p.secondary ?? []).some((c) => cats.has(c)))
        .filter((p) => !(p.chain?.Id && excluded.has(p.chain.Id)))
        .map((p) => ({ p, d: distanceKm(at, p.at) }))
        .filter(({ d }) => d * 1000 <= r.QueryRadius)
        .sort((a, b) => a.d - b.d)
        .slice(0, r.MaxResults)
      return { PricingBucket: "Stored", ResultItems: hits.map(({ p }) => toItem(p)) }
    },
    searchText: async () => ({ PricingBucket: "Stored", ResultItems: [] }),
  }
  return { api, nearby }
}

/** 40 restaurants in one building at the centre (a food court), and 16 independents across the territory. */
function ankaraWorld(): Place[] {
  const foodCourt = Array.from({ length: 40 }, (_, i) => ({
    id: `court-${i}`,
    name: `Food Court Stall ${i}`,
    at: destination(ANKARA, (i * 37) % 360, 0.02 + (i % 5) * 0.01),
    primary: "restaurant",
    street: "Atatürk Bulvarı",
    number: "96",
  }))
  const spread = Array.from({ length: 16 }, (_, i) => ({
    id: `ind-${i}`,
    name: `Independent Lokanta ${String.fromCharCode(65 + i)}`,
    at: destination(ANKARA, i * 22.5, 2 + (i % 8)),
    primary: "restaurant",
    phone: `+90 312 555 ${String(1000 + i)}`,
    street: `Street ${i}`,
    number: String(i + 1),
  }))
  return [...foodCourt, ...spread]
}

const analysis = generateMockAnalysis({ website: "https://sigorta.example", companyName: "Test Sigorta", location: "Ankara", countryCode: "TR", attempt: 1 })

function input(over: Partial<LeadDiscoveryInput> = {}): LeadDiscoveryInput {
  return {
    territory: { location: "Ankara", countryCode: "TR", radiusKm: 10, center: ANKARA },
    seller: { companyName: "Test Sigorta", website: "https://sigorta.example" },
    analysis: {
      ...analysis,
      customerIndustries: [{ text: "Restaurants", confidence: "high" }],
      services: [{ text: "Business insurance for restaurants", confidence: "high" }],
      idealCustomerProfiles: [],
      buyingSignals: [],
    },
    limit: 10,
    excludeKeys: new Set(),
    ...over,
  }
}

/* ------------------------------------------------------------ search plan */

describe("search points and request budget", () => {
  test("one point covers the whole territory; more points add a ring", () => {
    assert.deepEqual(searchPoints(ANKARA, 10, 1), [{ center: ANKARA, radiusKm: 10 }])
    const six = searchPoints(ANKARA, 10, 6)
    assert.equal(six.length, 6)
    assert.deepEqual(six[0], { center: ANKARA, radiusKm: 4 })
    for (const [i, p] of six.slice(1).entries()) {
      assert.ok(Math.abs(distanceKm(ANKARA, p.center) - 6.5) < 1e-6)
      assert.ok(Math.abs(bearingDeg(ANKARA, p.center) - i * 72) <= 0.1)
      assert.ok(p.radiusKm > 6 && p.radiusKm < 6.5, `${p.radiusKm}`)
    }
    // Together the circles cover the territory, edge included.
    for (let b = 0; b < 360; b += 6) {
      for (const km of [0.5, 3, 4.5, 6, 8, 9.95]) {
        const at = destination(ANKARA, b, km)
        assert.ok(six.some((p) => distanceKm(p.center, at) <= p.radiusKm), `${km} km at ${b}°`)
      }
    }
  })

  test("industries with categories share one search; the budget is split round-robin", () => {
    const plans = [
      { industry: "Restaurants", priority: 0, categoryIds: ["restaurant"] },
      { industry: "Hotels", priority: 1, categoryIds: ["hotel"] },
      { industry: "Craft breweries", priority: 2, categoryIds: [] },
      { industry: "Florists", priority: 3, categoryIds: [] },
    ]
    const six = allocateRequests(plans, 6)
    assert.deepEqual(six.map((a) => [a.query.kind, a.requests]), [["nearby", 2], ["text", 2], ["text", 2]])
    assert.deepEqual(six[0].query.kind === "nearby" && six[0].query.categoryIds, ["restaurant", "hotel"])
    assert.deepEqual(allocateRequests(plans, 2).map((a) => [a.query.kind, a.requests]), [["nearby", 1], ["text", 1]], "lowest priority dropped")
    assert.equal(allocateRequests(plans, 6).reduce((n, a) => n + a.requests, 0), 6)
  })
})

/* ------------------------------------------------------- geographic spread */

describe("geographic discovery", () => {
  test("a single search only sees the cluster at the centre (the live test's problem)", async () => {
    const { api } = world(ankaraWorld())
    const leads = await new AmazonLocationLeadDiscoveryProvider(api, { maxSearchRequests: 1, maxResultsPerRequest: 10 }).discover(input())
    assert.equal(leads.length, 10)
    assert.ok(leads.every((l) => l.distanceKm < 0.1))
  })

  test("spread search points find businesses across the territory, within 6 requests and 100 candidates", async () => {
    const { api, nearby } = world(ankaraWorld())
    const provider = new AmazonLocationLeadDiscoveryProvider(api)
    const candidates = await provider.discover(input())
    assert.equal(nearby.length, 6)
    assert.ok(provider.lastStats.candidates <= 100)
    assert.ok(nearby.every((r) => r.MaxResults <= 17))

    const top = selectNewLeads(candidates, new Set(), 10, { order: "given" })
    assert.equal(top.length, 10)
    const far = top.filter((l) => l.distanceKm >= 1)
    assert.ok(far.length >= 8, `only ${far.length} beyond 1 km`)
    assert.ok(new Set(far.map((l) => compassPoint(l.bearingDeg!))).size >= 5, "several directions")
    assert.ok(top.every((l) => l.distanceKm <= 10), "filtered by the territory radius")
  })

  test("never more than 100 candidates, and nothing outside the territory radius", async () => {
    const dense: Place[] = Array.from({ length: 400 }, (_, i) => ({
      id: `d-${i}`,
      name: `Place ${i}`,
      at: destination(ANKARA, (i * 47) % 360, 0.1 + ((i * 7) % 140) / 10), // up to 14 km
      primary: "restaurant",
      phone: "+90 312 555 0000",
      street: `Street ${i}`,
      number: "1",
    }))
    const { api } = world(dense)
    const provider = new AmazonLocationLeadDiscoveryProvider(api)
    const leads = await provider.discover(input())
    assert.ok(provider.lastStats.candidates <= 100)
    assert.ok(provider.lastStats.results > provider.lastStats.candidates, "some results are outside the radius or repeated")
    assert.ok(leads.length <= 30)
    assert.ok(leads.every((l) => l.distanceKm <= 10))
  })

  test("the ranking spreads picks, and keeps the strongest first", () => {
    const lead = (id: string, at: LatLng, score: number): LeadCandidate => ({
      businessName: id, industry: "Restaurants", website: null, address: id, distanceKm: distanceKm(ANKARA, at),
      latitude: at.lat, longitude: at.lng, opportunityScore: score, buyingSignal: "", whyFit: "", matchedServices: [],
      salesApproach: "", dataProvider: "amazon-location", isSimulated: false, sources: [],
    })
    const block = Array.from({ length: 6 }, (_, i) => lead(`block-${i}`, destination(ANKARA, i * 60, 0.05), 80 - i))
    const elsewhere = [lead("north", destination(ANKARA, 0, 5), 77), lead("south", destination(ANKARA, 180, 5), 76)]
    const ranked = spreadRanking([...block, ...elsewhere], 0.5)
    assert.equal(ranked[0].businessName, "block-0")
    assert.deepEqual(ranked.slice(1, 3).map((l) => l.businessName), ["north", "south"])
    assert.equal(ranked.length, 8)
  })
})

/* ----------------------------------------------------------- lead quality */

describe("lead quality", () => {
  const base = (over: Partial<Place>): Place => ({
    id: "x", name: "Lokanta", at: destination(ANKARA, 90, 4), primary: "restaurant", phone: "+90 312 555 1111", street: "Street", number: "1", ...over,
  })

  async function scan(places: Place[], config = {}) {
    const { api, nearby } = world(places)
    const leads = await new AmazonLocationLeadDiscoveryProvider(api, config).discover(input())
    return { by: Object.fromEntries(leads.map((l) => [l.businessName, l])), leads, nearby }
  }

  test("a matching primary category ranks above a secondary match", async () => {
    const { by } = await scan([
      base({ id: "a", name: "Ana Lokanta", street: "A" }),
      base({ id: "b", name: "Köşe Kafe", primary: "coffee_shop", secondary: ["restaurant"], street: "B" }),
    ])
    assert.ok(by["Ana Lokanta"].opportunityScore > by["Köşe Kafe"].opportunityScore)
    assert.match(by["Köşe Kafe"].whyFit, /Listed mainly as coffee_shop/)
  })

  test("chains from listing metadata are penalized, or left out on request", async () => {
    const places = [
      base({ id: "a", name: "Ana Lokanta", street: "A" }),
      base({ id: "c", name: "Tavuk Evi Kızılay", street: "C", chain: { Name: "Tavuk Evi", Id: "chain-tavuk" } }),
    ]
    const penalized = await scan(places)
    assert.ok(penalized.by["Ana Lokanta"].opportunityScore - penalized.by["Tavuk Evi Kızılay"].opportunityScore >= 10)
    assert.match(penalized.by["Tavuk Evi Kızılay"].whyFit, /part of the Tavuk Evi chain/)

    assert.equal((await scan(places, { chainPolicy: "exclude" })).by["Tavuk Evi Kızılay"], undefined)

    const byId = await scan(places, { excludeChainIds: ["chain-tavuk"] })
    assert.equal(byId.by["Tavuk Evi Kızılay"], undefined)
    assert.deepEqual(byId.nearby[0].Filter.ExcludeBusinessChains, ["chain-tavuk"], "sent to Amazon Location as a filter")

    // By name, even without chain metadata: on the start of the business name.
    const byName = await scan([...places, base({ id: "d", name: "Simit Sarayı Bakanlık", street: "D" })], { excludeChainNames: ["simit sarayi", "Tavuk Evi"] })
    assert.deepEqual(Object.keys(byName.by), ["Ana Lokanta"])
  })

  test("branch names, repeated names and shared addresses lower the score but never drop the lead", async () => {
    const { by, leads } = await scan([
      base({ id: "a", name: "Ana Lokanta", street: "A" }),
      base({ id: "b", name: "Dünya Simit Bakanlık Şubesi", street: "B" }),
      base({ id: "c1", name: "Kebapçı Halil Kızılay", street: "C", at: destination(ANKARA, 200, 4) }),
      base({ id: "c2", name: "Kebapçı Halil Ulus", street: "C2", at: destination(ANKARA, 300, 6) }),
      base({ id: "f1", name: "Mantı Evi", street: "Atatürk Bulvarı", number: "96", at: destination(ANKARA, 10, 4) }),
      base({ id: "f2", name: "Börekçi", street: "Atatürk Bulvarı", number: "96", at: destination(ANKARA, 10, 4.01) }),
    ])
    assert.equal(leads.length, 6, "hints, not proof: nothing is dropped")
    const ana = by["Ana Lokanta"].opportunityScore
    assert.ok(by["Dünya Simit Bakanlık Şubesi"].opportunityScore < ana)
    assert.match(by["Dünya Simit Bakanlık Şubesi"].whyFit, /may be a branch/)
    assert.ok(by["Kebapçı Halil Kızılay"].opportunityScore < ana)
    assert.match(by["Kebapçı Halil Kızılay"].whyFit, /Another listing nearby starts with the same name, so it may be part of a chain/)
    assert.ok(by["Mantı Evi"].opportunityScore < ana)
    assert.match(by["Mantı Evi"].whyFit, /shares its address, so it may be in a shopping centre or food court/)
  })

  test("usable contact details rank higher, and missing ones stay missing", async () => {
    const { by } = await scan([
      base({ id: "a", name: "Telefonlu", street: "A", website: "telefonlu.example" }),
      base({ id: "b", name: "Bilgisiz", street: "B", phone: undefined }),
    ])
    assert.ok(by["Telefonlu"].opportunityScore > by["Bilgisiz"].opportunityScore)
    const none = by["Bilgisiz"]
    assert.equal("phone" in none, false)
    assert.equal("email" in none, false)
    assert.equal(none.website, null)
    assert.equal(none.buyingSignal, "")
    assert.match(none.salesApproach, /No phone or website is listed/)
  })

  test("independence hints", () => {
    assert.equal(looksLikeBranch("Simit Dünyası Bakanlık Şubesi"), true)
    assert.equal(looksLikeBranch("Ankara Şube Lokantası"), true)
    assert.equal(looksLikeBranch("Şubat Lokantası"), false)
    assert.equal(brandKeyOf("Simit Dünyası Bakanlık Şubesi"), brandKeyOf("SİMİT DÜNYASI Kızılay"))
    assert.equal(siteKeyOf({ Street: "Atatürk Bulvarı", AddressNumber: "96", PostalCode: "06420" }), siteKeyOf({ Street: "ATATÜRK BULVARI", AddressNumber: "96", PostalCode: "06420" }))
    assert.equal(siteKeyOf({ Street: "Atatürk Bulvarı" }), null, "a street alone isn't a shared address")
  })
})

/* --------------------------------------------------------------------- UI */

describe("display", () => {
  test("distances below 100 metres read <0.1 km", () => {
    assert.equal(kmText(0), "<0.1")
    assert.equal(kmText(0.04), "<0.1")
    assert.equal(kmText(0.099), "<0.1")
    assert.equal(kmText(0.1), "0.1")
    assert.equal(kmText(1.26), "1.3")
    assert.equal(kmText(12), "12")
  })

  test("overlapping radar markers are fanned out around their true spot, clear of the centre", () => {
    const stacked = Array.from({ length: 10 }, (_, i) => ({ id: `s${i}`, distanceKm: 0.03, bearing: 278, score: 90 - i }))
    const single = { id: "far", distanceKm: 7, bearing: 90, score: 70 }
    const markers = layoutRadar([...stacked, single], 10)
    const fan = markers.filter((m) => m.groupSize > 1)
    assert.equal(fan.length, 10)
    for (let i = 0; i < fan.length; i++) {
      for (let j = i + 1; j < fan.length; j++) {
        assert.ok(Math.hypot(fan[i].x - fan[j].x, fan[i].y - fan[j].y) >= 9, "neighbours don't overlap")
      }
      assert.ok(Math.hypot(fan[i].x - RADAR.C, fan[i].y - RADAR.C) >= 11, "clear of the rep's marker")
    }
    // Every fanned marker keeps its true spot for the leader line.
    assert.ok(fan.every((m) => m.anchorX === fan[0].anchorX && m.anchorY === fan[0].anchorY))
    const far = markers.find((m) => m.id === "far")!
    assert.equal(far.groupSize, 1)
    assert.equal(far.x, far.anchorX)
  })
})

/* ---------------------------------------------------------------- storage */

describe("storing live results", () => {
  test("searches ask for Storage by default and SingleUse when results won't be stored", async () => {
    const stored = world(ankaraWorld())
    await new AmazonLocationLeadDiscoveryProvider(stored.api).discover(input())
    assert.ok(stored.nearby.length > 0 && stored.nearby.every((r) => r.IntendedUse === "Storage"))
    const single = world(ankaraWorld())
    await new AmazonLocationLeadDiscoveryProvider(single.api, { searchUse: "SingleUse" }).discover(input())
    assert.ok(single.nearby.length > 0 && single.nearby.every((r) => r.IntendedUse === "SingleUse"))
    const odd = world(ankaraWorld())
    await new AmazonLocationLeadDiscoveryProvider(odd.api, { searchUse: "Whatever" as never }).discover(input())
    assert.ok(odd.nearby.every((r) => r.IntendedUse === "Storage"))
  })

  test("off unless AWS's storage terms are confirmed", () => {
    assert.equal(liveResultStorageAllowed({}), false)
    assert.equal(liveResultStorageAllowed({ LOCATION_STORAGE_CONFIRMED: "yes" }), false)
    assert.equal(liveResultStorageAllowed({ LOCATION_STORAGE_CONFIRMED: " TRUE " }), true)
  })

  test("the provider's spread ranking is kept when choosing today's leads", () => {
    const lead = (name: string, score: number) =>
      ({ businessName: name, industry: "R", website: null, address: `${name} address`, distanceKm: 1, opportunityScore: score, buyingSignal: "", whyFit: "", matchedServices: [], salesApproach: "", dataProvider: "amazon-location", isSimulated: false, sources: [] }) satisfies LeadCandidate
    const given = [lead("b", 70), lead("a", 90), lead("c", 80)]
    assert.deepEqual(selectNewLeads(given, new Set(), 2, { order: "given" }).map((l) => l.businessName), ["b", "a"])
    assert.deepEqual(selectNewLeads(given, new Set(), 2).map((l) => l.businessName), ["a", "c"])
  })
})
