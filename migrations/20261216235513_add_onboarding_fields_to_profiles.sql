-- Onboarding fields for a rep's profile.
--
-- The profile already holds name, company, website, services, location label and
-- radius. Onboarding also collects the kinds of customers the rep sells to, the
-- country of their territory and how many leads they want a day, and marks when
-- the wizard was finished so new users are sent to it once.
--
-- No grants or policies change: profiles keeps its owner-only RLS policies
-- (select, insert, update, delete where owner_id = auth.uid()).

alter table public.profiles
  add column target_customers        text[]     not null default '{}',
  add column country_code            char(2)    check (country_code ~ '^[A-Z]{2}$'),
  add column daily_lead_target       smallint   not null default 5
                                     check (daily_lead_target in (5, 10)),
  add column onboarding_completed_at timestamptz;

-- The app offers fixed radius choices; keep the database to the same set.
-- The existing range check (0 < radius <= 200) stays; this one is stricter.
alter table public.profiles
  add constraint profiles_search_radius_km_choice
  check (search_radius_km in (5, 10, 25, 50, 100));

-- Bound the free-text lists so one profile can't grow without limit.
alter table public.profiles
  add constraint profiles_services_bounds
  check (cardinality(services) <= 20 and char_length(array_to_string(services, '')) <= 1600),
  add constraint profiles_target_customers_bounds
  check (cardinality(target_customers) <= 20 and char_length(array_to_string(target_customers, '')) <= 1600),
  add constraint profiles_website_length
  check (char_length(website) <= 2048);
