-- Lead research ("enrichment"): what the rep's research of one lead found on
-- the business's own website, run on demand.
--
-- 1. lead_enrichments: one row per research run, newest shown. A row starts
--    'pending' (reserved by begin_lead_enrichment before any website is
--    read) and is completed by finish_lead_enrichment. The result is a
--    validated JSON document (src/lib/enrichment/schema.ts).
-- 2. A daily cap of 30 runs per rep (UTC day), counted under a per-rep lock
--    so concurrent requests can't overshoot. Rows can't be deleted by the
--    rep (they go with the lead), so the count can't be reset.
-- Rows belong to the lead's owner: the composite foreign key ties
-- (lead_id, owner_id) to the lead, and RLS limits every read and write to
-- the signed-in rep.

create table public.lead_enrichments (
  id            uuid primary key default gen_random_uuid(),
  owner_id      text not null default auth.uid()
                references auth."user"(id) on delete cascade,
  lead_id       uuid not null,
  provider      text not null check (provider in ('mock', 'website')),
  is_simulated  boolean not null,
  status        text not null default 'pending'
                check (status in ('pending', 'complete', 'no-website', 'failed')),
  result        jsonb not null default '{}'::jsonb
                check (jsonb_typeof(result) = 'object' and pg_column_size(result) <= 65536),
  created_at    timestamptz not null default now(),
  completed_at  timestamptz,
  constraint lead_enrichments_lead_same_owner_fk foreign key (lead_id, owner_id)
    references public.leads (id, owner_id) on delete cascade,
  -- Simulated research is always mock research, and the other way round.
  constraint lead_enrichments_provider_matches_simulated check ((provider = 'mock') = is_simulated),
  constraint lead_enrichments_completed_when_done check ((status = 'pending') = (completed_at is null))
);

create index lead_enrichments_lead_created_idx  on public.lead_enrichments (lead_id, created_at desc);
create index lead_enrichments_owner_created_idx on public.lead_enrichments (owner_id, created_at desc);

alter table public.lead_enrichments enable row level security;

create policy "lead_enrichments_select_own" on public.lead_enrichments for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy "lead_enrichments_insert_own" on public.lead_enrichments for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy "lead_enrichments_update_own" on public.lead_enrichments for update to authenticated
  using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);

-- No delete grant (the cap counts rows) and no anon grant.
grant select on public.lead_enrichments to authenticated;
grant insert (lead_id, provider, is_simulated) on public.lead_enrichments to authenticated;
grant update (status, result, completed_at) on public.lead_enrichments to authenticated;

-- ---------------------------------------------------------------------------
-- begin_lead_enrichment: reserves a research run for one of the rep's leads.
-- Raises SR429 after 30 runs today (UTC) and 22023 for an unknown lead.
-- ---------------------------------------------------------------------------
create function public.begin_lead_enrichment(p_lead_id uuid, p_provider text)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid  text := (select auth.uid());
  v_used integer;
  v_id   uuid;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if p_provider not in ('mock', 'website') then
    raise exception 'unknown provider' using errcode = '22023';
  end if;
  -- RLS: only the rep's own leads are visible here.
  if not exists (select 1 from public.leads l where l.id = p_lead_id) then
    raise exception 'lead not found' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('lead_enrichment:' || v_uid, 0));
  select count(*) into v_used
    from public.lead_enrichments e
   where e.owner_id = v_uid
     and e.created_at >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC';
  if v_used >= 30 then
    raise exception 'daily research limit reached' using errcode = 'SR429';
  end if;

  insert into public.lead_enrichments (lead_id, provider, is_simulated)
  values (p_lead_id, p_provider, p_provider = 'mock')
  returning id into v_id;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- finish_lead_enrichment: stores the result of a pending run, once.
-- ---------------------------------------------------------------------------
create function public.finish_lead_enrichment(p_id uuid, p_status text, p_result jsonb)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if p_status not in ('complete', 'no-website', 'failed') then
    raise exception 'unknown status' using errcode = '22023';
  end if;
  update public.lead_enrichments e
     set status = p_status, result = p_result, completed_at = now()
   where e.id = p_id and e.status = 'pending';
  if not found then
    raise exception 'research run not found' using errcode = '22023';
  end if;
end;
$$;

revoke execute on function public.begin_lead_enrichment(uuid, text) from public, anon;
revoke execute on function public.finish_lead_enrichment(uuid, text, jsonb) from public, anon;
grant execute on function public.begin_lead_enrichment(uuid, text) to authenticated;
grant execute on function public.finish_lead_enrichment(uuid, text, jsonb) to authenticated;
