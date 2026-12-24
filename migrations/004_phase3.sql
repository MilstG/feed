alter table webhook_subscriptions add column if not exists format text not null default 'json';
alter table webhook_subscriptions add column if not exists filters jsonb not null default '{}'::jsonb;
alter table webhook_subscriptions add column if not exists metadata jsonb not null default '{}'::jsonb;

alter table webhook_deliveries add column if not exists format text not null default 'json';
alter table webhook_deliveries add column if not exists next_retry_at timestamptz;

create index if not exists webhook_deliveries_retry_idx
  on webhook_deliveries (status, next_retry_at)
  where status = 'pending';

create table if not exists feed_events (
  seq bigserial primary key,
  event_id text not null unique,
  event_type text not null,
  release_id text,
  payload jsonb not null,
  created_at timestamptz not null default now()
);

create index if not exists feed_events_created_idx
  on feed_events (created_at desc);

create table if not exists treasury_auctions (
  cusip text not null,
  issue_date text not null,
  record_date text,
  security_type text not null,
  security_term text not null,
  high_yield double precision,
  bid_to_cover double precision,
  indirect_pct double precision,
  direct_pct double precision,
  primary_dealer_pct double precision,
  offering_amount double precision,
  accepted_amount double precision,
  captured_at timestamptz not null default now(),
  source_url text,
  primary key (cusip, issue_date)
);

create index if not exists treasury_auctions_issue_idx
  on treasury_auctions (issue_date desc, security_term);

create table if not exists market_rates (
  obs_date text not null,
  series text not null,
  value double precision not null,
  source text not null default 'treasury',
  captured_at timestamptz not null default now(),
  primary key (obs_date, series)
);

create index if not exists market_rates_series_idx
  on market_rates (series, obs_date desc);

create table if not exists ops_alerts (
  id text primary key,
  alert_key text not null unique,
  severity text not null default 'warning',
  area text not null,
  message text not null,
  fired_at timestamptz not null default now(),
  resolved_at timestamptz
);
