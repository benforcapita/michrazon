-- 0005_subscriber_profiles.sql — what subscribers tell us about themselves,
-- and the tender list each one gets per digest. Additive only: subscribers
-- without a profile keep getting the general digest.

create table subscriber_profiles (
  subscriber_id  uuid primary key references subscribers(id) on delete cascade,
  profession     text check (char_length(profession) <= 120),   -- in the subscriber's own words
  business_type  text check (business_type in ('self_employed','small_business','company','nonprofit')),
  about          text check (char_length(about) <= 600),
  looking_for    text check (char_length(looking_for) <= 600),
  fields               text[] not null default '{}',
  exclude_keywords     text[] not null default '{}',
  preferred_publishers text[] not null default '{}',
  min_lead_days  smallint not null default 0 check (min_lead_days between 0 and 60),
  updated_at     timestamptz not null default now()
  -- positive keywords stay in subscribers.keywords
);

-- What Chat understood about a subscriber (what they do, what they want to
-- see). One row per subscriber, replaced when the profile changes. Without
-- Chat the understanding is computed on the fly and nothing is stored here.
create table subscriber_understandings (
  subscriber_id uuid primary key references subscribers(id) on delete cascade,
  profile_hash  text not null,
  source        text not null,
  profession    text,
  summary       text,
  fields        text[] not null default '{}',
  terms         text[] not null default '{}',
  avoid_terms   text[] not null default '{}',
  created_at    timestamptz not null default now()
);

-- Chat verdicts, kept so a tender is sent to Chat once per subscriber until
-- the tender facts, the understanding or the matcher change.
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

-- The personal list of one subscriber in one digest.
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
alter table subscriber_understandings enable row level security;
alter table subscriber_matches enable row level security;
alter table subscriber_digest_items enable row level security;
revoke all on subscriber_profiles, subscriber_understandings, subscriber_matches,
  subscriber_digest_items from anon, authenticated;
