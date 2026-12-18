import "server-only"

import { randomBytes } from "node:crypto"

import {
  buildAnalysisRequest,
  type ConverseRequest,
  type ConverseResponse,
  isToolChoiceRejected,
  readAnalysisResponse,
  withAutoToolChoice,
} from "./bedrock-analysis"
import { type BedrockModelSpec, estimateCostUsd } from "./bedrock-models"
import type { BusinessAnalysisInput, BusinessAnalysisProvider } from "./provider"
import type { BusinessAnalysis } from "./schema"
import type { SiteSnapshot } from "./website-fetcher"

export type BedrockProviderDeps = {
  model: BedrockModelSpec
  /** Calls Bedrock Converse (bedrock-client.ts), or a stand-in in tests. */
  converse: (request: ConverseRequest, signal?: AbortSignal) => Promise<ConverseResponse>
  /** Reads the website (website-fetcher.ts with the Node transport), or fixtures in tests. */
  fetchSite: (website: string, signal?: AbortSignal) => Promise<SiteSnapshot>
  /** Random block boundary; injectable so tests are repeatable. */
  boundary?: () => string
}

/** A boundary the website can't guess: 24 random alphanumerics. */
export function randomBoundary(): string {
  return randomBytes(18).toString("base64").replace(/[^A-Za-z0-9]/g, "").padEnd(24, "x").slice(0, 24)
}

/**
 * The real business analysis: reads the rep's website (home page and up to
 * four linked pages), asks a Bedrock model for a structured analysis in one
 * call, and checks the answer against the pages before handing it back.
 * The caller validates it again, merges the rep's corrections and stores it.
 */
export class BedrockBusinessAnalysisProvider implements BusinessAnalysisProvider {
  readonly id = "bedrock" as const
  readonly simulated = false
  readonly model: string
  private readonly deps: BedrockProviderDeps

  constructor(deps: BedrockProviderDeps) {
    this.deps = deps
    this.model = deps.model.id
  }

  async analyze(input: BusinessAnalysisInput, options?: { signal?: AbortSignal }): Promise<BusinessAnalysis> {
    const signal = options?.signal
    const site = await this.deps.fetchSite(input.website, signal)
    const boundary = (this.deps.boundary ?? randomBoundary)()
    const { request, pages, estimatedInputTokens } = buildAnalysisRequest(input, site.pages, this.deps.model, boundary)

    const started = Date.now()
    let toolChoice: "tool" | "auto" = "tool"
    let response: ConverseResponse
    try {
      response = await this.deps.converse(request, signal)
    } catch (error) {
      // A model that can't be forced to one tool is refused up front (not run, not
      // billed); ask again once, letting it choose. Any other error goes to the caller.
      if (!isToolChoiceRejected(error)) throw error
      toolChoice = "auto"
      response = await this.deps.converse(withAutoToolChoice(request), signal)
    }
    const inputTokens = response.usage?.inputTokens ?? estimatedInputTokens
    const outputTokens = response.usage?.outputTokens ?? 0
    // Counts only: no page text, no findings, no rep details in the logs.
    console.info("[analysis] bedrock call", {
      model: this.deps.model.id,
      pages: pages.length,
      skippedPages: site.skipped,
      instructionLikePages: site.pages.filter((p) => p.instructionLike).length,
      estimatedInputTokens,
      inputTokens,
      outputTokens,
      stopReason: response.stopReason,
      toolChoice,
      costUsd: Number(estimateCostUsd(this.deps.model, inputTokens, outputTokens).toFixed(5)),
      ms: Date.now() - started,
    })
    return readAnalysisResponse(response, pages)
  }
}
