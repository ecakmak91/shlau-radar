-- Lead videos: recover a send that never reported back.
--
-- If the server stops between counting a send and recording its answer, the
-- video would stay "being sent" forever and block the rep's one slot. A send
-- with no outcome after 2 minutes now counts as unconfirmed: it can be sent
-- again (same idempotency key, at most 3 sends in all) or given up.
-- submitted_at becomes the time of the latest send (it can only move later).

create or replace function public.assets_guard()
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

create or replace function public.start_lead_video_submission(p_id uuid)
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
  if v_row.submit_attempts > 0 and v_row.error_message is null
     and v_row.submitted_at > now() - interval '2 minutes' then
    raise exception 'already being sent' using errcode = 'SR409';
  end if;
  update public.assets a
     set submit_attempts = a.submit_attempts + 1,
         submitted_at = now(),
         error_message = null
   where a.id = p_id
  returning a.submit_attempts into v_attempts;
  return v_attempts;
end;
$$;

create or replace function public.cancel_lead_video(p_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.assets a
     set status = 'cancelled', completed_at = now()
   where a.id = p_id and a.kind = 'video' and a.status = 'pending' and a.external_job_id is null
     and (a.error_message is not null or coalesce(a.submitted_at, a.created_at) <= now() - interval '2 minutes');
  if not found then
    raise exception 'video can not be cancelled' using errcode = '22023';
  end if;
end;
$$;

revoke execute on function public.assets_guard() from public, anon, authenticated;
