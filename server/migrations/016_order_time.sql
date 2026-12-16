-- When an administrator gave an order. An order for work that was already waiting takes
-- that task over (its created_at is older than the order), so the moment is kept apart.
alter table tasks add column if not exists ordered_at timestamptz;
update tasks set ordered_at = created_at where ordered_by is not null and ordered_at is null;
