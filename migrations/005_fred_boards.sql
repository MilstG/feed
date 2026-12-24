create table if not exists fred_snapshots (
  board text primary key,
  data_ts bigint not null,
  as_of timestamptz not null default now(),
  sig text not null default '',
  payload jsonb not null,
  updated_at timestamptz not null default now()
);
