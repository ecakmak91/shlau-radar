-- Lead discovery: a scan of the rep's territory becomes one campaign with up
-- to 10 leads, each with its evidence in lead_sources.
--
-- The tables, their owner-only RLS policies and grants already exist
-- (20261216233146). This adds what a lead needs to be actionable, marks
-- simulated data, and adds one function that records a scan in a single
-- transaction. Duplicate prevention reuses leads_owner_dedupe_key_key: a
-- business already in the rep's account is skipped, whichever scan found it.

-- Which provider ran the scan, and against which analysis.
alter table public.campaigns
  add column provider         text not null default 'mock'
                              check (provider in ('mock', 'amazon-location')),
  add column analysis_version integer check (analysis_version >= 1),
  add column leads_found      smallint not null default 0 check (leads_found between 0 and 10),
  add column completed_at     timestamptz;

alter table public.leads
  -- Straight-line distance from the territory centre.
  add column distance_km      numeric(6,2) check (distance_km >= 0 and distance_km <= 250),
  add column buying_signal    text check (char_length(buying_signal) <= 500),
  -- Which of the rep's products or services fit this business.
  add column matched_services text[] not null default '{}'
                              check (cardinality(matched_services) <= 10
                                     and char_length(array_to_string(matched_services, '')) <= 1200),
  add column sales_approach   text check (char_length(sales_approach) <= 2000),
  -- True for invented businesses from the mock provider. Never shown as real.
  add column is_simulated     boolean not null default false;

alter table public.lead_sources
  add column is_simulated boolean not null default false;

-- The lead list: newest first, per owner.
create index leads_owner_created_idx on public.leads (owner_id, created_at desc);

-- ---------------------------------------------------------------------------
-- record_lead_scan: store one scan (campaign, leads, sources) atomically.
--
-- p_campaign: { name, website, services[], location_label, radius_km,
--               target_lead_count, provider, analysis_version }
-- p_leads:    [{ business_name, category, address, website, external_place_id,
--               distance_km, opportunity_score, opportunity_reason,
--               buying_signal, matched_services[], sales_approach,
--               is_simulated, sources: [{ url, title, source_type, excerpt,
--               is_simulated }] }]   (at most 10)
--
-- Leads the rep already has (same dedupe_key) are skipped, not updated.
-- Returns { campaign_id, leads_found, skipped }.
--
-- SECURITY INVOKER: runs as the caller, so every insert passes the same RLS
-- policies as a direct write, and owner_id is always the caller's own id.
-- At most 20 scans per rep per 24 hours (SQLSTATE SR429), so a future paid
-- provider can't be run up by a loop.
-- ---------------------------------------------------------------------------
create function public.record_lead_scan(p_campaign jsonb, p_leads jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid      text := (select auth.uid());
  v_campaign uuid;
  v_lead     jsonb;
  v_lead_id  uuid;
  v_found    integer := 0;
  v_skipped  integer := 0;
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
  if (select count(*) from public.campaigns
       where owner_id = v_uid and created_at > now() - interval '1 day') >= 20 then
    raise exception 'daily scan limit reached' using errcode = 'SR429';
  end if;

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
    (p_campaign->>'target_lead_count')::smallint,
    'completed',
    coalesce(p_campaign->>'provider', 'mock'),
    (p_campaign->>'analysis_version')::integer,
    now()
  )
  returning id into v_campaign;

  for v_lead in select value from jsonb_array_elements(p_leads) loop
    v_lead_id := null;

    insert into public.leads (
      owner_id, campaign_id, business_name, category, address, website,
      external_place_id, distance_km, opportunity_score, opportunity_reason,
      buying_signal, matched_services, sales_approach, is_simulated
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
      coalesce((v_lead->>'is_simulated')::boolean, false)
    )
    on conflict on constraint leads_owner_dedupe_key_key do nothing
    returning id into v_lead_id;

    if v_lead_id is null then
      v_skipped := v_skipped + 1;
      continue;
    end if;
    v_found := v_found + 1;

    insert into public.lead_sources (owner_id, lead_id, url, title, source_type, excerpt, is_simulated)
    select v_uid, v_lead_id, s->>'url', s->>'title', coalesce(s->>'source_type', 'website'),
           s->>'excerpt', coalesce((s->>'is_simulated')::boolean, false)
      from (select value as s from jsonb_array_elements(coalesce(v_lead->'sources', '[]')) limit 5) src
    on conflict (lead_id, url) do nothing;
  end loop;

  update public.campaigns set leads_found = v_found where id = v_campaign;

  return jsonb_build_object('campaign_id', v_campaign, 'leads_found', v_found, 'skipped', v_skipped);
end;
$$;

revoke execute on function public.record_lead_scan(jsonb, jsonb) from public;
grant execute on function public.record_lead_scan(jsonb, jsonb) to authenticated;
