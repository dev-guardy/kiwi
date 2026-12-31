-- When somebody who is in a space last went into it (spaces/store.ts, enterSpace), to the hour. Whoever tidies up many
-- of them has to see which are still used. An administrator who looks into a space without being in it does not count.
alter table collections add column used_at timestamptz;
