-- Personalised lead videos made by Shlau Agency ("Generate personalized video").
--
-- 1. assets gets what an Agency video needs: the share link, the Agency's
--    stage, the video's language, and the bookkeeping for submitting and
--    polling (attempts, when it may be polled next, failed polls in a row).
--    Media links must be https (plain http only for a local Agency on
--    localhost), with no spaces, quotes or user:password@ part.
-- 2. The row is the request: its id is the idempotency key sent to the
--    Agency, and prompt keeps the exact request body, so a request whose
--    answer got lost is sent again unchanged (never as a new video).
-- 3. Limits, enforced by the database for every insert, under a per-rep lock:
--      - 1 video in progress (pending, queued or processing) per rep (SR409);
--      - 3 new videos per rep per UTC day (SR429), counted in
--        lead_video_requests, which only grows: deleting a lead or its video
--        doesn't give the request back.
--    A request may be sent at most 3 times (the first try and 2 resends).
-- 4. Status only moves forward (pending → queued → processing → succeeded or
--    failed); a finished video never changes; the Agency's request id is set
--    once; the next poll can't be moved earlier (5 s apart, longer after
--    failed polls). jobs gets a generate_asset row that mirrors each video.
-- 5. Reps can read their own assets; every write goes through the functions
--    below (security invoker, so RLS still applies). Assets can no longer be
--    deleted directly; they go with their lead.

-- ---------------------------------------------------------------------------
-- Media links
-- ---------------------------------------------------------------------------
create function public.is_media_url(p_url text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_url is null or (
    char_length(p_url) <= 2048
    and p_url !~ '[[:space:][:cntrl:]<>"\\`]'
    and (
      p_url ~ '^https://[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?(/|\?|#|$)'
      or p_url ~ '^http://(localhost|127\.0\.0\.1)(:[0-9]{1,5})?(/|\?|#|$)'
    )
  )
$$;

alter table public.assets
  drop constraint assets_url_check,
  drop constraint assets_thumbnail_url_check,
  add column share_url       text,
  add column external_stage  text
    check (external_stage in ('QUEUED', 'SELLER_ONBOARDING', 'BUYER_BRAND', 'RENDERING', 'SUCCEEDED', 'FAILED')),
  add column language        text check (language in ('en', 'de', 'tr')),
  add column submit_attempts smallint not null default 0 check (submit_attempts between 0 and 3),
  add column submitted_at    timestamptz,
  add column next_poll_at    timestamptz,
  add column poll_failures   smallint not null default 0 check (poll_failures between 0 and 1000),
  add column completed_at    timestamptz,
  add constraint assets_url_media check (public.is_media_url(url)),
  add constraint assets_thumbnail_url_media check (public.is_media_url(thumbnail_url)),
  add constraint assets_share_url_media check (public.is_media_url(share_url)),
  -- The Agency's request id is a short opaque token, used in a URL path.
  add constraint assets_external_job_id_token check (external_job_id ~ '^[A-Za-z0-9._:-]{1,200}$'),
  add constraint assets_video_language check (kind <> 'video' or language is not null),
  add constraint assets_sent_has_request_id check (status not in ('queued', 'processing', 'succeeded') or external_job_id is not null),
  add constraint assets_succeeded_has_links check (status <> 'succeeded' or kind <> 'video' or (url is not null and share_url is not null)),
  add constraint assets_failed_has_reason check (status <> 'failed' or error_message is not null),
  add constraint assets_completed_when_done check ((status in ('succeeded', 'failed', 'cancelled')) = (completed_at is not null));

-- Covers "the rep's video in progress" and the newest per lead.
create index assets_owner_kind_created_idx on public.assets (owner_id, kind, created_at desc);

-- ---------------------------------------------------------------------------
-- lead_video_requests: one row per video requested, never changed or deleted
-- by the rep, so the daily count can't be reset.
-- ---------------------------------------------------------------------------
create table public.lead_video_requests (
  id         uuid primary key default gen_random_uuid(),
  owner_id   text not null default auth.uid()
             references auth."user"(id) on delete cascade,
  asset_id   uuid not null,
  provider   text not null check (provider in ('shlau', 'mock')),
  created_at timestamptz not null default now()
);

create index lead_video_requests_owner_created_idx on public.lead_video_requests (owner_id, created_at desc);

alter table public.lead_video_requests enable row level security;

create policy "lead_video_requests_select_own" on public.lead_video_requests for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy "lead_video_requests_insert_own" on public.lead_video_requests for insert to authenticated
  with check ((select auth.uid()) = owner_id);

grant select on public.lead_video_requests to authenticated;
grant insert (asset_id, provider) on public.lead_video_requests to authenticated;

-- ---------------------------------------------------------------------------
-- Grants on assets: read own rows; writes only to the columns the functions
-- below set. No delete (assets go with their lead).
-- ---------------------------------------------------------------------------
revoke insert, update, delete on public.assets from authenticated;
grant insert (lead_id, kind, provider, language, prompt) on public.assets to authenticated;
grant update (status, external_job_id, external_stage, url, share_url, thumbnail_url, error_message,
              submit_attempts, submitted_at, next_poll_at, poll_failures, completed_at)
  on public.assets to authenticated;
drop policy "assets_delete_own" on public.assets;

-- ---------------------------------------------------------------------------
-- New rows: start clean, and count against the limits (videos only).
-- ---------------------------------------------------------------------------
create function public.assets_before_insert()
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
  new.error_message := null;
  new.submit_attempts := 0;
  new.submitted_at := null;
  new.next_poll_at := null;
  new.poll_failures := 0;
  new.completed_at := null;
  if new.kind = 'video' then
    perform pg_advisory_xact_lock(hashtextextended('lead_video:' || new.owner_id, 0));
    if exists (
      select 1 from public.assets a
       where a.owner_id = new.owner_id and a.kind = 'video' and a.status in ('pending', 'queued', 'processing')
    ) then
      raise exception 'a video is already being made' using errcode = 'SR409';
    end if;
    select count(*) into v_count from public.lead_video_requests r
     where r.owner_id = new.owner_id and r.created_at >= v_since;
    if v_count >= 3 then
      raise exception 'daily video limit reached' using errcode = 'SR429';
    end if;
  end if;
  return new;
end;
$$;

create trigger assets_before_insert before insert on public.assets
  for each row execute function public.assets_before_insert();

-- ---------------------------------------------------------------------------
-- Updates: forward only, finished rows frozen, request id set once.
-- ---------------------------------------------------------------------------
create function public.assets_guard()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if old.status in ('succeeded', 'failed', 'cancelled') then
    raise exception 'a finished asset does not change' using errcode = '22023';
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
  -- Only a request the Agency never confirmed can be given up.
  if new.status = 'cancelled' and old.external_job_id is not null then
    raise exception 'a confirmed request can not be cancelled' using errcode = '22023';
  end if;
  if new.submit_attempts < old.submit_attempts
     or (new.submitted_at is distinct from old.submitted_at and old.submitted_at is not null) then
    raise exception 'submission attempts only grow' using errcode = '22023';
  end if;
  if old.next_poll_at is not null and (new.next_poll_at is null or new.next_poll_at < old.next_poll_at) then
    raise exception 'the next poll can not move earlier' using errcode = '22023';
  end if;
  return new;
end;
$$;

create trigger assets_guard before update on public.assets
  for each row execute function public.assets_guard();

-- ---------------------------------------------------------------------------
-- jobs: a generate_asset row per asset, kept in step with it, and the
-- request log for the daily count.
-- ---------------------------------------------------------------------------
create function public.assets_track()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.jobs (owner_id, lead_id, type, status, payload)
    values (new.owner_id, new.lead_id, 'generate_asset', 'queued',
            jsonb_build_object('asset_id', new.id, 'kind', new.kind, 'provider', new.provider));
    if new.kind = 'video' then
      insert into public.lead_video_requests (asset_id, provider) values (new.id, new.provider);
    end if;
    return null;
  end if;
  update public.jobs j
     set status = case new.status
                    when 'pending' then 'queued'
                    when 'queued' then 'queued'
                    when 'processing' then 'running'
                    else new.status
                  end,
         attempts = new.submit_attempts,
         started_at = coalesce(j.started_at, new.submitted_at),
         finished_at = new.completed_at,
         error_message = left(new.error_message, 2000),
         result = case when new.status = 'succeeded'
                       then jsonb_build_object('url', new.url, 'share_url', new.share_url, 'thumbnail_url', new.thumbnail_url)
                  end
   where j.owner_id = new.owner_id and j.lead_id = new.lead_id and j.type = 'generate_asset'
     and j.payload->>'asset_id' = new.id::text;
  return null;
end;
$$;

create trigger assets_track after insert or update of status, submit_attempts, error_message on public.assets
  for each row execute function public.assets_track();

-- ---------------------------------------------------------------------------
-- begin_lead_video: reserves a video for one of the rep's leads and stores
-- the request body. Raises SR409 (one in progress), SR429 (3 today), SR403
-- (simulated lead or analysis for the live Agency) and 22023 (bad input).
-- ---------------------------------------------------------------------------
create function public.begin_lead_video(p_lead_id uuid, p_provider text, p_language text, p_request jsonb)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid       text := (select auth.uid());
  v_simulated boolean;
  v_id        uuid;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if p_provider not in ('shlau', 'mock') or p_language not in ('en', 'de', 'tr')
     or jsonb_typeof(p_request) <> 'object' or char_length(p_request::text) > 4000 then
    raise exception 'invalid request' using errcode = '22023';
  end if;
  -- RLS: only the rep's own leads are visible here.
  select l.is_simulated into v_simulated from public.leads l where l.id = p_lead_id;
  if not found then
    raise exception 'lead not found' using errcode = '22023';
  end if;
  if p_provider = 'shlau' and (
       v_simulated
    or exists (select 1 from public.business_analyses b where b.owner_id = v_uid and b.provider = 'mock')
  ) then
    raise exception 'simulated data is never sent to Shlau Agency' using errcode = 'SR403';
  end if;
  insert into public.assets (lead_id, kind, provider, language, prompt)
  values (p_lead_id, 'video', p_provider, p_language, p_request::text)
  returning id into v_id;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- start_lead_video_submission: counts one send of an unconfirmed request.
-- Only when nothing is in flight: the first send, or after the last one
-- ended unconfirmed (error_message set). Raises SR429 after 3 sends, SR409
-- while a send is in flight, 22023 when the video isn't waiting to be sent.
-- ---------------------------------------------------------------------------
create function public.start_lead_video_submission(p_id uuid)
returns smallint
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_row public.assets%rowtype;
  v_attempts smallint;
begin
  select * into v_row from public.assets a where a.id = p_id and a.kind = 'video' for update;
  if not found or v_row.status <> 'pending' or v_row.external_job_id is not null then
    raise exception 'video not waiting to be sent' using errcode = '22023';
  end if;
  if v_row.submit_attempts >= 3 then
    raise exception 'no more resends' using errcode = 'SR429';
  end if;
  if v_row.submit_attempts > 0 and v_row.error_message is null then
    raise exception 'already being sent' using errcode = 'SR409';
  end if;
  update public.assets a
     set submit_attempts = a.submit_attempts + 1,
         submitted_at = coalesce(a.submitted_at, now()),
         error_message = null
   where a.id = p_id
  returning a.submit_attempts into v_attempts;
  return v_attempts;
end;
$$;

-- ---------------------------------------------------------------------------
-- accept_lead_video: the Agency confirmed the request (HTTP 202).
-- ---------------------------------------------------------------------------
create function public.accept_lead_video(p_id uuid, p_request_id text, p_status text, p_stage text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if p_status not in ('queued', 'processing') then
    raise exception 'unknown status' using errcode = '22023';
  end if;
  update public.assets a
     set external_job_id = p_request_id, status = p_status, external_stage = p_stage,
         error_message = null, next_poll_at = now() + interval '5 seconds'
   where a.id = p_id and a.kind = 'video' and a.status = 'pending' and a.external_job_id is null;
  if not found then
    raise exception 'video not waiting to be sent' using errcode = '22023';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- note_lead_video_send_error: a send that didn't get a confirmation. Final
-- (the Agency refused it, so no video exists) marks the video failed;
-- otherwise it stays pending with the reason, ready to be sent again.
-- ---------------------------------------------------------------------------
create function public.note_lead_video_send_error(p_id uuid, p_message text, p_final boolean)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if p_message is null or char_length(p_message) not between 1 and 500 then
    raise exception 'invalid message' using errcode = '22023';
  end if;
  update public.assets a
     set error_message = p_message,
         status = case when p_final then 'failed' else 'pending' end,
         completed_at = case when p_final then now() end
   where a.id = p_id and a.kind = 'video' and a.status = 'pending' and a.external_job_id is null;
  if not found then
    raise exception 'video not waiting to be sent' using errcode = '22023';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- cancel_lead_video: gives up a request the Agency never confirmed, once a
-- send has ended unconfirmed. Frees the rep's one slot; the day's count stays.
-- ---------------------------------------------------------------------------
create function public.cancel_lead_video(p_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.assets a
     set status = 'cancelled', completed_at = now()
   where a.id = p_id and a.kind = 'video' and a.status = 'pending' and a.external_job_id is null
     and a.error_message is not null;
  if not found then
    raise exception 'video can not be cancelled' using errcode = '22023';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- claim_lead_video_poll: true when the video may be polled now (and books
-- the next poll 5 seconds out), false when it was polled too recently or
-- isn't in progress.
-- ---------------------------------------------------------------------------
create function public.claim_lead_video_poll(p_id uuid)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.assets a
     set next_poll_at = now() + interval '5 seconds'
   where a.id = p_id and a.kind = 'video' and a.status in ('queued', 'processing')
     and a.external_job_id is not null and (a.next_poll_at is null or a.next_poll_at <= now());
  return found;
end;
$$;

-- ---------------------------------------------------------------------------
-- record_lead_video_status: what a successful poll said.
-- ---------------------------------------------------------------------------
create function public.record_lead_video_status(
  p_id uuid, p_status text, p_stage text, p_url text, p_share_url text, p_thumbnail_url text, p_error text
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if p_status not in ('queued', 'processing', 'succeeded', 'failed') then
    raise exception 'unknown status' using errcode = '22023';
  end if;
  update public.assets a
     set status = p_status,
         external_stage = p_stage,
         poll_failures = 0,
         url = case when p_status = 'succeeded' then p_url end,
         share_url = case when p_status = 'succeeded' then p_share_url end,
         thumbnail_url = case when p_status = 'succeeded' then p_thumbnail_url end,
         error_message = case when p_status = 'failed'
                              then coalesce(nullif(left(p_error, 500), ''), 'Shlau Agency couldn’t make this video.') end,
         completed_at = case when p_status in ('succeeded', 'failed') then now() end
   where a.id = p_id and a.kind = 'video' and a.status in ('queued', 'processing') and a.external_job_id is not null;
  if not found then
    raise exception 'video not in progress' using errcode = '22023';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- record_lead_video_poll_failure: a poll that didn't get an answer. The
-- video stays in progress; the next poll waits longer (10 s, 20 s, … 2 min).
-- ---------------------------------------------------------------------------
create function public.record_lead_video_poll_failure(p_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.assets a
     set poll_failures = least(a.poll_failures + 1, 1000),
         next_poll_at = greatest(a.next_poll_at, now() + make_interval(secs => least(5 * power(2, least(a.poll_failures + 1, 5)), 120)))
   where a.id = p_id and a.kind = 'video' and a.status in ('queued', 'processing');
end;
$$;

revoke execute on function public.is_media_url(text) from public, anon;
grant execute on function public.is_media_url(text) to authenticated;
revoke execute on function public.assets_before_insert() from public, anon, authenticated;
revoke execute on function public.assets_guard() from public, anon, authenticated;
revoke execute on function public.assets_track() from public, anon, authenticated;
revoke execute on function public.begin_lead_video(uuid, text, text, jsonb) from public, anon;
revoke execute on function public.start_lead_video_submission(uuid) from public, anon;
revoke execute on function public.accept_lead_video(uuid, text, text, text) from public, anon;
revoke execute on function public.note_lead_video_send_error(uuid, text, boolean) from public, anon;
revoke execute on function public.cancel_lead_video(uuid) from public, anon;
revoke execute on function public.claim_lead_video_poll(uuid) from public, anon;
revoke execute on function public.record_lead_video_status(uuid, text, text, text, text, text, text) from public, anon;
revoke execute on function public.record_lead_video_poll_failure(uuid) from public, anon;
grant execute on function public.begin_lead_video(uuid, text, text, jsonb) to authenticated;
grant execute on function public.start_lead_video_submission(uuid) to authenticated;
grant execute on function public.accept_lead_video(uuid, text, text, text) to authenticated;
grant execute on function public.note_lead_video_send_error(uuid, text, boolean) to authenticated;
grant execute on function public.cancel_lead_video(uuid) to authenticated;
grant execute on function public.claim_lead_video_poll(uuid) to authenticated;
grant execute on function public.record_lead_video_status(uuid, text, text, text, text, text, text) to authenticated;
grant execute on function public.record_lead_video_poll_failure(uuid) to authenticated;
