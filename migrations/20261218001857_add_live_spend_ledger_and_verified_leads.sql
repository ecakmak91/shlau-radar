-- Live test support: a spending ledger that caps what one rep's live (paid)
-- operations may cost, and leads added from independently verified
-- information instead of a provider's listing.
--
-- 1. live_spend: before each paid call (a Bedrock analysis or outreach plan,
--    a Shlau Agency video) the server reserves that operation's worst-case
--    cost here. reserve_live_spend refuses (SR402) once a reservation would
--    take the rep's total past live_spend_cap(). The amounts are fixed in
--    live_spend_price(), and a row can only hold that amount, so the client
--    can't reserve less. Reservations are never released or deleted: a call
--    that failed may still have cost money. Mock operations reserve nothing.
--
--    The cap is $4.99: with the supervised Amazon Location script (at most
--    1 Geocode and 3 SearchNearby, $0.0065, which can't reach this ledger)
--    the live test stays under $5.
--
-- 2. Verified leads: data_provider 'verified' is a real (not simulated) lead
--    whose details the rep took from the business's own website and other
--    permitted sources. It holds no Amazon Location data: no coordinates,
--    place id, listing category, distance or bearing. add_verified_lead
--    stores one, with at least one source on the lead's own website.

-- ------------------------------------------------------------------- ledger

create function public.live_spend_cap()
returns numeric
language sql
immutable
set search_path = ''
as $$ select 4.99::numeric $$;

-- Worst case per operation, at Amazon Bedrock and Shlau Agency list prices:
--   analysis: Nova 2 Lite, at most 12,000 input and 3,000 output tokens, $0.014
--   strategy: Nova 2 Lite, at most 7,000 input and 3,000 output tokens, $0.012
--   video:    one Shlau Agency video, a fixed reservation
create function public.live_spend_price(p_operation text)
returns numeric
language sql
immutable
set search_path = ''
as $$
  select case p_operation
    when 'analysis' then 0.03
    when 'strategy' then 0.03
    when 'video' then 4.90
  end::numeric
$$;

create table public.live_spend (
  id            uuid primary key default gen_random_uuid(),
  owner_id      text not null default auth.uid()
                references auth."user"(id) on delete cascade,
  operation     text not null check (operation in ('analysis', 'strategy', 'video')),
  reserved_usd  numeric(8, 4) not null check (reserved_usd > 0),
  created_at    timestamptz not null default now(),
  constraint live_spend_fixed_price check (reserved_usd = public.live_spend_price(operation))
);

create index live_spend_owner_idx on public.live_spend (owner_id);

alter table public.live_spend enable row level security;

create policy "live_spend_select_own" on public.live_spend for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy "live_spend_insert_own" on public.live_spend for insert to authenticated
  with check ((select auth.uid()) = owner_id);

-- Append-only: no update or delete grant, so a total can't be lowered.
grant select on public.live_spend to authenticated;
grant insert (operation, reserved_usd) on public.live_spend to authenticated;

-- reserve_live_spend: reserve one paid operation for the signed-in rep, or
-- refuse with SR402 when it would pass the cap. Returns what's left.
create function public.reserve_live_spend(p_operation text)
returns numeric
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid   text := (select auth.uid());
  v_price numeric := public.live_spend_price(p_operation);
  v_spent numeric;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if v_price is null then
    raise exception 'unknown operation' using errcode = '22023';
  end if;
  -- One reservation at a time per rep, so two tabs can't both take the last of it.
  perform pg_advisory_xact_lock(hashtextextended('live_spend:' || v_uid, 0));
  select coalesce(sum(reserved_usd), 0) into v_spent from public.live_spend where owner_id = v_uid;
  if v_spent + v_price > public.live_spend_cap() then
    raise exception 'live spending limit reached' using errcode = 'SR402';
  end if;
  insert into public.live_spend (operation, reserved_usd) values (p_operation, v_price);
  return public.live_spend_cap() - v_spent - v_price;
end;
$$;

revoke all on function public.reserve_live_spend(text) from public;
grant execute on function public.reserve_live_spend(text) to authenticated;
revoke all on function public.live_spend_price(text) from public;
grant execute on function public.live_spend_price(text) to authenticated;
revoke all on function public.live_spend_cap() from public;
grant execute on function public.live_spend_cap() to authenticated;

-- ----------------------------------------------------------- verified leads

alter table public.campaigns drop constraint campaigns_provider_check;
alter table public.campaigns add constraint campaigns_provider_check
  check (provider in ('mock', 'amazon-location', 'verified'));

alter table public.leads drop constraint leads_data_provider_check;
alter table public.leads add constraint leads_data_provider_check
  check (data_provider in ('mock', 'amazon-location', 'verified'));

-- A verified lead carries nothing that could only have come from a map listing.
alter table public.leads add constraint leads_verified_has_no_listing_data
  check (
    data_provider <> 'verified'
    or (latitude is null and longitude is null and external_place_id is null
        and place_category is null and distance_km is null and bearing_deg is null
        and website is not null)
  );

-- add_verified_lead: store one lead from verified information.
--   p_lead: { business_name, website, category?, address?, phone?, email?,
--             opportunity_score?, opportunity_reason, buying_signal?,
--             matched_services?: [text], sales_approach?, location_label }
--   p_sources: [{ url, title?, source_type?, excerpt? }]  1 to 5, at least
--             one on the lead's own website host.
-- Refuses (23505) a second lead with the same website for the same rep.
create function public.add_verified_lead(p_lead jsonb, p_sources jsonb)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid       text := (select auth.uid());
  v_website   text := p_lead->>'website';
  v_host      text;
  v_campaign  uuid;
  v_lead      uuid;
  v_services  text[];
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if jsonb_typeof(p_lead) <> 'object' or jsonb_typeof(p_sources) <> 'array'
     or jsonb_array_length(p_sources) not between 1 and 5
     or v_website is null or v_website !~* '^https://[^/\s]+'
     or coalesce(p_lead->>'business_name', '') = ''
     or coalesce(p_lead->>'opportunity_reason', '') = ''
     or coalesce(p_lead->>'location_label', '') = '' then
    raise exception 'invalid verified lead' using errcode = '22023';
  end if;
  v_host := lower(regexp_replace(substring(v_website from '^https://([^/:?#]+)'), '^www\.', ''));
  if not exists (
    select 1 from jsonb_array_elements(p_sources) s
     where lower(regexp_replace(substring(s->>'url' from '^https?://([^/:?#]+)'), '^www\.', '')) = v_host
  ) then
    raise exception 'a verified lead needs a source on its own website' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.leads
     where owner_id = v_uid and data_provider = 'verified'
       and lower(regexp_replace(substring(website from '^https?://([^/:?#]+)'), '^www\.', '')) = v_host
  ) then
    raise exception 'this business is already a verified lead' using errcode = '23505';
  end if;

  select coalesce(array_agg(left(x, 120)), '{}') into v_services
    from (select jsonb_array_elements_text(coalesce(p_lead->'matched_services', '[]')) x limit 10) m;

  select id into v_campaign from public.campaigns
   where owner_id = v_uid and provider = 'verified'
   order by created_at limit 1;
  if v_campaign is null then
    insert into public.campaigns (name, location_label, provider, status, target_lead_count, completed_at)
    values ('Verified leads', left(p_lead->>'location_label', 300), 'verified', 'completed', 5, now())
    returning id into v_campaign;
  end if;

  insert into public.leads (
    campaign_id, business_name, category, address, website, phone, email,
    opportunity_score, opportunity_reason, buying_signal, matched_services,
    sales_approach, data_provider, is_simulated, dedupe_key
  ) values (
    v_campaign, p_lead->>'business_name', p_lead->>'category', p_lead->>'address',
    v_website, p_lead->>'phone', nullif(p_lead->>'email', ''),
    (p_lead->>'opportunity_score')::smallint, p_lead->>'opportunity_reason',
    p_lead->>'buying_signal', v_services, p_lead->>'sales_approach',
    'verified', false, 'verified:' || v_host
  ) returning id into v_lead;

  insert into public.lead_sources (lead_id, url, title, source_type, excerpt, is_simulated)
  select v_lead, s->>'url', s->>'title', coalesce(s->>'source_type', 'website'), s->>'excerpt', false
    from jsonb_array_elements(p_sources) s;

  return v_lead;
end;
$$;

revoke all on function public.add_verified_lead(jsonb, jsonb) from public;
grant execute on function public.add_verified_lead(jsonb, jsonb) to authenticated;
