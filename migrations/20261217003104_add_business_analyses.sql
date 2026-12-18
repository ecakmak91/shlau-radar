-- Business analysis: what a rep's own business sells and who buys it.
--
-- One row per rep. The structured findings live in `result` (jsonb), shaped and
-- validated by the app (src/lib/analysis/schema.ts) before every write and after
-- every read. The two lists the rest of the product uses directly stay in their
-- existing columns, profiles.services and profiles.target_customers, and the two
-- functions below write both tables in one transaction so they never disagree.
--
-- Access is owner-only, like every other table: RLS policies on
-- (select auth.uid()) = owner_id, grants to `authenticated` only, and the
-- functions are SECURITY INVOKER, so they run with the caller's rights and
-- the same policies apply inside them.

create table public.business_analyses (
  id           uuid primary key default gen_random_uuid(),
  owner_id     text not null unique default auth.uid()
               references auth."user"(id) on delete cascade,
  -- Which provider produced the result: 'mock' today, 'bedrock' later.
  provider     text not null check (provider in ('mock', 'bedrock')),
  model        text check (char_length(model) <= 200),
  -- The website that was analyzed, so the app can tell when the profile's changed.
  website      text not null check (website ~* '^https?://' and char_length(website) <= 2048),
  result       jsonb not null
               check (jsonb_typeof(result) = 'object' and pg_column_size(result) <= 65536),
  -- Bumped on every regeneration; corrections keep it.
  version      integer not null default 1 check (version >= 1),
  analyzed_at  timestamptz not null default now(),
  -- When the rep last corrected a finding; null for an untouched analysis.
  edited_at    timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create trigger business_analyses_set_updated_at
  before update on public.business_analyses
  for each row execute function public.set_updated_at();

alter table public.business_analyses enable row level security;

create policy "business_analyses_select_own" on public.business_analyses for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy "business_analyses_insert_own" on public.business_analyses for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy "business_analyses_update_own" on public.business_analyses for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy "business_analyses_delete_own" on public.business_analyses for delete to authenticated
  using ((select auth.uid()) = owner_id);

-- uuid key from gen_random_uuid(), so a table-level grant is safe. No anon grant.
grant select, insert, update, delete on public.business_analyses to authenticated;

-- ---------------------------------------------------------------------------
-- save_business_analysis: store a newly generated analysis (first run or a
-- regeneration) and copy its services and customer types to the profile.
-- ---------------------------------------------------------------------------
create function public.save_business_analysis(
  p_provider         text,
  p_model            text,
  p_website          text,
  p_result           jsonb,
  p_services         text[],
  p_target_customers text[]
)
returns public.business_analyses
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid text := (select auth.uid());
  v_row public.business_analyses;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;

  update public.profiles
     set services = coalesce(p_services, '{}'),
         target_customers = coalesce(p_target_customers, '{}')
   where owner_id = v_uid;
  if not found then
    raise exception 'profile not found' using errcode = 'P0002';
  end if;

  insert into public.business_analyses as a (owner_id, provider, model, website, result)
  values (v_uid, p_provider, p_model, p_website, p_result)
  on conflict (owner_id) do update
     set provider    = excluded.provider,
         model       = excluded.model,
         website     = excluded.website,
         result      = excluded.result,
         version     = a.version + 1,
         analyzed_at = now(),
         edited_at   = null
  returning * into v_row;

  return v_row;
end;
$$;

-- ---------------------------------------------------------------------------
-- correct_business_analysis: save the rep's corrections. Refuses when the
-- analysis was regenerated since the rep loaded it (p_expected_version).
-- ---------------------------------------------------------------------------
create function public.correct_business_analysis(
  p_result           jsonb,
  p_services         text[],
  p_target_customers text[],
  p_expected_version integer
)
returns public.business_analyses
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid text := (select auth.uid());
  v_row public.business_analyses;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;

  update public.business_analyses
     set result = p_result,
         edited_at = now()
   where owner_id = v_uid
     and version = p_expected_version
  returning * into v_row;
  if not found then
    raise exception 'analysis changed or not found' using errcode = 'P0002';
  end if;

  update public.profiles
     set services = coalesce(p_services, '{}'),
         target_customers = coalesce(p_target_customers, '{}')
   where owner_id = v_uid;

  return v_row;
end;
$$;

-- Postgres grants EXECUTE to PUBLIC by default; only signed-in users get it here.
revoke execute on function public.save_business_analysis(text, text, text, jsonb, text[], text[]) from public;
revoke execute on function public.correct_business_analysis(jsonb, text[], text[], integer) from public;
grant execute on function public.save_business_analysis(text, text, text, jsonb, text[], text[]) to authenticated;
grant execute on function public.correct_business_analysis(jsonb, text[], text[], integer) to authenticated;
