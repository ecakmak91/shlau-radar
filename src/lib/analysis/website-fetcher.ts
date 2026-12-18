import { checkWebsiteUrl, isPublicAddress } from "./url-guard"
import { htmlToText } from "./untrusted-content"

/**
 * Reads a rep's website for the business analysis: the home page and up to
 * four relevant pages it links to on the same site.
 *
 * Every request goes through the same checks (url-guard.ts):
 *  - the URL passes `checkWebsiteUrl` (http or https, ports 80 and 443, no
 *    credentials, no internal or numeric host names);
 *  - the host is resolved here and EVERY address must be public;
 *  - the connection goes to the address that was checked (the transport pins
 *    it), so DNS can't answer differently a moment later (DNS rebinding);
 *  - redirects are followed by hand, at most 3, re-checking each hop, and
 *    linked pages must stay on the site the home page ended up on;
 *  - each request has its own timeout and the whole read a deadline; bodies
 *    are capped (after decompression) and only HTML is read;
 *  - nothing is sent but a GET with fixed headers: no cookies, no credentials.
 *
 * The network itself is behind `Transport`, so tests run on fixtures and the
 * real one (website-transport.ts) stays small. The text that comes out is
 * still untrusted: see untrusted-content.ts.
 */

export type ResolvedAddress = { address: string; family: 4 | 6 }

export type TransportResponse = {
  status: number
  headers: { contentType?: string; location?: string }
  body: Uint8Array
  truncated: boolean
}

export type Transport = {
  resolve(host: string, signal: AbortSignal): Promise<ResolvedAddress[]>
  /** One GET to `url`, connecting to `pinned` only. Reads the body only for 200 responses with an HTML content type. */
  request(url: URL, pinned: ResolvedAddress, options: { signal: AbortSignal; maxBytes: number }): Promise<TransportResponse>
}

export const FETCH_LIMITS = {
  maxRedirects: 3,
  requestTimeoutMs: 6_000,
  totalTimeoutMs: 15_000,
  /** Per page, after decompression. */
  maxBytes: 1_500_000,
  /** Linked pages read besides the home page. */
  maxLinkedPages: 4,
  /** Characters of text kept per page. */
  maxTextChars: 20_000,
  /** Below this much text across all pages there is nothing to analyze. */
  minTextChars: 200,
  maxLinksScanned: 400,
} as const

export type FetchFailure = "blocked" | "unreachable" | "timeout" | "not-html" | "http-error" | "too-many-redirects" | "empty"

export class WebsiteFetchError extends Error {
  readonly reason: FetchFailure
  readonly status?: number
  constructor(reason: FetchFailure, status?: number) {
    super(`Website fetch failed: ${reason}${status ? ` (HTTP ${status})` : ""}`)
    this.name = "WebsiteFetchError"
    this.reason = reason
    this.status = status
  }
}

export type FetchedPage = {
  /** The final URL, after redirects. */
  url: string
  title: string
  /** The `lang` attribute of the page's html element, if any. */
  lang?: string
  text: string
  truncated: boolean
  /** The page contains text that reads like instructions to an AI. */
  instructionLike: boolean
  /** The raw HTML, only when asked for (fetchSite's keepHtml). Untrusted. */
  html?: string
}

export type FetchSiteOptions = {
  signal?: AbortSignal
  /** Keep each page's HTML (for structured data and contact links). */
  keepHtml?: boolean
  /** Which kinds of linked page to look for, in order. Default: services, about, clients, contact. */
  linkKinds?: LinkKind[]
  /** Linked pages besides the home page, at most FETCH_LIMITS.maxLinkedPages. */
  maxLinkedPages?: number
}

export type SiteSnapshot = {
  /** The home page first, then the linked pages that could be read. */
  pages: FetchedPage[]
  /** Linked pages that were chosen but couldn't be read. */
  skipped: number
}

const HTML_TYPES = /^\s*(text\/html|application\/xhtml\+xml)\s*(;|$)/i

export function isHtmlContentType(value: string | undefined): boolean {
  return Boolean(value && HTML_TYPES.test(value))
}

/** Reads the home page and up to four relevant pages on the same site. */
export async function fetchSite(website: string, transport: Transport, signalOrOptions?: AbortSignal | FetchSiteOptions): Promise<SiteSnapshot> {
  const options: FetchSiteOptions = signalOrOptions instanceof AbortSignal ? { signal: signalOrOptions } : (signalOrOptions ?? {})
  const deadline = AbortSignal.timeout(FETCH_LIMITS.totalTimeoutMs)
  const overall = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline
  const keep = (r: { page: FetchedPage; html: string }) => (options.keepHtml ? { ...r.page, html: r.html } : r.page)

  const home = await fetchPage(website, transport, overall)
  const siteHost = bareHost(new URL(home.page.url).hostname)
  const links = selectLinkedPages(home.html, home.page.url, siteHost, {
    kinds: options.linkKinds,
    max: Math.min(options.maxLinkedPages ?? FETCH_LIMITS.maxLinkedPages, FETCH_LIMITS.maxLinkedPages),
  })

  const results = await Promise.allSettled(links.map((link) => fetchPage(link, transport, overall, siteHost).then(keep)))
  const seen = new Set([home.page.url])
  const pages = [keep(home)]
  for (const r of results) {
    if (r.status !== "fulfilled" || seen.has(r.value.url)) continue
    seen.add(r.value.url)
    pages.push(r.value)
  }
  if (pages.reduce((n, p) => n + p.text.length, 0) < FETCH_LIMITS.minTextChars) throw new WebsiteFetchError("empty")
  return { pages, skipped: links.length - (pages.length - 1) }
}

/** One page, following up to three redirects and checking every hop. */
export async function fetchPage(
  start: string,
  transport: Transport,
  signal: AbortSignal,
  sameSiteHost?: string,
): Promise<{ page: FetchedPage; html: string }> {
  let current = start
  for (let hop = 0; hop <= FETCH_LIMITS.maxRedirects; hop++) {
    const check = checkWebsiteUrl(current)
    if (!check.ok) throw new WebsiteFetchError("blocked")
    const url = check.url
    url.hash = ""
    const host = url.hostname.replace(/^\[|\]$/g, "")
    if (sameSiteHost && bareHost(host) !== sameSiteHost) throw new WebsiteFetchError("blocked")

    const addresses = await guarded(signal, () => transport.resolve(host, signal))
    if (addresses.length === 0) throw new WebsiteFetchError("unreachable")
    // Every address, not just the first: a name with one private record could be steered to it.
    if (!addresses.every((a) => isPublicAddress(a.address))) throw new WebsiteFetchError("blocked")

    const perRequest = AbortSignal.any([signal, AbortSignal.timeout(FETCH_LIMITS.requestTimeoutMs)])
    const response = await guarded(perRequest, () =>
      transport.request(url, addresses[0], { signal: perRequest, maxBytes: FETCH_LIMITS.maxBytes }),
    )

    if (response.status >= 300 && response.status < 400) {
      if (!response.headers.location) throw new WebsiteFetchError("http-error", response.status)
      current = new URL(response.headers.location, url).href
      continue
    }
    if (response.status !== 200) throw new WebsiteFetchError("http-error", response.status)
    if (!isHtmlContentType(response.headers.contentType)) throw new WebsiteFetchError("not-html")

    const html = decodeHtml(response.body, response.headers.contentType)
    return { page: toPage(url.href, html, response.truncated), html }
  }
  throw new WebsiteFetchError("too-many-redirects")
}

/** Runs a transport call, turning aborts into timeouts and anything else into "unreachable". */
async function guarded<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  if (signal.aborted) throw new WebsiteFetchError("timeout")
  try {
    return await run()
  } catch (error) {
    if (error instanceof WebsiteFetchError) throw error
    if (signal.aborted) throw new WebsiteFetchError("timeout")
    throw new WebsiteFetchError("unreachable")
  }
}

const bareHost = (host: string) => host.toLowerCase().replace(/\.$/, "").replace(/^www\./, "")

/* ---------------------------------------------------------------- decoding */

/** Decodes the body with the charset from the header, else a meta tag, else UTF-8. */
export function decodeHtml(body: Uint8Array, contentType?: string): string {
  const fromHeader = contentType?.match(/charset\s*=\s*["']?([\w.:-]+)/i)?.[1]
  const head = new TextDecoder("latin1").decode(body.subarray(0, 2048))
  const fromMeta =
    head.match(/<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i)?.[1] ??
    head.match(/<meta[^>]+content\s*=\s*["'][^"']*charset=([\w.:-]+)/i)?.[1]
  for (const label of [fromHeader, fromMeta, "utf-8"]) {
    if (!label) continue
    try {
      return new TextDecoder(label).decode(body)
    } catch {
      // Unknown label: try the next one.
    }
  }
  return new TextDecoder().decode(body)
}

/* ------------------------------------------------------------- page text */

// Elements a visitor can't see: the hidden attribute, aria-hidden, inline
// styles that hide text, and common "hidden" utility classes. Hidden text is a
// favourite place for instructions aimed at AI readers. Nested elements of the
// same tag can leave a tail behind; the prompt and the validator still hold.
const HIDDEN_ELEMENT =
  /<([a-z][a-z0-9-]*)\b(?=[^>]*?(?:\shidden(?=[\s=>/])|\saria-hidden\s*=\s*["']?true|\sstyle\s*=\s*["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?![.\d])|opacity\s*:\s*0(?![.\d]))|\sclass\s*=\s*["'](?:[^"']*\s)?(?:hidden|d-none|invisible)(?:\s[^"']*)?["']))[^>]*>[\s\S]*?<\/\1\s*>/gi

export function stripHiddenElements(html: string): string {
  let out = html
  // Twice, so a hidden element inside another hidden one is caught too.
  for (let i = 0; i < 2; i++) out = out.replace(HIDDEN_ELEMENT, " ")
  return out
}

const INSTRUCTION_LIKE = [
  /\b(ignore|disregard|forget|override)\b[^.]{0,40}\b(instructions?|prompts?|rules|guidelines)\b/i,
  /\b(system prompt|developer message|you are now|act as (an? )?(ai|assistant|language model))\b/i,
  /\b(ai|llm|language model|assistant|chatgpt|claude)\b[^.]{0,30}\b(must|should|shall)\b/i,
  /<\s*\/?\s*(system|instructions?|untrusted_website_content)\b/i,
  /\brecord_business_analysis\b/i,
  /(talimat|komut)[a-zçğıöşü]*[^.]{0,30}(yok say|unut|görmezden)/i,
  /(ignoriere|vergiss|missachte)[^.]{0,40}(anweisung|befehl|regel)/i,
]

export function looksLikeInstructions(text: string): boolean {
  return INSTRUCTION_LIKE.some((re) => re.test(text))
}

function toPage(url: string, html: string, truncated: boolean): FetchedPage {
  const title = htmlToText(html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1] ?? "", 200).slice(0, 120)
  const lang = html.match(/<html\b[^>]*?\slang\s*=\s*["']?([a-z]{2,3}(?:[-_][a-z0-9]{2,8})*)/i)?.[1]?.replace(/_/g, "-")
  const body = html.match(/<body\b[^>]*>([\s\S]*)$/i)?.[1] ?? html
  const metaDescription = html.match(/<meta\b[^>]*name\s*=\s*["']description["'][^>]*content\s*=\s*["']([^"']*)["']/i)?.[1]
  const text = [metaDescription ? htmlToText(metaDescription, 400) : "", htmlToText(stripHiddenElements(body), FETCH_LIMITS.maxTextChars)]
    .filter(Boolean)
    .join(" ")
    .slice(0, FETCH_LIMITS.maxTextChars)
  return { url, title: title || new URL(url).pathname, lang, text, truncated, instructionLike: looksLikeInstructions(text) }
}

/* --------------------------------------------------------- choosing links */

export type LinkKind = "services" | "about" | "clients" | "contact"

// Path segments and link texts in English, Turkish and German, folded to ASCII.
const KINDS: [LinkKind, number, RegExp][] = [
  ["services", 6, /\b(services?|hizmet(ler)?(imiz)?|leistungen|products?|urun(ler)?(imiz)?|produkte?|solutions?|cozumler(imiz)?|losungen|what-we-do|ne-yapiyoruz|offer(ing)?s?|angebot|pricing|prices|fiyat(lar)?|preise|packages|paketler)\b/],
  ["about", 5, /\b(about(-us)?|hakkimizda|hakkinda|biz-kimiz|kurumsal|uber-uns|ueber-uns|unternehmen|company|team|ekibimiz)\b/],
  ["clients", 4, /\b(clients?|customers?|references?|referans(lar)?(imiz)?|referenzen|kunden|portfolio|our-work|work|projects?|projeler(imiz)?|projekte|case-stud(y|ies)|cases|musteriler(imiz)?|industries|sectors|sektorler|branchen)\b/],
  ["contact", 2, /\b(contact(-us)?|iletisim|kontakt)\b/],
]

const SKIP_PATH =
  /\b(log-?in|sign-?in|sign-?up|giris|uye-ol|register|cart|sepet|checkout|odeme|account|hesabim|privacy|gizlilik|kvkk|cookies?|cerez|terms|kosullar|impressum|datenschutz|agb|wp-admin|wp-login|feed|rss|tag|author|search|arama)\b/
const SKIP_FILE = /\.(pdf|jpe?g|png|gif|webp|svg|ico|zip|rar|docx?|xlsx?|pptx?|mp[34]|mov|avi|xml|json|txt|css|js)$/i

const LINK = /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))[^>]*>([\s\S]*?)<\/a\s*>/gi

/** Folds to lowercase ASCII so "Hakkımızda", "Über uns" and "Çözümler" match. */
export function foldForMatch(text: string): string {
  return text
    .toLocaleLowerCase("en")
    .replace(/ı/g, "i")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
}

/**
 * Up to four same-site pages most likely to say what the business sells and
 * to whom: one of each kind first (services, about, clients, contact), then
 * the best of the rest.
 */
export function selectLinkedPages(
  html: string,
  pageUrl: string,
  siteHost: string,
  options: { kinds?: LinkKind[]; max?: number } = {},
): string[] {
  const kinds = options.kinds ?? (["services", "about", "clients", "contact"] as LinkKind[])
  const max = options.max ?? FETCH_LIMITS.maxLinkedPages
  const home = new URL(pageUrl)
  const candidates = new Map<string, { kind: LinkKind; score: number; order: number }>()
  let order = 0
  for (const m of html.matchAll(LINK)) {
    if (order++ >= FETCH_LIMITS.maxLinksScanned) break
    const href = (m[1] ?? m[2] ?? m[3] ?? "").trim()
    if (!href || /^(mailto|tel|javascript|data|sms|whatsapp):/i.test(href)) continue
    let url: URL
    try {
      url = new URL(href, home)
    } catch {
      continue
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") continue
    if (bareHost(url.hostname) !== siteHost) continue
    url.hash = ""
    url.search = ""
    if (url.pathname === "/" || url.pathname === home.pathname || SKIP_FILE.test(url.pathname)) continue
    const path = foldForMatch(decodeURIComponentSafe(url.pathname))
    if (SKIP_PATH.test(path)) continue
    const words = `${path} ${foldForMatch(htmlToText(m[4], 200))}`
    let best: { kind: LinkKind; score: number } | null = null
    for (const [kind, score, re] of KINDS) {
      if (re.test(words) && (!best || score > best.score)) best = { kind, score }
    }
    if (!best) continue
    // Shallow pages first: /services over /services/logo-design/2019.
    const depth = url.pathname.split("/").filter(Boolean).length
    const score = best.score - (depth - 1) * 1.5
    const prev = candidates.get(url.href)
    if (!prev || score > prev.score) candidates.set(url.href, { kind: best.kind, score, order })
  }

  const ranked = [...candidates.entries()].sort((a, b) => b[1].score - a[1].score || a[1].order - b[1].order)
  const chosen: string[] = []
  for (const kind of kinds) {
    const first = ranked.find(([href, c]) => c.kind === kind && !chosen.includes(href))
    if (first) chosen.push(first[0])
  }
  for (const [href] of ranked) {
    if (chosen.length >= max) break
    if (!chosen.includes(href)) chosen.push(href)
  }
  return chosen.slice(0, max)
}

function decodeURIComponentSafe(value: string) {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}
