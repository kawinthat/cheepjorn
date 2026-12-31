-- Wakes the edge function every 15 minutes. The function itself decides what is due,
-- so a missed run is simply picked up by the next one.
-- It also keeps a free Supabase project active, because every run touches the database.

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Reads the address and key that the function stores for itself when the owner first signs in.
-- Until then there is nothing to call and the job does nothing.
create or replace function cheepjorn.wake() returns void
language plpgsql security definer set search_path = '' as $$
declare
  target text := (select value from cheepjorn.secret where name = 'function_url');
  cron_key text := (select value from cheepjorn.secret where name = 'cron_key');
begin
  if target is null or cron_key is null then
    return;
  end if;
  perform net.http_post(
    url := target || '/tick',
    body := '{}'::jsonb,
    headers := jsonb_build_object('content-type', 'application/json', 'x-cron-key', cron_key),
    timeout_milliseconds := 60000
  );
end $$;
revoke all on function cheepjorn.wake() from public;

select cron.schedule('cheepjorn-wake', '*/15 * * * *', 'select cheepjorn.wake()');

-- The scheduler logs every run; keep a week of it.
select cron.schedule(
  'cheepjorn-tidy', '17 20 * * *',
  $job$ delete from cron.job_run_details where end_time < now() - interval '7 days' $job$
);
