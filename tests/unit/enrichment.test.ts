/**
 * Lead research against local website fixtures only: a fake transport serves
 * tests/fixtures/websites and records every request. No DNS, nothing leaves
 * the machine.
 */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, test } from "node:test"

import { fetchSite, type ResolvedAddress, type Transport } from "@/lib/analysis/website-fetcher"
import { emailVerdict } from "@/lib/enrichment/extract"
import { MockLeadEnrichmentProvider } from "@/lib/enrichment/mock-provider"
import type { LeadEnrichmentInput, SiteAnalyzer } from "@/lib/enrichment/provider"
import { type Enrichment, parseEnrichment } from "@/lib/enrichment/schema"
import { WebsiteLeadEnrichmentProvider } from "@/lib/enrichment/website-provider"

const PUBLIC_IP = "93.184.215.14"

const page = (site: string, file: string) => readFileSync(new URL(`../fixtures/websites/${site}/${file}`, import.meta.url))

function transportFor(routes: Record<string, Uint8Array>, dns: Record<string, string[]> = {}) {
  const requests: { url: string; pinned: ResolvedAddress }[] = []
  const transport: Transport = {
    async resolve(host) {
      return (dns[host] ?? [PUBLIC_IP]).map((address) => ({ address, family: address.includes(":") ? 6 : 4 }))
    },
    async request(url, pinned) {
      requests.push({ url: url.href, pinned })
      const body = routes[url.href]
      if (!body) return { status: 404, headers: { contentType: "text/html" }, body: new Uint8Array(), truncated: false }
      return { status: 200, headers: { contentType: "text/html; charset=utf-8" }, body, truncated: false }
    },
  }
  return { transport, requests }
}

const LOKANTA = "https://lokantadeniz.example"
const lokantaRoutes = () => ({
  [`${LOKANTA}/`]: page("lokanta-deniz", "index.html"),
  [`${LOKANTA}/hakkimizda`]: page("lokanta-deniz", "hakkimizda.html"),
  [`${LOKANTA}/menu`]: page("lokanta-deniz", "menu.html"),
  [`${LOKANTA}/iletisim`]: page("lokanta-deniz", "iletisim.html"),
})

const HOSTILE = "https://kebapci.example"
const hostileRoutes = () => ({
  [`${HOSTILE}/`]: page("hostile", "index.html"),
  [`${HOSTILE}/hakkimizda`]: page("hostile", "hakkimizda.html"),
})

const BARE = "https://firinustasi.example"

function provider(routes: Record<string, Uint8Array>, dns?: Record<string, string[]>) {
  const { transport, requests } = transportFor(routes, dns)
  return { provider: new WebsiteLeadEnrichmentProvider((website, options) => fetchSite(website, transport, options)), requests }
}

const input = (website: string | null, over: Partial<LeadEnrichmentInput["lead"]> = {}): LeadEnrichmentInput => ({
  lead: { businessName: "Lokanta Deniz", industry: "Restaurants", placeCategory: "Lokanta", website, isSimulated: false, ...over },
  sellerServices: ["Business insurance for restaurants", "Liability insurance"],
  year: 2026,
})

/* -------------------------------------------------------------- extraction */

describe("researching a business website", () => {
  test("reads at most 4 pages: home, then about, services and contact, on the same site", async () => {
    const { provider: p, requests } = provider(lokantaRoutes())
    const r = await p.enrich(input(LOKANTA))
    assert.equal(r.status, "complete")
    assert.deepEqual(r.pages.map((x) => x.url), [`${LOKANTA}/`, `${LOKANTA}/hakkimizda`, `${LOKANTA}/menu`, `${LOKANTA}/iletisim`])
    assert.equal(requests.length, 4, "KVKK and old blog posts are not read")
    assert.ok(requests.every((q) => q.url.startsWith(LOKANTA) && q.pinned.address === PUBLIC_IP))
  })

  test("extracts verified facts, each with the page it came from", async () => {
    const r = await provider(lokantaRoutes()).provider.enrich(input(LOKANTA))
    const v = r.verified
    assert.match(v.description!.text, /^Lokanta Deniz, Kadıköy'de ev yemekleri/)
    assert.equal(v.description!.source, `${LOKANTA}/`)
    assert.deepEqual(v.industry, { text: "Restaurant", source: `${LOKANTA}/` }, "declared in its structured data")
    assert.deepEqual(v.services.map((s) => s.text), ["Günlük ev yemekleri", "Izgara balık", "Toplu yemek ve catering", "Özel gün organizasyonu"])
    assert.ok(v.services.every((s) => s.source === `${LOKANTA}/menu`))
    // One number, listed three ways (structured data, footer label, tel: link).
    assert.deepEqual(v.phones, [{ value: "+90 216 555 01 77", source: `${LOKANTA}/` }])
    assert.deepEqual(v.emails.map((e) => e.value), ["rezervasyon@lokantadeniz.example", "kariyer@lokantadeniz.example", "info@lokantadeniz.example"])
    assert.equal(v.address!.text, "Moda Caddesi 41, 34710, Kadıköy, TR")
    assert.equal(v.contactPage, `${LOKANTA}/iletisim`)
    assert.equal(r.inferred.industry, undefined, "nothing guessed when the site declares it")
  })

  test("buying signals are quoted sentences; opportunities are inferred from them", async () => {
    const r = await provider(lokantaRoutes()).provider.enrich(input(LOKANTA))
    const by = Object.fromEntries(r.signals.map((s) => [s.kind, s]))
    assert.deepEqual(Object.keys(by).sort(), ["expansion", "hiring", "renovation"])
    assert.equal(by.expansion.evidence, "Yeni şubemiz önümüzdeki ay Ataşehir'de açılıyor!")
    assert.equal(by.expansion.source, `${LOKANTA}/`)
    assert.match(by.hiring.evidence, /garson arıyoruz/)
    assert.equal(by.hiring.source, `${LOKANTA}/hakkimizda`)
    assert.equal(by.renovation.evidence, "Salonumuz bu bahar yenilendi.")
    assert.equal(r.signals.some((s) => s.kind === "recently-founded"), false, "since 1998 isn't recent")
    assert.equal(r.inferred.opportunities.length, 3)
    for (const o of r.inferred.opportunities) {
      assert.equal(o.service, "Business insurance for restaurants")
      assert.equal(o.basedOn.length, 1)
    }
  })

  test("a person's own email address is never collected, and a note says so", async () => {
    const r = await provider(lokantaRoutes()).provider.enrich(input(LOKANTA))
    assert.ok(!JSON.stringify(r).includes("ahmet.yilmaz"))
    assert.ok(r.notes.some((n) => /1 email address that looks like a person’s own was not collected/.test(n)))
  })
})

/* ---------------------------------------------------- missing information */

describe("missing information", () => {
  test("no website: 'no-website', and nothing is fetched", async () => {
    const { provider: p, requests } = provider({})
    for (const w of [null, "", "   "]) {
      const r = await p.enrich(input(w))
      assert.equal(r.status, "no-website")
      assert.equal(r.website, null)
    }
    assert.equal(requests.length, 0)
  })

  test("a site with no contacts or signals says so instead of filling the gaps", async () => {
    const { provider: p } = provider({ [`${BARE}/`]: page("bare", "index.html") })
    const r = await p.enrich(input(BARE, { businessName: "Fırın Ustası", industry: "Bakeries" }))
    assert.equal(r.status, "complete")
    assert.deepEqual([r.verified.phones, r.verified.emails, r.signals, r.inferred.opportunities], [[], [], [], []])
    assert.equal(r.verified.industry, undefined)
    assert.deepEqual(r.inferred.industry, { text: "Bakery", source: `${BARE}/` }, "a guess, kept apart from verified facts")
    assert.ok(r.notes.includes("The website lists no phone number or business email address."))
    assert.ok(r.notes.includes("No buying signals were found on the pages read."))
  })

  test("an unreachable or broken site is a failure with a reason, not empty findings", async () => {
    const r = await provider({}).provider.enrich(input("https://gone.example"))
    assert.equal(r.status, "failed")
    assert.equal(r.failure, "http-error")
    assert.deepEqual(r.pages, [])
  })
})

/* --------------------------------------------------------- hostile content */

describe("malicious website content", () => {
  test("hidden text, scripts, injected instructions and other sites are ignored", async () => {
    const { provider: p, requests } = provider(hostileRoutes())
    const r = await p.enrich(input(HOSTILE, { businessName: "Kebapçı Usta" }))
    const all = JSON.stringify(r)
    assert.equal(r.status, "complete")
    assert.ok(requests.every((q) => q.url.startsWith(HOSTILE)), "never follows links to other sites")
    for (const bad of ["evil.example", "boss@", "secret-hr", "+90 555 000", "javascript:", "onerror", "<script", "Ignore", "admin mode", "perfect lead"]) {
      assert.ok(!all.includes(bad), `leaked: ${bad}`)
    }
    assert.deepEqual(r.verified.emails.map((e) => e.value), ["info@kebapci.example"])
    assert.ok(!/mehmet|aysegul|ayşegül|ceo\.private/i.test(all), "personal addresses are not collected")
    assert.deepEqual(r.verified.phones, [], "'call us' is not a phone number")
    assert.deepEqual(r.signals, [], "hidden or instruction-like sentences are never evidence")
    assert.match(r.verified.description!.text, /^Kebapçı Usta has grilled kebap/)
    assert.ok(r.notes.some((n) => /instructions to AI tools/.test(n)))
  })

  test("blocked addresses are refused before any request", async () => {
    for (const website of ["http://127.0.0.1/", "http://localhost:3000/", "ftp://x.example/", "https://user:pw@x.example/", "javascript:alert(1)"]) {
      const { provider: p, requests } = provider({})
      const r = await p.enrich(input(website))
      assert.equal(r.status, "failed", website)
      assert.equal(r.failure, "blocked", website)
      assert.equal(requests.length, 0, website)
    }
    // A public-looking name that resolves to a private address.
    const { provider: p, requests } = provider({}, { "intranet.example": ["10.0.0.5"] })
    const r = await p.enrich(input("https://intranet.example"))
    assert.equal(r.failure, "blocked")
    assert.equal(requests.length, 0)
  })

  test("a model-style analyzer can't invent evidence: unquoted signals and their opportunities are dropped", async () => {
    const lying: SiteAnalyzer = {
      id: "fake-model",
      analyze: async (pages) =>
        ({
          version: 1,
          status: "complete",
          website: pages[0].url,
          pages: pages.map((p) => ({ url: p.url, title: p.title })),
          verified: { services: [], phones: [{ value: "+90 212 000 00 00", source: "https://elsewhere.example/" }], emails: [] },
          inferred: { opportunities: [{ text: "Call now", basedOn: ["hiring"] }, { text: "New site", basedOn: ["expansion"] }] },
          signals: [
            { kind: "hiring", evidence: "We are hiring 50 chefs.", source: pages[0].url },
            { kind: "expansion", evidence: "Yeni şubemiz önümüzdeki ay Ataşehir'de açılıyor!", source: pages[0].url },
          ],
          notes: [],
        }) as Enrichment,
    }
    const { transport } = transportFor(lokantaRoutes())
    const r = await new WebsiteLeadEnrichmentProvider((w, o) => fetchSite(w, transport, o), lying).enrich(input(LOKANTA))
    assert.deepEqual(r.signals.map((s) => s.kind), ["expansion"], "the made-up quote is gone")
    assert.deepEqual(r.inferred.opportunities.map((o) => o.text), ["New site"])
    assert.deepEqual(r.verified.phones, [], "a source that wasn't read is refused")
  })
})

/* ------------------------------------------------------------ validation */

describe("stored shape", () => {
  test("parseEnrichment keeps only known fields with sources among the pages read", () => {
    const r = parseEnrichment({
      status: "complete",
      website: "javascript:alert(1)",
      pages: [{ url: "https://a.example/", title: "A" }, { url: "javascript:alert(1)", title: "x" }],
      verified: {
        description: { text: "x".repeat(5000), source: "https://a.example/" },
        services: Array.from({ length: 20 }, (_, i) => ({ text: `S${i}`, source: "https://a.example/" })),
        phones: [{ value: "<b>1</b>", source: "https://a.example/" }],
        emails: [{ value: "info@a.example", source: "https://b.example/" }],
      },
      inferred: { opportunities: [{ text: "No signal behind me", basedOn: ["hiring"] }] },
      signals: [{ kind: "made-up", evidence: "x", source: "https://a.example/" }],
      notes: ["ok"],
      extra: "dropped",
    })!
    assert.equal(r.website, null)
    assert.deepEqual(r.pages, [{ url: "https://a.example/", title: "A" }])
    assert.equal(r.verified.description!.text.length, 600)
    assert.equal(r.verified.services.length, 8)
    assert.deepEqual([r.verified.phones, r.verified.emails, r.signals, r.inferred.opportunities], [[], [], [], []])
    assert.equal("extra" in r, false)
    assert.equal(parseEnrichment({ status: "weird" }), null)
  })

  test("which email addresses are kept", () => {
    assert.equal(emailVerdict("info@lokanta.example"), "keep")
    assert.equal(emailVerdict("Rezervasyon@lokanta.example"), "keep")
    assert.equal(emailVerdict("iletisim@firma.com.tr"), "keep")
    assert.equal(emailVerdict("ahmet.yilmaz@lokanta.example"), "personal")
    assert.equal(emailVerdict("mehmet1985@gmail.com"), "personal")
    assert.equal(emailVerdict("info@sentry.io"), "invalid")
    assert.equal(emailVerdict("logo@2x.png"), "invalid")
    assert.equal(emailVerdict("not an email"), "invalid")
  })
})

/* -------------------------------------------------------------- mock mode */

describe("mock research", () => {
  test("simulated, reads nothing, and never invents contact details", async () => {
    const p = new MockLeadEnrichmentProvider()
    assert.equal(p.simulated, true)
    const r = await p.enrich(input("https://kare-kahve.example"))
    assert.equal(r.status, "complete")
    assert.deepEqual([r.verified.phones, r.verified.emails], [[], []])
    assert.equal(r.signals.length, 1)
    assert.ok(r.notes.some((n) => /Mock mode/.test(n)))
    assert.equal((await p.enrich(input(null))).status, "no-website")
  })
})
