import { type ConverseRequest, type ConverseResponse, isToolChoiceRejected, ModelResponseError, withAutoToolChoice } from "@/lib/analysis/bedrock-analysis"
import { type BedrockModelSpec, estimateCostUsd } from "@/lib/analysis/bedrock-models"

import { buildStrategyRequest, readStrategyResponse } from "./bedrock-strategy"
import type { SalesStrategyProvider, StrategyGeneration, StrategyInput } from "./provider"

export type BedrockStrategyDeps = {
  model: BedrockModelSpec
  /** Calls Bedrock Converse (analysis/bedrock-client.ts), or a stand-in in tests. */
  converse: (request: ConverseRequest, signal?: AbortSignal) => Promise<ConverseResponse>
  /** Random block boundary (analysis/bedrock-provider.ts randomBoundary); injectable so tests are repeatable. */
  boundary: () => string
}

/** Thrown after a call that ran (and was billed) but gave no usable answer, so the tokens can still be recorded. */
export class StrategyResponseError extends Error {
  readonly usage: { inputTokens: number; outputTokens: number }
  readonly reason: ModelResponseError["reason"]
  constructor(reason: ModelResponseError["reason"], usage: { inputTokens: number; outputTokens: number }) {
    super(`The model's answer was unusable: ${reason}`)
    this.name = "StrategyResponseError"
    this.reason = reason
    this.usage = usage
  }
}

/**
 * The real strategy: one Converse call to the configured Bedrock model
 * (Amazon Nova 2 Lite by default), forced to the one recording tool.
 */
export class BedrockSalesStrategyProvider implements SalesStrategyProvider {
  readonly id = "bedrock" as const
  readonly simulated = false
  readonly model: string
  private readonly deps: BedrockStrategyDeps

  constructor(deps: BedrockStrategyDeps) {
    this.deps = deps
    this.model = deps.model.id
  }

  async generate({ context, facts }: StrategyInput, options?: { signal?: AbortSignal }): Promise<StrategyGeneration> {
    const { request, estimatedInputTokens } = buildStrategyRequest(context, facts, this.deps.model, this.deps.boundary())
    const started = Date.now()
    let toolChoice: "tool" | "auto" = "tool"
    let response: ConverseResponse
    try {
      response = await this.deps.converse(request, options?.signal)
    } catch (error) {
      // Refused before the model ran (not billed): ask once more, letting it choose.
      if (!isToolChoiceRejected(error)) throw error
      toolChoice = "auto"
      response = await this.deps.converse(withAutoToolChoice(request), options?.signal)
    }
    const usage = { inputTokens: response.usage?.inputTokens ?? estimatedInputTokens, outputTokens: response.usage?.outputTokens ?? request.inferenceConfig.maxTokens }
    // Counts only: no facts, drafts or rep details in the logs.
    console.info("[strategy] bedrock call", {
      model: this.deps.model.id,
      facts: facts.length,
      estimatedInputTokens,
      ...usage,
      stopReason: response.stopReason,
      toolChoice,
      costUsd: Number(estimateCostUsd(this.deps.model, usage.inputTokens, usage.outputTokens).toFixed(5)),
      ms: Date.now() - started,
    })
    try {
      return { draft: readStrategyResponse(response), usage }
    } catch (error) {
      if (error instanceof ModelResponseError) throw new StrategyResponseError(error.reason, usage)
      throw error
    }
  }
}
