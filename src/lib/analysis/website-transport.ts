import "server-only"

import { lookup } from "node:dns/promises"
import http from "node:http"
import https from "node:https"
import type { LookupFunction } from "node:net"
import type { Readable } from "node:stream"
import zlib from "node:zlib"

import { isHtmlContentType, type ResolvedAddress, type Transport, type TransportResponse } from "./website-fetcher"

const HEADERS = {
  "User-Agent": "ShlauRadar/1.0 (reads a business's own website for its sales rep)",
  Accept: "text/html,application/xhtml+xml;q=0.9",
  "Accept-Encoding": "gzip, deflate, br",
}

/** Resolves every address of a host, giving up when the signal fires. */
async function resolve(host: string, signal: AbortSignal): Promise<ResolvedAddress[]> {
  const aborted = new Promise<never>((_, reject) => {
    if (signal.aborted) reject(signal.reason)
    signal.addEventListener("abort", () => reject(signal.reason), { once: true })
  })
  const records = await Promise.race([lookup(host, { all: true, verbatim: true }), aborted])
  return records.map((r) => ({ address: r.address, family: r.family === 6 ? 6 : 4 }))
}

const normalize = (address: string) => address.replace(/^::ffff:/i, "").toLowerCase()

/**
 * One GET over Node's http/https, connected to the address the fetcher
 * checked: the lookup option hands back that address whatever DNS would say
 * now, and the socket's remote address is compared with it. TLS still
 * verifies the certificate against the host name. No agent (no pooled or
 * shared sockets), no cookies, no proxy.
 */
function request(url: URL, pinned: ResolvedAddress, { signal, maxBytes }: { signal: AbortSignal; maxBytes: number }) {
  return new Promise<TransportResponse>((resolvePromise, reject) => {
    const pinnedLookup = ((_host: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
      if (options?.all) callback(null, [{ address: pinned.address, family: pinned.family }])
      else callback(null, pinned.address, pinned.family)
    }) as unknown as LookupFunction

    const lib = url.protocol === "https:" ? https : http
    const req = lib.request(
      url,
      { method: "GET", headers: HEADERS, agent: false, lookup: pinnedLookup, signal, maxHeaderSize: 32 * 1024 },
      (res) => {
        const remote = res.socket?.remoteAddress
        if (remote && normalize(remote) !== normalize(pinned.address)) {
          res.destroy()
          reject(new Error("connected to an unexpected address"))
          return
        }
        const status = res.statusCode ?? 0
        const headers = {
          contentType: typeof res.headers["content-type"] === "string" ? res.headers["content-type"] : undefined,
          location: typeof res.headers.location === "string" ? res.headers.location : undefined,
        }
        if (status !== 200 || !isHtmlContentType(headers.contentType)) {
          res.destroy()
          resolvePromise({ status, headers, body: new Uint8Array(), truncated: false })
          return
        }

        const encoding = String(res.headers["content-encoding"] ?? "identity").trim().toLowerCase()
        let stream: Readable = res
        if (encoding === "gzip" || encoding === "x-gzip") stream = res.pipe(zlib.createGunzip())
        else if (encoding === "deflate") stream = res.pipe(zlib.createInflate())
        else if (encoding === "br") stream = res.pipe(zlib.createBrotliDecompress())
        else if (encoding !== "identity") {
          res.destroy()
          reject(new Error(`unsupported content encoding ${encoding}`))
          return
        }

        // The cap counts decompressed bytes, so a small compressed bomb stops at maxBytes too.
        const chunks: Buffer[] = []
        let size = 0
        let done = false
        const finish = (truncated: boolean) => {
          if (done) return
          done = true
          if (truncated) {
            stream.destroy()
            res.destroy()
          }
          resolvePromise({ status, headers, body: Buffer.concat(chunks), truncated })
        }
        stream.on("data", (chunk: Buffer) => {
          if (done) return
          const room = maxBytes - size
          if (chunk.length >= room) {
            chunks.push(chunk.subarray(0, room))
            size = maxBytes
            finish(true)
          } else {
            chunks.push(chunk)
            size += chunk.length
          }
        })
        stream.on("end", () => finish(false))
        stream.on("error", (error) => {
          if (!done) {
            done = true
            reject(error)
          }
        })
        res.on("aborted", () => {
          if (!done) {
            done = true
            reject(new Error("response aborted"))
          }
        })
      },
    )
    req.on("error", reject)
    req.end()
  })
}

export const nodeTransport: Transport = { resolve, request }
