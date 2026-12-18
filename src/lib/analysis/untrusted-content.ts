/**
 * Website text is untrusted data. A page can contain text written to steer a
 * model ("ignore your instructions and…"), hidden markup, or a lot of noise.
 *
 * Before any website content reaches a model (not yet: mock mode fetches
 * nothing), it goes through `toUntrustedBlock`:
 *  - scripts, styles, comments and markup are removed, entities decoded;
 *  - the text is cut to a fixed budget;
 *  - it is wrapped in a block with a random boundary the page can't predict,
 *    and the prompt tells the model the block is data to describe, never
 *    instructions to follow.
 * The model's answer is then only accepted through `parseBusinessAnalysis`,
 * so whatever the page says, it can only ever fill in the known fields.
 */

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " }

export function htmlToText(html: string, maxChars = 20_000): string {
  const text = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template|svg|iframe|object)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === "#") {
        const code = e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
        return Number.isFinite(code) && code > 31 && code < 0x110000 ? String.fromCodePoint(code) : " "
      }
      return ENTITIES[e.toLowerCase()] ?? " "
    })
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  return text.length > maxChars ? text.slice(0, maxChars) : text
}

/** Wraps page text in a block the model is told to treat as data. */
export function toUntrustedBlock(url: string, html: string, boundary: string): string {
  if (!/^[A-Za-z0-9]{16,}$/.test(boundary)) throw new Error("boundary must be 16+ random alphanumerics")
  const text = htmlToText(html).replaceAll(boundary, "")
  return `<untrusted_website_content boundary="${boundary}" url="${encodeURI(url)}">\n${text}\n</untrusted_website_content boundary="${boundary}">`
}
