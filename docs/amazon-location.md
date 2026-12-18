# Amazon Location Service: terms, storage and attribution

Status as of 2026-12-17. This is a reading of public AWS documents, not legal advice. Check it with AWS before storing live results.

## Attribution

- AWS Service Terms 82.10 says you must pass Location Data attribution through to the people who receive the data, in your app or its documentation. You also may not remove or obscure providers' notices.
- The [data attribution page](https://docs.aws.amazon.com/location/latest/developerguide/data-attribution.html) asks for a reasonably conspicuous notice with a link to that page. It gives no exact wording for Places or geocoding results. It names the data providers HERE, Esri, GrabMaps and Open Data (Overture/OpenStreetMap).
- Places API v2 responses carry no attribution field, and the page doesn't say which provider serves Places in eu-west-1.
- The app shows "Business data from Amazon Location Service and its data providers", with a "Data attribution" link to that page. The notice appears:
  - under every real lead's details
  - on the leads page in live mode

  The component is `LocationAttribution` in `src/app/dashboard/leads/lead-list.tsx`.

## The storage discrepancy

**AWS Service Terms, section 82.4(a)** (page last updated 2026-12-04):
- It forbids scraping, systematically collecting, duplicating, storing or caching Location Data from any provider other than Open Data. It allows only three exceptions:
  1. Route results cached for up to 30 days (HERE and Esri only).
  2. Geocoding and reverse-geocoding results, when the API parameter says the result will be stored.
  3. Any Location Data stored to meet legal or regulatory requirements.
- Section 82 doesn't mention Places search results (SearchNearby, SearchText, GetPlace), the `IntendedUse` parameter or the Stored price tier.
- 82.5(a) adds a further rule for HERE: no storing or caching of Japan data, not even geocodes.

**Places API v2 documentation:**
- The [IntendedUse page](https://docs.aws.amazon.com/location/latest/developerguide/places-intended-use.html) and the SearchNearby and Geocode API references say to set `IntendedUse=Storage` whenever results are stored, even only as a cache.
- They list Storage as supported for Geocode, ReverseGeocode, GetPlace, SearchText and SearchNearby.
- Storage requests are billed at the higher Stored tier.
- None of these pages says how long stored results may be kept, or whether Storage can be combined with `AdditionalFeatures=Contact`.

**The apparent conflict:**
- The API documentation implies that SearchNearby and SearchText results may be stored when requested with `IntendedUse=Storage`.
- The Service Terms only expressly allow storing **geocoding** results through the storage parameter. On a strict reading, storing business listings found by SearchNearby is not covered by any exception in 82.4(a).
- Possible explanations:
  - The terms predate Places v2 and "geocodes" is meant to cover all Places results.
  - The documentation describes a billing mechanism, not a licence.
  - Separate terms apply that we haven't found.

**What this project does until AWS confirms:**
- The live provider requests every search with `IntendedUse=Storage`, so it complies with the API documentation if storing is allowed.
- Live business results are **not** to be persisted until AWS (support case or account team) confirms in writing that storing SearchNearby/SearchText results requested with `IntendedUse=Storage` is permitted under 82.4. Ask too whether there is a retention limit, and how Storage combines with Contact pricing.
- The supervised tests stored nothing. They sent `IntendedUse=SingleUse`, which both documents allow, and wrote results only to the terminal.
- The geocoded territory centre is a geocoding result requested with Storage, which 82.4(a)(ii) expressly allows. That only applies if the provider for Türkiye isn't excluded, as Japan is for HERE.
- Other limits that apply to the product:
  - 82.4(b): no competing product without substantial independent value.
  - 82.4(f): no marks or ads placed on Location Data.

**Enforced in code:**
- Storing live results is off unless `LOCATION_STORAGE_CONFIRMED=true` (`src/lib/leads/storage-policy.ts`).
- The data layer refuses to write any `amazon-location` lead while it is off.

**How a live scan works while storing is off** (`src/lib/leads/verify-scan.ts`):
1. Searches ask for `IntendedUse=SingleUse` (Advanced tier with Contact), not Storage. The listing is used once, to know which businesses are nearby and where their websites are.
2. The best candidates' own websites are read with the secure fetcher, a few at a time: at most 3 websites per lead wanted and 12 per scan, within 40 seconds.
3. A candidate is kept only if its website loads over https and shows the business's name. Candidates without a website are dropped.
4. Only what the website says is stored, as a `verified` lead: the name (confirmed on the site), address, phone, email, description and buying signal from the site, the site's address and the pages read as sources. The category is the customer industry from the rep's analysis that the search was for. The score is our own ranking.
5. Nothing from the listing is kept: no coordinates, place id, listing category, distance, bearing, listed address or contacts, or chain notes. So these leads aren't placed on the radar.
6. Each stored lead counts towards the daily target (`add_scanned_verified_lead`), like a scanned lead.

The geocoded territory centre is still stored on the profile; 82.4(a)(ii) allows storing geocoding results.

## Discovery (after the first live test)

- Search points spread the requests across the territory: a centre circle covering 40% of the radius, plus a ring of circles 65% of the way out. Each ring circle is sized to reach the territory's edge.
- At most 6 requests (`LOCATION_MAX_REQUESTS`). Up to 100 candidates are collected (`LOCATION_MAX_CANDIDATES`), and no further pages are fetched.
- Results are filtered by the original radius, deduplicated, scored and ranked so the top picks are spread out. The scan stores only what is left of the daily target.
- Chains:
  - Listing metadata (`BusinessChains`) lowers the score.
  - `LOCATION_CHAIN_POLICY=exclude` leaves listed chains out.
  - `LOCATION_EXCLUDE_CHAINS` (names) and `LOCATION_EXCLUDE_CHAIN_IDS` (sent as `ExcludeBusinessChains`) leave out known chains.
- Branch-like names, repeated names and shared street addresses lower the score and are explained as possibilities. They never drop a lead.

## Supervised live tests

- These ran from a temporary script, `scripts/location-live-smoke.ts`, which was deleted afterwards and never committed.
- Territory: a 10 km radius. The seller, its services and up to 3 customer industries came from the seller's real business analysis.
- Requests, each enforced in the script: at most 1 Geocode (MaxResults 1), at most 3 SearchNearby (MaxResults 10, Contact, no paging), no SearchText, no SDK retries; at most $0.005 at the eu-west-1 list price.
- Every request used `IntendedUse=SingleUse`. Results went to the terminal only, without coordinates or bearings. Nothing was stored.
- A candidate becomes a lead only as a verified lead (see `configuration.md`): its details are taken again from its own website, and nothing from the listing is kept.
- IAM: `docs/iam/location-live-test-policy.json`, which grants only `geo-places:Geocode` and `geo-places:SearchNearby` on `arn:aws:geo-places:eu-west-1::provider/default`.
