-- What supports each claim of a page, and which mentions of a concept in other material were
-- judged to be about it (compile/claims.ts, compile/mention-gate.ts).

-- The words of a passage that support a line, as the verifier quoted them and the code found
-- them in the passage. Keyed by the line's wording (compile/human.ts lineKey) and the passage,
-- not by revision: a passage is immutable and so is the wording, so what supports the one in the
-- other holds in every revision, proposal and amendment that carries the line unchanged. A line
-- reworded, or written by a person, has no row until a verifier has quoted for it.
create table if not exists claim_support (
  claim_key      text not null,
  segment_id     text not null references segments(id) on delete cascade,
  -- The exact words, one entry per excerpt: [{ "quote": "...", "start": 12, "end": 40 }].
  -- start/end are character offsets into segments.text; absent when the words were found only
  -- in what the verifier was shown of the passage (its label, a picture's reading).
  quotes         jsonb not null default '[]',
  -- fact | opinion | forecast | synthesis | unconfirmed: what the line states, as the verifier read it.
  kind           text not null,
  verdict        text not null check (verdict in ('ok', 'cite', 'fix')),
  model          text,
  prompt_version text not null,
  created_at     timestamptz not null default now(),
  primary key (claim_key, segment_id)
);
create index if not exists claim_support_segment on claim_support (segment_id);

-- A passage of one subject that names a concept of another becomes the concept's evidence only
-- when a model, shown the passage and what the concept is, says it is about the concept. The
-- verdict is kept by what the model was shown, so the same question is never asked twice.
create table if not exists mention_judgements (
  topic_id    text not null references topics(id) on delete cascade,
  segment_id  text not null references segments(id) on delete cascade,
  input_hash  text not null,
  about       boolean not null,
  why         text not null default '',
  model       text,
  created_at  timestamptz not null default now(),
  primary key (topic_id, segment_id, input_hash)
);
