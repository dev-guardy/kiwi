-- Administrators read every source unless the setting says otherwise (settings.ts, adminsRead). A wiki already in use
-- keeps the rule it ran under, each administrator reading as anyone else: an upgrade opens nothing by itself. It is
-- changed in Admin → Settings.
insert into settings (key, value)
select 'access.admins', '"own"'::jsonb where exists (select 1 from documents)
on conflict (key) do nothing;
