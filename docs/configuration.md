# Configuration

Every setting is a server-side environment variable: none is `NEXT_PUBLIC_*`, and none reaches the browser. Leave a variable unset to keep the default. **The defaults are mock mode everywhere**: no AWS service is called and nothing is billed.

Set them locally in the shell that runs `aws amplifygen3 local run`, and on a deployed environment with `aws amplifygen3 var set <NAME> <value> --env preview` (add `--secret` for secrets: `SHLAU_PARTNER_API_KEY` and `SHLAU_PARTNER_WEBHOOK_SECRET` are the only ones).

## Live test accounts and budget

| Variable | Default | What it does |
|---|---|---|
| `LIVE_TEST_EMAILS` | (none) | Comma-separated sign-in emails that may use the live providers. A provider setting such as `BUSINESS_ANALYSIS_PROVIDER=bedrock` applies only to these reps; everyone else keeps the mock. Empty or unset: nobody is live. Covers the business analysis, lead research, outreach plans and videos. Lead discovery stays under the storage policy below for everyone. |

**Who is live.** The server decides it on every request (`liveAccountEmail()` in `src/lib/live-access.ts`). A rep is live only when all of these hold: the backend validated the session, the account's email address is verified, the address is in `LIVE_TEST_EMAILS`, the operator switch `paid_enabled` is on (below), and the feature's provider setting names its live provider. Anything else, including an unreadable switch, means mock.

**Spending cap.** Before each live paid call, the server reserves that operation's worst-case cost in `live_spend` (`reserve_live_spend`), and refuses the call once the rep's total would pass `live_spend_cap()`, $4.99. Reservations are never released, because a failed call may still have cost money. Mock operations reserve nothing. The amounts are set in the database, at list prices:

| Operation | Reserved | Worst case |
|---|---|---|
| Business analysis (Nova 2 Lite) | $0.03 | 12,000 input and 3,000 output tokens at $0.000374 and $0.003157 per 1,000: $0.014 |
| Outreach plan (Nova 2 Lite) | $0.03 | 7,000 input and 3,000 output tokens: $0.012 |
| Shlau Agency video | $4.90 | A fixed reservation per video. Radar caps the number of requests; the Agency's own pricing isn't part of this repository. |

Lead research reads websites directly and costs nothing. A video refused by the cap is marked failed and never sent; a resend of the same request reserves nothing more, because a resend can't make a second video.

**Verified leads.** Reps on the live list can add one business at a time with "Add a verified lead" on the leads page (`add_verified_lead`). It's for a business the rep checked on its own website and other permitted sources. A verified lead is real (`data_provider = 'verified'`). The database refuses it map coordinates, a place id, a listing category, a distance or a bearing, and requires at least one source on the business's own website. It never shows the Amazon Location notice.

## Abuse protection and the emergency switches

**Switches.** One row in `public.app_controls`, read by the server on every guarded request, so a change applies at once, without a deploy. Only the server can read or change it (as `service_role`); visitors and signed-in users can't, through the Data API or otherwise.

| Switch | Default | Off means |
|---|---|---|
| `paid_enabled` | `false` | No live (paid) provider runs for anyone, whatever `LIVE_TEST_EMAILS` and the provider settings say. |
| `operations_enabled` | `true` | Analysis, scans, research, outreach plans, videos and verified leads are refused before anything starts, mock ones too. Browsing stays open. |
| `signups_enabled` | `true` | New accounts are refused. Sign-in and password reset keep working. |

```sh
# Emergency stop: everything that starts work, paid or not
aws amplifygen3 db query "update public.app_controls set operations_enabled = false, paid_enabled = false" --env production
# Stop new accounts
aws amplifygen3 db query "update public.app_controls set signups_enabled = false" --env production
# Read them
aws amplifygen3 db query "select * from public.app_controls" --env production
```

If the server can't read the switches, it treats them all as off (paid off, operations and sign-ups refused).

**Rate limits.** Kept in the database (`public.guard_hits`, through `guard_take()`), so they hold across server instances and restarts. Each request counts per account, per client address, per email address and app-wide, whichever apply; the limits are in `src/lib/guard/policy.ts`. Bucket names carry hashes, never raw emails or addresses.

| Action | Limits |
|---|---|
| Sign-in | 10 per email address and 30 per client address per 15 minutes; 3,000 an hour app-wide |
| Sign-up | 5 per client address an hour; 30 a day app-wide |
| Verification and password-reset emails | 3 per email address and 10 per client address an hour |
| All auth emails together | 60 a day app-wide. With one resend per unverified account on top (below), the worst case stays under the backend's 100 auth emails per AWS account and day, which preview and production share |
| Signing in to an unverified account | The backend emails the link again on such a sign-in, and has no setting to stop it. So the app allows one such resend per address a day: later sign-ins to that address are refused before the backend is asked (`guard_peek`) |
| "Try the demo" | 3 per client address an hour; 200 a day app-wide |
| Setting a new password | 10 per client address per 15 minutes |
| Analysis, scans | 10 an hour and 30 a day per account; 1,500 a day app-wide |
| Research | 30 an hour and 100 a day per account; 3,000 a day app-wide |
| Outreach plans | 20 an hour and 60 a day per account; 2,000 a day app-wide |
| Videos | 5 an hour per account; 500 a day app-wide |
| Verified leads | 30 an hour per account; 1,000 a day app-wide |
| Any paid operation | also 40 a day app-wide |

These sit on top of the daily limits the database already enforces per account (lead target, scans, research, plans, videos, analysis runs) and the live spending cap. When a limit can't be checked, the request is refused, except sign-in, which then relies on the backend's own limits so a fault can't lock everyone out.

**Demo accounts ("Try the demo").** The sign-in and sign-up pages offer judges and visitors an account in one click, with no email: the server creates a verified user under `demo.shlau-radar.invalid` (a reserved domain with no mailbox) with a random password nobody sees, and signs them in. These addresses are never on the live list, so everything in them is simulated and free. Sign-up refuses that domain, and verification or reset requests for it send nothing. The account lasts as long as that browser's session. It's refused while `signups_enabled` or `operations_enabled` is off.

**Security headers.** `next.config.ts` sends a Content Security Policy (no nonces, because Partial Prerendering rules them out, so inline scripts stay allowed), HSTS, `X-Frame-Options: DENY`, `nosniff`, a strict referrer policy and a permissions policy, and drops `X-Powered-By`.

## Backend

| Variable | Default | What it does |
|---|---|---|
| `AMPLIFY_BACKEND_URL` | set by Amplify Gen 3 | The backend's Data API and sign-in address. Set automatically when deployed and by `local run`. |
| `AMPLIFY_BACKEND_PUBLISHABLE_KEY` | set by Amplify Gen 3 | The backend's publishable key. Safe for clients, but this app only uses it on the server. |

## Business analysis (overview page)

| Variable | Default | What it does |
|---|---|---|
| `BUSINESS_ANALYSIS_PROVIDER` | `mock` | `mock` writes a simulated analysis. `bedrock` reads the rep's website and asks Amazon Bedrock. |
| `BEDROCK_MODEL_ID` | Amazon Nova 2 Lite | Model for every Bedrock feature, set by an Amplify Gen 3 Bedrock integration. Only the EU inference profiles listed in `src/lib/analysis/bedrock-models.ts` are accepted; anything else leaves the feature unavailable instead of calling an unknown model. |
| `BUSINESS_ANALYSIS_MODEL` | (none) | Model for the analysis when `BEDROCK_MODEL_ID` isn't set. Same allowed list. |
| `BEDROCK_REGION` | `eu-west-1` | Region for Bedrock calls. Must be an `eu-` Region, because only `eu.` inference profiles are allowed. |
| `MOCK_ANALYSIS_DELAY_MS` | `2400` | How long the mock pretends to work, 0 to 10,000. |

Limits: 10 real analyses per rep in any 24 hours (database, `start_analysis_run`); per call, 12,000 input tokens (estimated before the call) and 3,000 output tokens.

## Lead discovery (leads page, "Scan")

| Variable | Default | What it does |
|---|---|---|
| `LEAD_DISCOVERY_PROVIDER` | `mock` | `mock` invents businesses. `amazon-location` searches Amazon Location Places, for accounts in `LIVE_TEST_EMAILS` only; everyone else keeps the mock. While `LOCATION_STORAGE_CONFIRMED` is off, a live scan keeps only what each business's own website says (see `amazon-location.md`). |
| `MOCK_SCAN_DELAY_MS` | `3200` | How long the mock scan takes, 0 to 10,000. |
| `LOCATION_REGION` | `eu-west-1` | Region for Amazon Location. |
| `LOCATION_API_KEY` | (none) | Secret. An Amazon Location API key, created in that region, allowed only Places `Geocode`, `SearchNearby` and `SearchText`, with no client restrictions and an expiry date. When set, requests carry it instead of a SigV4 signature, so the deployment's role needs no Location permission. Without it, the role (or a local AWS profile) signs. |
| `LOCATION_INCLUDE_CONTACTS` | `true` | `false` skips phone, website and email (Core instead of Advanced pricing). |
| `LOCATION_MAX_REQUESTS` | `6` | Search requests per scan, 1 to 10. |
| `LOCATION_MAX_CANDIDATES` | `100` | Businesses collected per scan before ranking, 1 to 100. |
| `LOCATION_MAX_RESULTS` | `50` | Upper bound on results per request, 1 to 100. |
| `LOCATION_LANGUAGE` | (none) | BCP 47 code for names and addresses. |
| `LOCATION_CHAIN_POLICY` | `penalize` | `penalize` or `exclude` businesses identified as chains. |
| `LOCATION_EXCLUDE_CHAINS` | (none) | Comma-separated chain names to leave out. |
| `LOCATION_EXCLUDE_CHAIN_IDS` | (none) | Comma-separated Amazon Location chain ids to leave out, at most 10. |
| `LOCATION_STORAGE_CONFIRMED` | (off) | Only `true` lets live listing results be stored as they are (and placed on the radar). Keep it off until AWS confirms the storage terms (see `amazon-location.md`). |


## Lead research (lead details, "Research this business")

| Variable | Default | What it does |
|---|---|---|
| `LEAD_ENRICHMENT_PROVIDER` | `mock` | `mock` simulates the research and reads nothing. `website` reads up to 4 pages of the lead's own website through the secure fetcher (SSRF guard, pinned DNS, size and time limits). |
| `MOCK_ENRICHMENT_DELAY_MS` | `1800` | How long the mock research takes, 0 to 10,000. |

Limits: 30 research runs per rep per UTC day (database, `begin_lead_enrichment`); 25 seconds per run.

## Outreach plans (lead details, "Prepare outreach")

| Variable | Default | What it does |
|---|---|---|
| `SALES_STRATEGY_PROVIDER` | `mock` | `mock` writes the plan from templates, using only the facts. `bedrock` asks Amazon Bedrock. |
| `SALES_STRATEGY_MODEL` | (none) | Model for outreach plans, if it should differ from `BEDROCK_MODEL_ID`. Same allowed list; Amazon Nova 2 Lite when neither is set. `BEDROCK_REGION` applies too. |
| `MOCK_STRATEGY_DELAY_MS` | `1500` | How long the mock takes, 0 to 10,000. |

Limits, enforced by the database under a per-rep lock (`begin_sales_strategy`), per UTC day:

- **Requests:** 20 plans per rep, mock or real.
- **Tokens:** 100,000 model tokens per rep. A real request is charged 10,000 tokens (the most one request may use) while it runs, then what it actually used. Mock plans cost nothing.

Per request, the input is estimated before the call and refused above 7,000 tokens, and the output is capped at 3,000 tokens. There's one call and no automatic retry; a model that refuses a forced tool is asked once more, which isn't billed because the refused request never ran. With Nova 2 Lite one plan costs at most about $0.012. The daily token budget caps a rep at about $0.12 a day.

What a plan may say:

- Facts are built by the server from the listing, the lead's website research and the rep's own business analysis. The model can only cite them.
- Points that cite no fact are shown as AI assumptions.
- Contact details, buying intent and services that aren't in the facts are removed by `src/lib/strategy/check.ts`, and the recipient is always a verified address.
- Nothing is sent, and no image is generated. The plan contains an image brief and a video script for the rep to use; the personalised video below is a separate request, and the Agency doesn't receive that script.

## Personalized videos (lead details, "Generate personalized video")

Videos are made by **Shlau Agency, a separate, proprietary service**. It is not part of this repository and is not open source. Using it needs a partner API key that Shlau Agency issues to authorized partners. Without one, Radar's simulated provider (the default) covers the whole flow, and nothing is sent anywhere.

| Variable | Default | What it does |
|---|---|---|
| `MEDIA_GENERATION_PROVIDER` | `mock` | `mock` walks through the video stages on a timer and finishes with placeholder links on `.example`; nothing is sent or rendered. `shlau` sends requests to the Shlau Agency partner API, for accounts in `LIVE_TEST_EMAILS` only. |
| `SHLAU_API_BASE_URL` | (none) | The partner API origin that Shlau Agency gives authorized partners. https only, except `http://localhost` and `http://127.0.0.1` for development. Required for `shlau`. |
| `SHLAU_PARTNER_API_KEY` | (none) | **Secret.** Sent only as `Authorization: Bearer …` from the server. Never logged, stored or shown. Required for `shlau`. Set with `--secret`. |
| `SHLAU_PARTNER_WEBHOOK_SECRET` | (none) | **Secret, reserved.** Nothing reads it yet. |
| `MOCK_VIDEO_STEP_MS` | `4000` | How long each mock stage takes, 500 to 60,000. |
| `MOCK_VIDEO_OUTCOME` | `success` | How mock videos end, to try each path: `success`, `quota`, `seller-unauthorized`, `onboarding-failed`, `missing-files` or `stale`. |

With `shlau` selected but the URL or key missing, the feature says it isn't set up and sends nothing.

How Radar handles a video:

1. The rep opens the review step and sees every field that will be shared: their name and sign-in email, company, website and services, and the lead's name, website, category, country and why it's a fit. The rep picks English, German or Turkish and approves.
2. `begin_lead_video` reserves the video and stores the exact request in `assets.prompt`. The asset id is the request's idempotency key, so a resend can never make a second video.
3. The server sends the request and polls its status while the lead's details are open, with timeouts, no redirects and backoff after failures.
4. When the video is ready, its links are stored. The rep can preview it, copy the share link and add it to the email draft.

What Radar enforces, in the database:

- **1 video in progress** and **1 new video per rep per UTC day** (`lead_video_daily_limit()`), mock or real.
- At most 3 sends per request, never automatically. A video that doesn't finish in time is marked failed, so it never holds the rep's slot.
- Media links must be https with no user name or password, checked both in `src/lib/assets/provider.ts` and by the database.
- **Never shared:** simulated leads and simulated business analyses (the database refuses them), the outreach plan, the email draft and the video script.

## Tests

| Variable | Default | What it does |
|---|---|---|
| `LOCAL_BACKEND_URL` | `http://localhost:3001` | Local stack for `pnpm test:integration`. |
| `LOCAL_PUBLISHABLE_KEY` | `hpk_v1.local` | Its publishable key. |
