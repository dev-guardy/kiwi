-- What an agent finished is shown to each reader in their own language, so the line's
-- details are kept as facts ([["segments", 12], ["pictures", 3]]) and worded on the way
-- out. `detail` stays for lines written before this.
alter table agent_events add column if not exists facts jsonb;
