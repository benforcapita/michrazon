with t(name) as (values ('subscriber_profiles'), ('subscriber_understandings'), ('subscriber_matches'), ('subscriber_digest_items')),
c as (
  select table_name, string_agg(column_name, ',' order by column_name) as cols from information_schema.columns
  where table_schema = 'public' group by 1
)
select 1 as n, '0006 is recorded once, after 0001-0005' as check,
  string_agg(left(filename, 4), ',' order by filename) = '0001,0002,0003,0004,0005,0006' as ok,
  string_agg(left(filename, 4), ',' order by filename) as found from public.schema_migrations
union all select 2, 'subscriber_profiles has the new columns',
  cols = 'about,business_type,exclude_keywords,fields,looking_for,min_lead_days,preferred_publishers,profession,subscriber_id,updated_at', cols from c where table_name = 'subscriber_profiles'
union all select 3, 'subscriber_understandings has its columns',
  coalesce(max(cols), '') = 'avoid_terms,created_at,fields,profession,profile_hash,source,subscriber_id,summary,terms', max(cols) from c where table_name = 'subscriber_understandings'
union all select 4, 'business_type accepts the new types only', d like '%self_employed%' and d like '%nonprofit%' and d not like '%freelancer%', d
  from (select string_agg(pg_get_constraintdef(oid), ' ') as d from pg_constraint where conrelid = to_regclass('public.subscriber_profiles') and conname = 'subscriber_profiles_business_type_check') x
union all select 5, 'row level security is on for all 4 tables', count(*) = 4, count(*)::text from pg_class where oid in (select to_regclass('public.' || name) from t) and relrowsecurity
union all select 6, 'anon and authenticated have no access', count(*) = 0, count(*)::text from t, unnest(array['anon', 'authenticated']) r, unnest(array['select', 'insert', 'update', 'delete']) p
  where has_table_privilege(r, to_regclass('public.' || name), p)
union all select 7, 'all 4 tables have the same owner as subscribers', count(*) = 4, string_agg(distinct tableowner, ',') from pg_tables
  where schemaname = 'public' and tablename in (select name from t) and tableowner = (select tableowner from pg_tables where schemaname = 'public' and tablename = 'subscribers')
union all select 8, 'both profile tables are empty', (select count(*) from public.subscriber_profiles) + count(*) = 0, count(*)::text from public.subscriber_understandings
order by n;
