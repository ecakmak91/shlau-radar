-- Lead videos: align with the Shlau Agency partner API.
--
-- 1. One new video per rep per UTC day while live videos are tested (was
--    3). The number lives in lead_video_daily_limit(), so raising it later
--    is a one-line migration. Still 1 video in progress per rep.
-- 2. The Agency's MP4 and thumbnail links are signed for 1 hour; each
--    status answer signs fresh ones. A ready video may get fresh links: on
--    a succeeded row only url, thumbnail_url, links_refreshed_at and
--    next_poll_at (which throttles re-signing) can change, and the links
--    only together with links_refreshed_at = now(). The share link, which
--    doesn't expire and goes into outreach emails, never changes.
-- 3. No polling forever. A confirmed video still queued or processing 150
--    minutes after its last send fails as timed out (the Agency gives up at
--    2 hours with LEAD_VIDEO_STALE, so this only catches an Agency that never
--    answers). Checked when a poll answer is recorded, when a poll fails, and
--    before the rep's next video is reserved, so an abandoned video never
--    holds the rep's one slot. A SUCCEEDED answer without its files is
--    retried with the usual backoff and fails after 6 problem polls in a row.

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------
create function public.lead_video_daily_limit()
returns integer
language sql
immutable
set search_path = ''
as $$ select 1 $$;

create function public.lead_video_deadline()
returns interval
language sql
immutable
set search_path = ''
as $$ select interval '150 minutes' $$;

create function public.lead_video_timeout_message()
returns text
language sql
immutable
set search_path = ''
as $$ select 'Shlau Agency didn’t finish this video within 2½ hours, so Radar stopped waiting for it. Generate a new one.'::text $$;

-- ---------------------------------------------------------------------------
-- When the MP4 and thumbnail links were last signed
-- ---------------------------------------------------------------------------
alter table public.assets
  add column links_refreshed_at timestamptz,
  add constraint assets_links_refreshed_when_ready check (links_refreshed_at is null or status = 'succeeded');

-- Ready videos from before this column count as signed when they were completed.

grant update (links_refreshed_at) on public.assets to authenticated;

-- ---------------------------------------------------------------------------
-- New rows: expire abandoned videos, then the limits (1 in progress, 1 a day).
-- ---------------------------------------------------------------------------
create or replace function public.assets_before_insert()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_since timestamptz := date_trunc('day', now() at time zone 'UTC') at time zone 'UTC';
  v_count integer;
begin
  new.status := 'pending';
  new.external_job_id := null;
  new.external_stage := null;
  new.url := null;
  new.share_url := null;
  new.thumbnail_url := null;
  new.links_refreshed_at := null;
  new.error_message := null;
  new.submit_attempts := 0;
  new.submitted_at := null;
  new.next_poll_at := null;
  new.poll_failures := 0;
  new.completed_at := null;
  if new.kind = 'video' then
    perform pg_advisory_xact_lock(hashtextextended('lead_video:' || new.owner_id, 0));
    update public.assets a
       set status = 'failed', external_stage = 'FAILED', error_message = public.lead_video_timeout_message(), completed_at = now()
     where a.owner_id = new.owner_id and a.kind = 'video' and a.status in ('queued', 'processing')
       and coalesce(a.submitted_at, a.created_at) < now() - public.lead_video_deadline();
    if exists (
      select 1 from public.assets a
       where a.owner_id = new.owner_id and a.kind = 'video' and a.status in ('pending', 'queued', 'processing')
    ) then
      raise exception 'a video is already being made' using errcode = 'SR409';
    end if;
    select count(*) into v_count from public.lead_video_requests r
     where r.owner_id = new.owner_id and r.created_at >= v_since;
    if v_count >= public.lead_video_daily_limit() then
      raise exception 'daily video limit reached' using errcode = 'SR429';
    end if;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Updates: as before, except that a ready video may get fresh signed links.
-- ---------------------------------------------------------------------------
create or replace function public.assets_guard()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_relinkable text[] := array['url', 'thumbnail_url', 'links_refreshed_at', 'next_poll_at', 'updated_at'];
begin
  if old.status in ('succeeded', 'failed', 'cancelled') then
    if not coalesce(
          old.status = 'succeeded'
      and old.kind = 'video'
      and (to_jsonb(new) - v_relinkable) = (to_jsonb(old) - v_relinkable)
      and new.url is not null
      and (
            (new.url is not distinct from old.url
             and new.thumbnail_url is not distinct from old.thumbnail_url
             and new.links_refreshed_at is not distinct from old.links_refreshed_at)
         or new.links_refreshed_at = now()
      ), false) then
      raise exception 'a finished asset does not change' using errcode = '22023';
    end if;
  end if;
  if old.external_job_id is not null and new.external_job_id is distinct from old.external_job_id then
    raise exception 'the request id is set once' using errcode = '22023';
  end if;
  if not (
       new.status = old.status
    or (old.status = 'pending' and new.status in ('queued', 'processing', 'succeeded', 'failed', 'cancelled'))
    or (old.status = 'queued' and new.status in ('processing', 'succeeded', 'failed'))
    or (old.status = 'processing' and new.status in ('succeeded', 'failed'))
  ) then
    raise exception 'status only moves forward' using errcode = '22023';
  end if;
  if new.status = 'cancelled' and old.external_job_id is not null then
    raise exception 'a confirmed request can not be cancelled' using errcode = '22023';
  end if;
  if new.submit_attempts < old.submit_attempts
     or (old.submitted_at is not null and (new.submitted_at is null or new.submitted_at < old.submitted_at)) then
    raise exception 'submission attempts only grow' using errcode = '22023';
  end if;
  if old.next_poll_at is not null and (new.next_poll_at is null or new.next_poll_at < old.next_poll_at) then
    raise exception 'the next poll can not move earlier' using errcode = '22023';
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- record_lead_video_status: as before; a ready video's links count as signed
-- now, and an answer that's still in progress past the deadline fails it.
-- ---------------------------------------------------------------------------
create or replace function public.record_lead_video_status(
  p_id uuid, p_status text, p_stage text, p_url text, p_share_url text, p_thumbnail_url text, p_error text
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_late boolean;
begin
  if p_status not in ('queued', 'processing', 'succeeded', 'failed') then
    raise exception 'unknown status' using errcode = '22023';
  end if;
  select coalesce(a.submitted_at, a.created_at) < now() - public.lead_video_deadline() into v_late
    from public.assets a
   where a.id = p_id and a.kind = 'video' and a.status in ('queued', 'processing') and a.external_job_id is not null
     for update;
  if not found then
    raise exception 'video not in progress' using errcode = '22023';
  end if;
  if v_late and p_status in ('queued', 'processing') then
    p_status := 'failed';
    p_stage := 'FAILED';
    p_error := public.lead_video_timeout_message();
  end if;
  update public.assets a
     set status = p_status,
         external_stage = p_stage,
         poll_failures = 0,
         url = case when p_status = 'succeeded' then p_url end,
         share_url = case when p_status = 'succeeded' then p_share_url end,
         thumbnail_url = case when p_status = 'succeeded' then p_thumbnail_url end,
         links_refreshed_at = case when p_status = 'succeeded' then now() end,
         error_message = case when p_status = 'failed'
                              then coalesce(nullif(left(p_error, 500), ''), 'Shlau Agency couldn’t make this video.') end,
         completed_at = case when p_status in ('succeeded', 'failed') then now() end
   where a.id = p_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- record_lead_video_poll_failure: a poll without a usable answer. Waits
-- longer before the next poll (10 s, 20 s, … 2 min); fails the video past
-- the deadline, or after 6 problem polls in a row when the last one was a
-- SUCCEEDED answer without its files.
-- ---------------------------------------------------------------------------
drop function public.record_lead_video_poll_failure(uuid);

create function public.record_lead_video_poll_failure(p_id uuid, p_missing_files boolean default false)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_row public.assets%rowtype;
begin
  select * into v_row from public.assets a
   where a.id = p_id and a.kind = 'video' and a.status in ('queued', 'processing')
     for update;
  if not found then
    return;
  end if;
  if coalesce(v_row.submitted_at, v_row.created_at) < now() - public.lead_video_deadline() then
    update public.assets a
       set status = 'failed', external_stage = 'FAILED', error_message = public.lead_video_timeout_message(),
           completed_at = now(), poll_failures = least(a.poll_failures + 1, 1000)
     where a.id = p_id;
  elsif coalesce(p_missing_files, false) and v_row.poll_failures + 1 >= 6 then
    update public.assets a
       set status = 'failed', external_stage = 'FAILED',
           error_message = 'Shlau Agency finished the video but didn’t deliver its file, so there’s nothing to show. Generate a new one.',
           completed_at = now(), poll_failures = least(a.poll_failures + 1, 1000)
     where a.id = p_id;
  else
    update public.assets a
       set poll_failures = least(a.poll_failures + 1, 1000),
           next_poll_at = greatest(a.next_poll_at, now() + make_interval(secs => least(5 * power(2, least(a.poll_failures + 1, 5)), 120)))
     where a.id = p_id;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Fresh signed links for a ready video.
-- claim_lead_video_link_refresh: true when the links may be re-signed now:
-- they're 40 minutes old or more (or p_force, after the player failed to
-- load them), and the last refresh was at least 30 seconds ago.
-- refresh_lead_video_links: stores what the Agency signed. The share link
-- stays as it is.
-- ---------------------------------------------------------------------------
create function public.claim_lead_video_link_refresh(p_id uuid, p_force boolean default false)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.assets a
     set next_poll_at = now() + interval '30 seconds'
   where a.id = p_id and a.kind = 'video' and a.status = 'succeeded' and a.external_job_id is not null
     and (a.next_poll_at is null or a.next_poll_at <= now())
     and (coalesce(p_force, false) or coalesce(a.links_refreshed_at, a.completed_at) <= now() - interval '40 minutes');
  return found;
end;
$$;

create function public.refresh_lead_video_links(p_id uuid, p_url text, p_thumbnail_url text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if p_url is null then
    raise exception 'a ready video needs its file link' using errcode = '22023';
  end if;
  update public.assets a
     set url = p_url, thumbnail_url = p_thumbnail_url, links_refreshed_at = now()
   where a.id = p_id and a.kind = 'video' and a.status = 'succeeded' and a.external_job_id is not null;
  if not found then
    raise exception 'video not ready' using errcode = '22023';
  end if;
end;
$$;

revoke execute on function public.lead_video_daily_limit() from public, anon;
revoke execute on function public.lead_video_deadline() from public, anon;
revoke execute on function public.lead_video_timeout_message() from public, anon;
revoke execute on function public.assets_before_insert() from public, anon, authenticated;
revoke execute on function public.assets_guard() from public, anon, authenticated;
revoke execute on function public.record_lead_video_status(uuid, text, text, text, text, text, text) from public, anon;
revoke execute on function public.record_lead_video_poll_failure(uuid, boolean) from public, anon;
revoke execute on function public.claim_lead_video_link_refresh(uuid, boolean) from public, anon;
revoke execute on function public.refresh_lead_video_links(uuid, text, text) from public, anon;
grant execute on function public.lead_video_daily_limit() to authenticated;
grant execute on function public.lead_video_deadline() to authenticated;
grant execute on function public.lead_video_timeout_message() to authenticated;
grant execute on function public.record_lead_video_status(uuid, text, text, text, text, text, text) to authenticated;
grant execute on function public.record_lead_video_poll_failure(uuid, boolean) to authenticated;
grant execute on function public.claim_lead_video_link_refresh(uuid, boolean) to authenticated;
grant execute on function public.refresh_lead_video_links(uuid, text, text) to authenticated;
