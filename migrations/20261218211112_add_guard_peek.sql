-- guard_peek: whether any of these buckets is already full, without recording
-- a hit. The server uses it before a request whose cost it only learns from
-- the answer: a sign-in refused as unverified makes the backend send another
-- verification email, so an address that already used its allowance is
-- refused here, before the backend is asked (see src/lib/auth/actions.ts).
--
-- Returns 0 when every bucket has room, else the 1-based position of the
-- first full one. Server only (service_role), like guard_take.

create function public.guard_peek(p_buckets text[], p_limits integer[], p_window_seconds integer[])
returns integer
language plpgsql
stable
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
    raise exception 'guard_peek needs 1 to 8 buckets, each with a limit and a window' using errcode = '22023';
  end if;
  for i in 1 .. v_n loop
    if p_buckets[i] is null or p_limits[i] is null or p_limits[i] < 0
       or p_window_seconds[i] is null or p_window_seconds[i] not between 1 and 86400 then
      raise exception 'guard_peek: bad bucket %', i using errcode = '22023';
    end if;
    select count(*) into v_count
    from public.guard_hits h
    where h.bucket = p_buckets[i]
      and h.hit_at > now() - make_interval(secs => p_window_seconds[i]);
    if v_count >= p_limits[i] then
      return i;
    end if;
  end loop;
  return 0;
end;
$$;

revoke all on function public.guard_peek(text[], integer[], integer[]) from public, anon, authenticated;
grant execute on function public.guard_peek(text[], integer[], integer[]) to service_role;
