-- Analysis runs: a log of real (paid) business analyses, so each rep can run
-- only so many a day. The app reserves a run here BEFORE it calls the model;
-- a run that fails still counts, because the model call may already have cost
-- money. Mock analyses aren't logged.
--
-- Owner-only like every other table. Reps can read and add their own rows but
-- never change or delete them, so the count can't be reset from the client;
-- inserts can set only provider and model (owner_id and started_at default).

create table public.analysis_runs (
  id          uuid primary key default gen_random_uuid(),
  owner_id    text not null default auth.uid()
              references auth."user"(id) on delete cascade,
  provider    text not null check (provider in ('bedrock')),
  model       text not null check (char_length(model) between 1 and 200),
  started_at  timestamptz not null default now()
);

create index analysis_runs_owner_started_idx on public.analysis_runs (owner_id, started_at desc);

alter table public.analysis_runs enable row level security;

create policy "analysis_runs_select_own" on public.analysis_runs for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy "analysis_runs_insert_own" on public.analysis_runs for insert to authenticated
  with check ((select auth.uid()) = owner_id);

-- No update or delete grant: the log only grows. No anon grant.
grant select on public.analysis_runs to authenticated;
grant insert (provider, model) on public.analysis_runs to authenticated;

-- ---------------------------------------------------------------------------
-- start_analysis_run: reserve one real analysis for the signed-in rep, or
-- refuse with SR429 when they've used their 10 in the last 24 hours.
-- Returns how many runs are left after this one.
-- ---------------------------------------------------------------------------
create function public.start_analysis_run(p_provider text, p_model text)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid   text := (select auth.uid());
  v_limit constant integer := 10;
  v_used  integer;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  -- One reservation at a time per rep, so two tabs can't both take the last run.
  perform pg_advisory_xact_lock(hashtextextended('analysis_runs:' || v_uid, 0));
  select count(*) into v_used from public.analysis_runs
   where owner_id = v_uid and started_at > now() - interval '1 day';
  if v_used >= v_limit then
    raise exception 'daily analysis limit reached' using errcode = 'SR429';
  end if;
  insert into public.analysis_runs (provider, model) values (p_provider, p_model);
  return v_limit - v_used - 1;
end;
$$;

revoke all on function public.start_analysis_run(text, text) from public;
grant execute on function public.start_analysis_run(text, text) to authenticated;
