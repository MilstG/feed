create table if not exists schema_migrations (
  name text primary key,
  applied_at timestamptz not null default now()
);

create table if not exists release_prints (
  release_id text not null,
  period text not null,
  released_at timestamptz,
  source text not null,
  source_url text,
  estimate text,
  detail jsonb not null default '{}'::jsonb,
  primary key (release_id, period)
);

create table if not exists print_metrics (
  release_id text not null,
  period text not null,
  metric text not null,
  actual double precision,
  consensus double precision,
  prior double precision,
  revised_prior double precision,
  unit text not null,
  primary key (release_id, period, metric)
);

create table if not exists calendar_entries (
  id text primary key,
  release_id text not null,
  period text not null,
  release_date text not null,
  release_time text not null,
  agency text not null,
  estimate text,
  source_url text
);

create index if not exists calendar_entries_date_idx
  on calendar_entries (release_date, release_time);

create table if not exists fomc_decisions (
  meeting_date text primary key,
  target_low double precision,
  target_high double precision,
  change_bps integer,
  vote_for integer,
  vote_against integer,
  dissents jsonb not null default '[]'::jsonb,
  statement_url text,
  sep jsonb,
  released_at timestamptz,
  source_url text
);

create table if not exists webhook_subscriptions (
  id text primary key,
  url text not null unique,
  created_at timestamptz not null default now()
);

create table if not exists consensus_overrides (
  release_id text not null,
  period text not null,
  metric text not null,
  value double precision not null,
  updated_at timestamptz not null default now(),
  primary key (release_id, period, metric)
);
