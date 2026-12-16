-- Feed lines carry their details as facts (013); the worded text they used to carry was
-- in one language only and is no longer read.
alter table agent_events drop column if exists detail;
