-- ---------------------------------------------------------------------------
-- add_scanned_verified_lead: store one lead that a live scan found and its own
-- website then confirmed, while Amazon Location results may not be stored.
--
-- The lead itself goes through add_verified_lead, so the same rules hold: an
-- https website, 1 to 5 sources with at least one on that website, no listing
-- data (coordinates, place id, listing category, distance, bearing), and no
-- second verified lead for the same website (23505).
--
-- On top of that it counts towards today's lead target like a scanned lead:
-- under the same per-rep lock as begin_lead_scan and record_lead_scan, it
-- refuses with SR430 once nothing is left, and otherwise records one 'lead'
-- usage row. Returns the new lead's id.
-- ---------------------------------------------------------------------------
create function public.add_scanned_verified_lead(p_lead jsonb, p_sources jsonb)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid   text := (select auth.uid());
  v_state jsonb;
  v_lead  uuid;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('lead_scan:' || v_uid, 0));
  v_state := public.lead_quota_state();
  if (v_state->>'remaining')::integer <= 0 then
    raise exception 'daily lead target reached' using errcode = 'SR430';
  end if;
  v_lead := public.add_verified_lead(p_lead, p_sources);
  insert into public.lead_usage (kind, provider) values ('lead', 'amazon-location');
  return v_lead;
end;
$$;

revoke all on function public.add_scanned_verified_lead(jsonb, jsonb) from public;
grant execute on function public.add_scanned_verified_lead(jsonb, jsonb) to authenticated;
