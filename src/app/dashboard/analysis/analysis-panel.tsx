import { FormMessage } from "@/components/auth/form-parts"
import type { StoredAnalysis } from "@/lib/analysis/data"
import { BEDROCK_MODELS } from "@/lib/analysis/bedrock-models"
import { analysisSimulated } from "@/lib/analysis/index"
import { type AnalysisItem, type SectionKey } from "@/lib/analysis/schema"
import type { Profile } from "@/lib/profile/data"
import { AnalysisController } from "./analysis-controller"
import { SectionBlock } from "./section-block"

function hostOf(url: string | null) {
  try {
    return url ? new URL(url).hostname.replace(/^www\./, "") : "your website"
  } catch {
    return "your website"
  }
}

const dateFormat = new Intl.DateTimeFormat("en", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" })

/** The business analysis: empty state, progress and findings. Server-rendered; the controls are client islands. */
export function AnalysisPanel({ profile, stored, email }: { profile: Profile; stored: StoredAnalysis | null; email: string | null }) {
  // Mock mode unless a real provider is configured and this rep may use it.
  const providerSimulated = analysisSimulated(email)
  const simulated = stored ? stored.simulated : providerSimulated

  return (
    <AnalysisController
      host={hostOf(profile.website)}
      hasAnalysis={Boolean(stored)}
      simulated={simulated}
      providerSimulated={providerSimulated}
    >
      {stored ? <Findings stored={stored} profile={profile} /> : null}
    </AnalysisController>
  )
}

function Findings({ stored, profile }: { stored: StoredAnalysis; profile: Profile }) {
  const { analysis, version } = stored
  const websiteChanged = profile.website && profile.website !== stored.website
  const block = (section: SectionKey, items: AnalysisItem[]) => (
    <SectionBlock key={`${section}-${version}`} section={section} items={items} version={version} />
  )

  return (
    <div className="grid gap-4">
      {websiteChanged ? (
        <FormMessage tone="info">
          Your website changed to {hostOf(profile.website)} since this analysis. Regenerate to analyze it; your
          corrections belong to the old website and won’t carry over.
        </FormMessage>
      ) : null}

      <div className="overflow-hidden rounded-xl border">
        {/* Who they are: description, industry, tone. */}
        <div className="grid gap-6 border-b px-5 py-5 sm:px-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] lg:gap-10">
          <SectionBlock
            key={`companyDescription-${version}`}
            section="companyDescription"
            items={[analysis.companyDescription]}
            version={version}
            variant="lead"
          />
          <div className="grid content-start gap-6">
            {block("industry", [analysis.industry])}
            <div className="grid gap-2">
              {block("brandTone", [analysis.brandTone])}
              {analysis.language ? (
                <p className="text-[0.8125rem] text-muted-foreground">
                  Website language: <span className="text-foreground">{analysis.language.name}</span>
                </p>
              ) : null}
            </div>
          </div>
        </div>

        {/* What they sell and who buys it: these two feed profiles.services and target_customers. */}
        <div className="grid divide-y md:grid-cols-2 md:divide-x md:divide-y-0 border-b">
          <div className="px-5 py-5 sm:px-6">{block("services", analysis.services)}</div>
          <div className="px-5 py-5 sm:px-6">{block("customerIndustries", analysis.customerIndustries)}</div>
        </div>

        <div className="border-b px-5 py-5 sm:px-6">{block("idealCustomerProfiles", analysis.idealCustomerProfiles)}</div>

        <div className="grid divide-y md:grid-cols-2 md:divide-x md:divide-y-0 border-b">
          <div className="px-5 py-5 sm:px-6">{block("buyingSignals", analysis.buyingSignals)}</div>
          <div className="px-5 py-5 sm:px-6">{block("salesOpportunities", analysis.salesOpportunities)}</div>
        </div>

        <div className="border-b px-5 py-5 sm:px-6">{block("uniqueSellingPoints", analysis.uniqueSellingPoints)}</div>

        <Sources stored={stored} />
      </div>
    </div>
  )
}

function Sources({ stored }: { stored: StoredAnalysis }) {
  const analyzed = dateFormat.format(new Date(stored.analyzedAt))
  const edited = stored.editedAt ? dateFormat.format(new Date(stored.editedAt)) : null
  return (
    <div className="grid gap-3 bg-muted/40 px-5 py-4 text-[0.8125rem] sm:px-6">
      <div className="grid gap-1.5">
        <h3 className="font-medium text-muted-foreground">Sources</h3>
        <ul className="flex flex-wrap gap-x-4 gap-y-1">
          {stored.analysis.sources.map((s) => (
            <li key={s.url}>
              <a
                href={s.url}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="underline decoration-border underline-offset-2 outline-none hover:decoration-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                {s.title}
              </a>
            </li>
          ))}
        </ul>
      </div>
      <p className="leading-relaxed text-muted-foreground">
        {stored.simulated
          ? "Simulated in mock mode from your website address and company name; these pages weren’t loaded. "
          : `Read from these pages by ${stored.model ? modelName(stored.model) : "Amazon Bedrock"}. Quotes are checked against the page they cite; a finding without one is inferred. `}
        Analysis {stored.version > 1 ? `version ${stored.version}, ` : ""}generated {analyzed} UTC
        {edited ? `, corrected ${edited} UTC` : ""}. Confidence shows how sure the analysis is; findings you correct are
        marked confirmed and kept when you regenerate.
      </p>
    </div>
  )
}

function modelName(id: string) {
  return BEDROCK_MODELS[id]?.label ?? "Amazon Bedrock"
}
