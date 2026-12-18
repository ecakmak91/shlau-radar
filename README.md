# Shlau Radar

An AI sales assistant for local B2B sales reps. Tell it what you sell and where, and it finds businesses in your territory that could need it, explains why each one fits, researches them, drafts the outreach, and can prepare a personalized video for the first contact.

Built on AWS Amplify Gen 3 for the AWS Amplify hackathon.

## Try it

**Production:** https://lead-app.amplify.app

1. Open https://lead-app.amplify.app/sign-in.
2. Under "Judging the hackathon?", choose **Try the demo**. You get a fresh account in one click, with no email address and no password to remember.
3. Fill in the short onboarding (any company name and website will do, for example `https://example.com`, and a city with a radius).
4. On the overview, choose **Analyze my business**. Then open **Leads**, scan your territory, open a lead, research it, prepare the outreach and try the personalized video.

Everything in the demo runs on simulated data, marked "Simulated" on screen. It costs nothing, contacts no real business and sends no email. Demo accounts are rate limited.

## What it does

1. **Onboarding.** The rep enters their company, website and territory (a place, a radius and a daily lead target).
2. **Business analysis.** The app reads the rep's own website and works out what they sell, who they sell to and what sets them apart. The rep can correct every line.
3. **Territory scan.** It searches the territory for businesses in the customer industries from the analysis, scores each one, and plots them on a radar around the rep's location, up to the daily target.
4. **Lead research.** For one lead at a time it reads the business's own website and keeps only what that website says, with the sources.
5. **Outreach plan.** It drafts an email, a call opener and a short video script for the lead, grounded in the analysis and the research. The rep edits and approves them.
6. **Personalized video.** After the rep reviews what will be shared, a partner service (Shlau Agency) renders a short video for the lead; its share link can go into the email.

## Shlau Agency is a separate service

The personalized videos come from **Shlau Agency, a separate, proprietary service**. Its code, documentation and infrastructure are not part of this repository, and the MIT license here does not cover them. Radar talks to it only through its partner API, which needs a partner API key issued by Shlau Agency to authorized partners.

Without that key, everything still works: Radar's simulated video provider (the default, and what the demo uses) walks through the same steps and never sends anything.

## How it's built

| Part | Technology |
|---|---|
| App | Next.js 16 (App Router, Partial Prerendering), React, TypeScript, Tailwind CSS 4, shadcn/ui |
| Hosting, database, sign-in | AWS Amplify Gen 3: managed Postgres with row level security, email and password sign-in, migrations in `migrations/` |
| Business analysis, outreach plans | Amazon Bedrock (Amazon Nova 2 Lite), through an Amplify integration, so the app holds no AWS keys |
| Territory search | Amazon Location Service (Places) |
| Lead research | The app's own website fetcher, with SSRF protection; website content is treated as untrusted data |
| Videos | Shlau Agency partner API (separate, proprietary, authorized access only) |

Everything that calls a provider runs on the server. The browser only talks to this app.

## Simulated by default

Every provider has a simulated (mock) version, and that is the default for every account. The demo you open with **Try the demo** stays simulated.

A real (paid) provider runs only when all of these hold:

- the provider's setting names it (for example `BUSINESS_ANALYSIS_PROVIDER=bedrock`);
- the signed-in account's email is verified and listed in `LIVE_TEST_EMAILS`;
- the operator switch `paid_enabled` in `public.app_controls` is on (off by default).

Live operations also reserve their worst-case cost against a per-account spending cap before anything is called.

## Abuse protection

The public demo is protected by:

- **Rate limits** kept in the database, per account, client address, email address and app-wide, for sign-in, sign-up, auth emails, password reset and every feature, simulated ones included.
- **An email budget** that keeps auth emails under the backend's daily limit. An unverified address gets at most one resend a day.
- **Emergency switches** (`paid_enabled`, `operations_enabled`, `signups_enabled`) that take effect at once, without a deploy.
- **Server-only access** to the limits and switches; row level security on every table.
- **Security headers:** Content Security Policy, HSTS, frame and content-type protection.

Details and the operator commands are in [docs/configuration.md](docs/configuration.md#abuse-protection-and-the-emergency-switches).

## Built with the AWS Amplify skill

Radar was built with an AI coding agent (Claude Code) using the **AWS Amplify skill** (`aws-amplify`), which teaches the agent Amplify Gen 3 and its `aws amplifygen3` CLI. The agent used it to:

- **Set up the app and backend.** `amplify.jsonc` declares the app, its `production` and `preview` environments, the Next.js build (`pnpm exec adapter-nextjs`) and the backend's email and password sign-in with required verification.
- **Model the data with migrations.** Every table, grant, row level security policy and database function is a file in `migrations/`, created with `aws amplifygen3 local migration create` and applied to the local stack before any deploy. Applied migrations are never edited.
- **Develop against a local stack.** `aws amplifygen3 local run` runs the backend in Docker next to the dev server; the integration tests in `tests/integration/` run against it.
- **Connect Amazon Bedrock without keys.** A Bedrock integration gives the server scoped access to Amazon Nova 2 Lite, so no AWS keys are stored in the app or in environment variables.
- **Keep secrets out of the code.** Provider keys are Amplify secrets (`aws amplifygen3 var set <NAME> --secret`), read on the server at runtime.
- **Check security before shipping.** `aws amplifygen3 db lint` audits grants and row level security; the only warnings left are on the two tables that are deliberately closed to the Data API (`app_controls`, `guard_hits`).
- **Deploy preview first, then production.** Each change was deployed to `preview` and checked there (migrations, sign-in, rate limits, the demo) before `production`. `aws amplifygen3 migration list --env production` confirms every migration is applied.

## Run it locally

You need Node.js, pnpm, Docker and the AWS CLI with Amplify Gen 3 (`aws amplifygen3`).

```bash
pnpm install
aws amplifygen3 local run      # starts the local backend and the dev server on http://localhost:3000
```

The local stack applies the migrations, and every provider is simulated. No AWS credentials or provider keys are needed for that. Without a partner API key the video feature stays simulated, by design.

## Tests

```bash
pnpm test                # unit tests
pnpm test:integration    # against the local backend (aws amplifygen3 local run)
pnpm lint
pnpm build
```

## Configuration

All settings are environment variables; [.env.example](.env.example) lists them, and [docs/configuration.md](docs/configuration.md) explains each one. [docs/amazon-location.md](docs/amazon-location.md) covers how Amazon Location results are used under its service terms: live results are searched but not stored, and leads keep only what each business's own website says.

## License

[MIT](LICENSE), for Shlau Radar (this repository) only. Shlau Agency and its partner API are not covered.
