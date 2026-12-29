-- The file of a rule lists every amendment at its top, each with the date it was issued. The first of the list, the day
-- the rule was made, was read as the day the present edition takes effect (segment/effect.ts). Such a date, an earlier
-- entry's and from before the edition was issued, is taken away: the edition stands under the date it was issued, and
-- reading the source again, or its profile, takes the day of effect from its addendum.
with mistaken as (
  select v.id, v.effective_date::text as had from document_versions v
  where v.effective_date < v.issued_date
    and exists (
      select 1 from jsonb_array_elements(case jsonb_typeof(v.meta -> 'header' -> 'history') when 'array' then v.meta -> 'header' -> 'history' else '[]' end) h
      where h ->> 'date' = v.effective_date::text)
), profiles as (
  update document_profiles p set profile = p.profile #- '{dates,effective}'
  from mistaken m where p.version_id = m.id and p.profile -> 'dates' -> 'effective' ->> 'value' = m.had
)
update document_versions v set effective_date = null, meta = v.meta #- '{header,effective_date}'
from mistaken m where v.id = m.id;
-- The day it was issued is the title block's, whatever the profile made of the list.
update document_profiles p set profile = jsonb_set(p.profile, '{dates,issued,value}', to_jsonb(v.issued_date::text))
from document_versions v
where v.id = p.version_id and v.issued_date is not null and v.meta -> 'header' ? 'rule_no'
  and p.profile -> 'dates' -> 'issued' ->> 'value' is distinct from v.issued_date::text
  and p.profile -> 'dates' ? 'issued';
