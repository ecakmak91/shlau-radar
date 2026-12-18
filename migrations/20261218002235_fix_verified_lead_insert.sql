-- add_verified_lead set leads.dedupe_key, which is a generated column, so
-- every call failed (428C9). Same function without it; grants are unchanged.

create or replace function public.add_verified_lead(p_lead jsonb, p_sources jsonb)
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
    sales_approach, data_provider, is_simulated
  ) values (
    v_campaign, p_lead->>'business_name', p_lead->>'category', p_lead->>'address',
    v_website, p_lead->>'phone', nullif(p_lead->>'email', ''),
    (p_lead->>'opportunity_score')::smallint, p_lead->>'opportunity_reason',
    p_lead->>'buying_signal', v_services, p_lead->>'sales_approach',
    'verified', false
  ) returning id into v_lead;

  insert into public.lead_sources (lead_id, url, title, source_type, excerpt, is_simulated)
  select v_lead, s->>'url', s->>'title', coalesce(s->>'source_type', 'website'), s->>'excerpt', false
    from jsonb_array_elements(p_sources) s;

  return v_lead;
end;
$$;

