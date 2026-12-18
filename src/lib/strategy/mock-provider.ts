import { SIGNAL_LABELS } from "@/lib/enrichment/schema"

import { availableChannels } from "./facts"
import type { SalesStrategyProvider, StrategyGeneration, StrategyInput } from "./provider"

const ANGLES: Record<string, string> = {
  hiring: "Their team is growing: lead with how {service} keeps up as more people join.",
  expansion: "They are opening another location: lead with having {service} in place before it opens.",
  renovation: "The premises changed recently: lead with checking that {service} still matches them.",
  "new-offering": "They offer something new: lead with what {service} covers for it.",
  "recently-founded": "They are new: lead with getting {service} right from the start.",
}

/**
 * A strategy written from the facts by template, with no model. It only
 * restates facts and marks everything else as an assumption, so it shows
 * how a real strategy reads without inventing anything. Simulated.
 */
export class MockSalesStrategyProvider implements SalesStrategyProvider {
  readonly id = "mock" as const
  readonly model = "mock-template-v1"
  readonly simulated = true
  private readonly delayMs: number

  constructor(delayMs = 0) {
    this.delayMs = delayMs
  }

  async generate({ context, facts }: StrategyInput, options?: { signal?: AbortSignal }): Promise<StrategyGeneration> {
    if (this.delayMs > 0) {
      await new Promise((resolve, reject) => {
        const t = setTimeout(resolve, this.delayMs)
        options?.signal?.addEventListener("abort", () => {
          clearTimeout(t)
          reject(options.signal?.reason)
        })
      })
    }
    const { lead, rep } = context
    const service = rep.services.find((s) => lead.matchedServices.includes(s)) ?? rep.services[0] ?? "your service"
    const serviceFact = facts.find((f) => f.label === "Service you sell" && f.text === service)?.id
    const listed = facts.find((f) => f.label === "Listed as")
    const signal = facts.find((f) => f.kind === "signal" && f.signal)
    const description = facts.find((f) => f.label === "What they say they do")
    const strength = facts.find((f) => f.label === "What sets you apart")
    const channel = availableChannels(facts)[0]
    const name = lead.businessName
    const listedAs = listed?.text ?? lead.industry
    const sign = [rep.fullName, rep.companyName].filter(Boolean).join("\n")

    const why = signal
      ? { text: `${name} is listed as “${listedAs}”, and their website says: “${signal.text}”`, facts: [listed?.id, signal.id].filter(Boolean) }
      : { text: `${name} is listed as “${listedAs}”, a kind of business you sell ${service} to.`, facts: [listed?.id, serviceFact].filter(Boolean) }

    const draft = {
      languageCode: "en",
      whyCustomer: why,
      offer: { service, reason: { text: `${service} is the service of yours that matches how this business is listed.`, facts: [serviceFact, listed?.id].filter(Boolean) } },
      angle: signal?.signal
        ? { text: ANGLES[signal.signal].replace("{service}", service), facts: [signal.id] }
        : { text: `Lead with a short, specific offer of ${service} for ${name}.`, facts: [] },
      painPoints: [
        { text: `A busy owner has little time to compare providers of ${service}.`, facts: [] },
        ...(signal?.signal ? [{ text: `${SIGNAL_LABELS[signal.signal]} usually brings new decisions to make.`, facts: [signal.id] }] : []),
      ],
      valueProposition: strength
        ? { text: `${rep.companyName}: ${strength.text}`, facts: [strength.id] }
        : { text: `${rep.companyName} handles ${service} so ${name} doesn’t have to.`, facts: [serviceFact].filter(Boolean) },
      channel: { channel: channel.channel, reason: "" },
      email: {
        subject: signal?.signal ? `${SIGNAL_LABELS[signal.signal]} and ${service}` : `${service} for ${name}`,
        body: [
          `Hello ${name} team,`,
          "",
          description ? `I read on your website: “${description.text}”` : `I came across ${name} while looking at businesses nearby.`,
          signal ? `I also saw: “${signal.text}”` : "",
          "",
          `I work at ${rep.companyName}, where we offer ${service}. Would a 15-minute call next week be useful to see whether it fits?`,
          "",
          "Best regards,",
          sign,
        ].join("\n"),
      },
      imageBrief: {
        concept: `${name} at work, with a quiet nod to ${service}.`,
        scene: "Their premises in daylight, staff busy in the background.",
        onImageText: `For ${name}`,
        style: "Natural light, documentary photo, calm colours.",
        avoid: ["Logos of other companies", "Real people’s faces", "Prices or numbers"],
      },
      video: {
        scenes: [
          { seconds: 5, visual: "A local business opening for the day.", voiceover: "Running a business takes a lot of decisions." },
          { seconds: 5, visual: `${rep.companyName}’s team at work.`, voiceover: `${rep.companyName} takes care of ${service}.` },
          { seconds: 5, visual: `The words “For ${name}” on screen.`, voiceover: "Let’s talk for 15 minutes." },
        ],
      },
      callToAction: "Book a 15-minute call next week.",
      assumptions: [
        "The pain points are typical of the industry, not taken from their website.",
        "Mock mode: this plan was written from templates, not by a model.",
      ],
    }
    return { draft, usage: { inputTokens: 0, outputTokens: 0 } }
  }
}

