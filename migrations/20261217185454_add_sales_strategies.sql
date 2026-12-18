-- Sales strategies ("Prepare outreach"): a personalised plan for a first
-- contact with one lead, generated on request and editable by the rep.
--
-- 1. sales_strategies: one row per generation, newest shown. A row starts
--    'pending' (reserved by begin_sales_strategy before any model is
--    called) and is completed once by finish_sales_strategy. The rep's
--    edits go through edit_sales_strategy, which bumps the version so two
--    tabs can't overwrite each other. The result is a validated JSON
--    document (src/lib/strategy/schema.ts).
-- 2. Limits, counted under a per-rep lock so concurrent requests can't
--    overshoot, per UTC day:
--      - 20 generations (mock or real);
--      - 100,000 model tokens. A real request in flight is charged its
--        full reservation (10,000 tokens, the most one request may use);
--        a finished one is charged what it used. Mock requests cost 0.
--    Rows can't be deleted by the rep (they go with the lead), so neither
--    count can be reset; token counts can't change once a row is finished.
-- Rows belong to the lead's owner: the composite foreign key ties
-- (lead_id, owner_id) to the lead, and RLS limits every read and write to
-- the signed-in rep.

create table public.sales_strategies (
  id              uuid primary key default gen_random_uuid(),
  owner_id        text not null default auth.uid()
                  references auth."user"(id) on delete cascade,
  lead_id         uuid not null,
  provider        text not null check (provider in ('mock', 'bedrock')),
  model           text not null check (char_length(model) between 1 and 200),
  is_simulated    boolean not null,
  status          text not null default 'pending'
                  check (status in ('pending', 'complete', 'failed')),
  result          jsonb not null default '{}'::jsonb
                  check (jsonb_typeof(result) = 'object' and pg_column_size(result) <= 65536),
  input_tokens    integer not null default 0 check (input_tokens between 0 and 20000),
  output_tokens   integer not null default 0 check (output_tokens between 0 and 8000),
  charged_tokens  integer generated always as (
                    case
                      when provider = 'mock' then 0
                      when status = 'pending' then 10000
                      else input_tokens + output_tokens
                    end
                  ) stored,
  version         integer not null default 1 check (version >= 1),
  created_at      timestamptz not null default now(),
  completed_at    timestamptz,
  edited_at       timestamptz,
  constraint sales_strategies_lead_same_owner_fk foreign key (lead_id, owner_id)
    references public.leads (id, owner_id) on delete cascade,
  -- Simulated strategies are always mock strategies, and the other way round.
  constraint sales_strategies_provider_matches_simulated check ((provider = 'mock') = is_simulated),
  constraint sales_strategies_completed_when_done check ((status = 'pending') = (completed_at is null)),
  constraint sales_strategies_edited_when_complete check (edited_at is null or status = 'complete')
);

-- Covers the composite foreign key and "newest per lead".
create index sales_strategies_lead_owner_created_idx on public.sales_strategies (lead_id, owner_id, created_at desc);
-- Covers the daily counts.
create index sales_strategies_owner_created_idx on public.sales_strategies (owner_id, created_at desc);

alter table public.sales_strategies enable row level security;

create policy "sales_strategies_select_own" on public.sales_strategies for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy "sales_strategies_insert_own" on public.sales_strategies for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy "sales_strategies_update_own" on public.sales_strategies for update to authenticated
  using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);

-- No delete grant (the limits count rows) and no anon grant.
grant select on public.sales_strategies to authenticated;
grant insert (lead_id, provider, model, is_simulated) on public.sales_strategies to authenticated;
grant update (status, result, completed_at, input_tokens, output_tokens, version, edited_at) on public.sales_strategies to authenticated;

-- ---------------------------------------------------------------------------
-- Once a generation is finished, its outcome and token counts are fixed;
-- only the result (the rep's edits) and its version can change after that.
-- ---------------------------------------------------------------------------
create function public.sales_strategies_guard()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if old.status <> 'pending' and (
       new.status is distinct from old.status
    or new.completed_at is distinct from old.completed_at
    or new.input_tokens is distinct from old.input_tokens
    or new.output_tokens is distinct from old.output_tokens
  ) then
    raise exception 'a finished strategy keeps its outcome and token counts' using errcode = '22023';
  end if;
  if old.status = 'pending' and (new.edited_at is not null or new.version <> old.version) then
    raise exception 'a strategy can only be edited once it is finished' using errcode = '22023';
  end if;
  return new;
end;
$$;

create trigger sales_strategies_guard before update on public.sales_strategies
  for each row execute function public.sales_strategies_guard();

-- ---------------------------------------------------------------------------
-- begin_sales_strategy: reserves a generation for one of the rep's leads.
-- Raises SR429 after 20 today (UTC), SR431 when the reservation would go
-- over today's 100,000-token budget, and 22023 for an unknown lead.
-- ---------------------------------------------------------------------------
create function public.begin_sales_strategy(p_lead_id uuid, p_provider text, p_model text)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid    text := (select auth.uid());
  v_since  timestamptz := date_trunc('day', now() at time zone 'UTC') at time zone 'UTC';
  v_count  integer;
  v_tokens bigint;
  v_id     uuid;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if p_provider not in ('mock', 'bedrock') then
    raise exception 'unknown provider' using errcode = '22023';
  end if;
  -- RLS: only the rep's own leads are visible here.
  if not exists (select 1 from public.leads l where l.id = p_lead_id) then
    raise exception 'lead not found' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('sales_strategy:' || v_uid, 0));
  select count(*), coalesce(sum(s.charged_tokens), 0) into v_count, v_tokens
    from public.sales_strategies s
   where s.owner_id = v_uid and s.created_at >= v_since;
  if v_count >= 20 then
    raise exception 'daily strategy limit reached' using errcode = 'SR429';
  end if;
  if p_provider = 'bedrock' and v_tokens + 10000 > 100000 then
    raise exception 'daily token budget reached' using errcode = 'SR431';
  end if;

  insert into public.sales_strategies (lead_id, provider, model, is_simulated)
  values (p_lead_id, p_provider, p_model, p_provider = 'mock')
  returning id into v_id;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- finish_sales_strategy: stores the outcome of a pending generation, once,
-- with the tokens it used.
-- ---------------------------------------------------------------------------
create function public.finish_sales_strategy(p_id uuid, p_status text, p_result jsonb, p_input_tokens integer, p_output_tokens integer)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if p_status not in ('complete', 'failed') then
    raise exception 'unknown status' using errcode = '22023';
  end if;
  update public.sales_strategies s
     set status = p_status, result = p_result, completed_at = now(),
         input_tokens = p_input_tokens, output_tokens = p_output_tokens
   where s.id = p_id and s.status = 'pending';
  if not found then
    raise exception 'strategy not found' using errcode = '22023';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- edit_sales_strategy: saves the rep's edits to a finished strategy, unless
-- it changed since they loaded it (P0002). Returns the new version.
-- ---------------------------------------------------------------------------
create function public.edit_sales_strategy(p_id uuid, p_result jsonb, p_expected_version integer)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_version integer;
begin
  update public.sales_strategies s
     set result = p_result, version = s.version + 1, edited_at = now()
   where s.id = p_id and s.status = 'complete' and s.version = p_expected_version
  returning s.version into v_version;
  if v_version is null then
    raise exception 'strategy changed or not found' using errcode = 'P0002';
  end if;
  return v_version;
end;
$$;

revoke execute on function public.sales_strategies_guard() from public, anon, authenticated;
revoke execute on function public.begin_sales_strategy(uuid, text, text) from public, anon;
revoke execute on function public.finish_sales_strategy(uuid, text, jsonb, integer, integer) from public, anon;
revoke execute on function public.edit_sales_strategy(uuid, jsonb, integer) from public, anon;
grant execute on function public.begin_sales_strategy(uuid, text, text) to authenticated;
grant execute on function public.finish_sales_strategy(uuid, text, jsonb, integer, integer) to authenticated;
grant execute on function public.edit_sales_strategy(uuid, jsonb, integer) to authenticated;
