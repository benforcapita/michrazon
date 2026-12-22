with cols as (
  select string_agg(column_name, ',' order by column_name) as c from information_schema.columns
  where table_schema = 'public' and table_name = 'subscriber_profiles'
), mig as (
  select string_agg(left(filename, 4), ',' order by filename) as m from public.schema_migrations
), owner as (
  select string_agg(distinct tableowner, ',') as o from pg_tables where schemaname = 'public'
), biz as (
  select string_agg(pg_get_constraintdef(oid), ' ') as d from pg_constraint
  where conrelid = to_regclass('public.subscriber_profiles') and conname = 'subscriber_profiles_business_type_check'
)
select 1 as n, 'migrations are exactly 0001-0005' as check, m = '0001,0002,0003,0004,0005' as ok, m as found from mig
union all select 2, 'subscriber_profiles has the original columns',
  c = 'about,business_type,exclude_keywords,interests,looking_for,min_lead_days,preferred_publishers,subscriber_id,updated_at', c from cols
union all select 3, 'business_type has the original check', d like '%freelancer%' and d not like '%self_employed%', d from biz
union all select 4, 'subscriber_profiles is empty', count(*) = 0, count(*)::text from public.subscriber_profiles
union all select 5, 'subscriber_understandings does not exist yet', to_regclass('public.subscriber_understandings') is null, coalesce(to_regclass('public.subscriber_understandings')::text, 'none')
union all select 6, 'console user owns every public table', o = current_user, 'owner ' || o || ', you are ' || current_user from owner
union all select 7, 'roles anon and authenticated exist', count(*) = 2, count(*)::text from pg_roles where rolname in ('anon', 'authenticated')
union all select 8, 'no transaction open longer than a minute', count(*) = 0, count(*)::text from pg_stat_activity
  where datname = current_database() and pid <> pg_backend_pid() and xact_start < now() - interval '1 minute'
order by n;
