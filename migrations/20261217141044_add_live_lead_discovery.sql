-- Live lead discovery (Amazon Location Service) and a daily lead quota.
--
-- 1. Profiles remember where their territory was geocoded, so the centre is
--    looked up once per territory, not once per scan.
-- 2. Leads keep what the place provider actually returned (coordinates,
--    bearing, listing category, phone, email) and which provider that was, so
--    verified business details are never confused with inferred ones.
-- 3. lead_usage: an append-only log of scans and stored leads. The daily
--    target (5 or 10 new leads per UTC day, from the profile) and the scan cap
--    are counted here, not from leads or campaigns, which the rep can delete.
-- 4. begin_lead_scan reserves a scan before a provider is called;
--    record_lead_scan (replaced) stores at most what is left of today's target.
--    Both take the same per-rep lock, so concurrent scans can't overshoot.

-- ---------------------------------------------------------------- profiles

alter table public.profiles
  -- "<location>|<country>" the stored latitude/longitude belong to. When the
  -- rep edits their territory this no longer matches and the centre is redone.
  add column geocoded_query text check (char_length(geocoded_query) <= 400),
  add column geocoded_at    timestamptz;

-- ------------------------------------------------------------------- leads

alter table public.leads
  -- Initial great-circle bearing from the territory centre, 0 = north.
  add column bearing_deg    numeric(4,1) check (bearing_deg >= 0 and bearing_deg < 360),
  -- The listing's own category name, as the provider returned it.
  add column place_category text check (char_length(place_category) <= 200),
  -- Where the business details came from. 'mock' rows are invented.
  add column data_provider  text not null default 'mock'
                            check (data_provider in ('mock', 'amazon-location'));

-- A real provider's lead is never marked simulated, and a mock one always is.
alter table public.leads
  add constraint leads_provider_matches_simulated
  check ((data_provider = 'mock') = is_simulated);

-- --------------------------------------------------------------- lead_usage

create table public.lead_usage (
  id          bigint generated always as identity primary key,
  owner_id    text not null default auth.uid()
              references auth."user"(id) on delete cascade,
  kind        text not null check (kind in ('scan', 'lead')),
  provider    text not null check (provider in ('mock', 'amazon-location')),
  created_at  timestamptz not null default now()
);

create index lead_usage_owner_kind_created_idx on public.lead_usage (owner_id, kind, created_at desc);

alter table public.lead_usage enable row level security;

create policy "lead_usage_select_own" on public.lead_usage for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy "lead_usage_insert_own" on public.lead_usage for insert to authenticated
  with check ((select auth.uid()) = owner_id);

-- Append-only: no update or delete grant, so a rep can't reset their count.
-- An extra row only uses up their own quota. No anon grant.
grant select on public.lead_usage to authenticated;
grant insert (kind, provider) on public.lead_usage to authenticated;

-- Leads already stored today count towards today's target.
insert into public.lead_usage (owner_id, kind, provider, created_at)
select owner_id, 'lead', 'mock', created_at
  from public.leads
 where created_at >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC';

-- ---------------------------------------------------------------------------
-- lead_quota_state: today's numbers for the signed-in rep. Internal helper.
-- "Today" is the current UTC day.
-- ---------------------------------------------------------------------------
create function public.lead_quota_state()
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_uid    text := (select auth.uid());
  v_start  timestamptz := date_trunc('day', now() at time zone 'UTC') at time zone 'UTC';
  v_target integer;
  v_leads  integer;
  v_scans  integer;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  select daily_lead_target into v_target from public.profiles where owner_id = v_uid;
  if v_target is null then
    raise exception 'profile required' using errcode = '22023';
  end if;
  select count(*) filter (where kind = 'lead'), count(*) filter (where kind = 'scan')
    into v_leads, v_scans
    from public.lead_usage
   where owner_id = v_uid and created_at >= v_start;
  return jsonb_build_object(
    'target', v_target,
    'used', v_leads,
    'remaining', greatest(v_target - v_leads, 0),
    'scans_used', v_scans,
    'scan_limit', 20,
    'resets_at', v_start + interval '1 day'
  );
end;
$$;

revoke all on function public.lead_quota_state() from public;
grant execute on function public.lead_quota_state() to authenticated;

-- ---------------------------------------------------------------------------
-- begin_lead_scan: reserve one scan before any provider is called.
-- Refuses with SR430 when today's lead target is already met (no provider
-- call, no cost), and with SR429 after 20 scans today. Returns the quota
-- state after the reservation.
-- ---------------------------------------------------------------------------
create function public.begin_lead_scan(p_provider text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid   text := (select auth.uid());
  v_state jsonb;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if p_provider is null or p_provider not in ('mock', 'amazon-location') then
    raise exception 'unknown provider' using errcode = '22023';
  end if;
  -- Same lock as record_lead_scan: one quota decision at a time per rep.
  perform pg_advisory_xact_lock(hashtextextended('lead_scan:' || v_uid, 0));
  v_state := public.lead_quota_state();
  if (v_state->>'remaining')::integer <= 0 then
    raise exception 'daily lead target reached' using errcode = 'SR430';
  end if;
  if (v_state->>'scans_used')::integer >= (v_state->>'scan_limit')::integer then
    raise exception 'daily scan limit reached' using errcode = 'SR429';
  end if;
  insert into public.lead_usage (kind, provider) values ('scan', p_provider);
  return v_state || jsonb_build_object('scans_used', (v_state->>'scans_used')::integer + 1);
end;
$$;

revoke all on function public.begin_lead_scan(text) from public;
grant execute on function public.begin_lead_scan(text) to authenticated;

-- ---------------------------------------------------------------------------
-- record_lead_scan (replaces the earlier version, same arguments):
-- store one scan atomically, but never more new leads than are left of
-- today's target. The target comes from the rep's profile, not from the
-- caller. Leads arrive best first; duplicates are skipped and don't count.
--
-- p_leads items may now also carry latitude, longitude, bearing_deg,
-- place_category, phone, email and data_provider.
--
-- Returns { campaign_id, leads_found, skipped, over_quota, remaining }.
-- ---------------------------------------------------------------------------
create or replace function public.record_lead_scan(p_campaign jsonb, p_leads jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid       text := (select auth.uid());
  v_start     timestamptz := date_trunc('day', now() at time zone 'UTC') at time zone 'UTC';
  v_state     jsonb;
  v_remaining integer;
  v_provider  text;
  v_campaign  uuid;
  v_lead      jsonb;
  v_lead_id   uuid;
  v_found     integer := 0;
  v_skipped   integer := 0;
  v_over      integer := 0;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if p_campaign is null or jsonb_typeof(p_campaign) <> 'object' then
    raise exception 'campaign must be an object' using errcode = '22023';
  end if;
  if p_leads is null or jsonb_typeof(p_leads) <> 'array' or jsonb_array_length(p_leads) > 10 then
    raise exception 'a scan records 0 to 10 leads' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('lead_scan:' || v_uid, 0));

  if (select count(*) from public.campaigns
       where owner_id = v_uid and created_at >= v_start) >= 20 then
    raise exception 'daily scan limit reached' using errcode = 'SR429';
  end if;

  v_state := public.lead_quota_state();
  v_remaining := (v_state->>'remaining')::integer;
  v_provider := coalesce(p_campaign->>'provider', 'mock');

  insert into public.campaigns (
    owner_id, name, website, services, location_label, radius_km,
    target_lead_count, status, provider, analysis_version, completed_at
  ) values (
    v_uid,
    p_campaign->>'name',
    p_campaign->>'website',
    coalesce(array(select jsonb_array_elements_text(coalesce(p_campaign->'services', '[]'))), '{}'),
    p_campaign->>'location_label',
    (p_campaign->>'radius_km')::numeric,
    (v_state->>'target')::smallint,
    'completed',
    v_provider,
    (p_campaign->>'analysis_version')::integer,
    now()
  )
  returning id into v_campaign;

  for v_lead in select value from jsonb_array_elements(p_leads) loop
    if v_found >= v_remaining then
      v_over := v_over + 1;
      continue;
    end if;
    v_lead_id := null;

    insert into public.leads (
      owner_id, campaign_id, business_name, category, address, website,
      external_place_id, distance_km, opportunity_score, opportunity_reason,
      buying_signal, matched_services, sales_approach, is_simulated,
      latitude, longitude, bearing_deg, place_category, phone, email, data_provider
    ) values (
      v_uid,
      v_campaign,
      v_lead->>'business_name',
      v_lead->>'category',
      v_lead->>'address',
      v_lead->>'website',
      v_lead->>'external_place_id',
      (v_lead->>'distance_km')::numeric,
      (v_lead->>'opportunity_score')::smallint,
      v_lead->>'opportunity_reason',
      v_lead->>'buying_signal',
      coalesce(array(select jsonb_array_elements_text(coalesce(v_lead->'matched_services', '[]'))), '{}'),
      v_lead->>'sales_approach',
      coalesce((v_lead->>'is_simulated')::boolean, false),
      (v_lead->>'latitude')::double precision,
      (v_lead->>'longitude')::double precision,
      (v_lead->>'bearing_deg')::numeric,
      v_lead->>'place_category',
      v_lead->>'phone',
      v_lead->>'email',
      coalesce(v_lead->>'data_provider', 'mock')
    )
    on conflict on constraint leads_owner_dedupe_key_key do nothing
    returning id into v_lead_id;

    if v_lead_id is null then
      v_skipped := v_skipped + 1;
      continue;
    end if;
    v_found := v_found + 1;
    insert into public.lead_usage (kind, provider) values ('lead', v_provider);

    insert into public.lead_sources (owner_id, lead_id, url, title, source_type, excerpt, is_simulated)
    select v_uid, v_lead_id, s->>'url', s->>'title', coalesce(s->>'source_type', 'website'),
           s->>'excerpt', coalesce((s->>'is_simulated')::boolean, false)
      from (select value as s from jsonb_array_elements(coalesce(v_lead->'sources', '[]')) limit 5) src
    on conflict (lead_id, url) do nothing;
  end loop;

  update public.campaigns set leads_found = v_found where id = v_campaign;

  return jsonb_build_object(
    'campaign_id', v_campaign,
    'leads_found', v_found,
    'skipped', v_skipped,
    'over_quota', v_over,
    'remaining', v_remaining - v_found
  );
end;
$$;

revoke execute on function public.record_lead_scan(jsonb, jsonb) from public;
grant execute on function public.record_lead_scan(jsonb, jsonb) to authenticated;
