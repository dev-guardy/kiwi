-- A note that names a section by its heading said the citation written into the heading too ("[@seg_…]").
update revisions set note = regexp_replace(note, '\s*\[@[a-z0-9_]+\]', '', 'g') where note like '%[@%';
