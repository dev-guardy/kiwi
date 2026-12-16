-- Research reports (compile/research.ts): a round chooses a question several pages answer in part and makes a page of
-- the kind 'research' to answer it whole. Choosing is a judgement a model makes: it waits its turn with the other
-- model work (tasks/lanes.ts holds the same table and a test compares the two). Every kind of the latest statement
-- (043) is kept.
alter table tasks alter column lane set expression as (
  case kind
    when 'parse' then 'intake'
    when 'plan' then 'model'
    when 'write' then 'model'
    when 'profile' then 'model'
    when 'relate' then 'model'
    when 'discover' then 'model'
    when 'review' then 'model'
    when 'organise' then 'model'
    when 'trial' then 'model'
    when 'file' then 'model'
    when 'research' then 'model'
    when 'patrol' then 'control'
    when 'fetch' then 'web'
    else 'light'
  end
);
