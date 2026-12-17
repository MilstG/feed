alter table release_prints add column if not exists captured_at timestamptz;
alter table release_prints add column if not exists scheduled_at timestamptz;
alter table release_prints add column if not exists lag_ms integer;

alter table fomc_decisions add column if not exists statement_text text;
alter table fomc_decisions add column if not exists statement_diff jsonb;
alter table fomc_decisions add column if not exists sep_deltas jsonb;
alter table fomc_decisions add column if not exists captured_at timestamptz;
alter table fomc_decisions add column if not exists lag_ms integer;

create table if not exists consensus_cache (
  release_id text not null,
  period text not null,
  metric text not null,
  value double precision not null,
  source text not null default 'trading-economics',
  updated_at timestamptz not null default now(),
  primary key (release_id, period, metric)
);
