-- Abuse protection for the public demo.
--
-- 1. app_controls: one row of switches the operator flips with
--    `aws amplifygen3 db query "update public.app_controls set ..."`, read by
--    the server on every guarded request, so a change applies at once with no
--    deploy:
--      paid_enabled        live (paid) providers may run at all. Off by
--                          default: nothing paid runs until an operator turns
--                          it on, even for allowlisted accounts.
--      operations_enabled  analysis, scans, research, outreach plans, videos
--                          and verified leads may start (mock ones too).
--      signups_enabled     new accounts may register.
--
-- 2. guard_hits + guard_take(): persistent rate limits. Each guarded request
--    names its buckets (per account, per client address, per email address,
--    and app-wide), each with its own limit and window; guard_take() refuses
--    when any bucket is full and otherwise records one hit in each.
--    Bucket names carry hashes, never raw emails or addresses.
--
-- Only the server reaches either: no grant to anon or authenticated, so a
-- signed-in user can neither read nor reset them through the Data API. The
-- server calls them as service_role (an AWS SigV4-signed client), which
-- bypasses row level security; RLS stays on with no policies as a second lock.

create table public.app_controls (
  id                  boolean primary key default true check (id),
  paid_enabled        boolean not null default false,
  operations_enabled  boolean not null default true,
  signups_enabled     boolean not null default true,
  updated_at          timestamptz not null default now()
);

insert into public.app_controls (id) values (true);

alter table public.app_controls enable row level security;

create trigger app_controls_set_updated_at
  before update on public.app_controls
  for each row execute function public.set_updated_at();

create table public.guard_hits (
  id      uuid primary key default gen_random_uuid(),
  bucket  text not null check (length(bucket) between 1 and 200),
  hit_at  timestamptz not null default now()
);

create index guard_hits_bucket_time_idx on public.guard_hits (bucket, hit_at);

alter table public.guard_hits enable row level security;

-- guard_take: all-or-nothing. Returns 0 and records a hit in every bucket, or
-- returns the 1-based position of the first full bucket and records nothing.
-- Windows are at most a day; older hits of the same buckets are cleared here.
create function public.guard_take(p_buckets text[], p_limits integer[], p_window_seconds integer[])
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_n integer := coalesce(array_length(p_buckets, 1), 0);
  v_count integer;
begin
  if v_n = 0 or v_n > 8
     or coalesce(array_length(p_limits, 1), 0) <> v_n
     or coalesce(array_length(p_window_seconds, 1), 0) <> v_n then
    raise exception 'guard_take needs 1 to 8 buckets, each with a limit and a window' using errcode = '22023';
  end if;
  for i in 1 .. v_n loop
    if p_buckets[i] is null or p_limits[i] is null or p_limits[i] < 0
       or p_window_seconds[i] is null or p_window_seconds[i] not between 1 and 86400 then
      raise exception 'guard_take: bad bucket %', i using errcode = '22023';
    end if;
  end loop;

  -- Same lock order for every caller, so two requests sharing buckets can't deadlock.
  perform pg_advisory_xact_lock(hashtextextended('guard:' || b, 0))
  from (select distinct b from unnest(p_buckets) as u(b) order by b) as s;

  for i in 1 .. v_n loop
    select count(*) into v_count
    from public.guard_hits h
    where h.bucket = p_buckets[i]
      and h.hit_at > now() - make_interval(secs => p_window_seconds[i]);
    if v_count >= p_limits[i] then
      return i;
    end if;
  end loop;

  insert into public.guard_hits (bucket)
  select b from unnest(p_buckets) as u(b);

  delete from public.guard_hits h
  where h.bucket = any (p_buckets) and h.hit_at < now() - interval '2 days';

  return 0;
end;
$$;

revoke all on public.app_controls from public, anon, authenticated;
revoke all on public.guard_hits from public, anon, authenticated;
grant select, update on public.app_controls to service_role;
grant select, insert, delete on public.guard_hits to service_role;

revoke all on function public.guard_take(text[], integer[], integer[]) from public, anon, authenticated;
grant execute on function public.guard_take(text[], integer[], integer[]) to service_role;
