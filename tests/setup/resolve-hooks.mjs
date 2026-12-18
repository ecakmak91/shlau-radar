import { existsSync } from "node:fs"
import { fileURLToPath, pathToFileURL } from "node:url"

const SRC = new URL("../../src/", import.meta.url)
const EXTENSIONS = [".ts", ".tsx", "/index.ts"]

function withExtension(url) {
  const path = fileURLToPath(url)
  if (/\.[cm]?[jt]sx?$/.test(path) && existsSync(path)) return url
  for (const ext of EXTENSIONS) {
    if (existsSync(path + ext)) return pathToFileURL(path + ext).href
  }
  return null
}

export async function resolve(specifier, context, next) {
  if (specifier === "server-only") {
    return { url: "data:text/javascript,export{}", shortCircuit: true }
  }
  if (specifier.startsWith("@/")) {
    const found = withExtension(new URL(specifier.slice(2), SRC).href)
    if (found) return { url: found, shortCircuit: true }
  }
  if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL?.startsWith("file:")) {
    const found = withExtension(new URL(specifier, context.parentURL).href)
    if (found) return { url: found, shortCircuit: true }
  }
  return next(specifier, context)
}
