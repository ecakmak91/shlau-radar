-- create shlau radar schema
--
-- Every table is owned by one signed-in user (owner_id = auth.uid()).
-- RLS: each user can reach only their own rows, for every operation.
-- Child tables use composite foreign keys (parent_id, owner_id), so a row can
-- only point at a parent row that belongs to the same user.

-- ---------------------------------------------------------------------------
-- updated_at trigger (not exposed through the Data API: trigger functions
-- can't be called via /rest/rpc, and execute is revoked from everyone)
-- ---------------------------------------------------------------------------
create function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

revoke execute on function public.set_updated_at() from public;

-- ---------------------------------------------------------------------------
-- profiles: one per sales rep (their business, website, territory, services)
-- ---------------------------------------------------------------------------
create table public.profiles (
  id               uuid primary key default gen_random_uuid(),
  owner_id         text not null unique default auth.uid()
                   references auth."user"(id) on delete cascade,
  full_name        text check (char_length(full_name) <= 200),
  company_name     text check (char_length(company_name) <= 200),
  website          text check (website ~* '^https?://'),
  services         text[] not null default '{}',
  location_label   text check (char_length(location_label) <= 300),
  latitude         double precision check (latitude between -90 and 90),
  longitude        double precision check (longitude between -180 and 180),
  search_radius_km numeric(6,2) not null default 10
                   check (search_radius_km > 0 and search_radius_km <= 200),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- campaigns: one lead-discovery request
-- ---------------------------------------------------------------------------
create table public.campaigns (
  id                uuid primary key default gen_random_uuid(),
  owner_id          text not null default auth.uid()
                    references auth."user"(id) on delete cascade,
  name              text not null check (char_length(name) between 1 and 200),
  website           text check (website ~* '^https?://'),
  services          text[] not null default '{}',
  location_label    text not null check (char_length(location_label) between 1 and 300),
  latitude          double precision check (latitude between -90 and 90),
  longitude         double precision check (longitude between -180 and 180),
  radius_km         numeric(6,2) not null default 10
                    check (radius_km > 0 and radius_km <= 200),
  target_lead_count smallint not null default 8
                    check (target_lead_count between 5 and 10),
  status            text not null default 'draft'
                    check (status in ('draft', 'queued', 'running', 'completed', 'failed', 'cancelled')),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (id, owner_id)  -- target of the composite foreign keys below
);

-- ---------------------------------------------------------------------------
-- leads: one discovered business, scored
-- ---------------------------------------------------------------------------
create table public.leads (
  id                 uuid primary key default gen_random_uuid(),
  owner_id           text not null default auth.uid()
                     references auth."user"(id) on delete cascade,
  campaign_id        uuid not null,
  business_name      text not null check (char_length(business_name) between 1 and 300),
  category           text check (char_length(category) <= 200),
  address            text check (char_length(address) <= 500),
  latitude           double precision check (latitude between -90 and 90),
  longitude          double precision check (longitude between -180 and 180),
  website            text check (website ~* '^https?://'),
  phone              text check (char_length(phone) <= 50),
  email              text check (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  contact_name       text check (char_length(contact_name) <= 200),
  external_place_id  text check (char_length(external_place_id) <= 300),
  opportunity_score  smallint check (opportunity_score between 0 and 100),
  opportunity_reason text check (char_length(opportunity_reason) <= 4000),
  status             text not null default 'new'
                     check (status in ('new', 'qualified', 'contacted', 'replied', 'disqualified', 'archived')),
  -- Duplicate detection: the provider's place id, else the website's host,
  -- else name + address, all normalized.
  dedupe_key         text generated always as (
    coalesce(
      'place:' || nullif(btrim(external_place_id), ''),
      'web:' || nullif(regexp_replace(lower(btrim(website)), '^(https?://)?(www\.)?([^/?#:]+).*$', '\3'), ''),
      'name:' || lower(regexp_replace(btrim(business_name), '\s+', ' ', 'g'))
        || '|' || lower(regexp_replace(btrim(coalesce(address, '')), '\s+', ' ', 'g'))
    )
  ) stored,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (id, owner_id),
  -- No duplicate leads within one user's account (across all campaigns).
  constraint leads_owner_dedupe_key_key unique (owner_id, dedupe_key),
  constraint leads_campaign_same_owner_fk foreign key (campaign_id, owner_id)
    references public.campaigns (id, owner_id) on delete cascade
);

-- ---------------------------------------------------------------------------
-- lead_sources: verifiable evidence behind a lead's score
-- ---------------------------------------------------------------------------
create table public.lead_sources (
  id           uuid primary key default gen_random_uuid(),
  owner_id     text not null default auth.uid()
               references auth."user"(id) on delete cascade,
  lead_id      uuid not null,
  url          text not null check (url ~* '^https?://' and char_length(url) <= 2000),
  title        text check (char_length(title) <= 500),
  source_type  text not null default 'website'
               check (source_type in ('website', 'maps', 'reviews', 'social', 'news', 'directory', 'other')),
  excerpt      text check (char_length(excerpt) <= 4000),
  retrieved_at timestamptz not null default now(),
  created_at   timestamptz not null default now(),
  unique (lead_id, url),
  constraint lead_sources_lead_same_owner_fk foreign key (lead_id, owner_id)
    references public.leads (id, owner_id) on delete cascade
);

-- ---------------------------------------------------------------------------
-- assets: personalized images/videos generated by the Shlau Agency API
-- ---------------------------------------------------------------------------
create table public.assets (
  id              uuid primary key default gen_random_uuid(),
  owner_id        text not null default auth.uid()
                  references auth."user"(id) on delete cascade,
  lead_id         uuid not null,
  kind            text not null check (kind in ('image', 'video')),
  provider        text not null default 'shlau' check (provider in ('shlau', 'mock')),
  external_job_id text check (char_length(external_job_id) <= 300),
  status          text not null default 'pending'
                  check (status in ('pending', 'queued', 'processing', 'succeeded', 'failed', 'cancelled')),
  prompt          text check (char_length(prompt) <= 4000),
  url             text check (url ~* '^https?://'),
  thumbnail_url   text check (thumbnail_url ~* '^https?://'),
  error_message   text check (char_length(error_message) <= 2000),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  -- Scoped to the owner so one user can't detect another user's job ids.
  unique (owner_id, provider, external_job_id),
  constraint assets_lead_same_owner_fk foreign key (lead_id, owner_id)
    references public.leads (id, owner_id) on delete cascade
);

-- ---------------------------------------------------------------------------
-- emails: personalized drafts, approval and delivery
-- ---------------------------------------------------------------------------
create table public.emails (
  id                  uuid primary key default gen_random_uuid(),
  owner_id            text not null default auth.uid()
                      references auth."user"(id) on delete cascade,
  lead_id             uuid not null,
  to_email            text check (to_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  subject             text not null check (char_length(subject) between 1 and 300),
  body                text not null check (char_length(body) between 1 and 20000),
  status              text not null default 'draft'
                      check (status in ('draft', 'approved', 'sending', 'sent', 'failed', 'blocked')),
  approved_at         timestamptz,
  sent_at             timestamptz,
  provider_message_id text check (char_length(provider_message_id) <= 300),
  error_message       text check (char_length(error_message) <= 2000),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  -- Nothing can be sending/sent without an approval timestamp.
  constraint emails_sent_requires_approval
    check (status not in ('approved', 'sending', 'sent') or approved_at is not null),
  constraint emails_sent_has_timestamp
    check (status <> 'sent' or sent_at is not null),
  constraint emails_lead_same_owner_fk foreign key (lead_id, owner_id)
    references public.leads (id, owner_id) on delete cascade
);

-- ---------------------------------------------------------------------------
-- jobs: background processing steps and error tracking
-- ---------------------------------------------------------------------------
create table public.jobs (
  id            uuid primary key default gen_random_uuid(),
  owner_id      text not null default auth.uid()
                references auth."user"(id) on delete cascade,
  campaign_id   uuid,
  lead_id       uuid,
  type          text not null
                check (type in ('discover_leads', 'score_lead', 'generate_asset', 'draft_email', 'send_email')),
  status        text not null default 'queued'
                check (status in ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
  attempts      smallint not null default 0 check (attempts between 0 and 20),
  payload       jsonb not null default '{}',
  result        jsonb,
  error_code    text check (char_length(error_code) <= 100),
  error_message text check (char_length(error_message) <= 2000),
  started_at    timestamptz,
  finished_at   timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint jobs_campaign_same_owner_fk foreign key (campaign_id, owner_id)
    references public.campaigns (id, owner_id) on delete cascade,
  constraint jobs_lead_same_owner_fk foreign key (lead_id, owner_id)
    references public.leads (id, owner_id) on delete cascade
);

-- ---------------------------------------------------------------------------
-- Indexes (owner columns for RLS, foreign keys, common list queries)
-- ---------------------------------------------------------------------------
create index campaigns_owner_created_idx on public.campaigns (owner_id, created_at desc);
create index leads_campaign_score_idx    on public.leads (campaign_id, opportunity_score desc nulls last);
create index leads_owner_status_idx      on public.leads (owner_id, status);
create index lead_sources_owner_idx      on public.lead_sources (owner_id);
create index assets_lead_idx             on public.assets (lead_id);
create index assets_owner_status_idx     on public.assets (owner_id, status);
create index emails_lead_idx             on public.emails (lead_id);
create index emails_owner_status_idx     on public.emails (owner_id, status);
create index jobs_owner_status_idx       on public.jobs (owner_id, status, created_at);
create index jobs_campaign_idx           on public.jobs (campaign_id) where campaign_id is not null;
create index jobs_lead_idx               on public.jobs (lead_id) where lead_id is not null;
-- profiles.owner_id, leads (owner_id, dedupe_key), lead_sources (lead_id, url) and
-- assets (owner_id, ...) are already indexed by their unique constraints.

-- ---------------------------------------------------------------------------
-- updated_at triggers
-- ---------------------------------------------------------------------------
create trigger profiles_set_updated_at  before update on public.profiles  for each row execute function public.set_updated_at();
create trigger campaigns_set_updated_at before update on public.campaigns for each row execute function public.set_updated_at();
create trigger leads_set_updated_at     before update on public.leads     for each row execute function public.set_updated_at();
create trigger assets_set_updated_at    before update on public.assets    for each row execute function public.set_updated_at();
create trigger emails_set_updated_at    before update on public.emails    for each row execute function public.set_updated_at();
create trigger jobs_set_updated_at      before update on public.jobs      for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Row level security: owner-only, every operation, signed-in users only.
-- anon gets no grant at all.
-- ---------------------------------------------------------------------------
alter table public.profiles     enable row level security;
alter table public.campaigns    enable row level security;
alter table public.leads        enable row level security;
alter table public.lead_sources enable row level security;
alter table public.assets       enable row level security;
alter table public.emails       enable row level security;
alter table public.jobs         enable row level security;

-- profiles
create policy "profiles_select_own" on public.profiles for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy "profiles_insert_own" on public.profiles for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy "profiles_update_own" on public.profiles for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy "profiles_delete_own" on public.profiles for delete to authenticated
  using ((select auth.uid()) = owner_id);

-- campaigns
create policy "campaigns_select_own" on public.campaigns for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy "campaigns_insert_own" on public.campaigns for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy "campaigns_update_own" on public.campaigns for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy "campaigns_delete_own" on public.campaigns for delete to authenticated
  using ((select auth.uid()) = owner_id);

-- leads
create policy "leads_select_own" on public.leads for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy "leads_insert_own" on public.leads for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy "leads_update_own" on public.leads for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy "leads_delete_own" on public.leads for delete to authenticated
  using ((select auth.uid()) = owner_id);

-- lead_sources
create policy "lead_sources_select_own" on public.lead_sources for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy "lead_sources_insert_own" on public.lead_sources for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy "lead_sources_update_own" on public.lead_sources for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy "lead_sources_delete_own" on public.lead_sources for delete to authenticated
  using ((select auth.uid()) = owner_id);

-- assets
create policy "assets_select_own" on public.assets for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy "assets_insert_own" on public.assets for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy "assets_update_own" on public.assets for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy "assets_delete_own" on public.assets for delete to authenticated
  using ((select auth.uid()) = owner_id);

-- emails: a user may draft, approve or block their own emails, but only the
-- server's send step (service_role, which bypasses RLS) may mark one
-- sending, sent or failed. Once sending/sent/failed, the user can no longer
-- edit it, and a sending/sent email can't be deleted.
create policy "emails_select_own" on public.emails for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy "emails_insert_own" on public.emails for insert to authenticated
  with check ((select auth.uid()) = owner_id and status in ('draft', 'approved', 'blocked'));
create policy "emails_update_own" on public.emails for update to authenticated
  using ((select auth.uid()) = owner_id and status in ('draft', 'approved', 'blocked'))
  with check ((select auth.uid()) = owner_id and status in ('draft', 'approved', 'blocked'));
create policy "emails_delete_own" on public.emails for delete to authenticated
  using ((select auth.uid()) = owner_id and status not in ('sending', 'sent'));

-- jobs
create policy "jobs_select_own" on public.jobs for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy "jobs_insert_own" on public.jobs for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy "jobs_update_own" on public.jobs for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy "jobs_delete_own" on public.jobs for delete to authenticated
  using ((select auth.uid()) = owner_id);

-- ---------------------------------------------------------------------------
-- Grants: signed-in users only; RLS above filters the rows.
-- (uuid keys come from gen_random_uuid(), so table-level grants are safe.)
-- ---------------------------------------------------------------------------
grant select, insert, update, delete on
  public.profiles, public.campaigns, public.leads, public.lead_sources,
  public.assets, public.emails, public.jobs
to authenticated;

-- dedupe_key is generated; nobody writes it.
