import { isIP } from "node:net"

/**
 * SSRF guard for the future website fetcher. Nothing fetches websites yet (mock
 * mode); this is the check every fetch must pass first, kept pure so it can be
 * tested without the network.
 *
 * A fetch of a rep-supplied URL must:
 *  1. pass `checkWebsiteUrl` (scheme, credentials, port, host name);
 *  2. resolve the host itself and pass `isPublicAddress` for EVERY address;
 *  3. connect to the address it checked (pin it, so DNS can't change in
 *     between: DNS rebinding), not re-resolve the name;
 *  4. follow redirects by hand, at most 3, running 1 to 3 on each hop;
 *  5. cap time (about 8 s), body size (about 1.5 MB) and accept only text/html;
 *  6. send no cookies or credentials, and treat the body as untrusted data
 *     (see untrusted-content.ts).
 */

export type UrlCheck = { ok: true; url: URL } | { ok: false; reason: string }

const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".intranet", ".home.arpa", ".lan", ".corp"]

export function checkWebsiteUrl(input: string): UrlCheck {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    return { ok: false, reason: "not a URL" }
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return { ok: false, reason: "only http and https" }
  if (url.username || url.password) return { ok: false, reason: "credentials in URL" }
  if (url.port && url.port !== "80" && url.port !== "443") return { ok: false, reason: "non-standard port" }

  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "")
  if (!host) return { ok: false, reason: "no host" }
  if (isIP(host)) {
    return isPublicAddress(host) ? { ok: true, url } : { ok: false, reason: "private address" }
  }
  if (host === "localhost" || BLOCKED_HOST_SUFFIXES.some((s) => host.endsWith(s))) {
    return { ok: false, reason: "internal host name" }
  }
  if (!host.includes(".")) return { ok: false, reason: "single-label host name" }
  // Hex, octal or decimal forms of an IPv4 address that URL parsing would not normalise.
  if (/^(0x[0-9a-f]+|\d+)(\.(0x[0-9a-f]+|\d+)){0,3}$/i.test(host)) return { ok: false, reason: "numeric host" }
  return { ok: true, url }
}

function ipv4ToInt(ip: string) {
  return ip.split(".").reduce((n, part) => (n << 8) + Number(part), 0) >>> 0
}

const V4_BLOCKED: [string, number][] = [
  ["0.0.0.0", 8], // "this" network
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, including cloud metadata 169.254.169.254
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // 6to4 relay
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, broadcast
]

function isPublicV4(ip: string) {
  const n = ipv4ToInt(ip)
  return !V4_BLOCKED.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0
    return (n & mask) === (ipv4ToInt(base) & mask)
  })
}

/** Expands an IPv6 address to eight 16-bit groups. */
function ipv6Groups(ip: string): number[] | null {
  let addr = ip.toLowerCase().split("%")[0]
  // An embedded IPv4 tail (::ffff:1.2.3.4) becomes two groups.
  const v4 = addr.match(/(\d+\.\d+\.\d+\.\d+)$/)
  if (v4) {
    const n = ipv4ToInt(v4[1])
    addr = addr.slice(0, -v4[1].length) + `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`
  }
  const [head, tail] = addr.split("::")
  const h = head ? head.split(":") : []
  const t = tail !== undefined ? (tail ? tail.split(":") : []) : []
  const missing = 8 - h.length - t.length
  if (tail === undefined && h.length !== 8) return null
  const groups = [...h, ...Array(Math.max(missing, 0)).fill("0"), ...t].map((g) => parseInt(g, 16))
  return groups.length === 8 && groups.every((g) => g >= 0 && g <= 0xffff) ? groups : null
}

function isPublicV6(ip: string) {
  const g = ipv6Groups(ip)
  if (!g) return false
  if (g.every((x) => x === 0)) return false // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return false // ::1
  // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d): judge the IPv4 address.
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) {
    return isPublicV4(`${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`)
  }
  if (g[0] === 0x64 && g[1] === 0xff9b) return isPublicV4(`${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`) // NAT64
  if ((g[0] & 0xfe00) === 0xfc00) return false // fc00::/7 unique local
  if ((g[0] & 0xffc0) === 0xfe80) return false // fe80::/10 link-local
  if ((g[0] & 0xff00) === 0xff00) return false // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return false // documentation
  if (g[0] === 0x2002) return false // 6to4 can tunnel to private IPv4
  if (g[0] === 0x2001 && g[1] === 0) return false // Teredo
  return true
}

/** Whether a resolved address is on the public internet. */
export function isPublicAddress(ip: string): boolean {
  const kind = isIP(ip.replace(/^\[|\]$/g, ""))
  if (kind === 4) return isPublicV4(ip)
  if (kind === 6) return isPublicV6(ip.replace(/^\[|\]$/g, ""))
  return false
}
