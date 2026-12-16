-- Two agents never share a name, whatever the case. Enforced here so that two
-- administrators renaming at the same moment cannot both succeed.
create unique index if not exists agents_name_key on agents (lower(name));
