-- The first version of 0005_subscriber_profiles.sql, written before the focus
-- moved to every profession. Kept to test upgrading a database that has it.
create table subscriber_profiles (
  subscriber_id  uuid primary key references subscribers(id) on delete cascade,
  business_type  text check (business_type in ('freelancer','software_house','agency','integrator','other')),
  about          text check (char_length(about) <= 600),
  looking_for    text check (char_length(looking_for) <= 600),
  interests            text[] not null default '{}',
  exclude_keywords     text[] not null default '{}',
  preferred_publishers text[] not null default '{}',
  min_lead_days  smallint not null default 0 check (min_lead_days between 0 and 60),
  updated_at     timestamptz not null default now()
);

create table subscriber_matches (
  subscriber_id uuid not null references subscribers(id) on delete cascade,
  tender_id     uuid not null references tenders(id) on delete cascade,
  tender_hash   text not null,
  profile_hash  text not null,
  matcher_id    text not null,
  is_match      boolean not null,
  score         numeric(3,2) not null check (score between 0 and 1),
  reasons       text[] not null default '{}',
  evaluated_at  timestamptz not null default now(),
  primary key (subscriber_id, tender_id)
);

create table subscriber_digest_items (
  digest_id     uuid not null references digests(id) on delete cascade,
  subscriber_id uuid not null references subscribers(id) on delete cascade,
  tender_id     uuid not null references tenders(id),
  position      integer not null,
  score         numeric(3,2) not null check (score between 0 and 1),
  reasons       text[] not null default '{}',
  primary key (digest_id, subscriber_id, tender_id)
);
create index subscriber_digest_items_subscriber on subscriber_digest_items(subscriber_id);

alter table subscriber_profiles enable row level security;
alter table subscriber_matches enable row level security;
alter table subscriber_digest_items enable row level security;
revoke all on subscriber_profiles, subscriber_matches, subscriber_digest_items from anon, authenticated;
