-- 0006_profiles_for_every_profession.sql — brings a database that has the
-- first version of 0005 (software-only fields and business types) to the
-- current shape. Applied migrations are skipped by filename, so the rewritten
-- 0005 never reaches such a database. Where 0005 is current, this changes nothing.

alter table subscriber_profiles
  add column if not exists profession text check (char_length(profession) <= 120);

do $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'subscriber_profiles'
               and column_name = 'interests') then
    alter table subscriber_profiles rename column interests to fields;
    -- Every old interest was a kind of software work, except design and marketing.
    update subscriber_profiles p set fields = array(
      select distinct case when f = 'ux_marketing_digital' then 'marketing_design' else 'software_it' end
      from unnest(p.fields) f order by 1);
  end if;
end $$;

alter table subscriber_profiles drop constraint if exists subscriber_profiles_business_type_check;
-- The old types mixed trade with size; only "freelancer" has an equivalent.
update subscriber_profiles set business_type =
  case when business_type = 'freelancer' then 'self_employed' end
where business_type not in ('self_employed','small_business','company','nonprofit');
alter table subscriber_profiles add constraint subscriber_profiles_business_type_check
  check (business_type in ('self_employed','small_business','company','nonprofit'));

create table if not exists subscriber_understandings (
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
alter table subscriber_understandings enable row level security;
revoke all on subscriber_understandings from anon, authenticated;
