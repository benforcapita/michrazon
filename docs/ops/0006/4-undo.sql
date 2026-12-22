do $undo$
begin
  perform set_config('lock_timeout', '5s', true);
  perform set_config('search_path', 'public', true);
  if not exists (select 1 from public.schema_migrations where filename = '0006_profiles_for_every_profession.sql') then
    raise exception 'STOP: 0006 is not recorded. Nothing was changed.';
  end if;
  lock table public.subscriber_profiles, public.subscriber_understandings in access exclusive mode;
  if exists (select 1 from public.subscriber_profiles) or exists (select 1 from public.subscriber_understandings) then
    raise exception 'STOP: profiles have been saved since 0006. Nothing was changed.';
  end if;
  drop table public.subscriber_understandings;
  alter table public.subscriber_profiles drop column profession;
  alter table public.subscriber_profiles rename column fields to interests;
  alter table public.subscriber_profiles drop constraint subscriber_profiles_business_type_check;
  alter table public.subscriber_profiles add constraint subscriber_profiles_business_type_check
    check (business_type in ('freelancer','software_house','agency','integrator','other'));
  delete from public.schema_migrations where filename = '0006_profiles_for_every_profession.sql';
end
$undo$;
