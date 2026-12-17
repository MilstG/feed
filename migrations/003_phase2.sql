create table if not exists fomc_minutes (
  meeting_date text primary key,
  released_at timestamptz,
  captured_at timestamptz,
  minutes_url text,
  summary_text text,
  hawkish_count integer not null default 0,
  dovish_count integer not null default 0,
  tone text not null default 'neutral',
  source_url text
);

create table if not exists fed_speeches (
  id text primary key,
  published_at timestamptz not null,
  speaker text not null,
  title text not null,
  location text,
  url text not null,
  captured_at timestamptz not null default now()
);

create index if not exists fed_speeches_published_idx
  on fed_speeches (published_at desc);

create table if not exists webhook_deliveries (
  id text primary key,
  webhook_id text not null,
  url text not null,
  event_type text not null,
  event_key text not null,
  payload jsonb not null,
  status text not null default 'pending',
  attempts integer not null default 0,
  http_status integer,
  last_error text,
  created_at timestamptz not null default now(),
  delivered_at timestamptz
);

create index if not exists webhook_deliveries_created_idx
  on webhook_deliveries (created_at desc);
