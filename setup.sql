-- Cheepjorn (ชีพจร): personal WHOOP health monitor.
-- Everything lives in a private schema that Supabase's public REST API never exposes.
-- Only the edge function, which connects as the database owner, can read or write it.

create schema if not exists cheepjorn;
revoke all on schema cheepjorn from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on schema cheepjorn from anon, authenticated';
  end if;
end $$;

-- One row: this app has exactly one owner.
create table cheepjorn.owner (
  only_row        boolean primary key default true check (only_row),
  passcode_hash   text,
  setup_code_hash text,
  claimed_at      timestamptz,
  failed_logins   int not null default 0,
  locked_until    timestamptz,
  app_url         text,
  timezone        text not null default 'Asia/Bangkok',
  settings        jsonb not null default '{}'::jsonb
);
insert into cheepjorn.owner default values;

create table cheepjorn.session (
  token_hash   text primary key,
  user_agent   text,
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at   timestamptz not null
);

-- WHOOP credentials and tokens. One row.
create table cheepjorn.whoop_account (
  only_row        boolean primary key default true check (only_row),
  client_id       text,
  client_secret   text,
  whoop_user_id   bigint,
  access_token    text,
  refresh_token   text,
  token_expires_at timestamptz,
  status          text not null default 'none' check (status in ('none', 'connected', 'reauth')),
  connected_at    timestamptz,
  backfill_done   boolean not null default false,
  last_sync_at    timestamptz,
  last_cycle_at   timestamptz,
  last_error      text
);
insert into cheepjorn.whoop_account default values;

create table cheepjorn.oauth_state (
  state      text primary key,
  created_at timestamptz not null default now()
);

-- Health data, one table per WHOOP resource. Durations are kept in milliseconds as WHOOP sends them.
create table cheepjorn.cycle (
  id          bigint primary key,
  start_at    timestamptz not null,
  end_at      timestamptz,
  tz_offset   text not null default 'Z',
  score_state text not null,
  strain      double precision,
  kilojoule   double precision,
  avg_hr      int,
  max_hr      int,
  steps       int,
  updated_at  timestamptz not null
);
create index cycle_start_idx on cheepjorn.cycle (start_at);

create table cheepjorn.sleep (
  id             uuid primary key,
  cycle_id       bigint,
  start_at       timestamptz not null,
  end_at         timestamptz not null,
  tz_offset      text not null default 'Z',
  nap            boolean not null default false,
  score_state    text not null,
  in_bed_ms      bigint,
  awake_ms       bigint,
  no_data_ms     bigint,
  light_ms       bigint,
  deep_ms        bigint,
  rem_ms         bigint,
  sleep_cycles   int,
  disturbances   int,
  need_base_ms   bigint,
  need_debt_ms   bigint,
  need_strain_ms bigint,
  need_nap_ms    bigint,
  resp_rate      double precision,
  performance    double precision,
  consistency    double precision,
  efficiency     double precision,
  updated_at     timestamptz not null
);
create index sleep_start_idx on cheepjorn.sleep (start_at);
create index sleep_cycle_idx on cheepjorn.sleep (cycle_id);

create table cheepjorn.recovery (
  cycle_id    bigint primary key,
  sleep_id    uuid,
  score_state text not null,
  calibrating boolean not null default false,
  score       double precision,
  rhr         double precision,
  hrv         double precision,
  spo2        double precision,
  skin_temp   double precision,
  created_at  timestamptz not null,
  updated_at  timestamptz not null
);
create index recovery_sleep_idx on cheepjorn.recovery (sleep_id);

create table cheepjorn.workout (
  id          uuid primary key,
  start_at    timestamptz not null,
  end_at      timestamptz not null,
  tz_offset   text not null default 'Z',
  sport       text not null default 'activity',
  score_state text not null,
  strain      double precision,
  avg_hr      int,
  max_hr      int,
  kilojoule   double precision,
  distance_m  double precision,
  zone_ms     jsonb,
  updated_at  timestamptz not null
);
create index workout_start_idx on cheepjorn.workout (start_at);

-- Alerts and reports shown in the app and sent as notifications.
-- dedupe_key guarantees that one event never produces two messages.
create table cheepjorn.message (
  id           bigserial primary key,
  kind         text not null check (kind in ('alert', 'daily', 'weekly', 'monthly', 'system')),
  rule         text,
  dedupe_key   text not null unique,
  level        text not null default 'info' check (level in ('info', 'good', 'watch', 'urgent')),
  title        text not null,
  body         text not null,
  detail       jsonb not null default '{}'::jsonb,
  for_date     date not null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  pushed_at    timestamptz,
  read_at      timestamptz
);
create index message_recent_idx on cheepjorn.message (created_at desc);

create table cheepjorn.push_subscription (
  endpoint   text primary key,
  p256dh     text not null,
  auth       text not null,
  user_agent text,
  created_at timestamptz not null default now(),
  last_ok_at timestamptz,
  failures   int not null default 0
);

create table cheepjorn.webhook_event (
  trace_id     text primary key,
  type         text not null,
  object_id    text not null,
  received_at  timestamptz not null default now(),
  processed_at timestamptz,
  attempts     int not null default 0,
  error        text
);

-- Server-only values: push keys, the scheduler key, the function address.
create table cheepjorn.secret (
  name  text primary key,
  value text not null
);

-- Second lock on the door: even if the schema were exposed by mistake, no policy means no rows.
do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'cheepjorn' loop
    execute format('alter table cheepjorn.%I enable row level security', t);
  end loop;
end $$;

-- Sets a one-time setup code. Also the way back in after a forgotten passcode:
-- it signs every device out and asks for a new passcode, and keeps all health data.
create function cheepjorn.reset_access(code text) returns void
language plpgsql set search_path = '' as $$
begin
  if length(code) < 12 then
    raise exception 'setup code must be at least 12 characters';
  end if;
  update cheepjorn.owner
     set setup_code_hash = encode(sha256(convert_to(code, 'utf8')), 'hex'),
         passcode_hash = null, claimed_at = null, failed_logins = 0, locked_until = null;
  delete from cheepjorn.session;
end $$;
revoke all on function cheepjorn.reset_access(text) from public;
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
