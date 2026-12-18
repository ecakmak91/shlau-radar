import "server-only"

import type { ConverseRequest, ConverseResponse } from "./bedrock-analysis"

export type ConverseFn = (request: ConverseRequest, signal?: AbortSignal) => Promise<ConverseResponse>

/**
 * The one place that calls Amazon Bedrock: the Converse API through the AWS
 * SDK, loaded only when the Bedrock provider actually runs (mock mode never
 * loads it). Credentials come from the default provider chain: the
 * deployment's role through an Amplify Gen 3 Bedrock integration when
 * deployed, a local AWS profile in development. Nothing reaches the browser.
 *
 * One attempt plus one retry for throttling or a dropped connection; the SDK
 * doesn't retry a request that reached the model and returned an answer.
 */
export function createConverse(region: string): ConverseFn {
  let client: Promise<{ send: (request: ConverseRequest, signal?: AbortSignal) => Promise<ConverseResponse> }> | null = null

  const load = async () => {
    const { BedrockRuntimeClient, ConverseCommand } = await import("@aws-sdk/client-bedrock-runtime")
    const sdk = new BedrockRuntimeClient({ region, maxAttempts: 2 })
    return {
      send: async (request: ConverseRequest, signal?: AbortSignal) => {
        // The request is built from plain objects that match the SDK's shapes.
        const command = new ConverseCommand(request as unknown as ConstructorParameters<typeof ConverseCommand>[0])
        return (await sdk.send(command, { abortSignal: signal })) as unknown as ConverseResponse
      },
    }
  }

  return async (request, signal) => {
    client ??= load()
    return (await client).send(request, signal)
  }
}
