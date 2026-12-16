--
-- PostgreSQL database dump
--



SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: pg_trgm; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;


--
-- Name: EXTENSION pg_trgm; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION pg_trgm IS 'text similarity measurement and index searching based on trigrams';


--
-- Name: coverage_stale_for_edition(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.coverage_stale_for_edition() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
  insert into document_coverage (document_id) values (new.id)
  on conflict (document_id) do update set stale = true, marks = document_coverage.marks + 1;
  return null;
end $$;


--
-- Name: coverage_stale_for_page(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.coverage_stale_for_page() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
  insert into document_coverage (document_id)
  select x.d from (
    select distinct unnest(r.evidence_document_ids) as d from revisions r
    where r.id = new.current_revision_id or (tg_op = 'UPDATE' and r.id = old.current_revision_id)
  ) x join documents d on d.id = x.d
  order by x.d
  on conflict (document_id) do update set stale = true, marks = document_coverage.marks + 1;
  return null;
end $$;


--
-- Name: document_versions_intake_fixed(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.document_versions_intake_fixed() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
  if old.intake is not null and new.intake is distinct from old.intake then
    raise exception 'document_versions.intake is kept as the file was taken in and cannot be changed';
  end if;
  return new;
end $$;


--
-- Name: passage_now(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.passage_now(id text) RETURNS text
    LANGUAGE sql STABLE
    AS $$
  select coalesce(
    (select p.successor_id from passage_successors p
     where p.segment_id = id and not exists (select 1 from version_segments v where v.segment_id = id)),
    id)
$$;


--
-- Name: version_segments_page_label(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.version_segments_page_label() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
  if new.page_start is not null then
    new.page_label := (select v.page_labels[new.page_start] from document_versions v where v.id = new.version_id);
  else
    new.page_label := null;
  end if;
  return new;
end $$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: access_changes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.access_changes (
    id bigint NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    actor_id text,
    actor_login text NOT NULL,
    action text NOT NULL,
    subject_type text NOT NULL,
    subject_id text NOT NULL,
    subject_name text DEFAULT ''::text NOT NULL,
    own boolean DEFAULT false NOT NULL,
    before jsonb,
    after jsonb,
    CONSTRAINT access_changes_subject_type_check CHECK ((subject_type = ANY (ARRAY['user'::text, 'group'::text, 'collection'::text])))
);


--
-- Name: access_changes_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.access_changes ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.access_changes_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: agent_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.agent_events (
    id bigint NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    agent_id text NOT NULL,
    verb text NOT NULL,
    subject_type text,
    subject_id text,
    subject_title text,
    required_audiences text[] DEFAULT '{}'::text[] NOT NULL,
    level integer DEFAULT 0 NOT NULL,
    facts jsonb,
    profile_id text
);


--
-- Name: agent_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.agent_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: agent_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.agent_events_id_seq OWNED BY public.agent_events.id;


--
-- Name: agent_memory; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.agent_memory (
    id bigint NOT NULL,
    profile_id text NOT NULL,
    kind text NOT NULL,
    topic_id text,
    proposal_id text,
    claim_key text,
    segment_ids text[] DEFAULT '{}'::text[] NOT NULL,
    document_ids text[] DEFAULT '{}'::text[] NOT NULL,
    note text DEFAULT ''::text NOT NULL,
    data jsonb DEFAULT '{}'::jsonb NOT NULL,
    source text NOT NULL,
    task_id bigint,
    required_audiences text[] DEFAULT '{}'::text[] NOT NULL,
    level integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    resolved_at timestamp with time zone,
    CONSTRAINT agent_memory_kind_check CHECK ((kind = ANY (ARRAY['checked'::text, 'hypothesis'::text, 'unfinished'::text, 'rejected'::text, 'recheck'::text])))
);


--
-- Name: agent_memory_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.agent_memory ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.agent_memory_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: agent_trials; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.agent_trials (
    id text NOT NULL,
    sample jsonb NOT NULL,
    profile_ids text[] NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    results jsonb DEFAULT '[]'::jsonb NOT NULL,
    estimate jsonb DEFAULT '{}'::jsonb NOT NULL,
    error text,
    required_audiences text[] DEFAULT '{}'::text[] NOT NULL,
    level integer DEFAULT 0 NOT NULL,
    task_id bigint,
    by_user text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    finished_at timestamp with time zone,
    CONSTRAINT agent_trials_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'running'::text, 'done'::text, 'failed'::text])))
);


--
-- Name: agents; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.agents (
    id text NOT NULL,
    seat integer NOT NULL,
    name text NOT NULL,
    look jsonb NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    worker text,
    beat timestamp with time zone,
    state text DEFAULT 'idle'::text NOT NULL,
    task_id bigint,
    subject_type text,
    subject_id text,
    subject_title text,
    required_audiences text[] DEFAULT '{}'::text[] NOT NULL,
    level integer DEFAULT 0 NOT NULL,
    progress_done integer,
    progress_total integer,
    since timestamp with time zone DEFAULT now() NOT NULL,
    done_day date,
    done_count integer DEFAULT 0 NOT NULL,
    named_by text
);


--
-- Name: article_names; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.article_names (
    article_id text NOT NULL,
    name text NOT NULL,
    norm text NOT NULL,
    kind text NOT NULL
);


--
-- Name: articles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.articles (
    id text NOT NULL,
    topic_id text NOT NULL,
    variant_key text NOT NULL,
    required_audiences text[] NOT NULL,
    level integer DEFAULT 0 NOT NULL,
    title text NOT NULL,
    title_norm text NOT NULL,
    summary text DEFAULT ''::text NOT NULL,
    current_revision_id text,
    status text DEFAULT 'published'::text NOT NULL,
    quality jsonb DEFAULT '{}'::jsonb NOT NULL,
    inlinks integer DEFAULT 0 NOT NULL,
    views integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    ai_mode text,
    ai_mode_by text,
    ai_mode_at timestamp with time zone,
    ai_held jsonb DEFAULT '[]'::jsonb NOT NULL,
    CONSTRAINT articles_ai_mode_check CHECK ((ai_mode = ANY (ARRAY['auto'::text, 'review'::text, 'locked'::text])))
);


--
-- Name: audiences; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.audiences (
    id text NOT NULL,
    key text NOT NULL,
    name text NOT NULL,
    principals text[] NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: citations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.citations (
    revision_id text NOT NULL,
    segment_id text NOT NULL,
    uses integer DEFAULT 1 NOT NULL
);


--
-- Name: claim_support; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.claim_support (
    claim_key text NOT NULL,
    segment_id text NOT NULL,
    quotes jsonb DEFAULT '[]'::jsonb NOT NULL,
    kind text NOT NULL,
    verdict text NOT NULL,
    model text,
    prompt_version text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT claim_support_verdict_check CHECK ((verdict = ANY (ARRAY['ok'::text, 'cite'::text, 'fix'::text])))
);


--
-- Name: click_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.click_log (
    id bigint NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    search_id bigint,
    user_id text,
    target text NOT NULL,
    "position" integer NOT NULL
);


--
-- Name: click_log_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.click_log ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.click_log_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: collections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.collections (
    id text NOT NULL,
    name text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    audience_id text NOT NULL,
    level integer DEFAULT 0 NOT NULL,
    authority integer DEFAULT 50 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    ai_publish text,
    CONSTRAINT collections_ai_publish_check CHECK ((ai_publish = ANY (ARRAY['auto'::text, 'review'::text])))
);


--
-- Name: concept_twins; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.concept_twins (
    a_id text NOT NULL,
    b_id text NOT NULL,
    shared integer DEFAULT 0 NOT NULL,
    name_similarity real DEFAULT 0 NOT NULL,
    status text DEFAULT 'suggested'::text NOT NULL,
    profile_id text,
    profile_version integer,
    task_id bigint,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    decided_at timestamp with time zone,
    decided_by text,
    CONSTRAINT concept_twins_status_check CHECK ((status = ANY (ARRAY['suggested'::text, 'merged'::text, 'dismissed'::text])))
);


--
-- Name: coverage_history; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.coverage_history (
    day date NOT NULL,
    documents integer NOT NULL,
    passages integer NOT NULL,
    cited integer NOT NULL,
    lines integer NOT NULL,
    carried integer NOT NULL,
    table_rows integer NOT NULL,
    table_rows_carried integer NOT NULL,
    figures integer NOT NULL,
    figures_carried integer NOT NULL,
    shown_lines integer DEFAULT 0 NOT NULL
);


--
-- Name: demand_terms; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.demand_terms (
    q_norm text NOT NULL,
    q text NOT NULL,
    searches integer NOT NULL,
    outcome text NOT NULL,
    topic_id text,
    decided_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: disagreement_reviews; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.disagreement_reviews (
    key text NOT NULL,
    status text NOT NULL,
    note text DEFAULT ''::text NOT NULL,
    reviewed_by text,
    reviewed_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: discovery_rounds; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.discovery_rounds (
    id text NOT NULL,
    seed text NOT NULL,
    params jsonb NOT NULL,
    looked jsonb DEFAULT '{}'::jsonb NOT NULL,
    candidates integer DEFAULT 0 NOT NULL,
    asked integer DEFAULT 0 NOT NULL,
    outcome jsonb DEFAULT '{}'::jsonb NOT NULL,
    task_id bigint,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    ended_at timestamp with time zone
);


--
-- Name: discovery_seeds; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.discovery_seeds (
    seed text NOT NULL,
    start text NOT NULL,
    seeded_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: document_coverage; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.document_coverage (
    document_id text NOT NULL,
    version_id text,
    passages integer DEFAULT 0 NOT NULL,
    cited integer DEFAULT 0 NOT NULL,
    lines integer DEFAULT 0 NOT NULL,
    carried integer DEFAULT 0 NOT NULL,
    table_rows integer DEFAULT 0 NOT NULL,
    table_rows_carried integer DEFAULT 0 NOT NULL,
    figures integer DEFAULT 0 NOT NULL,
    figures_carried integer DEFAULT 0 NOT NULL,
    shown_lines integer DEFAULT 0 NOT NULL,
    aside integer DEFAULT 0 NOT NULL,
    held_tokens integer DEFAULT 0 NOT NULL,
    section_pages integer DEFAULT 0 NOT NULL,
    oversized_pages integer DEFAULT 0 NOT NULL,
    "least" jsonb DEFAULT '[]'::jsonb NOT NULL,
    stale boolean DEFAULT true NOT NULL,
    marks bigint DEFAULT 0 NOT NULL,
    measured_at timestamp with time zone,
    tried_basis text,
    tried_action text,
    tried_at timestamp with time zone,
    tries integer DEFAULT 0 NOT NULL
);


--
-- Name: document_memos; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.document_memos (
    version_id text NOT NULL,
    document_id text NOT NULL,
    recipe text NOT NULL,
    status text DEFAULT 'done'::text NOT NULL,
    error text,
    memo jsonb DEFAULT '{}'::jsonb NOT NULL,
    windows jsonb DEFAULT '[]'::jsonb NOT NULL,
    stats jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: document_overrides; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.document_overrides (
    document_id text NOT NULL,
    field text NOT NULL,
    value jsonb NOT NULL,
    set_by text,
    note text DEFAULT ''::text NOT NULL,
    set_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT document_overrides_field_check CHECK ((field = ANY (ARRAY['title'::text, 'issuer'::text, 'authors'::text, 'issued'::text, 'effective'::text, 'as_of'::text, 'subject'::text, 'kinds'::text])))
);


--
-- Name: document_profiles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.document_profiles (
    version_id text NOT NULL,
    profile jsonb NOT NULL,
    kinds text[] DEFAULT '{}'::text[] NOT NULL,
    terms text[] DEFAULT '{}'::text[] NOT NULL,
    input_hash text NOT NULL,
    prompt_version text NOT NULL,
    model text,
    cost_usd numeric(12,6) DEFAULT 0 NOT NULL,
    prompt_tokens integer DEFAULT 0 NOT NULL,
    completion_tokens integer DEFAULT 0 NOT NULL,
    dropped jsonb DEFAULT '[]'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: document_relations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.document_relations (
    id text NOT NULL,
    from_document_id text NOT NULL,
    to_document_id text NOT NULL,
    from_version_id text,
    to_version_id text,
    kind text NOT NULL,
    status text NOT NULL,
    confidence real,
    evidence jsonb DEFAULT '{}'::jsonb NOT NULL,
    decided_by text NOT NULL,
    decided_by_user text,
    note text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT document_relations_check CHECK ((from_document_id <> to_document_id)),
    CONSTRAINT document_relations_decided_by_check CHECK ((decided_by = ANY (ARRAY['rule'::text, 'model'::text, 'person'::text]))),
    CONSTRAINT document_relations_kind_check CHECK ((kind = ANY (ARRAY['duplicate'::text, 'revision_of'::text, 'series_next'::text, 'same_subject'::text, 'corrects'::text, 'retracts'::text, 'supersedes'::text, 'translation_of'::text]))),
    CONSTRAINT document_relations_status_check CHECK ((status = ANY (ARRAY['confirmed'::text, 'uncertain'::text, 'rejected'::text])))
);


--
-- Name: document_usage; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.document_usage (
    days integer NOT NULL,
    document_id text NOT NULL,
    pages integer DEFAULT 0 NOT NULL,
    citations integer DEFAULT 0 NOT NULL,
    views integer DEFAULT 0 NOT NULL,
    downloads integer DEFAULT 0 NOT NULL,
    answers integer DEFAULT 0 NOT NULL,
    agent integer DEFAULT 0 NOT NULL,
    clicks integer DEFAULT 0 NOT NULL,
    via_pages integer DEFAULT 0 NOT NULL,
    total integer DEFAULT 0 NOT NULL,
    last_used date,
    via_views integer DEFAULT 0 NOT NULL,
    via_answers integer DEFAULT 0 NOT NULL,
    via_agent integer DEFAULT 0 NOT NULL
);


--
-- Name: document_usage_counted; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.document_usage_counted (
    days integer NOT NULL,
    counted_at timestamp with time zone NOT NULL
);


--
-- Name: document_versions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.document_versions (
    id text NOT NULL,
    document_id text,
    collection_id text NOT NULL,
    filename text NOT NULL,
    format text NOT NULL,
    bytes bigint NOT NULL,
    sha256 text NOT NULL,
    storage_key text NOT NULL,
    status text DEFAULT 'uploaded'::text NOT NULL,
    error text,
    title text,
    meta jsonb DEFAULT '{}'::jsonb NOT NULL,
    effective_date date,
    issued_date date,
    revision_kind text,
    version_seq integer,
    page_count integer,
    segment_count integer,
    token_count integer,
    uploaded_by text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    parsed_at timestamp with time zone,
    linked_at timestamp with time zone,
    first_linked_at timestamp with time zone,
    extraction jsonb,
    intake jsonb,
    page_labels text[],
    placed_by text,
    placed_at timestamp with time zone
);


--
-- Name: documents; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.documents (
    id text NOT NULL,
    collection_id text NOT NULL,
    title text NOT NULL,
    title_norm text NOT NULL,
    doc_type text DEFAULT 'document'::text NOT NULL,
    issuer text,
    rule_no text,
    authority integer DEFAULT 50 NOT NULL,
    audience_id text NOT NULL,
    level integer DEFAULT 0 NOT NULL,
    current_version_id text,
    meta jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: editor_profile_history; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.editor_profile_history (
    id bigint NOT NULL,
    profile_id text NOT NULL,
    version integer NOT NULL,
    action text NOT NULL,
    changed text[] DEFAULT '{}'::text[] NOT NULL,
    snapshot jsonb NOT NULL,
    by_user text,
    by_name text,
    at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: editor_profile_history_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.editor_profile_history ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.editor_profile_history_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: editor_profiles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.editor_profiles (
    id text NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    name text NOT NULL,
    icon text DEFAULT 'pen'::text NOT NULL,
    intro text DEFAULT ''::text NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    pause_mode text DEFAULT 'after_task'::text NOT NULL,
    preset text,
    is_default boolean DEFAULT false NOT NULL,
    roles text[] DEFAULT '{write}'::text[] NOT NULL,
    dispositions jsonb DEFAULT '{}'::jsonb NOT NULL,
    scope jsonb DEFAULT '{}'::jsonb NOT NULL,
    model text,
    tools jsonb DEFAULT '{}'::jsonb NOT NULL,
    limits jsonb DEFAULT '{}'::jsonb NOT NULL,
    memory jsonb DEFAULT '{}'::jsonb NOT NULL,
    hours jsonb,
    style_note text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by text,
    CONSTRAINT editor_profiles_pause_mode_check CHECK ((pause_mode = ANY (ARRAY['now'::text, 'after_task'::text]))),
    CONSTRAINT editor_profiles_status_check CHECK ((status = ANY (ARRAY['active'::text, 'paused'::text, 'archived'::text])))
);


--
-- Name: editorial_decisions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.editorial_decisions (
    id text NOT NULL,
    round_id text,
    candidate_key text NOT NULL,
    fingerprint text NOT NULL,
    raised jsonb DEFAULT '[]'::jsonb NOT NULL,
    params jsonb DEFAULT '{}'::jsonb NOT NULL,
    documents text[] DEFAULT '{}'::text[] NOT NULL,
    segments text[] DEFAULT '{}'::text[] NOT NULL,
    pages text[] DEFAULT '{}'::text[] NOT NULL,
    versions text[] DEFAULT '{}'::text[] NOT NULL,
    revisions text[] DEFAULT '{}'::text[] NOT NULL,
    action text NOT NULL,
    page_kind text,
    title text,
    subject text DEFAULT ''::text NOT NULL,
    reason text DEFAULT ''::text NOT NULL,
    answers jsonb DEFAULT '{}'::jsonb NOT NULL,
    chosen_segments text[] DEFAULT '{}'::text[] NOT NULL,
    chosen_documents text[] DEFAULT '{}'::text[] NOT NULL,
    targets text[] DEFAULT '{}'::text[] NOT NULL,
    independent_sources integer DEFAULT 0 NOT NULL,
    status text NOT NULL,
    refusal text,
    decided_by text,
    decided_at timestamp with time zone,
    topic_id text,
    model text,
    task_id bigint,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT editorial_decisions_action_check CHECK ((action = ANY (ARRAY['new_page'::text, 'extend'::text, 'dated_section'::text, 'link'::text, 'merge'::text, 'hold'::text, 'fold'::text]))),
    CONSTRAINT editorial_decisions_status_check CHECK ((status = ANY (ARRAY['applied'::text, 'held'::text, 'refused'::text, 'proposed'::text, 'accepted'::text, 'dismissed'::text])))
);


--
-- Name: embedding_cache; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.embedding_cache (
    hash text NOT NULL,
    model text NOT NULL,
    vec bytea NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.events (
    id bigint NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    kind text NOT NULL,
    actor text NOT NULL,
    subject_type text NOT NULL,
    subject_id text NOT NULL,
    title text DEFAULT ''::text NOT NULL,
    data jsonb DEFAULT '{}'::jsonb NOT NULL,
    required_audiences text[] DEFAULT '{}'::text[] NOT NULL,
    level integer DEFAULT 0 NOT NULL
);


--
-- Name: events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.events ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: group_members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.group_members (
    group_id text NOT NULL,
    user_id text NOT NULL
);


--
-- Name: groups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.groups (
    id text NOT NULL,
    key text NOT NULL,
    name text NOT NULL,
    origin text DEFAULT 'local'::text NOT NULL
);


--
-- Name: job_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.job_state (
    name text NOT NULL,
    state jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: links; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.links (
    from_article_id text NOT NULL,
    target_norm text NOT NULL,
    target_text text NOT NULL,
    to_topic_id text
);


--
-- Name: llm_calls; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.llm_calls (
    id bigint NOT NULL,
    task_id bigint,
    purpose text NOT NULL,
    model text NOT NULL,
    prompt_tokens integer DEFAULT 0 NOT NULL,
    completion_tokens integer DEFAULT 0 NOT NULL,
    cost_usd numeric(12,6),
    latency_ms integer DEFAULT 0 NOT NULL,
    ok boolean DEFAULT true NOT NULL,
    error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    cached_tokens integer DEFAULT 0 NOT NULL,
    profile_id text,
    usage_reported boolean DEFAULT true NOT NULL
);


--
-- Name: llm_calls_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.llm_calls ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.llm_calls_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: media; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.media (
    id text NOT NULL,
    mime text NOT NULL,
    bytes integer NOT NULL,
    width integer NOT NULL,
    height integer NOT NULL,
    storage_key text NOT NULL,
    reading jsonb,
    read_model text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: mention_judgements; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mention_judgements (
    topic_id text NOT NULL,
    segment_id text NOT NULL,
    input_hash text NOT NULL,
    about boolean NOT NULL,
    why text DEFAULT ''::text NOT NULL,
    model text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: oidc_logins; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.oidc_logins (
    id text NOT NULL,
    nonce text NOT NULL,
    verifier text NOT NULL,
    redirect_url text NOT NULL,
    next text NOT NULL,
    expires_at timestamp with time zone NOT NULL
);


--
-- Name: passage_quality; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.passage_quality (
    version_id text NOT NULL,
    ordinal integer NOT NULL,
    flags text[] NOT NULL,
    detail jsonb DEFAULT '{}'::jsonb NOT NULL
);


--
-- Name: passage_successors; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.passage_successors (
    segment_id text NOT NULL,
    successor_id text NOT NULL,
    version_id text NOT NULL,
    share real NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: pins; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pins (
    id text NOT NULL,
    topic_id text NOT NULL,
    kind text NOT NULL,
    body text NOT NULL,
    anchor text,
    author text NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    required_audiences text[] DEFAULT '{}'::text[] NOT NULL,
    level integer DEFAULT 0 NOT NULL
);


--
-- Name: plan_decisions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.plan_decisions (
    id bigint NOT NULL,
    document_id text NOT NULL,
    version_id text NOT NULL,
    task_id bigint,
    rule text NOT NULL,
    title text NOT NULL,
    summary text DEFAULT ''::text NOT NULL,
    segments text[] DEFAULT '{}'::text[] NOT NULL,
    tokens integer DEFAULT 0 NOT NULL,
    page boolean NOT NULL,
    why text NOT NULL,
    reason text DEFAULT ''::text NOT NULL,
    topic_id text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT plan_decisions_why_check CHECK ((why = ANY (ARRAY['page'::text, 'needed'::text, 'aside'::text, 'untrusted'::text, 'overview'::text, 'short'::text, 'whole'::text])))
);


--
-- Name: plan_decisions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.plan_decisions ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.plan_decisions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: popularity; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.popularity (
    subject_type text NOT NULL,
    subject_id text NOT NULL,
    weight double precision DEFAULT 0 NOT NULL,
    touched date DEFAULT CURRENT_DATE NOT NULL
);


--
-- Name: profile_spend_hourly; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.profile_spend_hourly (
    profile_id text NOT NULL,
    hour timestamp with time zone NOT NULL,
    tokens bigint DEFAULT 0 NOT NULL,
    calls integer DEFAULT 0 NOT NULL
);


--
-- Name: proposal_reviews; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.proposal_reviews (
    id text NOT NULL,
    proposal_id text NOT NULL,
    topic_id text NOT NULL,
    round integer DEFAULT 1 NOT NULL,
    reviewer_profile_id text,
    reviewer_version integer,
    reviewer_model text,
    author_profile_id text,
    same_model boolean DEFAULT false NOT NULL,
    same_sources boolean DEFAULT true NOT NULL,
    outcome text NOT NULL,
    stopped text,
    items jsonb DEFAULT '[]'::jsonb NOT NULL,
    stats jsonb DEFAULT '{}'::jsonb NOT NULL,
    required_audiences text[] DEFAULT '{}'::text[] NOT NULL,
    level integer DEFAULT 0 NOT NULL,
    task_id bigint,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: proposals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.proposals (
    id text NOT NULL,
    topic_id text NOT NULL,
    variant_key text NOT NULL,
    article_id text,
    base_revision_id text,
    status text DEFAULT 'pending'::text NOT NULL,
    title text NOT NULL,
    summary text DEFAULT ''::text NOT NULL,
    body text NOT NULL,
    meta jsonb DEFAULT '{}'::jsonb NOT NULL,
    evidence_segment_ids text[] DEFAULT '{}'::text[] NOT NULL,
    evidence_document_ids text[] DEFAULT '{}'::text[] NOT NULL,
    required_audiences text[] NOT NULL,
    level integer DEFAULT 0 NOT NULL,
    page_status text DEFAULT 'published'::text NOT NULL,
    links jsonb DEFAULT '[]'::jsonb NOT NULL,
    aliases text[] DEFAULT '{}'::text[] NOT NULL,
    change_kind text NOT NULL,
    note text DEFAULT ''::text NOT NULL,
    author_id text,
    author_name text,
    model text,
    stats jsonb DEFAULT '{}'::jsonb NOT NULL,
    input_hash text NOT NULL,
    input_hashes text[] DEFAULT '{}'::text[] NOT NULL,
    fingerprint text NOT NULL,
    reasons jsonb DEFAULT '[]'::jsonb NOT NULL,
    sources jsonb DEFAULT '[]'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    decided_by text,
    decided_by_name text,
    decided_at timestamp with time zone,
    decision_note text DEFAULT ''::text NOT NULL,
    revision_id text,
    review_stage text DEFAULT 'none'::text NOT NULL,
    review_rounds integer DEFAULT 0 NOT NULL,
    author_profile_id text,
    author_profile_version integer,
    importance jsonb DEFAULT '[]'::jsonb NOT NULL,
    decided_by_profile text,
    decided_by_profile_version integer,
    CONSTRAINT proposals_review_stage_check CHECK ((review_stage = ANY (ARRAY['none'::text, 'in_review'::text, 'reviewed'::text, 'held'::text]))),
    CONSTRAINT proposals_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text, 'superseded'::text, 'outdated'::text])))
);


--
-- Name: query_clicks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.query_clicks (
    q_norm text NOT NULL,
    subject_type text NOT NULL,
    subject_id text NOT NULL,
    weight double precision DEFAULT 0 NOT NULL,
    touched date DEFAULT CURRENT_DATE NOT NULL
);


--
-- Name: relation_judgements; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.relation_judgements (
    pair_key text NOT NULL,
    input_hash text NOT NULL,
    verdict jsonb NOT NULL,
    model text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: removed_files; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.removed_files (
    collection_id text NOT NULL,
    sha256 text NOT NULL,
    filename text NOT NULL,
    removed_by text,
    removed_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: revisions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.revisions (
    id text NOT NULL,
    article_id text NOT NULL,
    seq integer NOT NULL,
    title text NOT NULL,
    summary text DEFAULT ''::text NOT NULL,
    body text NOT NULL,
    meta jsonb DEFAULT '{}'::jsonb NOT NULL,
    evidence_segment_ids text[] DEFAULT '{}'::text[] NOT NULL,
    evidence_document_ids text[] DEFAULT '{}'::text[] NOT NULL,
    required_audiences text[] NOT NULL,
    level integer DEFAULT 0 NOT NULL,
    input_hash text NOT NULL,
    change_kind text NOT NULL,
    note text DEFAULT ''::text NOT NULL,
    author text NOT NULL,
    model text,
    stats jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    author_type text DEFAULT 'agent'::text NOT NULL,
    author_id text,
    author_name text,
    CONSTRAINT revisions_author_type_check CHECK ((author_type = ANY (ARRAY['agent'::text, 'user'::text, 'system'::text])))
);


--
-- Name: schema_migrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.schema_migrations (
    name text NOT NULL,
    applied_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: search_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.search_log (
    id bigint NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    user_id text,
    q text NOT NULL,
    q_norm text NOT NULL,
    vertical text DEFAULT 'all'::text NOT NULL,
    n_results integer DEFAULT 0 NOT NULL,
    top_score real,
    took_ms integer DEFAULT 0 NOT NULL,
    via text DEFAULT 'web'::text NOT NULL
);


--
-- Name: search_log_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.search_log ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.search_log_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: section_locks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.section_locks (
    article_id text NOT NULL,
    key text NOT NULL,
    heading text NOT NULL,
    reason text DEFAULT ''::text NOT NULL,
    locked_by text,
    locked_by_name text,
    locked_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: segments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.segments (
    id text NOT NULL,
    document_id text NOT NULL,
    norm_hash text NOT NULL,
    kind text NOT NULL,
    label text NOT NULL,
    path text[] DEFAULT '{}'::text[] NOT NULL,
    text text NOT NULL,
    tokens integer NOT NULL,
    material boolean DEFAULT true NOT NULL,
    created_version_id text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    media_id text
);


--
-- Name: sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sessions (
    id text NOT NULL,
    user_id text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL
);


--
-- Name: settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.settings (
    key text NOT NULL,
    value jsonb NOT NULL,
    updated_by text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: settings_changes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.settings_changes (
    id bigint NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    key text NOT NULL,
    actor_id text,
    actor_login text,
    actor_name text,
    before jsonb,
    after jsonb,
    redacted boolean DEFAULT false NOT NULL
);


--
-- Name: settings_changes_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.settings_changes ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.settings_changes_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: spend_hourly; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.spend_hourly (
    hour timestamp with time zone NOT NULL,
    tokens bigint DEFAULT 0 NOT NULL
);


--
-- Name: task_totals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.task_totals (
    kind text NOT NULL,
    done bigint DEFAULT 0 NOT NULL
);


--
-- Name: tasks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tasks (
    id bigint NOT NULL,
    kind text NOT NULL,
    key text NOT NULL,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    priority integer DEFAULT 100 NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    max_attempts integer DEFAULT 3 NOT NULL,
    run_after timestamp with time zone DEFAULT now() NOT NULL,
    locked_by text,
    locked_at timestamp with time zone,
    last_error text,
    result jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    started_at timestamp with time zone,
    finished_at timestamp with time zone,
    agent_id text,
    ordered_by text,
    ordered_at timestamp with time zone,
    turn integer DEFAULT 0 NOT NULL,
    scope text,
    lane text GENERATED ALWAYS AS (
CASE kind
    WHEN 'parse'::text THEN 'intake'::text
    WHEN 'plan'::text THEN 'model'::text
    WHEN 'write'::text THEN 'model'::text
    WHEN 'profile'::text THEN 'model'::text
    WHEN 'relate'::text THEN 'model'::text
    WHEN 'discover'::text THEN 'model'::text
    WHEN 'review'::text THEN 'model'::text
    WHEN 'organise'::text THEN 'model'::text
    WHEN 'trial'::text THEN 'model'::text
    WHEN 'patrol'::text THEN 'control'::text
    WHEN 'fetch'::text THEN 'web'::text
    ELSE 'light'::text
END) STORED,
    profile_id text,
    profile_version integer,
    chosen jsonb,
    for_profile text
);


--
-- Name: tasks_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.tasks ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.tasks_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: topic_evidence; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.topic_evidence (
    topic_id text NOT NULL,
    segment_id text NOT NULL,
    document_id text NOT NULL,
    origin text DEFAULT 'outline'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: topic_names; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.topic_names (
    topic_id text NOT NULL,
    name text NOT NULL,
    norm text NOT NULL,
    document_id text NOT NULL,
    added_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: topic_relations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.topic_relations (
    topic_id text NOT NULL,
    related_id text NOT NULL,
    relation text NOT NULL
);


--
-- Name: topics; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.topics (
    id text NOT NULL,
    kind text NOT NULL,
    document_id text,
    version_id text,
    name text NOT NULL,
    name_norm text NOT NULL,
    descriptor text DEFAULT ''::text NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    merged_into text,
    dirty boolean DEFAULT true NOT NULL,
    dirty_reasons jsonb DEFAULT '[]'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    written_documents integer DEFAULT 0 NOT NULL,
    held_at timestamp with time zone,
    page_kind text
);


--
-- Name: usage_daily; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.usage_daily (
    subject_type text NOT NULL,
    subject_id text NOT NULL,
    kind text NOT NULL,
    day date NOT NULL,
    n integer DEFAULT 0 NOT NULL
);


--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    id text NOT NULL,
    login text NOT NULL,
    name text NOT NULL,
    password_hash text NOT NULL,
    clearance integer DEFAULT 0 NOT NULL,
    is_admin boolean DEFAULT false NOT NULL,
    disabled boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    oidc_issuer text,
    oidc_sub text
);


--
-- Name: version_drafts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.version_drafts (
    version_id text NOT NULL,
    segments jsonb NOT NULL,
    outline jsonb
);


--
-- Name: version_removed; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.version_removed (
    version_id text NOT NULL,
    segment_id text NOT NULL
);


--
-- Name: version_segments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.version_segments (
    version_id text NOT NULL,
    ordinal integer NOT NULL,
    segment_id text NOT NULL,
    key text NOT NULL,
    label text NOT NULL,
    path text[] DEFAULT '{}'::text[] NOT NULL,
    page_start integer,
    page_end integer,
    prev_segment_id text,
    change text DEFAULT 'added'::text NOT NULL,
    similarity real,
    page_label text
);


--
-- Name: visit_salts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.visit_salts (
    day date NOT NULL,
    salt bytea NOT NULL
);


--
-- Name: visits_seen; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.visits_seen (
    day date NOT NULL,
    key text NOT NULL,
    visitor bytea NOT NULL
);


--
-- Name: web_host_leases; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.web_host_leases (
    host text NOT NULL,
    page_id text NOT NULL,
    until timestamp with time zone NOT NULL
);


--
-- Name: web_hosts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.web_hosts (
    host text NOT NULL,
    next_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: web_pages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.web_pages (
    id text NOT NULL,
    collection_id text NOT NULL,
    source_id text,
    url text NOT NULL,
    aliases text[] DEFAULT '{}'::text[] NOT NULL,
    depth integer DEFAULT 0 NOT NULL,
    found_from text,
    added_by text,
    state text DEFAULT 'queued'::text NOT NULL,
    reason text,
    detail text,
    http_status integer,
    final_url text,
    etag text,
    last_modified text,
    sha256 text,
    version_id text,
    misses integer DEFAULT 0 NOT NULL,
    fetches integer DEFAULT 0 NOT NULL,
    slot_at timestamp with time zone,
    run_id text,
    checked_run text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    first_fetched_at timestamp with time zone,
    last_checked_at timestamp with time zone,
    last_changed_at timestamp with time zone,
    gone_at timestamp with time zone,
    CONSTRAINT web_pages_state_check CHECK ((state = ANY (ARRAY['queued'::text, 'fetched'::text, 'unchanged'::text, 'skipped'::text, 'failed'::text, 'gone'::text])))
);


--
-- Name: web_robots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.web_robots (
    origin text NOT NULL,
    status integer,
    body text,
    fetched_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: web_sources; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.web_sources (
    id text NOT NULL,
    collection_id text NOT NULL,
    name text NOT NULL,
    origins text[] NOT NULL,
    path_prefixes text[] DEFAULT '{/}'::text[] NOT NULL,
    start_urls text[] NOT NULL,
    mode text DEFAULT 'pages'::text NOT NULL,
    max_depth integer DEFAULT 1 NOT NULL,
    max_pages integer DEFAULT 50 NOT NULL,
    max_bytes integer DEFAULT 10485760 NOT NULL,
    per_minute integer DEFAULT 12 NOT NULL,
    recheck_hours integer,
    enabled boolean DEFAULT true NOT NULL,
    created_by text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    last_run_id text,
    last_run_at timestamp with time zone,
    next_run_at timestamp with time zone,
    CONSTRAINT web_sources_max_bytes_check CHECK (((max_bytes >= 1024) AND (max_bytes <= 1073741824))),
    CONSTRAINT web_sources_max_depth_check CHECK (((max_depth >= 0) AND (max_depth <= 10))),
    CONSTRAINT web_sources_max_pages_check CHECK (((max_pages >= 1) AND (max_pages <= 10000))),
    CONSTRAINT web_sources_mode_check CHECK ((mode = ANY (ARRAY['pages'::text, 'follow'::text]))),
    CONSTRAINT web_sources_per_minute_check CHECK (((per_minute >= 1) AND (per_minute <= 600))),
    CONSTRAINT web_sources_recheck_hours_check CHECK (((recheck_hours IS NULL) OR ((recheck_hours >= 1) AND (recheck_hours <= 8760))))
);


--
-- Name: worker_beats; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.worker_beats (
    worker text NOT NULL,
    beat timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: agent_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_events ALTER COLUMN id SET DEFAULT nextval('public.agent_events_id_seq'::regclass);


--
-- Data for Name: article_names; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.article_names VALUES
	('art_xtb92vyq789rywvf', '공유 전동킥보드 관리 실무회의 결과', '공유전동킥보드관리실무회의결과', 'title'),
	('art_3xrvg8g0b464e63n', '하천 산책로 공유 전동킥보드 즉시 견인 구간 지정 공고', '하천산책로공유전동킥보드즉시견인구간지정공고', 'title'),
	('art_n4pj7pe0hx3erbnv', 'Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500', 'quillonmobilityforecastcutdowngradetoholdtargetpricekrw41500', 'title'),
	('art_vwxe9gwh0x2zhgfz', '가람 모빌리티 소식 제1호 정정 안내', '가람모빌리티소식제1호정정안내', 'title'),
	('art_3qab9mrhsj5fbdm6', '퀼론모빌리티: 투자의견 중립, 목표주가 39,000원', '퀼론모빌리티투자의견중립목표주가39000원', 'title'),
	('art_89mctgzr2pbd5kfa', 'Quillon Mobility quarterly figures as of 30 June 2026', 'quillonmobilityquarterlyfiguresasof30june2026', 'title'),
	('art_t05pxs21qsqrpp0t', 'Parking Compliance near E-Scooter Docks', 'parkingcompliancenearescooterdocks', 'title'),
	('art_9vnewdxxw8dfvg71', 'Quillon Mobility Operating Report, First Half 2026', 'quillonmobilityoperatingreportfirsthalf2026', 'title'),
	('art_89f6y60mtvgbwy1c', '거치대 주변 공유 전동킥보드의 주차 준수', '거치대주변공유전동킥보드의주차준수', 'title'),
	('art_039wh6n09q4333vn', '구별 견인 대수, 보관료 수입, 평균 보관 일수 (2026년 분기별)', '구별견인대수보관료수입평균보관일수2026년분기별', 'title'),
	('art_jf3nssc9z4m85spp', 'RoveDock launch in Garam City', 'rovedocklaunchingaramcity', 'title'),
	('art_bhjn5k3abznnkhx2', 'RoveDock RD-200 Docking Station Installation and Operation Manual', 'rovedockrd200dockingstationinstallationandoperationmanual', 'title'),
	('art_bhjn5k3abznnkhx2', 'RD-200', 'rd200', 'alias'),
	('art_bhjn5k3abznnkhx2', 'RD-200X', 'rd200x', 'alias'),
	('art_bhjn5k3abznnkhx2', 'RoveDock RD-200', 'rovedockrd200', 'alias'),
	('art_4qmgwq0c5t3r05x8', '퀼론모빌리티', '퀼론모빌리티', 'title'),
	('art_fg190tjth9h3ajn6', '퀼론모빌리티', '퀼론모빌리티', 'title'),
	('art_wj3cx3gdwtm7j5dg', 'Bay', 'bay', 'title'),
	('art_d5pkdp0nkcc8y7q6', 'Garam City', 'garamcity', 'title'),
	('art_d5pkdp0nkcc8y7q6', '가람시', '가람시', 'alias'),
	('art_5f44bwsvbf6946bq', 'Quillon Mobility Co., Ltd.', 'quillonmobilitycoltd', 'title'),
	('art_5f44bwsvbf6946bq', 'Quillon Mobility', 'quillonmobility', 'alias'),
	('art_5f44bwsvbf6946bq', 'Quillon', 'quillon', 'alias'),
	('art_0w2yszggya9c4fwy', '주차 금지구역', '주차금지구역', 'title'),
	('art_w4asn8bwgvveg5e0', '가람시 동부구 공유 전동킥보드 주차 운영 세칙', '가람시동부구공유전동킥보드주차운영세칙', 'title'),
	('art_tqnjzhjmqy0yq762', '가람시 동부구 공유 전동킥보드 주차 운영 세칙/2026-11-16 제15호 개정', '가람시동부구공유전동킥보드주차운영세칙/20261116제15호개정', 'title'),
	('art_85hzvjvhdkm85mh6', '가람 모빌리티 소식 제2호', '가람모빌리티소식제2호', 'title'),
	('art_ywt0kebs8k677p5d', '가람 모빌리티 소식 제1호', '가람모빌리티소식제1호', 'title'),
	('art_e9ka26a87c3h7chz', '가람시 공유 전동킥보드 주차 관리 규정/2026-09-01 제117호 개정', '가람시공유전동킥보드주차관리규정/20260901제117호개정', 'title'),
	('art_wapwyb751yrgfz4x', '가람시 공유 전동킥보드 주차 관리 규정', '가람시공유전동킥보드주차관리규정', 'title'),
	('art_3mmydk24nf8as8m6', 'Quillon Mobility 증권사 전망 변화', 'quillonmobility증권사전망변화', 'title'),
	('art_56ftn30q8gyvkjnz', 'Quillon Mobility 목표주가 및 실적 전망 변화', 'quillonmobility목표주가및실적전망변화', 'title'),
	('art_rxq8wva28sads82k', 'Quillon Mobility: initiating coverage with Buy, target price KRW 48,000', 'quillonmobilityinitiatingcoveragewithbuytargetpricekrw48000', 'title'),
	('art_2wrw9baqcyzj76nh', '견인 유예시간', '견인유예시간', 'title'),
	('art_0dptkn3h05q3va95', '견인 유예시간', '견인유예시간', 'title'),
	('art_477z1aewyjbpp949', 'RoveDock', 'rovedock', 'title'),
	('art_477z1aewyjbpp949', 'RD-200', 'rd200', 'alias'),
	('art_477z1aewyjbpp949', 'RD-200X', 'rd200x', 'alias'),
	('art_emcvcpdhpse2z68f', '공유 전동킥보드', '공유전동킥보드', 'title'),
	('art_z2jbz2s16bj70644', '공유 전동킥보드', '공유전동킥보드', 'title');


--
-- Data for Name: articles; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.articles VALUES
	('art_wj3cx3gdwtm7j5dg', 'top_d8ehsda1pzajd286', 'aud_all@0', '{aud_all}', 0, 'Bay', 'bay', 'RoveDock RD-200 Docking Station Installation and Operation Manual 2.1 Bay (Quillon Mobility Co., Ltd.)', 'rev_91b1rq5nvfv4x6gq', 'needs_review', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 1, "claims": {"dropped": 1, "untrusted": 0, "held_lines": [{"why": "number_not_cited", "line": "베이는 거치대의 주차 위치 하나이다. 각 베이는 잠금 죠, 충전 접점, 상태 표시등을 갖춘다. RD-200은 6개, RD-200X는 10개의 베이를 가진다.", "numbers": ["10"]}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 2, "verify": {"ok": 2, "fix": 1, "cite": 0, "drop": 2, "kinds": {"fact": 3}, "failed": false, "checked": 5, "linking": 0, "misread": 2, "problems": {"scope": 1, "number": 1, "not_stated": 1}, "unquoted": 0, "unverified": 0, "unsupported": 1, "cites_unquoted": 0, "completion_tokens": 612}, "patched": 0, "coverage": 1, "evidence": 2, "sections": 0, "line_gaps": [], "amendments": 0, "detail_links": 0, "lead_settled": {"left": 0, "fromBody": 1, "fromLead": 0}, "verify_notes": [{"why": "S1은 ''dock''을 말하며 ''RoveDock 거치대''는 적용 범위를 벗어나지 않음", "line": "RoveDock 거치대에서 킥보드 한 대를 주차하는 공간이다. 각 베이는 잠금 죠, 충전 접점, 상태 표시등을 갖춘다. RD-200 모델은 6개, RD-200X 모델은 10개의 베이를 제공한다.", "problem": "scope", "verdict": "fix"}, {"why": "S1에 10이 있으므로 숫자 문제 없음", "line": "베이는 거치대의 주차 위치 하나이다. 각 베이는 잠금 죠, 충전 접점, 상태 표시등을 갖춘다. RD-200은 6개, RD-200X는 10개의 베이를 가진다.", "problem": "number", "verdict": "fix"}, {"why": "근거 번호가 없고 원문에 해당 내용 없음", "line": "두 자료 사이에 내용이 다르거나 충돌하지 않는다.", "problem": "not_stated", "verdict": "drop"}], "dropped_lines": [{"why": "number", "line": "Quillon Mobility Co., Ltd.의 2026년 5월 발행 《RoveDock RD-200 Docking Station Installation and Operation Manual》은 베이의 정의와 구성 요소, 모델별 개수를 위와 같이 밝혔다.", "numbers": ["5"]}, {"why": "number", "line": "Quillon Mobility의 2026년 7월 1일 기준 《RoveDock launch in Garam City》는 베이의 작동 방식을 설명했다. 킥보드를 빈 베이로 밀어 넣으면 죠가 잠기고 대여가 종료된다. 거치대는 다음 이용자를 기다리는 동안 킥보드를 충전한다. 베이에 잠긴 킥보드는 합법적으로 주차된 것이며 견인되지 않는다.", "numbers": ["7", "1"]}], "lead_repaired": false, "thin_sections": 0, "cited_segments": 2, "prompt_version": "2026-12-13.1", "dropped_numbers": 2, "dropped_uncited": 0, "evidence_tokens": 106, "carried_sections": 0, "dropped_off_picture": 0}', 0, 0, '2026-12-14 05:17:26.755323+00', '2026-12-14 05:17:26.755323+00', NULL, NULL, NULL, '[]'),
	('art_d5pkdp0nkcc8y7q6', 'top_9fns620cfgezg7bk', 'aud_all@0', '{aud_all}', 0, 'Garam City', 'garamcity', 'Garam City는 Quillon Mobility의 RoveDock 도킹 스테이션이 설치되는 도시이며, 공유 전동킥보드 주차 규정을 개정하여 견인 유예 시간을 50분에서 35분으로 단축하고 일일 보관료를 8,000원에서 12,000원으로 인상했다. 도크 설치 시에는 시의 주차 규정을 따라야 하며, 일부 구는 별도의 규칙을 정할 수 있다. 도크 설치 후 300m 이내에서 주차 준수율이 71.2%에서 88.6%로 상승했다는 연구 결과가 있다.', 'rev_1dq75r3a4w0axnnt', 'published', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 14, "claims": {"dropped": 1, "untrusted": 0, "held_lines": [{"why": "number_not_cited", "line": "Garam City는 2026년 8월 20일 기준으로 공유 전동킥보드 주차 규정 개정안을 발표했다. 2026년 10월 1일부터 다음 사항이 변경된다:", "numbers": ["10"]}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 1, "verify": {"ok": 13, "fix": 2, "cite": 0, "drop": 1, "kinds": {"fact": 14, "synthesis": 1}, "failed": false, "checked": 16, "linking": 0, "misread": 2, "problems": {"number": 1, "not_stated": 1, "unmarked_synthesis": 1}, "unquoted": 0, "unverified": 0, "unsupported": 1, "cites_unquoted": 0, "completion_tokens": 1947}, "patched": 1, "coverage": 1, "evidence": 8, "sections": 5, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [{"why": "여러 출처를 종합했으나 문장에 종합임을 밝히지 않음", "line": "Garam City는 Quillon Mobility의 RoveDock 도킹 스테이션이 설치되는 도시이며, 공유 전동킥보드 주차 규정을 개정하여 견인 유예 시간을 50분에서 35분으로 단축하고 일일 보관료를 8,000원에서 12,000원으로 인상했다. 도크 설치 시에는 시의 주차 규정을 ", "problem": "unmarked_synthesis", "verdict": "fix"}, {"why": "근거 번호가 없고 원문에 이 내용이 없음", "line": "- 지하철역 출입구로부터 3m 이내", "problem": "not_stated", "verdict": "drop"}, {"why": "근거에 없는 숫자 10을 제거", "line": "Garam City는 2026년 8월 20일 기준으로 공유 전동킥보드 주차 규정 개정안을 발표했다. 2026년 10월 1일부터 다음 사항이 변경된다:", "problem": "number", "verdict": "fix"}], "dropped_lines": [{"why": "number", "line": "Ninefold Research의 2026년 8월 20일 보고서는 Quillon Mobility가 2분기에 지불한 견인 및 보관료가 124.1백만 원으로 1분기 대비 20% 증가했다고 밝혔다.", "numbers": ["8"]}], "lead_repaired": false, "thin_sections": 0, "cited_segments": 6, "prompt_version": "2026-12-13.1", "dropped_numbers": 1, "dropped_uncited": 0, "evidence_tokens": 833, "carried_sections": 0, "dropped_off_picture": 0}', 0, 0, '2026-12-14 05:17:28.666912+00', '2026-12-14 05:17:28.666912+00', NULL, NULL, NULL, '[]'),
	('art_w4asn8bwgvveg5e0', 'top_wtsxgkb518qz6453', 'aud_all@0', '{aud_all}', 0, '가람시 동부구 공유 전동킥보드 주차 운영 세칙', '가람시동부구공유전동킥보드주차운영세칙', '가람시 동부구가 2026년 6월 1일 시행한 공유 전동킥보드 주차 운영 세칙이다. 동부구 관할 구역에만 적용되며, 상위 규정인 「가람시 공유 전동킥보드 주차 관리 규정」과 다르게 정한 사항은 이 세칙이 우선한다. 견인 유예시간과 신고 처리 절차를 규정한다.', 'rev_ymzgrdm37jf6n6fd', 'published', '{"mode": "amend", "amend": {"kept": 0, "changes": 4, "deleted": 0, "ignored": 0, "version": "2026-12-08.5", "inserted": 0, "replaced": 3, "unsupported": 0}, "model": "deepseek/deepseek-v4-flash", "units": 8, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 1, "verify": {"ok": 3, "fix": 2, "cite": 0, "drop": 0, "kinds": {"fact": 5}, "failed": false, "checked": 5, "linking": 0, "misread": 1, "problems": {"time": 1, "not_stated": 1}, "unquoted": 0, "unverified": 0, "unsupported": 1, "cites_unquoted": 2, "completion_tokens": 1107}, "carried": {"lines": 12, "carried": 12}, "patched": 1, "coverage": 1, "evidence": 11, "sections": 7, "line_gaps": [], "amendments": 4, "detail_links": 0, "verify_notes": [{"why": "전용 주차구역, 견인 대행은 원문에 없음", "line": "가람시 동부구가 2026년 6월 1일 시행한 공유 전동킥보드 주차 운영 세칙이다. 동부구 관할 구역에만 적용되며, 상위 규정인 「가람시 공유 전동킥보드 주차 관리 규정」과 다르게 정한 사항은 이 세칙이 우선한다. 견인 유예시간, 전용 주차구역, 견인 대행 및 신고 처리 절차를 규정한다.", "problem": "not_stated", "verdict": "fix"}, {"why": "시행일은 개정 세칙의 시행일인 12월 1일", "line": "이 세칙은 가람시 동부구 세칙 제12호로 2026년 5월 20일에 제정되었으며, 2026년 12월 1일부터 시행된다. 이 문서는 실재하지 않는 가상의 세칙이다.", "problem": "time", "verdict": "fix"}], "dropped_lines": [], "lead_repaired": false, "thin_sections": 2, "cited_segments": 11, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 597, "carried_sections": 0, "dropped_off_picture": 0}', 0, 0, '2026-12-14 05:14:51.266031+00', '2026-12-14 05:17:55.418117+00', NULL, NULL, NULL, '[]'),
	('art_rxq8wva28sads82k', 'top_5ty4mzvmtkf84qf4', 'aud_all@0', '{aud_all}', 0, 'Quillon Mobility: initiating coverage with Buy, target price KRW 48,000', 'quillonmobilityinitiatingcoveragewithbuytargetpricekrw48000', 'Ninefold Research는 RoveDock이 Garam City 주차 규제 하에 견인되는 스쿠터 수를 줄일 것으로 본다. 현행 규정에 따르면 신고된 스쿠터는 운영자에게 통보된 후 50분이 지나면 견인될 수 있으며, 견인된 스쿠터 한 대당 Quillon에 KRW 30,000의 견인 수수료와 일일 보관료가 발생한다.', 'rev_tqqt341558n6766e', 'published', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 6, "claims": {"dropped": 2, "untrusted": 0, "held_lines": [{"why": "number_not_cited", "line": "Ninefold Research는 FY2026 매출을 1,824억 원으로 전망하며, 이는 FY2025 대비 14% 증가한 수치이다. FY2026 영업이익률은 9.1%로 예상된다. 이 전망은 2026년 평균 활성 스쿠터 7,300대와 4분기 기준 분기당 250만 회 이용을 가정한다.", "numbers": ["1824", "250"]}, {"why": "number_not_cited", "line": "Ninefold Research는 2026년 4월 14일자 보고서에서 Quillon Mobility Co., Ltd.에 대해 Buy 등급과 12개월 목표 주가 KRW 48,000을 제시하며 분석을 시작했다. 보고서는 FY2026 매출 1,824억 원, 영업이익률 9.1%를 전망하고, RoveDock 도입이 견인 비용을 줄여 수익성을 개선할 것으로 보았다. ", "numbers": ["1824"]}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 2, "verify": {"ok": 5, "fix": 3, "cite": 0, "drop": 0, "kinds": {"fact": 4, "opinion": 2, "forecast": 1, "synthesis": 1}, "failed": false, "checked": 8, "linking": 0, "misread": 3, "problems": {"number": 1, "subject": 1, "unmarked_synthesis": 1}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 2, "completion_tokens": 1511}, "carried": {"lines": 7, "carried": 7}, "patched": 0, "coverage": 1, "evidence": 5, "sections": 3, "line_gaps": [], "amendments": 0, "detail_links": 0, "lead_settled": {"left": 2, "fromBody": 0, "fromLead": 0}, "verify_notes": [{"why": "여러 출처를 종합했으나 문장에 종합임을 밝히지 않음", "line": "Ninefold Research는 2026년 4월 14일자 보고서에서 Quillon Mobility Co., Ltd.에 대해 Buy 등급과 12개월 목표 주가 KRW 48,000을 제시하며 분석을 시작했다. 보고서는 FY2026 매출 1,824억 원, 영업이익률 9.1%를 전망하고, R", "problem": "unmarked_synthesis", "verdict": "fix"}, {"why": "원문 ''fleet''은 ''차량대''로 번역해야 함", "line": "Ninefold Research는 2026년 4월 14일자 보고서에서 Quillon Mobility Co., Ltd.에 대해 Buy 등급과 12개월 목표 주가 KRW 48,000을 제시하며 분석을 시작했다. Quillon은 Garam City에서 가장 큰 공유 전동 스쿠터 차량을 운영하", "problem": "subject", "verdict": "fix"}, {"why": "숫자는 근거에 있음, 코드 대조 오류로 인한 fix 불필요", "line": "Ninefold Research는 FY2026 매출을 1,824억 원으로 전망하며, 이는 FY2025 대비 14% 증가한 수치이다. FY2026 영업이익률은 9.1%로 예상된다. 이 전망은 2026년 평균 활성 스쿠터 7,300대와 4분기 기준 분기당 250만 회 이용을 가정한다.", "problem": "number", "verdict": "fix"}], "dropped_lines": [{"why": "number", "line": "Ninefold Research는 2026년 4월 14일자 보고서에서 Quillon Mobility Co., Ltd.에 대해 Buy 등급과 12개월 목표 주가 KRW 48,000을 제시하며 분석을 시작했다. Quillon은 Garam City에서 가장 큰 공유 전동 스쿠터 차량대를 운영하며, 스쿠터를 충전하고 인도에서 치우는 도킹 스테이션 RoveDock을", "numbers": ["4"]}], "lead_repaired": false, "thin_sections": 0, "cited_segments": 4, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 1, "dropped_uncited": 0, "evidence_tokens": 410, "carried_sections": 0, "dropped_off_picture": 0}', 0, 0, '2026-12-14 05:14:39.564041+00', '2026-12-14 05:20:39.269637+00', NULL, NULL, NULL, '[]'),
	('art_3xrvg8g0b464e63n', 'top_1eyzrt2nqq6hk25t', 'aud_all@0', '{aud_all}', 0, '하천 산책로 공유 전동킥보드 즉시 견인 구간 지정 공고', '하천산책로공유전동킥보드즉시견인구간지정공고', '가람시 동부구청이 2026년 7월 1일부터 물빛천 산책로(물빛교~새봄교, 2.4km)를 공유 전동킥보드 즉시 견인 구간으로 지정한다는 공고이다. 이 구간에 세워진 공유 전동킥보드는 유예시간 없이 견인된다.', 'rev_v4q739nkkce9j54j', 'published', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 4, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "folded": ["시행일 및 조치"], "quoted": 0, "verify": {"ok": 5, "fix": 0, "cite": 0, "drop": 0, "kinds": {"fact": 5}, "failed": false, "checked": 5, "linking": 0, "misread": 0, "problems": {}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 729}, "carried": {"lines": 8, "carried": 8}, "patched": 1, "coverage": 1, "evidence": 3, "sections": 4, "line_gaps": [], "amendments": 0, "folded_into": ["하천 산책로 공유 전동킥보드 즉시 견인 구간 지정 공고"], "detail_links": 0, "verify_notes": [], "dropped_lines": [], "lead_repaired": false, "thin_sections": 2, "cited_segments": 3, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 155, "carried_sections": 0, "dropped_off_picture": 0}', 0, 0, '2026-12-14 05:14:52.291475+00', '2026-12-14 05:14:52.291475+00', NULL, NULL, NULL, '[]'),
	('art_n4pj7pe0hx3erbnv', 'top_spv7znnxq8v8jesc', 'aud_all@0', '{aud_all}', 0, 'Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500', 'quillonmobilityforecastcutdowngradetoholdtargetpricekrw41500', 'Ninefold Research는 2026년 8월 20일자 보고서에서 Quillon Mobility에 대한 투자의견을 매수(Buy)에서 보유(Hold)로 하향 조정하고, 목표주가도 48,000원에서 41,500원으로 낮췄다.', 'rev_cy5f3abb2qe4wkhj', 'published', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 6, "claims": {"dropped": 2, "untrusted": 0, "held_lines": [{"why": "number_not_cited", "line": "[[Garam City]]가 공유 전동킥보드 주차 규정 개정을 발표했다. 견인 유예 시간이 50분에서 35분으로 단축되고, 견인된 킥보드의 일일 보관료가 KRW 8,000에서 KRW 12,000으로 인상되며, 모두 2026년 10월 1일부터 시행된다. Quillon이 2분기에 지불한 견인 및 보관료는 이미 KRW 124.1 million으로 1분기 대비 2", "numbers": ["10"]}, {"why": "number_not_cited", "line": "Ninefold Research는 2026년 8월 20일자 보고서에서 Quillon Mobility Co., Ltd.에 대한 투자의견을 Buy에서 Hold로 하향하고 12개월 목표주가를 KRW 48,000에서 KRW 41,500으로 낮췄다. 이는 Garam City가 2026년 10월 1일부터 시행하는 공유 전동킥보드 주차 규정 개정(견인 유예 시간 50분", "numbers": ["10"]}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 3, "verify": {"ok": 8, "fix": 1, "cite": 0, "drop": 0, "kinds": {"fact": 1, "opinion": 2, "forecast": 4, "synthesis": 2}, "failed": false, "checked": 9, "linking": 0, "misread": 1, "problems": {"number": 1}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 1, "completion_tokens": 1355}, "carried": {"lines": 9, "carried": 9}, "patched": 0, "coverage": 1, "evidence": 5, "sections": 2, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [{"why": "달린 근거에 ''10''이라는 숫자가 없으므로 해당 부분 제거.", "line": "[[Garam City]]가 공유 전동킥보드 주차 규정 개정을 발표했다. 견인 유예 시간이 50분에서 35분으로 단축되고, 견인된 킥보드의 일일 보관료가 KRW 8,000에서 KRW 12,000으로 인상되며, 모두 2026년 10월 1일부터 시행된다. Quillon이 2분기에 지불한 견", "problem": "number", "verdict": "fix"}], "dropped_lines": [{"why": "number", "line": "Ninefold Research는 2026년 8월 20일자 보고서(NR-2026-058)에서 [[Quillon Mobility]] Co., Ltd.에 대한 투자의견을 Buy에서 Hold로 하향하고 12개월 목표주가를 KRW 48,000에서 KRW 41,500으로 낮췄다. 이 보고서는 2026년 4월 14일자 개시 보고서(NR-2026-031)의 전망을 대체", "numbers": ["8", "4"]}, {"why": "number", "line": "Ninefold Research는 FY2026 매출 전망을 2026년 4월 보고서의 KRW 182.4 billion에서 KRW 163.9 billion으로, 영업이익률 전망을 9.1%에서 6.2%로 하향 조정했다.", "numbers": ["4"]}], "lead_repaired": true, "thin_sections": 1, "cited_segments": 4, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 2, "dropped_uncited": 0, "evidence_tokens": 393, "carried_sections": 0, "dropped_off_picture": 0}', 0, 0, '2026-12-14 05:14:54.350207+00', '2026-12-14 05:14:54.350207+00', NULL, NULL, NULL, '[]'),
	('art_vwxe9gwh0x2zhgfz', 'top_yv58eas5xqfbnzk4', 'aud_all@0', '{aud_all}', 0, '가람 모빌리티 소식 제1호 정정 안내', '가람모빌리티소식제1호정정안내', '다른 내용은 바뀌지 않았다.', 'rev_ctd3khy6pne7ztew', 'published', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 1, "claims": {"dropped": 0, "untrusted": 0, "held_lines": [{"why": "unquoted", "line": "가람시 교통정책과가 2026년 5월 8일에 발행한 정정 안내로, 2026년 4월 30일에 발행한 「가람 모빌리티 소식 제1호」의 \"3월 견인 실적\"에 있는 숫자를 바로잡는다. 정정 전 1,284건을 정정 후 1,248건으로 고쳤으며, 오류 원인은 집계 과정에서 같은 기기를 두 번 센 36건이 있었기 때문이다. 다른 내용은 바뀌지 않았다."}, {"why": "unquoted", "line": "가람시 교통정책과는 2026년 5월 8일에 이 안내문을 발행했다. 이 안내문은 2026년 4월 30일에 발행한 「가람 모빌리티 소식 제1호」의 \"3월 견인 실적\"에 잘못된 숫자가 있어 바로잡기 위한 것이다."}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 3, "fix": 0, "cite": 0, "drop": 0, "kinds": {"fact": 3}, "failed": false, "checked": 3, "linking": 0, "misread": 0, "problems": {}, "unquoted": 2, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 591}, "carried": {"lines": 7, "carried": 7}, "patched": 0, "coverage": 1, "evidence": 1, "sections": 1, "line_gaps": [], "amendments": 0, "detail_links": 0, "lead_settled": {"left": 0, "fromBody": 0, "fromLead": 2}, "verify_notes": [], "dropped_lines": [], "lead_repaired": false, "thin_sections": 0, "cited_segments": 1, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 156, "carried_sections": 0, "dropped_off_picture": 0}', 0, 0, '2026-12-14 05:14:57.330443+00', '2026-12-14 05:14:57.330443+00', NULL, NULL, NULL, '[]'),
	('art_3qab9mrhsj5fbdm6', 'top_kc0mtm16jjc8xz9h', 'aud_all@0', '{aud_all}', 0, '퀼론모빌리티: 투자의견 중립, 목표주가 39,000원', '퀼론모빌리티투자의견중립목표주가39000원', '서린투자리서치는 퀼론모빌리티에 대해 투자의견 중립과 12개월 목표주가 39,000원을 제시했다. 이는 가람시 공유 전동킥보드 시장 1위 사업자이지만, 견인 비용 증가가 실적에 부담이 되고 있기 때문이다. 2026년 매출액은 1,745억원으로 전년 대비 9% 증가할 것으로 예상되나, 분기 견인·보관 비용이 2025년 0.9억원에서 2026년 1.4억원으로 늘어날 전망이다(서린투자리서치, 2026. 5. 7.).', 'rev_dw11yrsh024bwerr', 'published', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 5, "claims": {"dropped": 0, "untrusted": 0, "held_lines": [{"why": "unquoted", "line": "서린투자리서치가 2026년 5월 7일 퀼론모빌리티에 대해 제시한 기업분석 보고서이다. 투자의견은 중립, 12개월 목표주가는 39,000원이며, 가람시 공유 전동킥보드 시장 1위 사업자라는 점과 견인 비용 증가가 실적 부담이라는 점을 근거로 든다. 2026년 매출액 1,745억원, 영업이익률 7.8%를 전망하고, 거치대 제품 RoveDock 출시와 구 단위 "}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 4, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 6, "fix": 0, "cite": 0, "drop": 0, "kinds": {"fact": 1, "opinion": 3, "forecast": 1, "synthesis": 1}, "failed": false, "checked": 6, "linking": 0, "misread": 0, "problems": {}, "unquoted": 1, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 1111}, "carried": {"lines": 8, "carried": 8}, "patched": 0, "coverage": 1, "evidence": 5, "sections": 5, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [], "dropped_lines": [], "lead_repaired": true, "thin_sections": 1, "cited_segments": 5, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 326, "carried_sections": 0, "dropped_off_picture": 0}', 0, 0, '2026-12-14 05:14:58.064828+00', '2026-12-14 05:14:58.064828+00', NULL, NULL, NULL, '[]'),
	('art_ywt0kebs8k677p5d', 'top_rba8v5qz9f9jmeac', 'aud_all@0', '{aud_all}', 0, '가람 모빌리티 소식 제1호', '가람모빌리티소식제1호', '가람시 교통정책과가 2026년 4월 30일에 발행한 소식지로, 공유 전동킥보드 주차 관리 규정 시행, 3월 견인 실적, 신고 방법, 다음 호 예고를 담고 있다. 규정 시행에 따라 횡단보도·버스정류장 승강장·점자블록 위에 킥보드를 세울 수 없으며, 신고 후 50분이 지나면 견인될 수 있다. 3월 시범 운영 기간 견인 실적은 1,248건(정정 전 1,284건)이며, 절반 이상이 버스정류장 승강장 주변 주차였다.', 'rev_5kvnbqw8d6a3d17r', 'published', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 4, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "folded": ["가람 모빌리티 소식 제1호"], "quoted": 1, "verify": {"ok": 1, "fix": 1, "cite": 0, "drop": 0, "kinds": {"fact": 1, "synthesis": 1}, "failed": false, "checked": 2, "linking": 0, "misread": 1, "problems": {"unmarked_synthesis": 1}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 758}, "carried": {"lines": 5, "carried": 5}, "patched": 0, "coverage": 1, "evidence": 7, "sections": 5, "line_gaps": [], "amendments": 0, "folded_into": [""], "detail_links": 0, "verify_notes": [{"why": "여러 출처를 견주거나 묶은 줄임을 문장의 말로 드러내지 않음", "line": "가람시 교통정책과가 2026년 4월 30일에 발행한 소식지로, 공유 전동킥보드 주차 관리 규정 시행, 3월 견인 실적, 신고 방법, 다음 호 예고를 담고 있다. 규정 시행에 따라 횡단보도·버스정류장 승강장·점자블록 위에 킥보드를 세울 수 없으며, 신고 후 50분이 지나면 견인될 수 있다", "problem": "unmarked_synthesis", "verdict": "fix"}], "dropped_lines": [], "lead_repaired": false, "thin_sections": 2, "cited_segments": 7, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 527, "carried_sections": 4, "dropped_off_picture": 0, "outdated_restatements": ["「가람시 공유 전동킥보드 주차 관리 규정」이 2026년 4월 1일부터 시행되었다.[@seg_340jw7medydxs34p] 횡단보도, 버스정류장 승강장, 점자블록 위에는 공유 전동킥보드를 세울 수 없다.[@seg_340jw7medydxs34p] 신고가 들어온 기기는 운영사에 알린 뒤 50분이 지나면 견인될 수 있다.[@seg_340jw7medydxs34p]"]}', 0, 0, '2026-12-14 05:14:54.845318+00', '2026-12-14 05:18:00.472776+00', NULL, NULL, NULL, '[]'),
	('art_89mctgzr2pbd5kfa', 'top_y4yrty9gkcxbec7a', 'aud_all@0', '{aud_all}', 0, 'Quillon Mobility quarterly figures as of 30 June 2026', 'quillonmobilityquarterlyfiguresasof30june2026', '', 'rev_8hybkcwhnj6q473a', 'published', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 5, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 6, "fix": 0, "cite": 0, "drop": 0, "kinds": {"fact": 6}, "failed": false, "checked": 6, "linking": 0, "misread": 0, "problems": {}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 649}, "carried": {"lines": 6, "carried": 4}, "patched": 0, "coverage": 1, "evidence": 1, "sections": 1, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [], "dropped_lines": [{"why": "number", "line": "Quillon Mobility의 2026년 6월 30일 기준 분기별 실적 데이터는 다음 표와 같다.", "numbers": ["6"]}], "lead_repaired": false, "thin_sections": 0, "cited_segments": 1, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 1, "dropped_uncited": 0, "evidence_tokens": 117, "carried_sections": 0, "dropped_off_picture": 0}', 0, 0, '2026-12-14 05:15:08.076819+00', '2026-12-14 05:15:08.076819+00', NULL, NULL, NULL, '[]'),
	('art_t05pxs21qsqrpp0t', 'top_dsbtx9nfp83e9rfd', 'aud_all@0', '{aud_all}', 0, 'Parking Compliance near E-Scooter Docks', 'parkingcompliancenearescooterdocks', '가람 도시 이동성 연구소가 2026년 2월 10일에 발행한 워킹 노트로, 가람시 시범 구역 내 6개 도킹 지점 설치 전후의 공유 전동킥보드 주차 준수율 변화를 관찰한 연구 보고서이다. 도킹 지점에서 300m 이내에서 주차 준수율이 71.2%에서 88.6%로 증가했으나, 600m 초과 구간에서는 유의미한 변화가 없었다. 연구진은 도킹 지점이 주차 규칙을 대체할 수 없으며, 민원이 집중되는 곳에 배치하는 것이 효과적이라고 보았다.', 'rev_f45qc821n8g87rgw', 'published', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 10, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 1, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 11, "fix": 0, "cite": 0, "drop": 0, "kinds": {"fact": 7, "opinion": 1, "synthesis": 2, "unconfirmed": 1}, "failed": false, "checked": 11, "linking": 0, "misread": 0, "problems": {}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 1652}, "carried": {"lines": 1, "carried": 1}, "patched": 0, "coverage": 1, "evidence": 6, "sections": 6, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [], "dropped_lines": [{"why": "number", "line": "현장 조사원은 도킹 지점 개장 전 7일과 개장 후 7일, 총 14일간 시범 구역의 고정 경로를 따라 주차된 모든 킥보드를 기록했다. 킥보드는 횡단보도, 버스 정류장 플랫폼, 점자 블록, 역 출입구를 비켜서 있을 때 가람시 주차 규정 초안에 따라 준수(compliant)한 것으로 간주했다. 개장 전 1,450대, 개장 후 1,512대의 주차 킥보드가 기록되었", "numbers": ["7"]}], "lead_repaired": false, "thin_sections": 0, "cited_segments": 6, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 1, "dropped_uncited": 0, "evidence_tokens": 1093, "carried_sections": 0, "dropped_off_picture": 0}', 0, 0, '2026-12-14 05:15:13.346492+00', '2026-12-14 05:15:13.346492+00', NULL, NULL, NULL, '[]'),
	('art_9vnewdxxw8dfvg71', 'top_06rwfg57j8993dnz', 'aud_all@0', '{aud_all}', 0, 'Quillon Mobility Operating Report, First Half 2026', 'quillonmobilityoperatingreportfirsthalf2026', '2026년 상반기 Quillon Mobility는 도시 규정에 따른 스쿠터 견인 및 보관으로 총 227.5백만 원의 비용을 부담했으며, 2분기에는 견인 대수와 비용이 1분기보다 증가했다. 같은 기간 평균 운용 스쿠터는 7,275대로 전년 동기 대비 7.8% 증가했고, 이용 횟수는 12.6% 늘어난 5,090천 회를 기록했으며, 스쿠터 1대당 하루 이용 횟수도 3.87회로 소폭 상승했다.', 'rev_66qbqqxrjdb3je7c', 'published', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 3, "claims": {"dropped": 1, "untrusted": 0, "held_lines": [{"why": "number_not_cited", "line": "2026년 10월 1일부터 개정된 도시 규정이 시행되어 견인 유예 시간이 50분에서 35분으로 단축된다. Quillon Mobility Co., Ltd.는 이로 인해 4분기에 견인 및 보관 비용이 증가할 것으로 예상하며, 9월 말까지 동부구에 RoveDock 도크 40개를 설치할 계획이다.", "numbers": ["10"]}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 2, "verify": {"ok": 4, "fix": 1, "cite": 0, "drop": 1, "kinds": {"fact": 5}, "failed": false, "checked": 6, "linking": 0, "misread": 2, "problems": {"number": 1, "unmarked_synthesis": 1}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 1470}, "carried": {"lines": 20, "carried": 20}, "patched": 1, "coverage": 1, "evidence": 5, "sections": 2, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [{"why": "여러 출처를 종합했으나 문장에 종합임을 밝히지 않음", "line": "Quillon Mobility Co., Ltd.가 2026년 8월 14일 주주에게 보고한 2026년 상반기 영업 보고서이다. 2026년 상반기 매출은 83,090백만 원으로 전년 동기 대비 3.9% 증가했으며, 서부구는 영업손실을 기록했다. 2026년 10월 1일부터 견인 유예 시간이 ", "problem": "unmarked_synthesis", "verdict": "fix"}, {"why": "코드 대조에서 10이라는 숫자를 근거에서 찾지 못했으나, 실제로는 근거에 10이 없으므로 해당 부분 제거", "line": "2026년 10월 1일부터 개정된 도시 규정이 시행되어 견인 유예 시간이 50분에서 35분으로 단축된다. Quillon Mobility Co., Ltd.는 이로 인해 4분기에 견인 및 보관 비용이 증가할 것으로 예상하며, 9월 말까지 동부구에 [[RoveDock]] 도크 40개를 설치할", "problem": "number", "verdict": "fix"}], "dropped_lines": [{"why": "number", "line": "2026년 상반기 Quillon Mobility Co., Ltd.의 매출은 83,090백만 원으로 2025년 상반기보다 3.9% 증가했다. 동부구는 매출 31,420백만 원(+6.2%), 영업이익 2,140백만 원(영업이익률 6.8%)을 기록했다. 서부구는 매출 28,960백만 원(-3.8%), 영업손실 310백만 원(영업손실률 -1.1%)을 기록했으며, ", "numbers": ["5"]}], "lead_repaired": true, "thin_sections": 0, "cited_segments": 4, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 1, "dropped_uncited": 0, "evidence_tokens": 576, "carried_sections": 0, "dropped_off_picture": 0}', 0, 0, '2026-12-14 05:15:14.408932+00', '2026-12-14 05:15:14.408932+00', NULL, NULL, NULL, '[]'),
	('art_89f6y60mtvgbwy1c', 'top_t0nnqvec64apegtb', 'aud_all@0', '{aud_all}', 0, '거치대 주변 공유 전동킥보드의 주차 준수', '거치대주변공유전동킥보드의주차준수', '가람 도시모빌리티 연구실이 2026년 2월 10일 발행한 실무 노트로, 가람시 시범 지역에 거치대 여섯 곳을 설치한 전후로 공유 전동킥보드의 주차 준수율이 거리별로 어떻게 변화했는지 분석한다. 거치대에서 300미터 안에서는 준수율이 71.2%에서 88.6%로 상승했으나, 600미터를 넘는 곳에서는 69.8%에서 71.5%로 거의 변하지 않았다. 연구실은 거치대가 주차 규정을 대신하지는 못하며, 민원이 많은 지하철역 출구와 버스정류장에 설치할 때 효과가 가장 크다고 본다.', 'rev_bfnbrddt5hbemxjk', 'published', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 16, "claims": {"dropped": 0, "untrusted": 0, "held_lines": [{"why": "unquoted", "line": "참고문헌은 다음과 같다."}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 17, "fix": 0, "cite": 0, "drop": 0, "kinds": {"fact": 15, "opinion": 1, "synthesis": 1}, "failed": false, "checked": 17, "linking": 0, "misread": 0, "problems": {}, "unquoted": 1, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 2628}, "carried": {"lines": 8, "carried": 8}, "patched": 1, "coverage": 1, "evidence": 8, "sections": 9, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [], "dropped_lines": [], "lead_repaired": false, "thin_sections": 1, "cited_segments": 8, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 806, "carried_sections": 0, "dropped_off_picture": 0}', 0, 0, '2026-12-14 05:15:16.010801+00', '2026-12-14 05:15:16.010801+00', NULL, NULL, NULL, '[]'),
	('art_039wh6n09q4333vn', 'top_rkyqhxdxdye07hpn', 'aud_all@0', '{aud_all}', 0, '구별 견인 대수, 보관료 수입, 평균 보관 일수 (2026년 분기별)', '구별견인대수보관료수입평균보관일수2026년분기별', '이 자료는 동부구, 서부구, 중앙구의 2026년 1분기와 2분기 견인 대수, 보관료 수입, 평균 보관 일수를 분기별로 정리한 데이터 표이다. 각 구의 분기별 통계 수치를 제시하며, 견인 대수와 보관료 수입의 증감 및 평균 보관 일수의 분포를 확인할 수 있다.', 'rev_vhemp8ha05ythqfd', 'published', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 8, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 8, "fix": 0, "cite": 0, "drop": 0, "kinds": {"fact": 8}, "failed": false, "checked": 8, "linking": 0, "misread": 0, "problems": {}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 1208}, "carried": {"lines": 7, "carried": 7}, "patched": 0, "coverage": 1, "evidence": 1, "sections": 1, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [], "dropped_lines": [], "lead_repaired": false, "thin_sections": 0, "cited_segments": 1, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 98, "carried_sections": 0, "dropped_off_picture": 0}', 0, 0, '2026-12-14 05:15:18.616113+00', '2026-12-14 05:15:18.616113+00', NULL, NULL, NULL, '[]'),
	('art_jf3nssc9z4m85spp', 'top_eby7dbphhjem24h9', 'aud_all@0', '{aud_all}', 0, 'RoveDock launch in Garam City', 'rovedocklaunchingaramcity', 'Quillon Mobility가 2026년 7월 1일 Garam City에서 RoveDock 서비스를 출시한다. 이 도크는 킥보드를 빈 베이에 밀어 넣으면 잠금과 충전이 이루어지며, 합법적 주차를 보장해 견인을 방지한다. 출시 가격은 잠금 해제 수수료 KRW 1,200, 분당 KRW 180이며, RoveDock에서 주행을 끝내면 30% 할인이 적용되고, 동부구 등 지역별로 단계적으로 설치된다.', 'rev_yfb9xe7nkvmsg1wm', 'published', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 8, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 1, "verify": {"ok": 10, "fix": 0, "cite": 0, "drop": 0, "kinds": {"fact": 8, "forecast": 2}, "failed": false, "checked": 10, "linking": 0, "misread": 0, "problems": {}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 1092}, "carried": {"lines": 14, "carried": 14}, "patched": 1, "coverage": 1, "evidence": 7, "sections": 5, "line_gaps": [{"label": "Rollout plan", "lines": 1, "covered": 0.63}], "amendments": 0, "detail_links": 0, "verify_notes": [], "dropped_lines": [{"why": "number", "line": "2026년 4분기 목표는 80개의 도크와 540개의 베이를 운영하고, Dongbu-gu에서 주행의 45%가 도크에서 종료되도록 하며, 도크 300m 이내 주차 준수율 90%를 달성하는 것이다.", "numbers": ["4"]}, {"why": "number", "line": "- 2026년 4분기 목표는 80개의 도크와 540개의 베이를 운영하는 것이다.", "numbers": ["4"]}], "lead_repaired": true, "thin_sections": 0, "cited_segments": 7, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 2, "dropped_uncited": 0, "evidence_tokens": 441, "carried_sections": 0, "dropped_off_picture": 0}', 0, 0, '2026-12-14 05:15:29.524001+00', '2026-12-14 05:15:29.524001+00', NULL, NULL, NULL, '[]'),
	('art_5f44bwsvbf6946bq', 'top_g2nredx4gjvny3bp', 'aud_all@0', '{aud_all}', 0, 'Quillon Mobility Co., Ltd.', 'quillonmobilitycoltd', 'Quillon Mobility Co., Ltd.는 Garam City에서 공유 전동킥보드 대여 서비스를 운영하는 회사이다. 2026년 4월 Ninefold Research는 이 회사에 대해 Buy 등급과 12개월 목표주가 48,000원으로 분석을 시작했다. 2026년 8월 Ninefold Research는 전망을 하향 조정하며 Hold 등급과 목표주가 41,500원으로 등급을 변경했다.', 'rev_6gjyqmspr84qnr52', 'published', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 13, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 1, "verify": {"ok": 12, "fix": 0, "cite": 0, "drop": 1, "kinds": {"fact": 8, "opinion": 2, "synthesis": 2}, "failed": false, "checked": 13, "linking": 0, "misread": 0, "problems": {"not_stated": 1}, "unquoted": 0, "unverified": 0, "unsupported": 1, "cites_unquoted": 0, "completion_tokens": 1617}, "patched": 2, "coverage": 1, "evidence": 6, "sections": 8, "line_gaps": [], "amendments": 0, "detail_links": 0, "patch_rounds": 2, "verify_notes": [{"why": "근거에 해당 수치가 없음", "line": "- 2026년 상반기(1월~6월) 동안 Quillon Mobility의 총 이용 건수는 5,090천 건, 총 매출은 83,090백만 원이었다.", "problem": "not_stated", "verdict": "drop"}], "dropped_lines": [], "lead_repaired": false, "thin_sections": 2, "cited_segments": 6, "prompt_version": "2026-12-13.1", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 618, "carried_sections": 0, "dropped_off_picture": 0}', 0, 0, '2026-12-14 05:17:30.859815+00', '2026-12-14 05:17:30.859815+00', NULL, NULL, NULL, '[]'),
	('art_477z1aewyjbpp949', 'top_tz4gfqbx3yc6a9dg', 'aud_all@0', '{aud_all}', 0, 'RoveDock', 'rovedock', 'RoveDock은 Quillon Mobility가 운영하는 공유 전동킥보드 거치대 겸 충전소로, 킥보드를 거치대에 반납하면 대여가 종료되고 충전이 시작된다. 2026년 7월 1일부터 가람시 동부구 지하철역 주변에 40대가 설치되었으며, 6베이 모델(RD-200)과 10베이 모델(RD-200X)이 있다.', 'rev_m5bpw2423vgnq163', 'published', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 6, "claims": {"dropped": 1, "untrusted": 0, "held_lines": [{"why": "number_not_cited", "line": "Ninefold Research의 2026년 4월 14일 보고서는 가람시 주차 규정상 견인 유예시간이 50분이라고 밝혔다. Quillon Mobility의 2026년 8월 14일 보고서는 2026년 10월 1일부터 개정된 시 규정이 견인 유예시간을 50분에서 35분으로 단축한다고 밝혀, 유예시간이 변경되었음을 보여준다.", "numbers": ["10"]}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 6, "fix": 2, "cite": 0, "drop": 0, "kinds": {"fact": 4, "opinion": 1, "synthesis": 3}, "failed": false, "checked": 8, "linking": 0, "misread": 2, "problems": {"number": 1, "unmarked_synthesis": 1}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 1733}, "patched": 0, "coverage": 1, "evidence": 9, "sections": 7, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [{"why": "여러 출처를 견주거나 묶은 줄이지만 문장에 그렇다는 말이 없음", "line": "RoveDock은 Quillon Mobility가 운영하는 공유 전동킥보드 거치대 겸 충전소로, 킥보드를 거치대에 반납하면 대여가 종료되고 충전이 시작된다. 2026년 7월 1일부터 가람시 동부구 지하철역 주변에 40대가 설치되었으며, 6베이 모델(RD-200)과 10베이 모델(RD-2", "problem": "unmarked_synthesis", "verdict": "fix"}, {"why": "코드 대조에서 숫자 10이 근거에 없다고 했으나 실제로는 35분이므로 10은 오류; 줄에서 10을 제거함", "line": "Ninefold Research의 2026년 4월 14일 보고서는 가람시 주차 규정상 견인 유예시간이 50분이라고 밝혔다. Quillon Mobility의 2026년 8월 14일 보고서는 2026년 10월 1일부터 개정된 시 규정이 견인 유예시간을 50분에서 35분으로 단축한다고 밝혀,", "problem": "number", "verdict": "fix"}], "dropped_lines": [], "lead_repaired": false, "thin_sections": 0, "cited_segments": 9, "prompt_version": "2026-12-13.1", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 741, "carried_sections": 0, "dropped_off_picture": 0}', 1, 0, '2026-12-14 05:17:28.759489+00', '2026-12-14 07:55:29.559469+00', NULL, NULL, NULL, '[]'),
	('art_0w2yszggya9c4fwy', 'top_z0fakzkr9cwt34ky', 'aud_all@0', '{aud_all}', 0, '주차 금지구역', '주차금지구역', '가람시의 공유 전동킥보드 주차 금지구역은 횡단보도와 그 앞뒤 3미터 이내, 버스정류장 승강장과 그 앞뒤 5미터 이내, 점자블록 위와 지하철역 출입구 앞 3미터 이내로 정해져 있다. 시장은 보행 안전을 위하여 필요하면 추가 장소를 주차 금지구역으로 지정하여 고시할 수 있다.', 'rev_vb46tjv1kbhgzdjb', 'published', '{"mode": "amend", "amend": {"kept": 0, "changes": 2, "deleted": 0, "ignored": 0, "version": "2026-12-08.5", "inserted": 0, "replaced": 3, "unsupported": 0}, "model": "deepseek/deepseek-v4-flash", "units": 10, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 3, "fix": 1, "cite": 0, "drop": 0, "kinds": {"fact": 3, "synthesis": 1}, "failed": false, "checked": 4, "linking": 0, "misread": 1, "problems": {"subject": 1}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 840}, "patched": 0, "coverage": 1, "evidence": 4, "sections": 4, "line_gaps": [], "amendments": 3, "detail_links": 0, "verify_notes": [{"why": "원문은 ''개정''이지 ''제정''이 아님.", "line": "가람시 동부구 공유 전동킥보드 주차 운영 세칙(제15호, 2026-11-16 제정)은 동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간을 90분으로 정한다. 다만 구청장이 공고로 지정한 하천 산책로 구간에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.", "problem": "subject", "verdict": "fix"}], "dropped_lines": [], "lead_repaired": false, "thin_sections": 1, "cited_segments": 4, "prompt_version": "2026-12-13.1", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 345, "carried_sections": 0, "dropped_off_picture": 0}', 0, 0, '2026-12-14 05:16:53.427131+00', '2026-12-14 05:17:53.696563+00', NULL, NULL, NULL, '[]'),
	('art_tqnjzhjmqy0yq762', 'top_jp61czr290t3wq26', 'aud_all@0', '{aud_all}', 0, '가람시 동부구 공유 전동킥보드 주차 운영 세칙/2026-11-16 제15호 개정', '가람시동부구공유전동킥보드주차운영세칙/20261116제15호개정', '가람시 동부구 공유 전동킥보드 주차 운영 세칙이 2026년 11월 16일 제15호로 개정되어, 견인 유예시간이 120분에서 90분으로 단축되고 주차 금지구역 신고 처리 기한이 48시간에서 24시간으로 줄어들었다. 또한 개정 경과를 표시하는 문구가 각 조항에 추가되고 머리말의 시행일이 2026년 12월 1일로 변경되었으며, 부칙이 신설되어 같은 날부터 시행된다.', 'rev_g5b94v7j9rk3maq4', 'published', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 6, "claims": {"dropped": 1, "untrusted": 0, "held_lines": [{"why": "number_not_cited", "line": "가람시 동부구 공유 전동킥보드 주차 운영 세칙이 2026년 11월 16일자 제15호로 개정되어 2026년 12월 1일부터 시행된다. 개정으로 견인 유예시간이 120분에서 90분으로 단축되고, 주차 금지구역 신고 처리 기한이 48시간에서 24시간으로 줄었다. 개정 경과를 표시하는 문구가 추가되었다.", "numbers": ["120", "48"]}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "folded": ["표현만 다듬은 것"], "quoted": 0, "verify": {"ok": 3, "fix": 3, "cite": 0, "drop": 0, "kinds": {"fact": 6}, "failed": false, "checked": 6, "linking": 0, "misread": 3, "problems": {"number": 3}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 1008}, "patched": 0, "coverage": 1, "evidence": 7, "sections": 3, "line_gaps": [], "amendments": 0, "folded_into": ["새로 생긴 것"], "verify_notes": [{"why": "근거에 없는 숫자 120, 48을 사용함", "line": "견인 유예시간이 120분에서 90분으로 단축되었다. 주차 금지구역 신고 처리 기한이 48시간에서 24시간으로 단축되었다.", "problem": "number", "verdict": "fix"}, {"why": "개정 전 값 120분은 S3에, 개정 후 값 90분은 S4에 있음", "line": "| 견인 유예시간 | 120분 | 90분 |  |", "problem": "number", "verdict": "fix"}, {"why": "개정 전 값 48시간은 S5에, 개정 후 값 24시간은 S6에 있음", "line": "| 주차 금지구역 신고 처리 기한 | 48시간 | 24시간 |  |", "problem": "number", "verdict": "fix"}], "dropped_lines": [], "lead_repaired": true, "thin_sections": 1, "cited_segments": 6, "prompt_version": "2026-12-13.1+changes1", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 424, "carried_sections": 0, "dropped_off_picture": 0}', 0, 0, '2026-12-14 05:17:56.773452+00', '2026-12-14 05:17:56.773452+00', NULL, NULL, NULL, '[]'),
	('art_wapwyb751yrgfz4x', 'top_ytecmzq0yq5tdnpv', 'aud_all@0', '{aud_all}', 0, '가람시 공유 전동킥보드 주차 관리 규정', '가람시공유전동킥보드주차관리규정', '가람시 안에서 공유 전동킥보드의 주차 기준과 무단 주차 기기의 견인 절차를 정한 규정이다. 2026년 3월 2일에 제정되어 2026년 10월 1일부터 시행되며, 운영사와 이용자에게 적용된다. 주차 금지구역, 견인 유예시간, 견인료와 보관료, 신고 처리 절차 등을 규정한다.', 'rev_xg3yq6sbf1rggm2n', 'published', '{"mode": "amend", "amend": {"kept": 2, "locked": 1, "changes": 5, "deleted": 0, "ignored": 0, "version": "2026-12-08.5", "inserted": 1, "replaced": 9, "unsupported": 0}, "model": "deepseek/deepseek-v4-flash", "units": 30, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 1, "verify": {"ok": 12, "fix": 3, "cite": 0, "drop": 0, "kinds": {"fact": 15}, "failed": false, "checked": 15, "linking": 0, "misread": 3, "problems": {"time": 3}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 2, "completion_tokens": 2442}, "carried": {"lines": 26, "carried": 25}, "patched": 2, "coverage": 1, "evidence": 15, "sections": 11, "line_gaps": [{"label": "[별표 1] 견인료와 보관료(제6조제1항 관련)", "lines": 1, "covered": 0.83}], "amendments": 8, "patch_rounds": 2, "verify_notes": [{"why": "시행일이 2026-10-01인데 S5의 2026-04-01은 구 시행일임.", "line": "가람시 안에서 공유 전동킥보드의 주차 기준과 무단 주차 기기의 견인 절차를 정한 규정이다. 2026년 3월 2일에 제정되어 2026년 4월 1일부터 시행되며, 운영사와 이용자에게 적용된다. 주차 금지구역, 견인 유예시간, 견인료와 보관료, 신고 처리 절차 등을 규정한다.", "problem": "time", "verdict": "fix"}, {"why": "시행일이 2026-10-01인데 S5의 2026-04-01은 구 시행일임.", "line": "이 규정은 가람시 안에서 공유 전동킥보드를 빌려주는 사업자(이하 \"운영사\")와 이용자가 지켜야 할 주차 기준과 무단으로 세워진 기기의 견인 절차를 정함을 목적으로 한다. 2026년 3월 2일에 제정되어 2026년 10월 1일부터 시행된다.", "problem": "time", "verdict": "fix"}, {"why": "시행일이 10월 1일임을 명시해야 함", "line": "- 부칙 <제117호, 2026. 9. 1.>에 따라 이 규정의 개정 사항이 시행된다.", "problem": "time", "verdict": "fix"}], "dropped_lines": [], "lead_repaired": false, "thin_sections": 2, "cited_segments": 15, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 962, "carried_sections": 0, "dropped_off_picture": 0}', 0, 0, '2026-12-14 05:14:44.974942+00', '2026-12-14 05:18:10.327909+00', NULL, NULL, NULL, '[]'),
	('art_e9ka26a87c3h7chz', 'top_pkbbzfwngnfkj4sf', 'aud_all@0', '{aud_all}', 0, '가람시 공유 전동킥보드 주차 관리 규정/2026-09-01 제117호 개정', '가람시공유전동킥보드주차관리규정/20260901제117호개정', '가람시 공유 전동킥보드 주차 관리 규정이 2026년 9월 1일자로 개정되어 같은 해 10월 1일부터 시행된다. 개정으로 주차 금지구역 내 견인 유예시간이 50분에서 35분으로 단축되고, 신고 처리 결과 통지 기한이 24시간에서 12시간으로 줄었으며, 보관료가 1일당 8,000원에서 12,000원으로 인상되었다. 또한 부칙이 신설되어 시행일을 명시하고, 머리말에 개정 근거와 시행일이 반영되었다.', 'rev_zzwjvxx3je3axepr', 'published', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 10, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 9, "fix": 0, "cite": 0, "drop": 2, "kinds": {"fact": 9}, "failed": false, "checked": 11, "linking": 0, "misread": 1, "problems": {"scope": 1, "not_stated": 1}, "unquoted": 0, "unverified": 0, "unsupported": 1, "cites_unquoted": 0, "completion_tokens": 1657}, "patched": 0, "coverage": 1, "evidence": 9, "sections": 4, "line_gaps": [], "amendments": 0, "verify_notes": [{"why": "요약 줄은 근거가 없으므로 drop해야 하나, 내용이 모두 근거에 있으므로 fix로 처리", "line": "가람시 공유 전동킥보드 주차 관리 규정이 2026년 9월 1일자로 개정되어 2026년 10월 1일부터 시행된다. 주요 변경 사항은 견인 유예시간 단축, 신고 처리 기한 단축, 공유 전동킥보드 보관료 인상이다.", "problem": "scope", "verdict": "fix"}, {"why": "근거 번호가 없고 내용이 요약에 불과", "line": "견인 유예시간, 신고 처리 기한, 보관료가 다음과 같이 변경되었다.", "problem": "not_stated", "verdict": "drop"}], "dropped_lines": [], "lead_repaired": true, "thin_sections": 2, "cited_segments": 9, "prompt_version": "2026-12-13.1+changes1", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 576, "carried_sections": 0, "dropped_off_picture": 0}', 0, 0, '2026-12-14 05:18:09.35375+00', '2026-12-14 05:18:09.35375+00', NULL, NULL, NULL, '[]'),
	('art_3mmydk24nf8as8m6', 'top_qyncfkrb67c21hrn', 'aud_all@0', '{aud_all}', 0, 'Quillon Mobility 증권사 전망 변화', 'quillonmobility증권사전망변화', '', 'rev_8zchbhhkqszk260j', 'published', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 3, "claims": {"dropped": 2, "untrusted": 0, "held_lines": [{"why": "number_not_cited", "line": "Ninefold Research는 2026년 4월 14일자 보고서에서 Quillon Mobility Co., Ltd.에 대해 Buy 등급과 12개월 목표주가 48,000원을 제시하며 분석을 시작했다. 동 보고서는 FY2026 매출을 1,824억 원, 영업이익률을 9.1%로 전망했으며, 이는 평균 7,300대의 활성 스쿠터와 4분기 기준 분기 250만 회 이", "numbers": ["1824", "250"]}, {"why": "number_not_cited", "line": "Ninefold Research는 2026년 8월 20일자 보고서에서 Quillon Mobility에 대한 등급을 Buy에서 Hold로, 12개월 목표주가를 48,000원에서 41,500원으로 하향 조정했다. 이 보고서는 2026년 4월 14일자 보고서의 전망을 대체하며, FY2026 매출 전망을 1,824억 원에서 1,639억 원으로, 영업이익률 전망을 ", "numbers": ["1824", "1639"]}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 3, "fix": 3, "cite": 0, "drop": 0, "kinds": {"fact": 3, "forecast": 2, "synthesis": 1}, "failed": false, "checked": 6, "linking": 0, "misread": 3, "problems": {"number": 3}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 1, "completion_tokens": 1582}, "patched": 0, "coverage": 1, "evidence": 8, "sections": 1, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [{"why": "근거에 ''12개월''이라는 기간이 명시되지 않음.", "line": "| 2026-04-14 | Ninefold Research가 Quillon Mobility에 대해 Buy 등급, 12개월 목표주가 48,000원으로 분석 개시 |  |", "problem": "number", "verdict": "fix"}, {"why": "근거에 숫자 1824, 250이 없음; 182.4와 2.5 million으로 표기됨.", "line": "Ninefold Research는 2026년 4월 14일자 보고서에서 Quillon Mobility Co., Ltd.에 대해 Buy 등급과 12개월 목표주가 48,000원을 제시하며 분석을 시작했다. 동 보고서는 FY2026 매출을 1,824억 원, 영업이익률을 9.1%로 전망했으며, ", "problem": "number", "verdict": "fix"}, {"why": "근거에 숫자 1824, 1639가 없음; 182.4와 163.9로 표기됨.", "line": "Ninefold Research는 2026년 8월 20일자 보고서에서 Quillon Mobility에 대한 등급을 Buy에서 Hold로, 12개월 목표주가를 48,000원에서 41,500원으로 하향 조정했다. 이 보고서는 2026년 4월 14일자 보고서의 전망을 대체하며, FY2026 ", "problem": "number", "verdict": "fix"}], "dropped_lines": [{"why": "number", "line": "Ninefold Research는 2026년 8월 20일 기준으로 Quillon Mobility Co., Ltd.에 대해 Hold 등급과 12개월 목표주가 41,500원을 제시했다. 이는 같은 증권사가 2026년 4월 14일에 발표한 Buy 등급과 목표주가 48,000원을 대체한 것이다.", "numbers": ["8", "4"]}], "lead_repaired": false, "thin_sections": 0, "cited_segments": 3, "prompt_version": "2026-12-13.1+synthesis1", "dropped_numbers": 1, "dropped_uncited": 0, "evidence_tokens": 619, "carried_sections": 0, "dropped_off_picture": 0}', 0, 0, '2026-12-14 05:18:39.467028+00', '2026-12-14 05:18:39.467028+00', NULL, NULL, NULL, '[]'),
	('art_56ftn30q8gyvkjnz', 'top_e79rvcnsvn3gs0s8', 'aud_all@0', '{aud_all}', 0, 'Quillon Mobility 목표주가 및 실적 전망 변화', 'quillonmobility목표주가및실적전망변화', 'Ninefold Research는 2026년 4월 Quillon Mobility에 대해 Buy 등급과 목표주가 48,000원을 제시했으나, 2026년 8월 Garam City의 전동 스쿠터 주차 규제 강화(견인 유예 시간 단축 및 보관료 인상)를 반영해 등급을 Hold로, 목표주가를 41,500원으로 하향 조정했다. 같은 기간 Quillon Mobility의 2026년 상반기 실적은 매출 83,090백만 원, 영업이익 3,735백만 원을 기록했다.', 'rev_wcb065t4w1mp08x5', 'published', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 21, "claims": {"dropped": 5, "untrusted": 0, "held_lines": [{"why": "number_not_cited", "line": "Ninefold Research는 2026년 4월 14일 Quillon Mobility Co., Ltd.에 대해 Buy 등급과 12개월 목표주가 48,000원으로 분석을 시작했다. 같은 해 8월 20일에는 등급을 Buy에서 Hold로, 목표주가를 48,000원에서 41,500원으로 하향 조정했다. 이는 Garam City가 2026년 10월 1일부터 시행하", "numbers": ["10"]}, {"why": "number_not_cited", "line": "Ninefold Research는 2026년 4월 보고서에서 2026 회계연도 매출 1,824억 원, 영업이익률 9.1%를 전망했다. 2026년 8월 보고서에서는 2026 회계연도 매출 전망을 1,639억 원으로, 영업이익률 전망을 6.2%로 각각 낮췄다.", "numbers": ["1824", "1639"]}, {"why": "number_not_cited", "line": "Ninefold Research는 2026년 8월 보고서에서 전망 하향의 원인으로 Garam City의 규제 개정을 꼽았다. 개정안은 견인 유예 시간을 50분에서 35분으로 단축하고, 견인된 스쿠터의 일일 보관료를 8,000원에서 12,000원으로 인상한다. Ninefold Research는 2026년 2분기 Quillon Mobility가 지급한 견인 및", "numbers": ["2410"]}, {"why": "number_not_cited", "line": "Garam City의 개정된 규정은 2026년 10월 1일부터 시행된다. Quillon Mobility는 2026년 상반기 운영 보고서에서 4분기에 견인 및 보관 비용이 증가할 것으로 예상했으며, 9월 말까지 동부구에 RoveDock 도킹 스테이션 40기를 개장할 계획이라고 밝혔다. Ninefold Research는 2026년 8월 보고서에서 RoveDoc", "numbers": ["10"]}, {"why": "number_not_cited", "line": "- **전망 변화**: Ninefold Research는 2026년 4월에서 8월 사이에 Quillon Mobility의 2026 회계연도 매출 전망을 1,824억 원에서 1,639억 원으로, 영업이익률 전망을 9.1%에서 6.2%로 하향 조정했다. 이는 같은 기간 Quillon Mobility가 발표한 2026년 상반기 실적(매출 830.9억 원, 영업이", "numbers": ["1824", "1639", "830.9"]}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 19, "fix": 6, "cite": 0, "drop": 1, "kinds": {"fact": 16, "opinion": 2, "forecast": 5, "synthesis": 2}, "failed": false, "checked": 26, "linking": 0, "misread": 6, "problems": {"number": 2, "not_stated": 1, "opinion_as_fact": 4}, "unquoted": 0, "unverified": 0, "unsupported": 1, "cites_unquoted": 10, "completion_tokens": 4663}, "patched": 0, "coverage": 1, "evidence": 14, "sections": 5, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [{"why": "등급과 목표주가는 Ninefold Research의 의견/전망이므로 ''제시했다''는 사실처럼 썼으나 근거는 의견임. 영업이익은 [S7]에 있으나 ''영업이익''이라는 단어가 없으므로 ''영업이익''을 ''operating pr", "line": "Ninefold Research는 2026년 4월 Quillon Mobility에 대해 Buy 등급과 목표주가 48,000원을 제시했으나, 2026년 8월 Garam City의 전동 스쿠터 주차 규제 강화(견인 유예 시간 단축 및 보관료 인상)를 반영해 등급을 Hold로, 목표주가를 4", "problem": "opinion_as_fact", "verdict": "fix"}, {"why": "등급과 목표주가는 Ninefold Research의 의견/전망이므로 ''분석을 시작했다''는 사실처럼 썼으나 근거는 의견임. 숫자 10은 [S12]에 없으므로 제거.", "line": "Ninefold Research는 2026년 4월 14일 Quillon Mobility Co., Ltd.에 대해 Buy 등급과 12개월 목표주가 48,000원으로 분석을 시작했다. 같은 해 8월 20일에는 등급을 Buy에서 Hold로, 목표주가를 48,000원에서 41,500원으로 하향", "problem": "opinion_as_fact", "verdict": "fix"}, {"why": "전망을 사실처럼 썼음. ''전망했다''로 고침. 숫자 1824, 1639는 [S3][S13]에 있음.", "line": "Ninefold Research는 2026년 4월 보고서에서 2026 회계연도 매출 1,824억 원, 영업이익률 9.1%를 전망했다. 2026년 8월 보고서에서는 2026 회계연도 매출 전망을 1,639억 원으로, 영업이익률 전망을 6.2%로 각각 낮췄다.", "problem": "opinion_as_fact", "verdict": "fix"}, {"why": "규제 개정은 사실이지만, 전망 하향 원인은 Ninefold Research의 의견/분석이므로 ''꼽았다''는 의견으로 처리. 숫자 2410은 [S12]에 124.1 million으로 있음.", "line": "Ninefold Research는 2026년 8월 보고서에서 전망 하향의 원인으로 Garam City의 규제 개정을 꼽았다. 개정안은 견인 유예 시간을 50분에서 35분으로 단축하고, 견인된 스쿠터의 일일 보관료를 8,000원에서 12,000원으로 인상한다. Ninefold Resear", "problem": "opinion_as_fact", "verdict": "fix"}, {"why": "근거 번호가 없으며, [S5]는 분기별 실적 표를 제공하지만 ''다음과 같다''는 문장 자체는 근거에 없음.", "line": "Quillon Mobility의 분기별 실적은 다음과 같다.", "problem": "not_stated", "verdict": "drop"}, {"why": "근거에 없는 숫자 10 제거", "line": "Garam City의 개정된 규정은 2026년 10월 1일부터 시행된다. Quillon Mobility는 2026년 상반기 운영 보고서에서 4분기에 견인 및 보관 비용이 증가할 것으로 예상했으며, 9월 말까지 동부구에 RoveDock 도킹 스테이션 40기를 개장할 계획이라고 밝혔다. N", "problem": "number", "verdict": "fix"}, {"why": "근거에 없는 숫자 1824, 1639, 830.9 제거", "line": "- **전망 변화**: Ninefold Research는 2026년 4월에서 8월 사이에 Quillon Mobility의 2026 회계연도 매출 전망을 1,824억 원에서 1,639억 원으로, 영업이익률 전망을 9.1%에서 6.2%로 하향 조정했다. 이는 같은 기간 Quillon Mob", "problem": "number", "verdict": "fix"}], "dropped_lines": [{"why": "number", "line": "지역별로는 동부구가 매출 31,420백만 원(전년 동기 대비 +6.2%), 영업이익 2,140백만 원(영업이익률 6.8%)을 기록했다. 서부구는 매출 28,960백만 원(전년 동기 대비 -3.8%), 영업손실 310백만 원(영업이익률 -1.1%)을 기록했으며, 이는 5월에 강변 구역에서 스쿠터 120대를 이동하는 비용이 포함된 결과다. 도심은 매출 22,7", "numbers": ["5"]}], "lead_repaired": false, "thin_sections": 0, "cited_segments": 9, "prompt_version": "2026-12-13.1+synthesis1", "dropped_numbers": 1, "dropped_uncited": 0, "evidence_tokens": 1288, "carried_sections": 0, "dropped_off_picture": 0}', 0, 0, '2026-12-14 05:18:50.483601+00', '2026-12-14 05:18:50.483601+00', NULL, NULL, NULL, '[]'),
	('art_85hzvjvhdkm85mh6', 'top_1y5642ne88n5jr2w', 'aud_all@0', '{aud_all}', 0, '가람 모빌리티 소식 제2호', '가람모빌리티소식제2호', '가람 모빌리티 소식 제2호는 가람시 교통정책과가 2026년 6월 30일 발행한 가상의 소식지로, 동부구의 공유 전동킥보드 주차 세칙 시행과 물빛천 산책로 즉시 견인 구간 지정 등 지역 교통 정책 변화를 다룬다. 또한 2026년 2분기 견인 실적과 퀼론모빌리티의 거치대 설치 계획을 포함하며, 다음 호에서는 설치 이후의 주차 실태를 예고한다.', 'rev_jyzew9dbhsxvhm2c', 'published', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 6, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 2, "fix": 0, "cite": 0, "drop": 0, "kinds": {"fact": 1, "synthesis": 1}, "failed": false, "checked": 2, "linking": 0, "misread": 0, "problems": {}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 902}, "carried": {"lines": 5, "carried": 5}, "patched": 0, "coverage": 1, "evidence": 7, "sections": 6, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [], "dropped_lines": [], "lead_repaired": true, "thin_sections": 3, "cited_segments": 7, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 351, "carried_sections": 5, "dropped_off_picture": 0}', 0, 0, '2026-12-14 05:15:05.957344+00', '2026-12-14 05:17:57.730346+00', 'review', 'usr_nx7ececfyccha2jx', '2026-12-14 05:20:39.347878+00', '[]'),
	('art_bhjn5k3abznnkhx2', 'top_v6zk4ee2wbagvxaq', 'aud_all@0', '{aud_all}', 0, 'RoveDock RD-200 Docking Station Installation and Operation Manual', 'rovedockrd200dockingstationinstallationandoperationmanual', 'Quillon Mobility Co., Ltd.가 2026년 5월에 발행한 RoveDock RD-200 도킹 스테이션의 설치 및 운영 매뉴얼이다. RD-200(6베이)과 RD-200X(10베이) 두 모델을 다루며, 사이트 플래너, 설치자, 운영 직원을 대상으로 안전, 기술 사양, 사이트 요구사항, 설치, 시운전, 일일 운영, 유지보수, 문제 해결 절차를 제공한다. 핵심 규칙으로 Rated Dock Interval (RDI)은 72시간이며, 반환 확인 메시지가 수신되어야 렌탈이 종료된다.', 'rev_c7hbckd730ndwxkk', 'published', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 47, "claims": {"dropped": 1, "untrusted": 0, "held_lines": [{"why": "number_not_cited", "line": "- **[[Bay]]**: 도크의 주차 위치 하나로, 잠금 조, 충전 접점, 상태 표시등을 갖춘다. RD-200은 6개, RD-200X는 10개의 베이를 가진다.", "numbers": ["10"]}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 6, "verify": {"ok": 56, "fix": 2, "cite": 0, "drop": 0, "kinds": {"fact": 58}, "failed": false, "checked": 58, "linking": 0, "misread": 2, "problems": {"number": 2}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 17, "completion_tokens": 9189}, "carried": {"lines": 18, "carried": 18}, "patched": 5, "coverage": 1, "evidence": 41, "sections": 13, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [{"why": "RD-200X의 베이 수는 10개이므로 10으로 수정", "line": "- **[[Bay]]**: 도크의 주차 위치 하나로, 잠금 조, 충전 접점, 상태 표시등을 갖춘다. RD-200은 6개, RD-200X는 10개의 베이를 가진다.", "problem": "number", "verdict": "fix"}, {"why": "RD-200X의 베이 수는 10이므로 10으로 수정", "line": "| 베이 수 (개) | 6 | 12  |", "problem": "number", "verdict": "fix"}], "dropped_lines": [], "lead_repaired": false, "thin_sections": 0, "cited_segments": 41, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 3399, "carried_sections": 0, "dropped_off_picture": 0}', 0, 0, '2026-12-14 05:16:02.714658+00', '2026-12-14 05:16:02.714658+00', 'locked', 'usr_nx7ececfyccha2jx', '2026-12-14 05:20:39.330293+00', '[]'),
	('art_xtb92vyq789rywvf', 'top_ntwv25ydewvw3hdb', 'aud_p6xs03hqnywwgf8r@0', '{aud_p6xs03hqnywwgf8r}', 0, '공유 전동킥보드 관리 실무회의 결과', '공유전동킥보드관리실무회의결과', '가람시 교통정책과가 2026년 6월 4일 개최한 공유 전동킥보드 관리 실무회의의 결과를 기록한 내부 회의록이다. 회의에서는 견인 유예시간을 50분에서 35분으로 줄이고 보관료를 1일 12,000원으로 인상하기로 결정했으며, 물푸레길 거점 시범 주차구역(GR-PILOT-07)을 2026년 7월 1일부터 3개월간 운영하기로 했다.', 'rev_cxtcnr6yjw7m9qkx', 'published', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 17, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 20, "fix": 0, "cite": 0, "drop": 0, "kinds": {"fact": 20}, "failed": false, "checked": 20, "linking": 0, "misread": 0, "problems": {}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 2775}, "carried": {"lines": 14, "carried": 14}, "patched": 1, "coverage": 1, "evidence": 6, "sections": 5, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [], "dropped_lines": [{"why": "uncited", "line": "견인 유예시간 | 3월부터 5월까지 신고 1,912건 가운데 유예시간 50분 안에 옮겨진 기기는 61% | 유예시간이 길어 보행 불편이 오래 이어진다는 민원이 많음"}, {"why": "uncited", "line": "보관료 | 공유 전동킥보드 1일 8,000원 | 인근 시 평균 11,500원보다 낮아 장기 방치가 늘어남"}, {"why": "uncited", "line": "시범 주차구역 | 물푸레길 거점 후보지 3곳 현장 확인 완료 | 운영사가 거치대 설치비를 부담하기로 함"}], "lead_repaired": false, "thin_sections": 0, "cited_segments": 6, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 0, "dropped_uncited": 3, "evidence_tokens": 429, "carried_sections": 0, "dropped_off_picture": 0}', 0, 0, '2026-12-14 05:14:40.360085+00', '2026-12-14 05:14:40.360085+00', NULL, NULL, NULL, '[]'),
	('art_4qmgwq0c5t3r05x8', 'top_4hhdvc7fx9kbcs69', 'aud_all+aud_p6xs03hqnywwgf8r@0', '{aud_all,aud_p6xs03hqnywwgf8r}', 0, '퀼론모빌리티', '퀼론모빌리티', '퀼론모빌리티는 2026년 7월 1일부터 동부구 지하철역 주변에 거치대 RoveDock 40대를 설치한다. 이는 공유 전동킥보드의 주차 문제를 개선하기 위한 조치로, 교통정책과와 운영팀이 함께 논의한 결과이다.', 'rev_364aa5p82y7mee82', 'published', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 3, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "folded": ["거치대 설치 계획"], "quoted": 1, "verify": {"ok": 3, "fix": 0, "cite": 0, "drop": 1, "kinds": {"fact": 1, "opinion": 1, "unconfirmed": 1}, "failed": false, "checked": 4, "linking": 0, "misread": 1, "problems": {"unmarked_synthesis": 1}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 877}, "patched": 0, "coverage": 1, "evidence": 3, "sections": 2, "line_gaps": [], "amendments": 0, "folded_into": [""], "detail_links": 0, "verify_notes": [{"why": "여러 출처를 종합했으나 문장에 종합임을 밝히지 않음", "line": "퀼론모빌리티는 가람시 공유 전동킥보드 시장의 1위 사업자이다. 서린투자리서치는 2026년 5월 7일 기준 투자의견 중립, 목표주가 39,000원을 제시했으며, 견인 비용 증가가 실적 부담 요인이라고 보았다. 가람시 교통정책과는 2026년 6월 4일 실무회의를 열었고, 같은 해 6월 30", "problem": "unmarked_synthesis", "verdict": "fix"}], "dropped_lines": [{"why": "number", "line": "퀼론모빌리티는 가람시 공유 전동킥보드 시장의 1위 사업자이다. 서린투자리서치는 2026년 5월 7일 기준 퀼론모빌리티에 대한 투자의견을 중립으로 제시하고, 12개월 목표주가를 39,000원으로 정했다. 서린투자리서치는 견인 비용이 늘어나는 흐름이 실적의 부담이라고 보았다.", "numbers": ["5"]}], "lead_repaired": true, "thin_sections": 1, "cited_segments": 3, "prompt_version": "2026-12-13.1", "dropped_numbers": 1, "dropped_uncited": 0, "evidence_tokens": 159, "carried_sections": 0, "dropped_off_picture": 0}', 0, 0, '2026-12-14 05:17:09.177138+00', '2026-12-14 05:17:09.177138+00', NULL, NULL, NULL, '[]'),
	('art_fg190tjth9h3ajn6', 'top_4hhdvc7fx9kbcs69', 'aud_all@0', '{aud_all}', 0, '퀼론모빌리티', '퀼론모빌리티', '퀼론모빌리티: 투자의견 중립, 목표주가 39,000원 요약 (서린투자리서치, 2026-05-07)', 'rev_jmrq6xsbpy47kbkq', 'published', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 1, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 2, "verify": {"ok": 3, "fix": 0, "cite": 0, "drop": 0, "kinds": {"fact": 2, "opinion": 1}, "failed": false, "checked": 3, "linking": 0, "misread": 0, "problems": {}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 475}, "patched": 0, "coverage": 1, "evidence": 2, "sections": 0, "line_gaps": [], "amendments": 0, "detail_links": 0, "lead_settled": {"left": 0, "fromBody": 1, "fromLead": 0}, "verify_notes": [], "dropped_lines": [{"why": "number", "line": "서린투자리서치는 2026년 5월 7일 기준 보고서에서 퀼론모빌리티에 대한 투자의견을 중립으로 제시하고, 12개월 목표주가를 39,000원으로 정했다. 동 보고서는 퀼론모빌리티가 가람시 공유 전동킥보드 시장의 1위 사업자이지만, 견인 비용이 늘어나는 흐름이 실적의 부담이라고 보았다.", "numbers": ["5"]}, {"why": "number", "line": "가람시 교통정책과가 2026년 6월 30일 발행한 소식지에 따르면, 퀼론모빌리티는 2026년 7월 1일부터 동부구 지하철역 주변에 거치대 RoveDock 40대를 설치한다.", "numbers": ["6"]}], "lead_repaired": false, "thin_sections": 0, "cited_segments": 2, "prompt_version": "2026-12-13.1", "dropped_numbers": 2, "dropped_uncited": 0, "evidence_tokens": 103, "carried_sections": 0, "dropped_off_picture": 0}', 0, 0, '2026-12-14 05:17:17.544634+00', '2026-12-14 05:17:17.544634+00', NULL, NULL, NULL, '[]'),
	('art_2wrw9baqcyzj76nh', 'top_65ms3shbf6h30gcj', 'aud_all+aud_p6xs03hqnywwgf8r@0', '{aud_all,aud_p6xs03hqnywwgf8r}', 0, '견인 유예시간', '견인유예시간', '견인 유예시간은 가람시 공유 전동킥보드 주차 관리 규정에서 정의한, 신고 접수 후 견인을 시작하기까지 운영사에 부여된 대기 시간이다[@seg_5f4w8hgvfjcfy865]. 2026년 3월부터 5월까지의 신고 현황에서 유예시간 50분 내에 기기가 옮겨진 비율이 61%에 그쳐 보행 불편을 초래한다는 민원이 제기되었고[@seg_1z7wc4h58p0dy4gc], 이에 따라 시는 유예시간을 35분으로 단축하는 개정안을 마련하여 2026년 9월 중 공포했다[@seg_qaq6hygxa3abwdv3][@seg_41tsmq3nhsbdfw5v]. 그러나 동부구는 자체 세칙을 통해 관할 구역 내에서 유예시간을 90분으로 별도 운영하고 있다[@seg_6kvvtdvzhwt8hng5]. 동부구 세칙 시행 초기에는 유예시간이 120분이었으나[@seg_20q64xk9zmvy35mj], 이후 개정되었다.', 'rev_xxr47b98bf9fvfbh', 'published', '{"mode": "amend", "amend": {"kept": 0, "changes": 1, "deleted": 0, "ignored": 0, "version": "2026-12-08.5", "inserted": 1, "replaced": 0, "unsupported": 0}, "model": "deepseek/deepseek-v4-flash", "units": 5, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 0, "fix": 1, "cite": 0, "drop": 0, "kinds": {"unconfirmed": 1}, "failed": false, "checked": 1, "linking": 0, "misread": 1, "problems": {"number": 1}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 215}, "patched": 0, "coverage": 1, "evidence": 8, "sections": 2, "line_gaps": [], "amendments": 1, "detail_links": 0, "verify_notes": [{"why": "날짜 2026-12-14는 근거에 없음", "line": "- 공유 전동킥보드 주차 자주 묻는 질문(초안, 배포 전, 2026-12-14)은 은사시공원 둘레길 시범구역에서 2026년 11월부터 견인 유예시간을 30분으로 줄여 시범 운영할 계획이라고 밝혔다.", "problem": "number", "verdict": "fix"}], "dropped_lines": [], "lead_repaired": false, "thin_sections": 0, "cited_segments": 8, "prompt_version": "2026-12-13.1", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 717, "carried_sections": 0, "dropped_off_picture": 0}', 0, 0, '2026-12-14 05:17:10.459214+00', '2026-12-14 05:23:01.825621+00', NULL, NULL, NULL, '[]'),
	('art_emcvcpdhpse2z68f', 'top_4q42qpngcn3egex6', 'aud_all+aud_p6xs03hqnywwgf8r@0', '{aud_all,aud_p6xs03hqnywwgf8r}', 0, '공유 전동킥보드', '공유전동킥보드', '가람시에서 공유 전동킥보드는 「가람시 공유 전동킥보드 주차 관리 규정」에 따라 주차 금지구역에 세울 수 없으며, 신고 시 견인 유예시간이 적용된다. 가람시 동부구는 별도 세칙을 두어 견인 유예시간과 즉시 견인 구간을 정하고 있다. 2026년 3월 시범 운영 기간 중 1,248건이 견인되었고, 2분기에는 3,906건이 견인되었다.', 'rev_1cb9gw44qn79sagx', 'published', '{"mode": "amend", "amend": {"kept": 0, "changes": 1, "deleted": 0, "ignored": 4, "version": "2026-12-08.5", "inserted": 1, "replaced": 0, "unsupported": 0}, "model": "deepseek/deepseek-v4-flash", "units": 8, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 3, "verify": {"ok": 1, "fix": 0, "cite": 0, "drop": 0, "kinds": {"fact": 1}, "failed": false, "checked": 1, "linking": 0, "misread": 0, "problems": {}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 286}, "patched": 0, "coverage": 1, "evidence": 17, "sections": 5, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [], "dropped_lines": [], "lead_repaired": false, "thin_sections": 0, "cited_segments": 13, "prompt_version": "2026-12-13.1", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 1408, "carried_sections": 0, "dropped_off_picture": 0}', 0, 0, '2026-12-14 05:17:13.483253+00', '2026-12-14 07:55:29.707034+00', NULL, NULL, NULL, '[]'),
	('art_0dptkn3h05q3va95', 'top_65ms3shbf6h30gcj', 'aud_all@0', '{aud_all}', 0, '견인 유예시간', '견인유예시간', '견인 유예시간은 시장이 운영사에 신고 사실을 알린 시점부터 견인을 지연하는 시간을 의미하며, 가람시 규정은 35분, 동부구 세칙은 90분의 유예시간을 적용하고 있다[@seg_5f4w8hgvfjcfy865][@seg_41tsmq3nhsbdfw5v][@seg_6kvvtdvzhwt8hng5]. 동부구 세칙은 2026년 6월 시행 당시 120분이었으나, 2026년 11월 개정을 통해 90분으로 단축되었다[@seg_20q64xk9zmvy35mj][@seg_6kvvtdvzhwt8hng5]. 한편 서린투자리서치는 2026년 5월 보고서에서 견인 유예시간 축소가 비용 증가를 초래할 수 있다고 분석했다[@seg_dkrmak9qzff7a1x1].', 'rev_cf47r26jh3wtqxcp', 'published', '{"mode": "amend", "amend": {"kept": 0, "changes": 1, "deleted": 0, "ignored": 0, "version": "2026-12-08.5", "inserted": 1, "replaced": 0, "unsupported": 0}, "model": "deepseek/deepseek-v4-flash", "units": 5, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 1, "fix": 0, "cite": 0, "drop": 0, "kinds": {"unconfirmed": 1}, "failed": false, "checked": 1, "linking": 0, "misread": 0, "problems": {}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 144}, "patched": 0, "coverage": 1, "evidence": 6, "sections": 2, "line_gaps": [], "amendments": 1, "detail_links": 0, "verify_notes": [], "dropped_lines": [], "lead_repaired": false, "thin_sections": 0, "cited_segments": 6, "prompt_version": "2026-12-13.1", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 495, "carried_sections": 0, "dropped_off_picture": 0}', 0, 0, '2026-12-14 05:17:20.627385+00', '2026-12-14 05:23:01.825621+00', NULL, NULL, NULL, '[]'),
	('art_z2jbz2s16bj70644', 'top_4q42qpngcn3egex6', 'aud_all@0', '{aud_all}', 0, '공유 전동킥보드', '공유전동킥보드', '가람시에서 운영되는 공유 전동킥보드는 무인 대여 방식으로 빌려주는 최고속도 시속 25킬로미터 이하의 전동킥보드이다. 가람시와 동부구는 각각 주차 관리 규정과 세칙을 시행하여 주차 금지구역과 견인 유예시간을 정하고 있으며, 2026년 3월부터 6월까지 견인 실적이 집계되었다. 거치대 설치는 주변 지역의 주차 준수율을 높이는 효과가 있는 것으로 관찰되었다.', 'rev_c2v32gc4vxatm6jp', 'published', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 9, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 1, "fix": 6, "cite": 0, "drop": 0, "kinds": {"fact": 4, "opinion": 1, "synthesis": 2}, "failed": false, "checked": 7, "linking": 0, "misread": 6, "problems": {"time": 2, "number": 1, "opinion_as_fact": 1, "unmarked_synthesis": 2}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 2308}, "patched": 3, "coverage": 1, "evidence": 14, "sections": 5, "line_gaps": [], "amendments": 0, "detail_links": 0, "patch_rounds": 2, "verify_notes": [{"why": "여러 출처를 견주거나 묶은 줄인데 종합임을 문장으로 밝히지 않음", "line": "가람시에서 운영되는 공유 전동킥보드는 무인 대여 방식으로 빌려주는 최고속도 시속 25킬로미터 이하의 전동킥보드이다. 가람시와 동부구는 각각 주차 관리 규정과 세칙을 시행하여 주차 금지구역과 견인 유예시간을 정하고 있으며, 2026년 3월부터 6월까지 견인 실적이 집계되었다. 거치대 설치", "problem": "unmarked_synthesis", "verdict": "fix"}, {"why": "50분은 개정 전 규정이므로 시점을 명시해야 함", "line": "견인 유예시간은 시장이 운영사에 신고 사실을 알린 때부터 견인을 미루는 시간을 말한다. 가람시 규정상 견인 유예시간은 35분(2026-09-01 개정 전에는 50분)이다. 다만 횡단보도, 버스정류장 승강장, 점자블록 위에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.", "problem": "time", "verdict": "fix"}, {"why": "120분은 개정 전이므로 시점을 명시해야 함", "line": "가람시 동부구에서는 2026년 6월 1일부터 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」이 시행되었다. 동부구 관할 구역의 견인 유예시간은 90분(2026-11-16 개정 전에는 120분)이며, 견인료는 1건에 25,000원이다. 구청장이 공고로 지정한 하천 산책로 구간에 세워진 ", "problem": "time", "verdict": "fix"}, {"why": "여러 출처를 견주는 줄인데 종합임을 문장으로 밝히지 않음", "line": "가람시 규정과 동부구 세칙은 견인 유예시간이 다르다. 가람시 규정은 35분이고, 동부구 세칙은 90분이다. 동부구 세칙은 동부구 관할 구역에 한해 적용되며, 동부구 밖에서는 시 규정이 적용된다.", "problem": "unmarked_synthesis", "verdict": "fix"}, {"why": "근거는 서린투자리서치의 의견이므로 확정된 사실로 쓰면 안 됨", "line": "- 공유 전동킥보드 시장의 1위 사업자는 퀼론모빌리티이다.", "problem": "opinion_as_fact", "verdict": "fix"}, {"why": "근거[S1]에 ''20''이라는 숫자가 없음; 제정일은 [S2]에 있음.", "line": "- 가람시 동부구는 2026년 5월 20일 제정된 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」 제3조제2항에 따라 하천 산책로 구간을 즉시 견인 구간으로 지정하여 공고했다.", "problem": "number", "verdict": "fix"}], "dropped_lines": [], "lead_repaired": false, "thin_sections": 0, "cited_segments": 13, "prompt_version": "2026-12-13.1", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 1181, "carried_sections": 3, "dropped_off_picture": 0}', 0, 0, '2026-12-14 05:17:25.200282+00', '2026-12-14 07:55:29.756864+00', NULL, NULL, NULL, '[]');


--
-- Data for Name: audiences; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.audiences VALUES
	('aud_all', '5ef5ef0364b6939c4ca61f34', '전체 사용자', '{all}', '2026-12-14 05:14:14.358376+00'),
	('aud_gn99szgte98vvk3v', '2bd040ccce1c1933386fd16d', 'Demo (members only)', '{user:usr_nx7ececfyccha2jx}', '2026-12-14 05:23:01.607183+00'),
	('aud_p6xs03hqnywwgf8r', '17373ca1c7634a4be4a13861', 'Members', '{members}', '2026-12-14 05:14:14.438542+00');


--
-- Data for Name: citations; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.citations VALUES
	('rev_386zy900677wrg19', 'seg_ah3ccwvk5x66em9a', 4),
	('rev_386zy900677wrg19', 'seg_jz2v5h8ern436jxf', 4),
	('rev_386zy900677wrg19', 'seg_nsmq4kgvc3gz5gzq', 3),
	('rev_386zy900677wrg19', 'seg_f1v7psq7ffmz61aa', 1),
	('rev_cxtcnr6yjw7m9qkx', 'seg_9gmshxsckmpjb1qd', 1),
	('rev_cxtcnr6yjw7m9qkx', 'seg_qaq6hygxa3abwdv3', 5),
	('rev_cxtcnr6yjw7m9qkx', 'seg_9tngq4k70rkhqjc2', 1),
	('rev_cxtcnr6yjw7m9qkx', 'seg_gvfc3nkd8h6bsebp', 4),
	('rev_cxtcnr6yjw7m9qkx', 'seg_1z7wc4h58p0dy4gc', 4),
	('rev_cxtcnr6yjw7m9qkx', 'seg_sj7mn5y9bpn9hvja', 3),
	('rev_vmasyhat21t50a44', 'seg_vq9rv4zdb31jys38', 2),
	('rev_vmasyhat21t50a44', 'seg_xz3j03ke14e5ydjd', 2),
	('rev_vmasyhat21t50a44', 'seg_xyp9za7jje99wpsj', 2),
	('rev_vmasyhat21t50a44', 'seg_5f4w8hgvfjcfy865', 4),
	('rev_vmasyhat21t50a44', 'seg_42f6n4mbs6rqnnp8', 5),
	('rev_vmasyhat21t50a44', 'seg_3pf56z153qd65214', 1),
	('rev_vmasyhat21t50a44', 'seg_9w9n8e0vcamexqzj', 3),
	('rev_vmasyhat21t50a44', 'seg_4jy27tzyjrm2wz0w', 2),
	('rev_vmasyhat21t50a44', 'seg_eyf3130r93vfqte8', 7),
	('rev_vmasyhat21t50a44', 'seg_116mpcc1ckw7wxay', 2),
	('rev_vmasyhat21t50a44', 'seg_4q26jj4rysx4xkhm', 1),
	('rev_vmasyhat21t50a44', 'seg_3q9agb1fn1x9g5ye', 1),
	('rev_vxbsz5jj3fym4y5c', 'seg_jypcj5p8wxntyn78', 3),
	('rev_vxbsz5jj3fym4y5c', 'seg_wh4tsja2fnsyg30a', 2),
	('rev_vxbsz5jj3fym4y5c', 'seg_gpjqsexhwv0ggdj2', 3),
	('rev_vxbsz5jj3fym4y5c', 'seg_th89w3a7dq36w7ch', 1),
	('rev_vxbsz5jj3fym4y5c', 'seg_chs0aeqwc5x464d8', 2),
	('rev_vxbsz5jj3fym4y5c', 'seg_z5yyk3bp0734n02h', 2),
	('rev_vxbsz5jj3fym4y5c', 'seg_71hpy1d4t0aqggwj', 2),
	('rev_vxbsz5jj3fym4y5c', 'seg_vw5b5ggtt3ef834a', 1),
	('rev_v4q739nkkce9j54j', 'seg_f3bgt17z2728m5tt', 2),
	('rev_v4q739nkkce9j54j', 'seg_61pzm36wav0h0zzt', 2),
	('rev_v4q739nkkce9j54j', 'seg_44e3jczd5bfkq6jy', 4),
	('rev_cy5f3abb2qe4wkhj', 'seg_hkpykspcazj7kcxj', 6),
	('rev_cy5f3abb2qe4wkhj', 'seg_th4bedq1apfpaby1', 1),
	('rev_cy5f3abb2qe4wkhj', 'seg_np9nvjtr7gp2cj3c', 1),
	('rev_cy5f3abb2qe4wkhj', 'seg_1htv0q8rs0myw5h6', 1),
	('rev_wnnqtvtadbvqmtgh', 'seg_svr3brfcnvxx6fa8', 2),
	('rev_wnnqtvtadbvqmtgh', 'seg_340jw7medydxs34p', 4),
	('rev_wnnqtvtadbvqmtgh', 'seg_zyschq1gpbt82gra', 3),
	('rev_wnnqtvtadbvqmtgh', 'seg_pnwrht3qf7z59sye', 3),
	('rev_wnnqtvtadbvqmtgh', 'seg_zw8j6t0axp5qsbca', 2),
	('rev_wnnqtvtadbvqmtgh', 'seg_x2dbktrnf4khrdad', 1),
	('rev_ctd3khy6pne7ztew', 'seg_x2dbktrnf4khrdad', 5),
	('rev_dw11yrsh024bwerr', 'seg_6chzdw5v7r7dgwhc', 4),
	('rev_dw11yrsh024bwerr', 'seg_s5wjwbvpeg6ded01', 4),
	('rev_dw11yrsh024bwerr', 'seg_c78f6vm3mmshd001', 2),
	('rev_dw11yrsh024bwerr', 'seg_dkrmak9qzff7a1x1', 2),
	('rev_dw11yrsh024bwerr', 'seg_9thwh8r7nrne2pv5', 1),
	('rev_be1dajd4017b7pby', 'seg_pwp312meq3hfrvzp', 3),
	('rev_be1dajd4017b7pby', 'seg_20q64xk9zmvy35mj', 4),
	('rev_be1dajd4017b7pby', 'seg_73pjhhswq19579p5', 3),
	('rev_be1dajd4017b7pby', 'seg_qmzn0ht8d1bxqy7f', 2),
	('rev_be1dajd4017b7pby', 'seg_wgy927ez2293eg56', 2),
	('rev_be1dajd4017b7pby', 'seg_8bj8p0m9heqsxw81', 1),
	('rev_8hybkcwhnj6q473a', 'seg_hxzg5pqmkjpz7852', 4),
	('rev_f45qc821n8g87rgw', 'seg_yy55wnfr2kt9j6t5', 2),
	('rev_f45qc821n8g87rgw', 'seg_6a7b4kpm6sm566jv', 6),
	('rev_f45qc821n8g87rgw', 'seg_0ac4nne607y2b3gn', 4),
	('rev_f45qc821n8g87rgw', 'seg_t9va29t3wsd4jsyp', 5),
	('rev_f45qc821n8g87rgw', 'seg_6ktz82938s686rcs', 2),
	('rev_f45qc821n8g87rgw', 'seg_c3kq5dg8js0tys5j', 2),
	('rev_66qbqqxrjdb3je7c', 'seg_h4e64c3t1s41de6b', 5),
	('rev_66qbqqxrjdb3je7c', 'seg_wnk72ntc4ph1cyac', 6),
	('rev_66qbqqxrjdb3je7c', 'seg_w0ntepqz39xk08r4', 1),
	('rev_66qbqqxrjdb3je7c', 'seg_f6sn3v2c8ezz1szt', 1),
	('rev_bfnbrddt5hbemxjk', 'seg_8sswt7qv8t8k4f3w', 5),
	('rev_bfnbrddt5hbemxjk', 'seg_fmynr9zg06qahmxt', 8),
	('rev_bfnbrddt5hbemxjk', 'seg_yb598zsszr7frwnd', 6),
	('rev_bfnbrddt5hbemxjk', 'seg_2sg0f03d5aa3vh7x', 3),
	('rev_bfnbrddt5hbemxjk', 'seg_ft17bz6tba9ch3jz', 4),
	('rev_bfnbrddt5hbemxjk', 'seg_e68knmvrrrkkdqgz', 3),
	('rev_bfnbrddt5hbemxjk', 'seg_xrz7s6qfabvsabbc', 2),
	('rev_bfnbrddt5hbemxjk', 'seg_wxpvpny7hf6xk72v', 5),
	('rev_vhemp8ha05ythqfd', 'seg_vz4ezz3b4y9vp2qz', 8),
	('rev_yfb9xe7nkvmsg1wm', 'seg_sf2qptsvgdfqhsjv', 3),
	('rev_yfb9xe7nkvmsg1wm', 'seg_ff1arbdzeadzx1r5', 4),
	('rev_yfb9xe7nkvmsg1wm', 'seg_zk2vwy2nafynqh8b', 5),
	('rev_yfb9xe7nkvmsg1wm', 'seg_z7sd3wspctcdzdex', 4),
	('rev_yfb9xe7nkvmsg1wm', 'seg_0qr5hhvk40dwhy8f', 1),
	('rev_yfb9xe7nkvmsg1wm', 'seg_bt7187dhb6rmsgey', 3),
	('rev_yfb9xe7nkvmsg1wm', 'seg_470k5pfgtqpphdex', 1),
	('rev_c7hbckd730ndwxkk', 'seg_6jgrdgfyh1xa9gyx', 3),
	('rev_c7hbckd730ndwxkk', 'seg_bsf6km87wrrn8y6w', 3),
	('rev_c7hbckd730ndwxkk', 'seg_sfr2q9rx197f198f', 2),
	('rev_c7hbckd730ndwxkk', 'seg_mpzas54z2etdnver', 2),
	('rev_c7hbckd730ndwxkk', 'seg_9pfm4evg6ce7x9rd', 1),
	('rev_c7hbckd730ndwxkk', 'seg_f12bzw976zege66n', 1),
	('rev_c7hbckd730ndwxkk', 'seg_3q8fqak89rj0kdf2', 1),
	('rev_c7hbckd730ndwxkk', 'seg_cyadsf3vhhkv33sf', 1),
	('rev_c7hbckd730ndwxkk', 'seg_rc4bmwc8qnqzd2qr', 1),
	('rev_c7hbckd730ndwxkk', 'seg_jbe1h1vf7f5gkx3y', 1),
	('rev_c7hbckd730ndwxkk', 'seg_tp64nbfnc8t3kv25', 11),
	('rev_c7hbckd730ndwxkk', 'seg_1qkd25xvfbsf5akd', 1),
	('rev_c7hbckd730ndwxkk', 'seg_3ssnemhmed7d0k44', 1),
	('rev_c7hbckd730ndwxkk', 'seg_b7amz6ydnm3fkygv', 1),
	('rev_c7hbckd730ndwxkk', 'seg_j5z9nh9dcfdg1v46', 1),
	('rev_c7hbckd730ndwxkk', 'seg_24sy0ad07af2jnrq', 2),
	('rev_c7hbckd730ndwxkk', 'seg_3g0zsehh4jhn1rss', 2),
	('rev_c7hbckd730ndwxkk', 'seg_5d6vgnx45qsckayv', 1),
	('rev_c7hbckd730ndwxkk', 'seg_ykvt4tpr10ry0mwd', 1),
	('rev_c7hbckd730ndwxkk', 'seg_fmmbav4jkkkzwfv9', 1),
	('rev_c7hbckd730ndwxkk', 'seg_vytvm26zesq3qfr1', 1),
	('rev_c7hbckd730ndwxkk', 'seg_dx0m27spkgkqm81t', 1),
	('rev_c7hbckd730ndwxkk', 'seg_ba7680kh96b8zjvt', 1),
	('rev_c7hbckd730ndwxkk', 'seg_9vq45cv6tzew8982', 1),
	('rev_c7hbckd730ndwxkk', 'seg_z770kbxkcetygxfq', 9),
	('rev_c7hbckd730ndwxkk', 'seg_jx2cd4p15g1p0v70', 1),
	('rev_c7hbckd730ndwxkk', 'seg_kfcwkc0wa34fv6en', 1),
	('rev_c7hbckd730ndwxkk', 'seg_33531mzkfg14107n', 2),
	('rev_c7hbckd730ndwxkk', 'seg_q0awbbzm69b7xavp', 1),
	('rev_c7hbckd730ndwxkk', 'seg_0cdmk3r5cgffaxdq', 1),
	('rev_c7hbckd730ndwxkk', 'seg_az57v0ew71mjyst7', 1),
	('rev_c7hbckd730ndwxkk', 'seg_a5z0vvwx8xeyxvpw', 1),
	('rev_c7hbckd730ndwxkk', 'seg_ehs3hk1spec0zntv', 1),
	('rev_c7hbckd730ndwxkk', 'seg_mczphp78d8azqc82', 1),
	('rev_c7hbckd730ndwxkk', 'seg_816dr7wg6kfz6eyp', 11),
	('rev_c7hbckd730ndwxkk', 'seg_mrgcxccw6vr9v97g', 1),
	('rev_c7hbckd730ndwxkk', 'seg_gdshhbrykdkf44tx', 1),
	('rev_c7hbckd730ndwxkk', 'seg_fwc4c13gh3k24a83', 1),
	('rev_c7hbckd730ndwxkk', 'seg_7k0y0pvbybd4h2n6', 1),
	('rev_c7hbckd730ndwxkk', 'seg_ejr79d9a3nz648fe', 1),
	('rev_c7hbckd730ndwxkk', 'seg_kx9my63bsx6yx0zg', 1),
	('rev_67j212pefr7yy4xa', 'seg_42f6n4mbs6rqnnp8', 7),
	('rev_67j212pefr7yy4xa', 'seg_chs0aeqwc5x464d8', 4),
	('rev_67j212pefr7yy4xa', 'seg_5f4w8hgvfjcfy865', 3),
	('rev_67j212pefr7yy4xa', 'seg_vw5b5ggtt3ef834a', 1),
	('rev_364aa5p82y7mee82', 'seg_wgy927ez2293eg56', 2),
	('rev_364aa5p82y7mee82', 'seg_9tngq4k70rkhqjc2', 2),
	('rev_364aa5p82y7mee82', 'seg_6chzdw5v7r7dgwhc', 1),
	('rev_dm553kgn181ryz2n', 'seg_5f4w8hgvfjcfy865', 2),
	('rev_dm553kgn181ryz2n', 'seg_9w9n8e0vcamexqzj', 2),
	('rev_dm553kgn181ryz2n', 'seg_chs0aeqwc5x464d8', 2),
	('rev_dm553kgn181ryz2n', 'seg_qaq6hygxa3abwdv3', 2),
	('rev_dm553kgn181ryz2n', 'seg_1z7wc4h58p0dy4gc', 2),
	('rev_dm553kgn181ryz2n', 'seg_dkrmak9qzff7a1x1', 1),
	('rev_dm553kgn181ryz2n', 'seg_20q64xk9zmvy35mj', 1),
	('rev_te8fqnwfwfnzctqv', 'seg_5f4w8hgvfjcfy865', 2),
	('rev_te8fqnwfwfnzctqv', 'seg_340jw7medydxs34p', 4),
	('rev_te8fqnwfwfnzctqv', 'seg_20q64xk9zmvy35mj', 4),
	('rev_te8fqnwfwfnzctqv', 'seg_zyschq1gpbt82gra', 2),
	('rev_te8fqnwfwfnzctqv', 'seg_x2dbktrnf4khrdad', 1),
	('rev_te8fqnwfwfnzctqv', 'seg_qmzn0ht8d1bxqy7f', 1),
	('rev_te8fqnwfwfnzctqv', 'seg_jypcj5p8wxntyn78', 1),
	('rev_te8fqnwfwfnzctqv', 'seg_wh4tsja2fnsyg30a', 1),
	('rev_te8fqnwfwfnzctqv', 'seg_8sswt7qv8t8k4f3w', 3),
	('rev_te8fqnwfwfnzctqv', 'seg_gvfc3nkd8h6bsebp', 1),
	('rev_te8fqnwfwfnzctqv', 'seg_6chzdw5v7r7dgwhc', 1),
	('rev_te8fqnwfwfnzctqv', 'seg_f3bgt17z2728m5tt', 1),
	('rev_jmrq6xsbpy47kbkq', 'seg_6chzdw5v7r7dgwhc', 1),
	('rev_jmrq6xsbpy47kbkq', 'seg_wgy927ez2293eg56', 1),
	('rev_jsr1nkh053pkf707', 'seg_5f4w8hgvfjcfy865', 2),
	('rev_jsr1nkh053pkf707', 'seg_9w9n8e0vcamexqzj', 5),
	('rev_jsr1nkh053pkf707', 'seg_20q64xk9zmvy35mj', 5),
	('rev_jsr1nkh053pkf707', 'seg_chs0aeqwc5x464d8', 5),
	('rev_jsr1nkh053pkf707', 'seg_dkrmak9qzff7a1x1', 2),
	('rev_bf186p8ffnhsdmzn', 'seg_5f4w8hgvfjcfy865', 2),
	('rev_bf186p8ffnhsdmzn', 'seg_340jw7medydxs34p', 3),
	('rev_bf186p8ffnhsdmzn', 'seg_20q64xk9zmvy35mj', 4),
	('rev_bf186p8ffnhsdmzn', 'seg_8sswt7qv8t8k4f3w', 4),
	('rev_bf186p8ffnhsdmzn', 'seg_jypcj5p8wxntyn78', 1),
	('rev_bf186p8ffnhsdmzn', 'seg_zyschq1gpbt82gra', 1),
	('rev_bf186p8ffnhsdmzn', 'seg_x2dbktrnf4khrdad', 1),
	('rev_bf186p8ffnhsdmzn', 'seg_qmzn0ht8d1bxqy7f', 1),
	('rev_bf186p8ffnhsdmzn', 'seg_2sg0f03d5aa3vh7x', 1),
	('rev_bf186p8ffnhsdmzn', 'seg_6chzdw5v7r7dgwhc', 1),
	('rev_bf186p8ffnhsdmzn', 'seg_f3bgt17z2728m5tt', 1),
	('rev_91b1rq5nvfv4x6gq', 'seg_mrgcxccw6vr9v97g', 1),
	('rev_91b1rq5nvfv4x6gq', 'seg_ff1arbdzeadzx1r5', 1),
	('rev_1dq75r3a4w0axnnt', 'seg_1htv0q8rs0myw5h6', 3),
	('rev_1dq75r3a4w0axnnt', 'seg_24sy0ad07af2jnrq', 7),
	('rev_1dq75r3a4w0axnnt', 'seg_yy55wnfr2kt9j6t5', 4),
	('rev_1dq75r3a4w0axnnt', 'seg_sf2qptsvgdfqhsjv', 1),
	('rev_1dq75r3a4w0axnnt', 'seg_c3kq5dg8js0tys5j', 1),
	('rev_1dq75r3a4w0axnnt', 'seg_5nvmz6hgn723ke10', 1),
	('rev_dar50136d2nn7dhb', 'seg_6jgrdgfyh1xa9gyx', 4),
	('rev_dar50136d2nn7dhb', 'seg_wgy927ez2293eg56', 3),
	('rev_dar50136d2nn7dhb', 'seg_ff1arbdzeadzx1r5', 3),
	('rev_dar50136d2nn7dhb', 'seg_f6sn3v2c8ezz1szt', 2),
	('rev_dar50136d2nn7dhb', 'seg_bt7187dhb6rmsgey', 2),
	('rev_dar50136d2nn7dhb', 'seg_ah3ccwvk5x66em9a', 2),
	('rev_dar50136d2nn7dhb', 'seg_f1v7psq7ffmz61aa', 1),
	('rev_dar50136d2nn7dhb', 'seg_dkrmak9qzff7a1x1', 1),
	('rev_dar50136d2nn7dhb', 'seg_th4bedq1apfpaby1', 1),
	('rev_6gjyqmspr84qnr52', 'seg_f1v7psq7ffmz61aa', 6),
	('rev_6gjyqmspr84qnr52', 'seg_cvafdjnvt6z81ej8', 3),
	('rev_6gjyqmspr84qnr52', 'seg_6jgrdgfyh1xa9gyx', 1),
	('rev_6gjyqmspr84qnr52', 'seg_hxzg5pqmkjpz7852', 5),
	('rev_6gjyqmspr84qnr52', 'seg_sf2qptsvgdfqhsjv', 1),
	('rev_6gjyqmspr84qnr52', 'seg_ega22kmbqqhrrpv3', 1),
	('rev_dcaxwhfs7n4b6qfk', 'seg_vq9rv4zdb31jys38', 2),
	('rev_dcaxwhfs7n4b6qfk', 'seg_xz3j03ke14e5ydjd', 2),
	('rev_dcaxwhfs7n4b6qfk', 'seg_xyp9za7jje99wpsj', 2),
	('rev_dcaxwhfs7n4b6qfk', 'seg_5f4w8hgvfjcfy865', 4),
	('rev_dcaxwhfs7n4b6qfk', 'seg_42f6n4mbs6rqnnp8', 5),
	('rev_dcaxwhfs7n4b6qfk', 'seg_3pf56z153qd65214', 1),
	('rev_dcaxwhfs7n4b6qfk', 'seg_9w9n8e0vcamexqzj', 3),
	('rev_dcaxwhfs7n4b6qfk', 'seg_4jy27tzyjrm2wz0w', 2),
	('rev_dcaxwhfs7n4b6qfk', 'seg_eyf3130r93vfqte8', 7),
	('rev_dcaxwhfs7n4b6qfk', 'seg_116mpcc1ckw7wxay', 2);
INSERT INTO public.citations VALUES
	('rev_dcaxwhfs7n4b6qfk', 'seg_4q26jj4rysx4xkhm', 1),
	('rev_dcaxwhfs7n4b6qfk', 'seg_3q9agb1fn1x9g5ye', 1),
	('rev_vb46tjv1kbhgzdjb', 'seg_42f6n4mbs6rqnnp8', 7),
	('rev_vb46tjv1kbhgzdjb', 'seg_5f4w8hgvfjcfy865', 3),
	('rev_vb46tjv1kbhgzdjb', 'seg_6kvvtdvzhwt8hng5', 3),
	('rev_vb46tjv1kbhgzdjb', 'seg_b3czam4ynhvs13eq', 1),
	('rev_ymzgrdm37jf6n6fd', 'seg_gpjqsexhwv0ggdj2', 3),
	('rev_ymzgrdm37jf6n6fd', 'seg_6kvvtdvzhwt8hng5', 3),
	('rev_ymzgrdm37jf6n6fd', 'seg_b3czam4ynhvs13eq', 2),
	('rev_ymzgrdm37jf6n6fd', 'seg_fafadhk391bkjqmt', 2),
	('rev_ymzgrdm37jf6n6fd', 'seg_bryhttdmghn6kerc', 2),
	('rev_ymzgrdm37jf6n6fd', 'seg_wh4tsja2fnsyg30a', 1),
	('rev_ymzgrdm37jf6n6fd', 'seg_chs0aeqwc5x464d8', 1),
	('rev_ymzgrdm37jf6n6fd', 'seg_z5yyk3bp0734n02h', 2),
	('rev_ymzgrdm37jf6n6fd', 'seg_71hpy1d4t0aqggwj', 2),
	('rev_ymzgrdm37jf6n6fd', 'seg_vw5b5ggtt3ef834a', 1),
	('rev_ymzgrdm37jf6n6fd', 'seg_th89w3a7dq36w7ch', 1),
	('rev_g5b94v7j9rk3maq4', 'seg_chs0aeqwc5x464d8', 2),
	('rev_g5b94v7j9rk3maq4', 'seg_6kvvtdvzhwt8hng5', 5),
	('rev_g5b94v7j9rk3maq4', 'seg_vw5b5ggtt3ef834a', 2),
	('rev_g5b94v7j9rk3maq4', 'seg_b3czam4ynhvs13eq', 5),
	('rev_g5b94v7j9rk3maq4', 'seg_fafadhk391bkjqmt', 3),
	('rev_g5b94v7j9rk3maq4', 'seg_bryhttdmghn6kerc', 2),
	('rev_jyzew9dbhsxvhm2c', 'seg_pwp312meq3hfrvzp', 3),
	('rev_jyzew9dbhsxvhm2c', 'seg_20q64xk9zmvy35mj', 4),
	('rev_jyzew9dbhsxvhm2c', 'seg_73pjhhswq19579p5', 3),
	('rev_jyzew9dbhsxvhm2c', 'seg_qmzn0ht8d1bxqy7f', 2),
	('rev_jyzew9dbhsxvhm2c', 'seg_wgy927ez2293eg56', 2),
	('rev_jyzew9dbhsxvhm2c', 'seg_8bj8p0m9heqsxw81', 2),
	('rev_jyzew9dbhsxvhm2c', 'seg_6kvvtdvzhwt8hng5', 1),
	('rev_kw73aeb6qhckfb1s', 'seg_5f4w8hgvfjcfy865', 3),
	('rev_kw73aeb6qhckfb1s', 'seg_6kvvtdvzhwt8hng5', 2),
	('rev_kw73aeb6qhckfb1s', 'seg_fafadhk391bkjqmt', 3),
	('rev_kw73aeb6qhckfb1s', 'seg_x2dbktrnf4khrdad', 3),
	('rev_kw73aeb6qhckfb1s', 'seg_qmzn0ht8d1bxqy7f', 3),
	('rev_kw73aeb6qhckfb1s', 'seg_340jw7medydxs34p', 2),
	('rev_kw73aeb6qhckfb1s', 'seg_41tsmq3nhsbdfw5v', 2),
	('rev_kw73aeb6qhckfb1s', 'seg_zyschq1gpbt82gra', 2),
	('rev_kw73aeb6qhckfb1s', 'seg_8sswt7qv8t8k4f3w', 3),
	('rev_kw73aeb6qhckfb1s', 'seg_gvfc3nkd8h6bsebp', 1),
	('rev_kw73aeb6qhckfb1s', 'seg_6chzdw5v7r7dgwhc', 1),
	('rev_kw73aeb6qhckfb1s', 'seg_f3bgt17z2728m5tt', 1),
	('rev_5kvnbqw8d6a3d17r', 'seg_svr3brfcnvxx6fa8', 2),
	('rev_5kvnbqw8d6a3d17r', 'seg_340jw7medydxs34p', 2),
	('rev_5kvnbqw8d6a3d17r', 'seg_zyschq1gpbt82gra', 3),
	('rev_5kvnbqw8d6a3d17r', 'seg_x2dbktrnf4khrdad', 2),
	('rev_5kvnbqw8d6a3d17r', 'seg_41tsmq3nhsbdfw5v', 1),
	('rev_5kvnbqw8d6a3d17r', 'seg_pnwrht3qf7z59sye', 2),
	('rev_5kvnbqw8d6a3d17r', 'seg_zw8j6t0axp5qsbca', 1),
	('rev_xxr47b98bf9fvfbh', 'seg_5f4w8hgvfjcfy865', 2),
	('rev_xxr47b98bf9fvfbh', 'seg_1z7wc4h58p0dy4gc', 3),
	('rev_xxr47b98bf9fvfbh', 'seg_qaq6hygxa3abwdv3', 2),
	('rev_xxr47b98bf9fvfbh', 'seg_41tsmq3nhsbdfw5v', 2),
	('rev_xxr47b98bf9fvfbh', 'seg_6kvvtdvzhwt8hng5', 2),
	('rev_xxr47b98bf9fvfbh', 'seg_20q64xk9zmvy35mj', 2),
	('rev_xxr47b98bf9fvfbh', 'seg_dkrmak9qzff7a1x1', 1),
	('rev_zzwjvxx3je3axepr', 'seg_gwvzz4x8ebag13vk', 4),
	('rev_zzwjvxx3je3axepr', 'seg_5qvvwwcc3qw5564j', 4),
	('rev_zzwjvxx3je3axepr', 'seg_9w9n8e0vcamexqzj', 4),
	('rev_zzwjvxx3je3axepr', 'seg_41tsmq3nhsbdfw5v', 4),
	('rev_zzwjvxx3je3axepr', 'seg_4q26jj4rysx4xkhm', 3),
	('rev_zzwjvxx3je3axepr', 'seg_5pjnh4eacmmp8pdp', 3),
	('rev_zzwjvxx3je3axepr', 'seg_eyf3130r93vfqte8', 5),
	('rev_zzwjvxx3je3axepr', 'seg_a1qtgqyecq0cqgzk', 5),
	('rev_zzwjvxx3je3axepr', 'seg_vq9rv4zdb31jys38', 2),
	('rev_xg3yq6sbf1rggm2n', 'seg_gwvzz4x8ebag13vk', 2),
	('rev_xg3yq6sbf1rggm2n', 'seg_xz3j03ke14e5ydjd', 2),
	('rev_xg3yq6sbf1rggm2n', 'seg_5f4w8hgvfjcfy865', 4),
	('rev_xg3yq6sbf1rggm2n', 'seg_42f6n4mbs6rqnnp8', 5),
	('rev_xg3yq6sbf1rggm2n', 'seg_3pf56z153qd65214', 1),
	('rev_xg3yq6sbf1rggm2n', 'seg_41tsmq3nhsbdfw5v', 4),
	('rev_xg3yq6sbf1rggm2n', 'seg_9w9n8e0vcamexqzj', 1),
	('rev_xg3yq6sbf1rggm2n', 'seg_4jy27tzyjrm2wz0w', 2),
	('rev_xg3yq6sbf1rggm2n', 'seg_a1qtgqyecq0cqgzk', 8),
	('rev_xg3yq6sbf1rggm2n', 'seg_116mpcc1ckw7wxay', 2),
	('rev_xg3yq6sbf1rggm2n', 'seg_5pjnh4eacmmp8pdp', 2),
	('rev_xg3yq6sbf1rggm2n', 'seg_4q26jj4rysx4xkhm', 1),
	('rev_xg3yq6sbf1rggm2n', 'seg_3q9agb1fn1x9g5ye', 1),
	('rev_xg3yq6sbf1rggm2n', 'seg_5qvvwwcc3qw5564j', 2),
	('rev_xg3yq6sbf1rggm2n', 'seg_xyp9za7jje99wpsj', 1),
	('rev_cf47r26jh3wtqxcp', 'seg_5f4w8hgvfjcfy865', 2),
	('rev_cf47r26jh3wtqxcp', 'seg_41tsmq3nhsbdfw5v', 2),
	('rev_cf47r26jh3wtqxcp', 'seg_6kvvtdvzhwt8hng5', 5),
	('rev_cf47r26jh3wtqxcp', 'seg_20q64xk9zmvy35mj', 2),
	('rev_cf47r26jh3wtqxcp', 'seg_dkrmak9qzff7a1x1', 2),
	('rev_x43mye43dqa6cmmb', 'seg_5f4w8hgvfjcfy865', 4),
	('rev_x43mye43dqa6cmmb', 'seg_x2dbktrnf4khrdad', 3),
	('rev_x43mye43dqa6cmmb', 'seg_qmzn0ht8d1bxqy7f', 3),
	('rev_x43mye43dqa6cmmb', 'seg_340jw7medydxs34p', 5),
	('rev_x43mye43dqa6cmmb', 'seg_8sswt7qv8t8k4f3w', 5),
	('rev_x43mye43dqa6cmmb', 'seg_6chzdw5v7r7dgwhc', 1),
	('rev_x43mye43dqa6cmmb', 'seg_41tsmq3nhsbdfw5v', 5),
	('rev_x43mye43dqa6cmmb', 'seg_20q64xk9zmvy35mj', 6),
	('rev_x43mye43dqa6cmmb', 'seg_6kvvtdvzhwt8hng5', 5),
	('rev_x43mye43dqa6cmmb', 'seg_f3bgt17z2728m5tt', 1),
	('rev_x43mye43dqa6cmmb', 'seg_fafadhk391bkjqmt', 1),
	('rev_x43mye43dqa6cmmb', 'seg_zyschq1gpbt82gra', 1),
	('rev_x43mye43dqa6cmmb', 'seg_2sg0f03d5aa3vh7x', 1),
	('rev_8zchbhhkqszk260j', 'seg_5nvmz6hgn723ke10', 1),
	('rev_8zchbhhkqszk260j', 'seg_cvafdjnvt6z81ej8', 1),
	('rev_8zchbhhkqszk260j', 'seg_np9nvjtr7gp2cj3c', 1),
	('rev_wcb065t4w1mp08x5', 'seg_5nvmz6hgn723ke10', 1),
	('rev_wcb065t4w1mp08x5', 'seg_cvafdjnvt6z81ej8', 1),
	('rev_wcb065t4w1mp08x5', 'seg_w0ntepqz39xk08r4', 6),
	('rev_wcb065t4w1mp08x5', 'seg_jz2v5h8ern436jxf', 2),
	('rev_wcb065t4w1mp08x5', 'seg_hkpykspcazj7kcxj', 4),
	('rev_wcb065t4w1mp08x5', 'seg_wnk72ntc4ph1cyac', 4),
	('rev_wcb065t4w1mp08x5', 'seg_hxzg5pqmkjpz7852', 5),
	('rev_wcb065t4w1mp08x5', 'seg_1htv0q8rs0myw5h6', 2),
	('rev_wcb065t4w1mp08x5', 'seg_f6sn3v2c8ezz1szt', 1),
	('rev_6wvkfd8dreqk7d52', 'seg_5f4w8hgvfjcfy865', 3),
	('rev_6wvkfd8dreqk7d52', 'seg_6kvvtdvzhwt8hng5', 2),
	('rev_6wvkfd8dreqk7d52', 'seg_fafadhk391bkjqmt', 3),
	('rev_6wvkfd8dreqk7d52', 'seg_x2dbktrnf4khrdad', 3),
	('rev_6wvkfd8dreqk7d52', 'seg_qmzn0ht8d1bxqy7f', 3),
	('rev_6wvkfd8dreqk7d52', 'seg_340jw7medydxs34p', 2),
	('rev_6wvkfd8dreqk7d52', 'seg_41tsmq3nhsbdfw5v', 2),
	('rev_6wvkfd8dreqk7d52', 'seg_zyschq1gpbt82gra', 2),
	('rev_6wvkfd8dreqk7d52', 'seg_8sswt7qv8t8k4f3w', 3),
	('rev_6wvkfd8dreqk7d52', 'seg_gvfc3nkd8h6bsebp', 1),
	('rev_6wvkfd8dreqk7d52', 'seg_1z7wc4h58p0dy4gc', 2),
	('rev_6wvkfd8dreqk7d52', 'seg_6chzdw5v7r7dgwhc', 1),
	('rev_6wvkfd8dreqk7d52', 'seg_f3bgt17z2728m5tt', 1),
	('rev_svxm08wxcw1bc69x', 'seg_ah3ccwvk5x66em9a', 4),
	('rev_svxm08wxcw1bc69x', 'seg_jz2v5h8ern436jxf', 4),
	('rev_svxm08wxcw1bc69x', 'seg_nsmq4kgvc3gz5gzq', 3),
	('rev_svxm08wxcw1bc69x', 'seg_f1v7psq7ffmz61aa', 1),
	('rev_tqqt341558n6766e', 'seg_ah3ccwvk5x66em9a', 4),
	('rev_tqqt341558n6766e', 'seg_jz2v5h8ern436jxf', 4),
	('rev_tqqt341558n6766e', 'seg_nsmq4kgvc3gz5gzq', 3),
	('rev_tqqt341558n6766e', 'seg_f1v7psq7ffmz61aa', 1),
	('rev_m5bpw2423vgnq163', 'seg_6jgrdgfyh1xa9gyx', 4),
	('rev_m5bpw2423vgnq163', 'seg_wgy927ez2293eg56', 3),
	('rev_m5bpw2423vgnq163', 'seg_ff1arbdzeadzx1r5', 3),
	('rev_m5bpw2423vgnq163', 'seg_f6sn3v2c8ezz1szt', 2),
	('rev_m5bpw2423vgnq163', 'seg_bt7187dhb6rmsgey', 2),
	('rev_m5bpw2423vgnq163', 'seg_ah3ccwvk5x66em9a', 2),
	('rev_m5bpw2423vgnq163', 'seg_f1v7psq7ffmz61aa', 1),
	('rev_m5bpw2423vgnq163', 'seg_dkrmak9qzff7a1x1', 1),
	('rev_m5bpw2423vgnq163', 'seg_th4bedq1apfpaby1', 1),
	('rev_1cb9gw44qn79sagx', 'seg_5f4w8hgvfjcfy865', 3),
	('rev_1cb9gw44qn79sagx', 'seg_6kvvtdvzhwt8hng5', 2),
	('rev_1cb9gw44qn79sagx', 'seg_fafadhk391bkjqmt', 3),
	('rev_1cb9gw44qn79sagx', 'seg_x2dbktrnf4khrdad', 3),
	('rev_1cb9gw44qn79sagx', 'seg_qmzn0ht8d1bxqy7f', 3),
	('rev_1cb9gw44qn79sagx', 'seg_340jw7medydxs34p', 2),
	('rev_1cb9gw44qn79sagx', 'seg_41tsmq3nhsbdfw5v', 2),
	('rev_1cb9gw44qn79sagx', 'seg_zyschq1gpbt82gra', 2),
	('rev_1cb9gw44qn79sagx', 'seg_8sswt7qv8t8k4f3w', 3),
	('rev_1cb9gw44qn79sagx', 'seg_gvfc3nkd8h6bsebp', 1),
	('rev_1cb9gw44qn79sagx', 'seg_1z7wc4h58p0dy4gc', 2),
	('rev_1cb9gw44qn79sagx', 'seg_6chzdw5v7r7dgwhc', 1),
	('rev_1cb9gw44qn79sagx', 'seg_f3bgt17z2728m5tt', 1),
	('rev_c2v32gc4vxatm6jp', 'seg_5f4w8hgvfjcfy865', 4),
	('rev_c2v32gc4vxatm6jp', 'seg_x2dbktrnf4khrdad', 3),
	('rev_c2v32gc4vxatm6jp', 'seg_qmzn0ht8d1bxqy7f', 3),
	('rev_c2v32gc4vxatm6jp', 'seg_340jw7medydxs34p', 5),
	('rev_c2v32gc4vxatm6jp', 'seg_8sswt7qv8t8k4f3w', 5),
	('rev_c2v32gc4vxatm6jp', 'seg_6chzdw5v7r7dgwhc', 1),
	('rev_c2v32gc4vxatm6jp', 'seg_41tsmq3nhsbdfw5v', 5),
	('rev_c2v32gc4vxatm6jp', 'seg_20q64xk9zmvy35mj', 6),
	('rev_c2v32gc4vxatm6jp', 'seg_6kvvtdvzhwt8hng5', 5),
	('rev_c2v32gc4vxatm6jp', 'seg_f3bgt17z2728m5tt', 1),
	('rev_c2v32gc4vxatm6jp', 'seg_fafadhk391bkjqmt', 1),
	('rev_c2v32gc4vxatm6jp', 'seg_zyschq1gpbt82gra', 1),
	('rev_c2v32gc4vxatm6jp', 'seg_2sg0f03d5aa3vh7x', 1);


--
-- Data for Name: claim_support; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.claim_support VALUES
	('9429ceb83949acb6', 'seg_jz2v5h8ern436jxf', '[{"end": 428, "quote": "Active scooters (average, units) | 6,850 | 7,300", "start": 380}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:39.559993+00'),
	('4775ab45b0994c02', 'seg_jz2v5h8ern436jxf', '[{"end": 375, "quote": "Operating margin (%) | 7.4 | 9.1", "start": 343}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:39.559993+00'),
	('6c246943ed23b8b7', 'seg_jz2v5h8ern436jxf', '[{"end": 276, "quote": "Item | FY2025 (actual) | FY2026 (forecast)", "start": 234}, {"end": 338, "quote": "Revenue (KRW billion) | 160.0 | 182.4", "start": 301}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:39.559993+00'),
	('3168092d0022c520', 'seg_ah3ccwvk5x66em9a', '[{"end": 283, "quote": "RoveDock should lower the number of scooters towed under the Garam City parking regulation. Under the current rule a reported scooter may be towed 50 minutes after the operator is notified, and each towed scooter costs Quillon a KRW 30,000 towing fee plus daily storage fees.", "start": 8}]', 'opinion', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:39.559993+00'),
	('4dc9a0af6ef46530', 'seg_nsmq4kgvc3gz5gzq', '[{"end": 183, "quote": "The main risk is regulation. A shorter towing grace period or higher storage fees in Garam City would raise Quillon''s costs. A second risk is slower adoption of docks by riders.", "start": 6}]', 'opinion', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:39.559993+00'),
	('92ad0a065a919bda', 'seg_9gmshxsckmpjb1qd', '[{"end": 45, "quote": "공유 전동킥보드 관리 실무회의 결과\n가람시 교통정책과 · 내부 자료(직원 열람용)", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:40.356761+00'),
	('e53201b363c239f8', 'seg_9tngq4k70rkhqjc2', '[{"end": 105, "quote": "일시: 2026년 6월 4일(목) 14:00–15:30\n장소: 가람시청 별관 3층 소회의실\n참석: 교통정책과장, 보행안전팀장, 주차관리팀 주무관 2명, 퀼론모빌리티 운영팀장", "start": 9}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:40.356761+00'),
	('c81491e2acb0731b', 'seg_gvfc3nkd8h6bsebp', '[{"end": 92, "quote": "다. 물푸레길 거점 시범 주차구역 운영", "start": 71}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:40.356761+00'),
	('72538149b5630290', 'seg_gvfc3nkd8h6bsebp', '[{"end": 70, "quote": "나. 같은 규정 별표 1의 보관료 조정", "start": 49}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:40.356761+00'),
	('9651213cccce6745', 'seg_gvfc3nkd8h6bsebp', '[{"end": 48, "quote": "가. 「가람시 공유 전동킥보드 주차 관리 규정」 제5조의 견인 유예시간 조정", "start": 6}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:40.356761+00'),
	('f64b77ed994ff12a', 'seg_gvfc3nkd8h6bsebp', '[{"end": 92, "quote": "2. 안건\n가. 「가람시 공유 전동킥보드 주차 관리 규정」 제5조의 견인 유예시간 조정\n나. 같은 규정 별표 1의 보관료 조정\n다. 물푸레길 거점 시범 주차구역 운영", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:40.356761+00'),
	('57ec7ae48fd8f4ab', 'seg_1z7wc4h58p0dy4gc', '[{"end": 230, "quote": "시범 주차구역 | 물푸레길 거점 후보지 3곳 현장 확인 완료 | 운영사가 거치대 설치비를 부담하기로 함", "start": 173}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:40.356761+00'),
	('1251da25aa429a47', 'seg_1z7wc4h58p0dy4gc', '[{"end": 172, "quote": "보관료 | 공유 전동킥보드 1일 8,000원 | 인근 시 평균 11,500원보다 낮아 장기 방치가 늘어남", "start": 114}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:40.356761+00'),
	('8442a5914c49665b', 'seg_1z7wc4h58p0dy4gc', '[{"end": 113, "quote": "견인 유예시간 | 3월부터 5월까지 신고 1,912건 가운데 유예시간 50분 안에 옮겨진 기기는 61% | 유예시간이 길어 보행 불편이 오래 이어진다는 민원이 많음", "start": 22}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:40.356761+00'),
	('3a46a037f423b2d6', 'seg_1z7wc4h58p0dy4gc', '[{"end": 230, "quote": "3. 논의 내용\n안건 | 현황 | 논의\n견인 유예시간 | 3월부터 5월까지 신고 1,912건 가운데 유예시간 50분 안에 옮겨진 기기는 61% | 유예시간이 길어 보행 불편이 오래 이어진다는 민원이 많음\n보관료 | 공유 전동킥보드 1일 8,000원 | 인근 시 평균 11,500원보다 낮아 장기 방치가 늘어남\n시범 주차구역 | 물푸레길 거점 후보지 3곳 현장 확인 완료 | 운영사가 거치대 설치비를 부담하기로 함", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:40.356761+00'),
	('77d731949af96356', 'seg_qaq6hygxa3abwdv3', '[{"end": 180, "quote": "3. 물푸레길 거점 시범 주차구역(시범사업 코드 GR-PILOT-07)을 2026년 7월 1일부터 3개월 동안 운영한다.", "start": 113}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:40.356761+00'),
	('31647e57c6bb0b44', 'seg_qaq6hygxa3abwdv3', '[{"end": 112, "quote": "2. 별표 1의 공유 전동킥보드 보관료를 1일 12,000원으로 올린다.", "start": 72}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:40.356761+00'),
	('f6230794c0004f8d', 'seg_qaq6hygxa3abwdv3', '[{"end": 71, "quote": "1. 규정 제5조의 견인 유예시간을 50분에서 35분으로 줄이는 개정안을 마련하여 2026년 9월 중 공포한다.", "start": 9}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:40.356761+00'),
	('44ccc68b1b9e5913', 'seg_qaq6hygxa3abwdv3', '[{"end": 180, "quote": "4. 결정 사항\n1. 규정 제5조의 견인 유예시간을 50분에서 35분으로 줄이는 개정안을 마련하여 2026년 9월 중 공포한다.\n2. 별표 1의 공유 전동킥보드 보관료를 1일 12,000원으로 올린다.\n3. 물푸레길 거점 시범 주차구역(시범사업 코드 GR-PILOT-07)을 2026년 7월 1일부터 3개월 동안 운영한다.", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:40.356761+00'),
	('92ad0a065a919bda', 'seg_qaq6hygxa3abwdv3', '[{"end": 180, "quote": "1. 규정 제5조의 견인 유예시간을 50분에서 35분으로 줄이는 개정안을 마련하여 2026년 9월 중 공포한다.\n2. 별표 1의 공유 전동킥보드 보관료를 1일 12,000원으로 올린다.\n3. 물푸레길 거점 시범 주차구역(시범사업 코드 GR-PILOT-07)을 2026년 7월 1일부터 3개월 동안 운영한다.", "start": 9}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:40.356761+00'),
	('b25090ce884f38df', 'seg_sj7mn5y9bpn9hvja', '[{"end": 93, "quote": "보행안전팀은 시범 주차구역 운영 결과를 2026년 10월 15일까지 정리한다.", "start": 50}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:40.356761+00'),
	('35c916562ae489b2', 'seg_sj7mn5y9bpn9hvja', '[{"end": 49, "quote": "주차관리팀은 개정안 초안을 2026년 6월 30일까지 작성하여 보고한다.", "start": 9}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:40.356761+00'),
	('ed7f48ba2a984345', 'seg_sj7mn5y9bpn9hvja', '[{"end": 93, "quote": "5. 후속 조치\n주차관리팀은 개정안 초안을 2026년 6월 30일까지 작성하여 보고한다.\n보행안전팀은 시범 주차구역 운영 결과를 2026년 10월 15일까지 정리한다.", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:40.356761+00'),
	('8c1f72b4f217e2d7', 'seg_vq9rv4zdb31jys38', '[{"end": 49, "quote": "제정 2026. 3. 2. 가람시 규정 제101호", "start": 22}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:44.973444+00'),
	('2631b0988abcd460', 'seg_vq9rv4zdb31jys38', '[{"end": 66, "quote": "가람시 공유 전동킥보드 주차 관리 규정\n제정 2026. 3. 2. 가람시 규정 제101호\n[시행 2026. 4. 1.]", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:44.973444+00'),
	('8c1f72b4f217e2d7', 'seg_xz3j03ke14e5ydjd', '[{"end": 106, "quote": "제1조(목적) 이 규정은 가람시 안에서 공유 전동킥보드를 빌려주는 사업자(이하 \"운영사\"라 한다)와 이용자가 지켜야 할 주차 기준과 무단으로 세워진 기기의 견인 절차를 정함을 목적으로 한다.", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:44.973444+00'),
	('2631b0988abcd460', 'seg_xz3j03ke14e5ydjd', '[{"end": 106, "quote": "제1조(목적) 이 규정은 가람시 안에서 공유 전동킥보드를 빌려주는 사업자(이하 \"운영사\"라 한다)와 이용자가 지켜야 할 주차 기준과 무단으로 세워진 기기의 견인 절차를 정함을 목적으로 한다.", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:44.973444+00'),
	('f51e7b8d6b3f7b20', 'seg_5f4w8hgvfjcfy865', '[{"end": 192, "quote": "견인 유예시간\"이란 시장이 운영사에 신고 사실을 알린 때부터 견인을 미루는 시간을 말한다.", "start": 142}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:44.973444+00'),
	('4d719c014b1e811a', 'seg_5f4w8hgvfjcfy865', '[{"end": 137, "quote": "주차 금지구역\"이란 제3조에 따라 정해진 구역을 말한다.", "start": 106}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:44.973444+00'),
	('3206530c92650c27', 'seg_5f4w8hgvfjcfy865', '[{"end": 101, "quote": "공유 전동킥보드\"란 운영사가 무인 대여 방식으로 빌려주는 최고속도 시속 25킬로미터 이하의 전동킥보드를 말한다.", "start": 39}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:44.973444+00'),
	('433f40b0d684b2db', 'seg_5f4w8hgvfjcfy865', '[{"end": 34, "quote": "제2조(정의) 이 규정에서 사용하는 용어의 뜻은 다음과 같다.", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:44.973444+00'),
	('88a4ad7e7c26ab8e', 'seg_42f6n4mbs6rqnnp8', '[{"end": 40, "quote": "제3조(주차 금지구역) ① 다음 각 호의 장소는 주차 금지구역으로 한다.", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:44.973444+00'),
	('fae8ec2ea896759c', 'seg_3pf56z153qd65214', '[{"end": 77, "quote": "운영사는 기기마다 고유번호를 표시하고, 24시간 연락할 수 있는 신고 전화번호를 기기와 대여 앱에 게시하여야 한다.", "start": 13}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:44.973444+00'),
	('d6fc7672d571ea92', 'seg_9w9n8e0vcamexqzj', '[{"end": 164, "quote": "② 제3조제1항제1호 및 제2호의 장소에 세워진 기기는 제1항에도 불구하고 유예시간 없이 즉시 견인할 수 있다.", "start": 102}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:44.973444+00'),
	('052988881dcdd4aa', 'seg_9w9n8e0vcamexqzj', '[{"end": 164, "quote": "① 주차 금지구역에 세워진 기기에 대하여 신고가 접수되면 시장은 운영사에 이를 알리고, 알린 때부터 50분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.\n② 제3조제1항제1호 및 제2호의 장소에 세워진 기기는 제1항에도 불구하고 유예시간 없이 즉시 견인할 수 있다.", "start": 13}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:44.973444+00'),
	('201641fd94eed7e5', 'seg_4jy27tzyjrm2wz0w', '[{"end": 127, "quote": "① 시장은 견인한 기기에 대하여 운영사로부터 별표 1의 견인료와 보관료를 징수한다.\n② 보관료는 견인한 날의 다음 날부터 운영사가 기기를 찾아간 날까지의 날수에 따라 계산하며, 30일분을 넘지 아니한다.", "start": 14}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:44.973444+00'),
	('69ac853dc4a50946', 'seg_116mpcc1ckw7wxay', '[{"end": 93, "quote": "운영사는 견인된 기기를 견인한 날부터 30일 이내에 찾아가야 한다. 이 기간이 지나면 시장은 운영사에 한 번 더 알린 뒤 기기를 처분할 수 있다.", "start": 12}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:44.973444+00'),
	('eae2b8ec6516dc17', 'seg_4q26jj4rysx4xkhm', '[{"end": 64, "quote": "시장은 주차 금지구역 신고를 받은 때부터 24시간 이내에 처리 결과를 신고인에게 알려야 한다.", "start": 12}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:44.973444+00'),
	('aacc8f9987f0a6f7', 'seg_3q9agb1fn1x9g5ye', '[{"end": 74, "quote": "운영사는 매 분기가 끝난 날부터 15일 이내에 운영 기기 수, 이용 건수, 견인 건수를 시장에게 제출하여야 한다.", "start": 11}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:44.973444+00'),
	('8c1f72b4f217e2d7', 'seg_xyp9za7jje99wpsj', '[{"end": 28, "quote": "이 규정은 2026년 4월 1일부터 시행한다.", "start": 3}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:44.973444+00'),
	('2631b0988abcd460', 'seg_xyp9za7jje99wpsj', '[{"end": 28, "quote": "이 규정은 2026년 4월 1일부터 시행한다.", "start": 3}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:44.973444+00'),
	('1f558967b23b8262', 'seg_eyf3130r93vfqte8', '[{"end": 151, "quote": "보관료는 제6조제2항에 따라 30일분을 넘지 아니한다.", "start": 121}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:44.973444+00'),
	('da15fd923fe3824f', 'seg_eyf3130r93vfqte8', '[{"end": 114, "quote": "공유 전기자전거 | 40,000 | 10,000", "start": 88}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:44.973444+00'),
	('87b50adde7f8aa9c', 'seg_eyf3130r93vfqte8', '[{"end": 83, "quote": "공유 전동킥보드 | 30,000 | 8,000", "start": 58}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:44.973444+00'),
	('283efbfe0502ff76', 'seg_eyf3130r93vfqte8', '[{"end": 26, "quote": "[별표 1] 견인료와 보관료(제6조제1항 관련)", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:44.973444+00'),
	('e60ce0f2d43d8db5', 'seg_jypcj5p8wxntyn78', '[{"end": 74, "quote": "가람시 동부구 공유 전동킥보드 주차 운영 세칙\n제정 2026. 5. 20. 가람시 동부구 세칙 제12호\n[시행 2026. 6. 1.]", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:51.263843+00'),
	('0db616861dafe92c', 'seg_jypcj5p8wxntyn78', '[{"end": 74, "quote": "가람시 동부구 공유 전동킥보드 주차 운영 세칙\n제정 2026. 5. 20. 가람시 동부구 세칙 제12호\n[시행 2026. 6. 1.]", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:51.263843+00'),
	('90e287579a50c632', 'seg_wh4tsja2fnsyg30a', '[{"end": 78, "quote": "제1조(목적) 이 세칙은 「가람시 공유 전동킥보드 주차 관리 규정」을 동부구 관할 구역에서 시행하는 데 필요한 사항을 정함을 목적으로 한다.", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:51.263843+00'),
	('0db616861dafe92c', 'seg_wh4tsja2fnsyg30a', '[{"end": 78, "quote": "제1조(목적) 이 세칙은 「가람시 공유 전동킥보드 주차 관리 규정」을 동부구 관할 구역에서 시행하는 데 필요한 사항을 정함을 목적으로 한다.", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:51.263843+00'),
	('efd2c55278ee1197', 'seg_gpjqsexhwv0ggdj2', '[{"end": 110, "quote": "제2조(적용 범위) ① 이 세칙은 동부구 관할 구역에만 적용한다.\n② 동부구 관할 구역에서 이 세칙과 「가람시 공유 전동킥보드 주차 관리 규정」이 같은 사항을 다르게 정한 때에는 이 세칙을 따른다.", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:51.263843+00'),
	('0db616861dafe92c', 'seg_gpjqsexhwv0ggdj2', '[{"end": 110, "quote": "제2조(적용 범위) ① 이 세칙은 동부구 관할 구역에만 적용한다.\n② 동부구 관할 구역에서 이 세칙과 「가람시 공유 전동킥보드 주차 관리 규정」이 같은 사항을 다르게 정한 때에는 이 세칙을 따른다.", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:51.263843+00'),
	('fe2c620a70da6e22', 'seg_chs0aeqwc5x464d8', '[{"end": 128, "quote": "① 동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 120분으로 한다.\n② 제1항에도 불구하고 구청장이 공고로 지정한 하천 산책로 구간에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.", "start": 13}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:51.263843+00'),
	('8f7532e6012d8f1d', 'seg_z5yyk3bp0734n02h', '[{"end": 95, "quote": "제4조(전용 주차구역) 구청장은 지하철역 출입구에서 50미터 안쪽에 공유 전동킥보드 전용 주차구역을 둘 수 있으며, 전용 주차구역에 바르게 세운 기기는 견인하지 아니한다.", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:51.263843+00'),
	('d14aa02464876699', 'seg_71hpy1d4t0aqggwj', '[{"end": 94, "quote": "① 동부구 관할 구역의 견인은 구청장이 지정한 견인 대행업체가 한다.\n② 동부구에서 견인한 공유 전동킥보드의 견인료는 1건에 25,000원으로 한다.", "start": 11}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:51.263843+00'),
	('0cae47e59849e050', 'seg_vw5b5ggtt3ef834a', '[{"end": 65, "quote": "제6조(신고의 처리) 구청장은 주차 금지구역 신고를 받은 때부터 48시간 이내에 처리 결과를 신고인에게 알려야 한다.", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:51.263843+00'),
	('e60ce0f2d43d8db5', 'seg_th89w3a7dq36w7ch', '[{"end": 28, "quote": "이 세칙은 2026년 6월 1일부터 시행한다.", "start": 3}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:51.263843+00'),
	('3c1c69385af51cdd', 'seg_f3bgt17z2728m5tt', '[{"end": 120, "quote": "가람시 동부구 공고 제2026-41호\n하천 산책로 공유 전동킥보드 즉시 견인 구간 지정 공고\n「가람시 동부구 공유 전동킥보드 주차 운영 세칙」 제3조제2항에 따라\n다음 구간을 즉시 견인 구간으로 지정하여 공고합니다.", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:52.289445+00'),
	('098edb1ad572bf19', 'seg_f3bgt17z2728m5tt', '[{"end": 120, "quote": "가람시 동부구 공고 제2026-41호\n하천 산책로 공유 전동킥보드 즉시 견인 구간 지정 공고\n「가람시 동부구 공유 전동킥보드 주차 운영 세칙」 제3조제2항에 따라\n다음 구간을 즉시 견인 구간으로 지정하여 공고합니다.", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:52.289445+00'),
	('4399e634ac31a65d', 'seg_61pzm36wav0h0zzt', '[{"end": 39, "quote": "1. 지정 구간: 물빛천 산책로 (물빛교부터 새봄교까지 2.4킬로미터)", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:52.289445+00'),
	('098edb1ad572bf19', 'seg_61pzm36wav0h0zzt', '[{"end": 39, "quote": "1. 지정 구간: 물빛천 산책로 (물빛교부터 새봄교까지 2.4킬로미터)", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:52.289445+00'),
	('23b94d5202e19947', 'seg_44e3jczd5bfkq6jy', '[{"end": 111, "quote": "이 공고는 KiWi 시연용으로 지어낸 가상 문서입니다.", "start": 81}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:52.289445+00'),
	('70ba9bd26fe3b674', 'seg_44e3jczd5bfkq6jy', '[{"end": 57, "quote": "2. 지정 일자: 2026년 7월 1일\n3. 조치: 이 구간에 세워진 기기는 유예시간 없이 견인합니다.", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:52.289445+00'),
	('098edb1ad572bf19', 'seg_44e3jczd5bfkq6jy', '[{"end": 57, "quote": "2. 지정 일자: 2026년 7월 1일\n3. 조치: 이 구간에 세워진 기기는 유예시간 없이 견인합니다.", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:52.289445+00'),
	('564f41bf61cf0ad0', 'seg_hkpykspcazj7kcxj', '[{"end": 388, "quote": "Rating | Buy | Hold", "start": 369}]', 'opinion', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:54.348615+00'),
	('bdc6d3d910e991c4', 'seg_hkpykspcazj7kcxj', '[{"end": 364, "quote": "Target price (KRW) | 48,000 | 41,500", "start": 328}]', 'forecast', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:54.348615+00'),
	('6286efa9724fc21e', 'seg_hkpykspcazj7kcxj', '[{"end": 323, "quote": "FY2026 operating margin (%) | 9.1 | 6.2", "start": 284}]', 'forecast', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:54.348615+00'),
	('2163c4d57b2f0d83', 'seg_hkpykspcazj7kcxj', '[{"end": 279, "quote": "FY2026 revenue (KRW billion) | 182.4 | 163.9", "start": 235}]', 'forecast', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:54.348615+00'),
	('c96fa01a35a1066e', 'seg_hkpykspcazj7kcxj', '[{"end": 364, "quote": "Target price (KRW) | 48,000 | 41,500", "start": 328}, {"end": 388, "quote": "Rating | Buy | Hold", "start": 369}]', 'forecast', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:54.348615+00'),
	('25929b8224c29286', 'seg_th4bedq1apfpaby1', '[{"end": 130, "quote": "RoveDock take-up is the upside risk: if most rides end at a dock, towing costs fall regardless of the new rules.", "start": 18}]', 'opinion', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:54.348615+00'),
	('a49ba4c68e457d5f', 'seg_svr3brfcnvxx6fa8', '[{"end": 75, "quote": "가람 모빌리티 소식 제1호\n가람시 교통정책과 · 2026년 4월 30일 발행 · 이 소식지는 KiWi 시연용으로 지어낸 가상 문서이다.", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:54.843173+00'),
	('4f7c82009e57efe7', 'seg_340jw7medydxs34p', '[{"end": 157, "quote": "가람시 공유 전동킥보드 주차 관리 규정」이 2026년 4월 1일부터 시행되었습니다. 횡단보도, 버스정류장 승강장, 점자블록 위에는 공유 전동킥보드를 세울 수 없으며, 신고가 들어온 기기는 운영사에 알린 뒤 50분이 지나면 견인될 수 있습니다.", "start": 22}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:54.843173+00'),
	('a49ba4c68e457d5f', 'seg_340jw7medydxs34p', '[{"end": 68, "quote": "가람시 공유 전동킥보드 주차 관리 규정」이 2026년 4월 1일부터 시행되었습니다.", "start": 22}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:54.843173+00'),
	('1656d28e3432ca61', 'seg_zyschq1gpbt82gra', '[{"end": 63, "quote": "3월 한 달 동안 견인된 공유 전동킥보드는 1,284건이었습니다.", "start": 27}, {"end": 98, "quote": "견인 사유의 절반 이상은 버스정류장 승강장 주변 주차였습니다.", "start": 64}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:54.843173+00'),
	('a49ba4c68e457d5f', 'seg_zyschq1gpbt82gra', '[{"end": 63, "quote": "3월 견인 실적\n규정 시행 전 시범 운영 기간인 3월 한 달 동안 견인된 공유 전동킥보드는 1,284건이었습니다.", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:54.843173+00'),
	('32720be88d893c1b', 'seg_pnwrht3qf7z59sye', '[{"end": 89, "quote": "잘못 세워진 기기를 보면 기기에 붙은 고유번호와 위치를 가람시 민원 앱에 남겨 주십시오. 신고를 받으면 24시간 안에 처리 결과를 알려 드립니다.", "start": 8}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:54.843173+00'),
	('a49ba4c68e457d5f', 'seg_pnwrht3qf7z59sye', '[{"end": 57, "quote": "신고하는 방법\n잘못 세워진 기기를 보면 기기에 붙은 고유번호와 위치를 가람시 민원 앱에 남겨 주십시오.", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:54.843173+00'),
	('724bac3a186bc9ec', 'seg_zw8j6t0axp5qsbca', '[{"end": 40, "quote": "제2호에서는 동부구 세칙과 거치대 설치 계획을 소개합니다.", "start": 8}]', 'unconfirmed', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:54.843173+00'),
	('a49ba4c68e457d5f', 'seg_zw8j6t0axp5qsbca', '[{"end": 40, "quote": "다음 호 예고\n제2호에서는 동부구 세칙과 거치대 설치 계획을 소개합니다.", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:54.843173+00'),
	('1656d28e3432ca61', 'seg_x2dbktrnf4khrdad', '[{"end": 261, "quote": "정정 후: 3월 한 달 동안 견인된 공유 전동킥보드는 1,248건이었습니다.\n집계 과정에서 같은 기기를 두 번 센 36건이 있었습니다.", "start": 186}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:54.843173+00'),
	('ba793a3079a773ab', 'seg_x2dbktrnf4khrdad', '[{"end": 279, "quote": "정정 전: 3월 한 달 동안 견인된 공유 전동킥보드는 1,284건이었습니다.\n정정 후: 3월 한 달 동안 견인된 공유 전동킥보드는 1,248건이었습니다.\n집계 과정에서 같은 기기를 두 번 센 36건이 있었습니다. 다른 내용은 바뀌지 않았습니다.", "start": 143}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:57.32936+00'),
	('119af701f993c0e9', 'seg_c78f6vm3mmshd001', '[{"end": 66, "quote": "서린투자리서치 · 기업분석 SR-0507 · 2026년 5월 7일", "start": 30}, {"end": 136, "quote": "이 보고서는 KiWi 시연용으로 지어낸 가상 문서이다. 서린투자리서치와 퀼론모빌리티는 실재하지 않으며, 투자 권유가 아니다.", "start": 67}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:58.062759+00'),
	('205158c079571ead', 'seg_6chzdw5v7r7dgwhc', '[{"end": 110, "quote": "퀼론모빌리티에 대한 투자의견을 중립으로 제시하고, 12개월 목표주가를 39,000원으로 정한다. 가람시 공유 전동킥보드 시장의 1위 사업자이지만, 견인 비용이 늘어나는 흐름이 실적의 부담이다.", "start": 3}]', 'opinion', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:58.062759+00'),
	('c6a125dbe1f0478d', 'seg_6chzdw5v7r7dgwhc', '[{"end": 56, "quote": "퀼론모빌리티에 대한 투자의견을 중립으로 제시하고, 12개월 목표주가를 39,000원으로 정한다.", "start": 3}, {"end": 110, "quote": "가람시 공유 전동킥보드 시장의 1위 사업자이지만, 견인 비용이 늘어나는 흐름이 실적의 부담이다.", "start": 57}]', 'opinion', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:58.062759+00'),
	('c9aadf27755907ec', 'seg_s5wjwbvpeg6ded01', '[{"end": 60, "quote": "2026년 매출액은 1,745억원으로 2025년보다 9% 늘고, 영업이익률은 7.8%로 예상한다.", "start": 6}, {"end": 168, "quote": "항목 | 2025년(실적) | 2026년(전망)\n매출액(억원) | 1,600 | 1,745\n영업이익률(%) | 7.4 | 7.8\n분기 견인·보관 비용(억원, 4분기 기준) | 0.9 | 1.4", "start": 61}]', 'forecast', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:58.062759+00'),
	('c6a125dbe1f0478d', 'seg_s5wjwbvpeg6ded01', '[{"end": 60, "quote": "2026년 매출액은 1,745억원으로 2025년보다 9% 늘고, 영업이익률은 7.8%로 예상한다.", "start": 6}, {"end": 168, "quote": "분기 견인·보관 비용(억원, 4분기 기준) | 0.9 | 1.4", "start": 133}]', 'opinion', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:58.062759+00'),
	('c1664c01b32299c7', 'seg_sf2qptsvgdfqhsjv', '[{"end": 80, "quote": "RoveDock launch in Garam City\n- Quillon Mobility · Launch briefing · 1 July 2026", "start": 0}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:29.520946+00'),
	('bb1ea65e4647b503', 'seg_dkrmak9qzff7a1x1', '[{"end": 114, "quote": "거치대 제품 RoveDock이 7월에 출시되지만, 이용자가 거치대에 반납하는 비율이 자리 잡기까지는 시간이 걸린다. 가람시가 견인 유예시간을 줄이거나 보관료를 올리면 비용이 더 늘어날 수 있다.", "start": 6}]', 'opinion', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:58.062759+00'),
	('a48fe8f63323786e', 'seg_9thwh8r7nrne2pv5', '[{"end": 61, "quote": "동부구처럼 구 단위 세칙을 따로 두는 곳이 늘어나면 운영 기준이 구마다 달라져 관리 비용이 커진다.", "start": 6}]', 'opinion', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:14:58.062759+00'),
	('2a03cfec4d5c3572', 'seg_pwp312meq3hfrvzp', '[{"end": 42, "quote": "가람 모빌리티 소식 제2호\n가람시 교통정책과 · 2026년 6월 30일 발행", "start": 0}, {"end": 75, "quote": "이 소식지는 KiWi 시연용으로 지어낸 가상 문서이다.", "start": 45}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:05.954967+00'),
	('23c3c4dcfa4e23c9', 'seg_pwp312meq3hfrvzp', '[{"end": 42, "quote": "가람 모빌리티 소식 제2호\n가람시 교통정책과 · 2026년 6월 30일 발행", "start": 0}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:05.954967+00'),
	('7c62edb96c2835e5', 'seg_20q64xk9zmvy35mj', '[{"end": 61, "quote": "2026년 6월 1일부터 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」이 시행되었습니다.", "start": 10}, {"end": 108, "quote": "동부구 안에서는 견인 유예시간이 120분이고, 견인료는 1건에 25,000원입니다.", "start": 62}, {"end": 134, "quote": "동부구 밖에서는 시 규정이 그대로 적용됩니다.", "start": 109}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:05.954967+00'),
	('23c3c4dcfa4e23c9', 'seg_20q64xk9zmvy35mj', '[{"end": 61, "quote": "2026년 6월 1일부터 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」이 시행되었습니다.", "start": 10}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:05.954967+00'),
	('f638baff66a77b97', 'seg_73pjhhswq19579p5', '[{"end": 60, "quote": "동부구는 2026년 7월 1일부터 물빛천 산책로를 즉시 견인 구간으로 지정했습니다.", "start": 14}, {"end": 88, "quote": "산책로에 세워진 기기는 유예시간 없이 견인됩니다.", "start": 61}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:05.954967+00'),
	('23c3c4dcfa4e23c9', 'seg_73pjhhswq19579p5', '[{"end": 60, "quote": "동부구는 2026년 7월 1일부터 물빛천 산책로를 즉시 견인 구간으로 지정했습니다.", "start": 14}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:05.954967+00'),
	('23c3c4dcfa4e23c9', 'seg_qmzn0ht8d1bxqy7f', '[{"end": 55, "quote": "4월부터 6월까지 가람시 전체에서 견인된 공유 전동킥보드는 3,906건이었습니다.", "start": 10}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:05.954967+00'),
	('c2aa2d84e4ef761b', 'seg_wgy927ez2293eg56', '[{"end": 63, "quote": "퀼론모빌리티가 7월 1일부터 동부구 지하철역 주변에 거치대 RoveDock 40대를 설치합니다.", "start": 10}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:05.954967+00'),
	('23c3c4dcfa4e23c9', 'seg_wgy927ez2293eg56', '[{"end": 63, "quote": "퀼론모빌리티가 7월 1일부터 동부구 지하철역 주변에 거치대 RoveDock 40대를 설치합니다.", "start": 10}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:05.954967+00'),
	('1be5a299285ab46b', 'seg_8bj8p0m9heqsxw81', '[{"end": 41, "quote": "제3호에서는 거치대 설치 뒤 달라진 주차 실태를 소개합니다.", "start": 8}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:05.954967+00'),
	('fbd76d9c12a832d5', 'seg_yy55wnfr2kt9j6t5', '[{"end": 106, "quote": "Parking Compliance near E-Scooter Docks\nGaram Urban Mobility Lab · Working Note 2026-03 · 10 February 2026", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:13.345435+00'),
	('5dc0a5cb9e638da4', 'seg_yy55wnfr2kt9j6t5', '[{"end": 106, "quote": "Parking Compliance near E-Scooter Docks\nGaram Urban Mobility Lab · Working Note 2026-03 · 10 February 2026", "start": 0}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:13.345435+00'),
	('752276e1d5682730', 'seg_t9va29t3wsd4jsyp', '[{"end": 233, "quote": "Shared e-scooters are left on pavements, at bus stops and in front of station entrances. Cities\nanswer with parking rules and towing, which\nmove scooters after the fact. Docking points try to change where a trip ends.", "start": 16}, {"end": 661, "quote": "Riders who end a trip\nnear their destination rarely walk back to a\ndock, and riders who pass a dock on the way\noften use it. If that is so, the effect of a dock\nshould fall off quickly with distance, and a city\nthat wants fewer scooters on its pavements\nshould place docks on the routes riders alread", "start": 361}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:13.345435+00'),
	('fbd76d9c12a832d5', 'seg_t9va29t3wsd4jsyp', '[{"end": 289, "quote": "This note asks\nhow far from a dock that effect reaches.", "start": 234}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:13.345435+00'),
	('c1a760f505e04bc5', 'seg_6ktz82938s686rcs', '[{"end": 682, "quote": "Each scooter was assigned to the nearest dock by walking distance along the street network,\nnot by straight-line distance, because a dock across a river or a railway is far for a rider even when it is close on a map. Distances were\ngrouped into three bands.", "start": 425}, {"end": 879, "quote": "The same two\nobservers walked every route on every survey day, and a third observer repeated one route on four days to check that the counts agreed; they differed by fewer than two scooters a day.", "start": 683}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:13.345435+00'),
	('7437c37bacdc8aa7', 'seg_hxzg5pqmkjpz7852', '[{"end": 177, "quote": "2025-Q3 | 38,420 | 2,310 | 6,800 | 88.6", "start": 138}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:30.858414+00'),
	('59c4f33fd70429ed', 'seg_6a7b4kpm6sm566jv', '[{"end": 456, "quote": "Compliance improved most where a dock was within 300 metres. Between 300 and 600\nmetres the improvement was about a third as large. Beyond 600 metres the change was\nwithin the day-to-day variation we saw before the docks opened.", "start": 228}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:13.345435+00'),
	('c64238252137cd43', 'seg_6a7b4kpm6sm566jv', '[{"end": 225, "quote": "over 600 m | 69.8 | 71.5 | 453", "start": 195}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:13.345435+00'),
	('1d444f3aa304afbf', 'seg_6a7b4kpm6sm566jv', '[{"end": 190, "quote": "300 to 600 m | 70.5 | 76.9 | 455", "start": 158}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:13.345435+00'),
	('5583ba8e07545802', 'seg_6a7b4kpm6sm566jv', '[{"end": 153, "quote": "0 to 300 m | 71.2 | 88.6 | 604", "start": 123}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:13.345435+00'),
	('5dc0a5cb9e638da4', 'seg_6a7b4kpm6sm566jv', '[{"end": 225, "quote": "Distance to nearest dock | Compliance before (%) | Compliance after (%) | Scooters observed after (count) |\n| 0 to 300 m | 71.2 | 88.6 | 604 |\n| 300 to 600 m | 70.5 | 76.9 | 455 |\n| over 600 m | 69.8 | 71.5 | 453", "start": 13}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:13.345435+00'),
	('417c39a9e001d83e', 'seg_0ac4nne607y2b3gn', '[{"end": 243, "quote": "Docks are not a substitute for parking rules:\nmost scooters in the city are far from any dock.\nThey are worth placing where complaints\nconcentrate, such as metro exits and bus stops,\nbecause that is where their effect is largest.", "start": 14}, {"end": 367, "quote": "A\nrule that towed scooters sooner near docks,\nwhile leaving a longer grace period elsewhere,\nwould follow the same pattern.", "start": 244}]', 'opinion', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:13.345435+00'),
	('5dc0a5cb9e638da4', 'seg_0ac4nne607y2b3gn', '[{"end": 243, "quote": "Docks are not a substitute for parking rules:\nmost scooters in the city are far from any dock.\nThey are worth placing where complaints\nconcentrate, such as metro exits and bus stops,\nbecause that is where their effect is largest.", "start": 14}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:13.345435+00'),
	('18360b0ee66775ce', 'seg_c3kq5dg8js0tys5j', '[{"end": 131, "quote": "Survey days were not randomised, and the pilot\narea is mostly residential. Results may differ in\nbusiness districts.", "start": 15}]', 'unconfirmed', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:13.345435+00'),
	('596b12d118eab874', 'seg_h4e64c3t1s41de6b', '[{"end": 119, "quote": "Scooters towed under the city and district rules cost Quillon KRW 227.5 million in the half year.", "start": 22}, {"end": 206, "quote": "Storage fees grew faster than towing fees because towed scooters were collected later.", "start": 120}, {"end": 362, "quote": "2026-Q1 | 2,003 | 60.1 | 43.3 | 103.4", "start": 325}, {"end": 404, "quote": "2026-Q2 | 2,404 | 72.1 | 52.0 | 124.1", "start": 367}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:14.407454+00'),
	('7f3516f70b26f9c1', 'seg_h4e64c3t1s41de6b', '[{"end": 119, "quote": "Scooters towed under the city and district rules cost Quillon KRW 227.5 million in the half year.", "start": 22}, {"end": 404, "quote": "2026-Q1 | 2,003 | 60.1 | 43.3 | 103.4 |\n| 2026-Q2 | 2,404 | 72.1 | 52.0 | 124.1", "start": 325}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:14.407454+00'),
	('39b63198d87d1797', 'seg_wnk72ntc4ph1cyac', '[{"end": 228, "quote": "Rides per scooter per day (rides) [c] | 3.70 | 3.87 | +0.17", "start": 169}, {"end": 401, "quote": "[c] Rides divided by active scooters and by the 181 days of the half year; the change is in rides, not per cent.", "start": 289}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:14.407454+00'),
	('103c28315236df08', 'seg_wnk72ntc4ph1cyac', '[{"end": 118, "quote": "Active scooters (average, units) | 6,750 | 7,275 | +7.8%", "start": 62}, {"end": 164, "quote": "Rides (thousand) | 4,520 | 5,090 | +12.6%", "start": 123}, {"end": 228, "quote": "Rides per scooter per day (rides) [c] | 3.70 | 3.87 | +0.17", "start": 169}, {"end": 286, "quote": "Battery swaps per day (count) | 1,180 | 1,105 | -6.4%", "start": 233}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:14.407454+00'),
	('7f3516f70b26f9c1', 'seg_wnk72ntc4ph1cyac', '[{"end": 228, "quote": "Active scooters (average, units) | 6,750 | 7,275 | +7.8% |\n| Rides (thousand) | 4,520 | 5,090 | +12.6% |\n| Rides per scooter per day (rides) [c] | 3.70 | 3.87 | +0.17", "start": 62}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:14.407454+00'),
	('9b49520547e19548', 'seg_yb598zsszr7frwnd', '[{"end": 57, "quote": "거치대가 주차 규정을 대신하지는 못한다. 시내 기기 대부분은 거치대에서 멀리 있기 때문이다.", "start": 6}, {"end": 98, "quote": "다만 민원이 몰리는 지하철역 출구와 버스정류장에 두면 효과가 가장 크다.", "start": 58}, {"end": 157, "quote": "거치대 주변에서는 더 빨리 견인하고 다른 곳에서는 유예시간을 길게 두는 규정도 같은 흐름을 따를 것이다.", "start": 99}, {"end": 216, "quote": "앞선 조사에서는 막힌 점자블록이 가장 잦은 민원이었고[1], 견인이 운영사에 가장 비싼 대응이었다[2].", "start": 158}]', 'opinion', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:16.008979+00'),
	('a48287290aeed78a', 'seg_yb598zsszr7frwnd', '[{"end": 28, "quote": "거치대가 주차 규정을 대신하지는 못한다.", "start": 6}, {"end": 98, "quote": "다만 민원이 몰리는 지하철역 출구와 버스정류장에 두면 효과가 가장 크다.", "start": 58}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:16.008979+00'),
	('27763128b4b92102', 'seg_2sg0f03d5aa3vh7x', '[{"end": 67, "quote": "가람 도시모빌리티 연구실 · 실무 노트 2026-03 · 2026년 2월 10일", "start": 23}, {"end": 141, "quote": "이 문서는 KiWi 시연용으로 지어낸 가상 문서이다. 연구실, 도시, 시범사업 모두 실재하지 않는다.", "start": 85}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:16.008979+00'),
	('7aac90b94fa61401', 'seg_8sswt7qv8t8k4f3w', '[{"end": 61, "quote": "가람시 시범 지역에 거치대 여섯 곳을 설치하기 전과 후에 공유 전동킥보드가 어떻게 주차되었는지 관찰했다.", "start": 3}, {"end": 118, "quote": "거치대에서 300미터 안에서는 시 규정 초안에 맞게 주차된 비율이 71.2%에서 88.6%로 올랐다.", "start": 62}, {"end": 158, "quote": "거치대에서 먼 곳에서는 69.8%에서 71.5%로 거의 변하지 않았다.", "start": 119}, {"end": 201, "quote": "거치대는 이동 경로 위에 있을 때 주로 이용자가 이동을 마치는 곳을 바꾼다.", "start": 159}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:16.008979+00'),
	('a48287290aeed78a', 'seg_8sswt7qv8t8k4f3w', '[{"end": 158, "quote": "거치대에서 300미터 안에서는 시 규정 초안에 맞게 주차된 비율이 71.2%에서 88.6%로 올랐다. 거치대에서 먼 곳에서는 69.8%에서 71.5%로 거의 변하지 않았다.", "start": 62}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:16.008979+00'),
	('ce8e26b9b942d5b9', 'seg_ft17bz6tba9ch3jz', '[{"end": 44, "quote": "공유 전동킥보드는 보도, 버스정류장, 역 출입구 앞에 놓이곤 한다.", "start": 7}, {"end": 93, "quote": "도시는 주차 규정과 견인으로 대응하지만, 이는 일이 벌어진 뒤 기기를 옮기는 방법이다.", "start": 45}, {"end": 120, "quote": "거치대는 이동이 끝나는 곳 자체를 바꾸려 한다.", "start": 94}, {"end": 157, "quote": "이 노트는 그 효과가 거치대에서 얼마나 멀리까지 미치는지 묻는다.", "start": 121}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:16.008979+00'),
	('ef276c157d9db5df', 'seg_e68knmvrrrkkdqgz', '[{"end": 81, "quote": "조사원이 거치대 개통 전 7일, 개통 후 7일, 모두 14일 동안 시범 지역의 정해진 경로를 따라 주차된 기기를 모두 기록했다.", "start": 10}, {"end": 157, "quote": "횡단보도, 버스정류장 승강장, 점자블록, 역 출입구에서 떨어져 세운 기기를 준수로 보았으며, 이는 시 규정 초안이 정한 구역이다[3].", "start": 82}, {"end": 189, "quote": "개통 전 1,450대, 개통 후 1,512대를 기록했다.", "start": 158}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:16.008979+00'),
	('f19212e209552319', 'seg_fmynr9zg06qahmxt', '[{"end": 189, "quote": "가장 가까운 거치대까지 거리 | 개통 전 준수율(%) | 개통 후 준수율(%) | 개통 후 관찰 대수(대) |\n| --- | --- | --- | --- |\n| 0~300m | 71.2 | 88.6 | 604 |\n| 300~600m | 70.5 | 76.9 | 455 |\n| 600m 초과 | 69.8 | 71.5 | 453", "start": 8}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:16.008979+00'),
	('402cb1cfed50f0e9', 'seg_fmynr9zg06qahmxt', '[{"end": 226, "quote": "준수율은 300미터 안에 거치대가 있을 때 가장 많이 올랐다.", "start": 192}, {"end": 264, "quote": "300미터에서 600미터 사이의 상승 폭은 그 3분의 1 정도였다.", "start": 227}, {"end": 305, "quote": "600미터를 넘는 곳의 변화는 개통 전에 본 날마다의 차이 안에 들었다.", "start": 265}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:16.008979+00'),
	('c64238252137cd43', 'seg_fmynr9zg06qahmxt', '[{"end": 189, "quote": "600m 초과 | 69.8 | 71.5 | 453", "start": 162}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:16.008979+00'),
	('1d444f3aa304afbf', 'seg_fmynr9zg06qahmxt', '[{"end": 157, "quote": "300~600m | 70.5 | 76.9 | 455", "start": 129}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:16.008979+00'),
	('5583ba8e07545802', 'seg_fmynr9zg06qahmxt', '[{"end": 124, "quote": "0~300m | 71.2 | 88.6 | 604", "start": 98}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:16.008979+00'),
	('a48287290aeed78a', 'seg_fmynr9zg06qahmxt', '[{"end": 124, "quote": "0~300m | 71.2 | 88.6 | 604", "start": 98}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:16.008979+00'),
	('e688e054b6491dfb', 'seg_xrz7s6qfabvsabbc', '[{"end": 44, "quote": "조사일을 무작위로 고르지 않았고, 시범 지역은 대부분 주거 지역이다.", "start": 6}, {"end": 66, "quote": "업무 지구에서는 결과가 다를 수 있다.", "start": 45}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:16.008979+00'),
	('7d4af0aedf62993c', 'seg_wxpvpny7hf6xk72v', '[{"end": 199, "quote": "세 참고문헌 모두 이 노트처럼 지어낸 것이다.", "start": 174}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:16.008979+00'),
	('c791bafaf6b70640', 'seg_wxpvpny7hf6xk72v', '[{"end": 173, "quote": "[3] 가람시 교통정책과(2026). 공유 전동킥보드 주차 규정 초안, 의견 수렴본, 2026년 1월.", "start": 116}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:16.008979+00'),
	('b527ced338aaadce', 'seg_wxpvpny7hf6xk72v', '[{"end": 115, "quote": "[2] 노스쇼어 교통연구소(2024). 무거치 기기의 견인과 재배치 비용. 보고서 NTI-24-3.", "start": 60}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:16.008979+00'),
	('8b196cc03387c939', 'seg_wxpvpny7hf6xk72v', '[{"end": 59, "quote": "[1] 가람 도시모빌리티 연구실(2025). 보도 점유 조사 2025. 실무 노트 2025-07.", "start": 5}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:16.008979+00'),
	('761cc31dc0152d1d', 'seg_vz4ezz3b4y9vp2qz', '[{"end": 280, "quote": "구 | 분기 | 견인 대수(대) | 보관료 수입(천원) | 평균 보관 일수(일) |\n| 동부구 | 2026-Q1 | 1012 | 22669 | 2.8 |\n| 동부구 | 2026-Q2 | 1095 | 21024 | 2.4 |\n| 서부구 | 2026-Q1 | 1188 | 24710 | 2.6 |\n| 서부구 | 2026-Q2 | 1342 | 27914 | 2.6 |\n| 중앙구 | 2026-Q1 | 1247 | 26935 | 2.7 |\n| 중앙구 | 2026-Q2 | 1469 | 30555 | 2.6", "start": 2}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:18.613878+00'),
	('59fd800323838da6', 'seg_vz4ezz3b4y9vp2qz', '[{"end": 280, "quote": "구 | 분기 | 견인 대수(대) | 보관료 수입(천원) | 평균 보관 일수(일) |\n| 동부구 | 2026-Q1 | 1012 | 22669 | 2.8 |\n| 동부구 | 2026-Q2 | 1095 | 21024 | 2.4 |\n| 서부구 | 2026-Q1 | 1188 | 24710 | 2.6 |\n| 서부구 | 2026-Q2 | 1342 | 27914 | 2.6 |\n| 중앙구 | 2026-Q1 | 1247 | 26935 | 2.7 |\n| 중앙구 | 2026-Q2 | 1469 | 30555 | 2.6", "start": 2}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:18.613878+00'),
	('fce8f517bba0e88b', 'seg_vz4ezz3b4y9vp2qz', '[{"end": 85, "quote": "동부구 | 2026-Q1 | 1012 | 22669 | 2.8", "start": 51}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:18.613878+00'),
	('cc27d96b724d4d7c', 'seg_vz4ezz3b4y9vp2qz', '[{"end": 124, "quote": "동부구 | 2026-Q2 | 1095 | 21024 | 2.4", "start": 90}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:18.613878+00'),
	('f7e499c9a0b47bfb', 'seg_vz4ezz3b4y9vp2qz', '[{"end": 163, "quote": "서부구 | 2026-Q1 | 1188 | 24710 | 2.6", "start": 129}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:18.613878+00'),
	('26c0b7c62b139070', 'seg_vz4ezz3b4y9vp2qz', '[{"end": 202, "quote": "서부구 | 2026-Q2 | 1342 | 27914 | 2.6", "start": 168}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:18.613878+00'),
	('879c6e5b6e5ad9ff', 'seg_vz4ezz3b4y9vp2qz', '[{"end": 241, "quote": "중앙구 | 2026-Q1 | 1247 | 26935 | 2.7", "start": 207}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:18.613878+00'),
	('8b21bd92d70fd890', 'seg_vz4ezz3b4y9vp2qz', '[{"end": 280, "quote": "중앙구 | 2026-Q2 | 1469 | 30555 | 2.6", "start": 246}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:18.613878+00'),
	('4e083b8f2f87b100', 'seg_816dr7wg6kfz6eyp', '[{"end": 23, "quote": "Appendix A. Error codes", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('c1664c01b32299c7', 'seg_ff1arbdzeadzx1r5', '[{"end": 88, "quote": "Push the scooter into a free bay: the jaw locks and the rental ends", "start": 21}, {"end": 153, "quote": "The dock charges the scooter while it waits for the next rider", "start": 91}, {"end": 219, "quote": "A scooter locked in a bay is parked lawfully and is never towed", "start": 156}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:29.520946+00'),
	('c1664c01b32299c7', 'seg_zk2vwy2nafynqh8b', '[{"end": 294, "quote": "Unlock fee: KRW 1,200\nRiding: KRW 180 per minute\nTrip ending at a RoveDock: 30% off the ride\nValid from 1 July 2026", "start": 179}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:29.520946+00'),
	('c1664c01b32299c7', 'seg_z7sd3wspctcdzdex', '[{"end": 188, "quote": "Dongbu-gu | 40 | 240 | 2026-07-01 |\n| Seobu-gu | 25 | 150 | 2026-09-01 |\n| City centre | 15 | 150 | 2026-10-15", "start": 78}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:29.520946+00'),
	('95d90a0dd96c5045', 'seg_sf2qptsvgdfqhsjv', '[{"end": 80, "quote": "RoveDock launch in Garam City\n- Quillon Mobility · Launch briefing · 1 July 2026", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:29.520946+00'),
	('95d90a0dd96c5045', 'seg_0qr5hhvk40dwhy8f', '[{"end": 121, "quote": "This deck is fictional and was written for the KiWi demo corpus", "start": 58}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:29.520946+00'),
	('ff77a522f29fb027', 'seg_bt7187dhb6rmsgey', '[{"end": 93, "quote": "Scooters left on pavements are the most frequent mobility complaint in Garam City", "start": 12}, {"end": 169, "quote": "Towing moves a scooter after the fact; a dock changes where the trip ends", "start": 96}, {"end": 255, "quote": "In a dock pilot, parking compliance within 300 m of a dock rose from 71.2% to 88.6%", "start": 172}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:29.520946+00'),
	('197ac3d4ccde368d', 'seg_ff1arbdzeadzx1r5', '[{"end": 88, "quote": "Push the scooter into a free bay: the jaw locks and the rental ends", "start": 21}, {"end": 153, "quote": "The dock charges the scooter while it waits for the next rider", "start": 91}, {"end": 219, "quote": "A scooter locked in a bay is parked lawfully and is never towed", "start": 156}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:29.520946+00'),
	('8355f9dccb0ead14', 'seg_zk2vwy2nafynqh8b', '[{"end": 294, "quote": "Unlock fee: KRW 1,200\nRiding: KRW 180 per minute\nTrip ending at a RoveDock: 30% off the ride\nValid from 1 July 2026", "start": 179}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:29.520946+00'),
	('b442c175f522c00c', 'seg_z7sd3wspctcdzdex', '[{"end": 111, "quote": "Dongbu-gu | 40 | 240 | 2026-07-01", "start": 78}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:29.520946+00'),
	('3415592a57097e5a', 'seg_z7sd3wspctcdzdex', '[{"end": 148, "quote": "Seobu-gu | 25 | 150 | 2026-09-01", "start": 116}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:29.520946+00'),
	('4b675c196057ac21', 'seg_z7sd3wspctcdzdex', '[{"end": 188, "quote": "City centre | 15 | 150 | 2026-10-15", "start": 153}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:15:29.520946+00'),
	('ba4caabe89611c4a', 'seg_6jgrdgfyh1xa9gyx', '[{"end": 117, "quote": "RoveDock RD-200 Docking Station\nInstallation and Operation Manual\nEdition 1.2 · May 2026 · Quillon Mobility Co., Ltd.", "start": 0}, {"end": 356, "quote": "This manual covers two models: the RD-200 with six bays and the RD-200X with ten bays.", "start": 270}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('ba4caabe89611c4a', 'seg_bsf6km87wrrn8y6w', '[{"end": 218, "quote": "This manual is written for three groups of readers: site planners who choose where a dock stands, installers who anchor and connect it, and operations staff who look after it once it is in service.", "start": 21}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('ba4caabe89611c4a', 'seg_sfr2q9rx197f198f', '[{"end": 225, "quote": "For both models the Rated Dock Interval is 72 hours.", "start": 173}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('ba4caabe89611c4a', 'seg_mpzas54z2etdnver', '[{"end": 177, "quote": "A rental ends only when the return confirmation has been received.", "start": 111}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('cced57fba7f7656c', 'seg_6jgrdgfyh1xa9gyx', '[{"end": 117, "quote": "RoveDock RD-200 Docking Station\nInstallation and Operation Manual\nEdition 1.2 · May 2026 · Quillon Mobility Co., Ltd.", "start": 0}, {"end": 438, "quote": "This manual covers two models: the RD-200 with six bays and the RD-200X with ten bays. Both\nshare one controller, one installation procedure and one set of error codes.", "start": 270}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('cced57fba7f7656c', 'seg_bsf6km87wrrn8y6w', '[{"end": 275, "quote": "This manual is written for three groups of readers: site planners who choose where a dock stands, installers who anchor and connect it, and operations staff who look after it once it is in service. Read the safety chapter before any other work on a dock.", "start": 21}, {"end": 431, "quote": "Text marked Caution describes a step in which equipment can be damaged or a person hurt. Text marked Note gives background that is useful but not required.", "start": 276}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('a7a403afcc86ecfe', 'seg_9pfm4evg6ce7x9rd', '[{"end": 91, "quote": "The terms below are used throughout the manual with the meanings given here.", "start": 15}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('5420a79fd8ff4c52', 'seg_sfr2q9rx197f198f', '[{"end": 294, "quote": "The Rated Dock Interval is the longest time a scooter may stay locked in one bay without being\nrented before the dock reports it as abandoned. For both models the Rated Dock Interval is 72 hours. It can be shortened, but not lengthened, from the operations centre.", "start": 30}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('e0ba2cdc6351c495', 'seg_f12bzw976zege66n', '[{"end": 199, "quote": "The dock controller is the computer inside the base cabinet. It locks and releases bays, switches\ncharging on and off and reports to the operations centre over the mobile network.", "start": 20}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('620fbb6ea3660913', 'seg_mpzas54z2etdnver', '[{"end": 177, "quote": "A return confirmation is the message the dock sends when a scooter is locked in a bay. A rental ends only when the return confirmation has been received.", "start": 24}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('647a09813fe807d7', 'seg_816dr7wg6kfz6eyp', '[{"end": 123, "quote": "E01 | Supply voltage too low | Check the breaker and the supply cable", "start": 54}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('3959283e4b0fd99d', 'seg_3q8fqak89rj0kdf2', '[{"end": 309, "quote": "The dock is connected to a 220 V supply. Only a licensed electrician may open the power\ncompartment. Switch off the supply at the isolator and lock it before opening any cover marked with the lightning symbol. The bay contacts carry low voltage only while a scooter is locked in the bay.", "start": 22}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('3959283e4b0fd99d', 'seg_cyadsf3vhhkv33sf', '[{"end": 313, "quote": "The locking jaws close with a force of up to 400 newtons. Keep fingers away from a bay while its light is flashing white, which means the jaw is about to move.\nCaution: never force a jaw open by hand. Use the release command from the operations centre or the service key described in section 9.2.", "start": 17}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('3959283e4b0fd99d', 'seg_rc4bmwc8qnqzd2qr', '[{"end": 249, "quote": "Fence off the work area with barriers at least 1 metre from the dock, keep a clear walking route of at least 1.5 metres past the barriers and do not leave tools in the walking route.", "start": 67}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('3959283e4b0fd99d', 'seg_jbe1h1vf7f5gkx3y', '[{"end": 192, "quote": "Do not install or service a dock in rain, in wind above 15 metres per second or when the ground is\nfrozen. The cabinet seals are rated for operation in rain, not for opening in it.", "start": 12}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('58de1783bc9d7f67', 'seg_tp64nbfnc8t3kv25', '[{"end": 152, "quote": "The table below lists the main specifications. Values apply at an ambient temperature of 20 °C unless a note says otherwise.", "start": 28}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('8e5aaf798d084ca7', 'seg_tp64nbfnc8t3kv25', '[{"end": 218, "quote": "Bays per dock (count) | 6 | 10", "start": 188}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('e5f734b6e436fd2a', 'seg_tp64nbfnc8t3kv25', '[{"end": 256, "quote": "Supply voltage (V AC) | 220 | 220", "start": 223}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('8a46fa139ddd641b', 'seg_tp64nbfnc8t3kv25', '[{"end": 303, "quote": "Charging power per bay (W) [a] | 350 | 450", "start": 261}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('c2f5bc9b9fed222c', 'seg_tp64nbfnc8t3kv25', '[{"end": 335, "quote": "Standby power (W) | 18 | 24", "start": 308}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('db59f68e61bf329b', 'seg_tp64nbfnc8t3kv25', '[{"end": 377, "quote": "Weight without canopy (kg) | 86 | 132", "start": 340}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('42442d8cccb2c3bb', 'seg_tp64nbfnc8t3kv25', '[{"end": 419, "quote": "Footprint (m) | 2.4 x 0.8 | 3.9 x 0.8", "start": 382}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('672979cebed7a257', 'seg_tp64nbfnc8t3kv25', '[{"end": 478, "quote": "Operating temperature (°C) [b] | -20 to 45 | -20 to 45", "start": 424}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('ebc2ad3e8e7a6d61', 'seg_tp64nbfnc8t3kv25', '[{"end": 580, "quote": "[a] Charging power drops to 200 W per bay when more than four bays charge at once on a 16 A supply.", "start": 481}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('aee019f459db8e01', 'seg_tp64nbfnc8t3kv25', '[{"end": 698, "quote": "[b] Below 0 °C the dock warms each scooter battery before charging, which adds up to 25 minutes to the charging\ntime.", "start": 581}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('780e5ed5f043e6c7', 'seg_tp64nbfnc8t3kv25', '[{"end": 828, "quote": "All metal parts are galvanised steel with a powder coat. The canopy is polycarbonate. The base\ncabinet has protection class IP55.", "start": 699}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('415e10c04c54f750', 'seg_1qkd25xvfbsf5akd', '[{"end": 272, "quote": "Plan the site from the footprint in chapter 4. Add 0.6 metres in front of the bays so that a rider can roll a scooter in and out, and keep a clear walking route of at least 1.5 metres between the dock and any building, kerb or street furniture.", "start": 28}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('415e10c04c54f750', 'seg_3ssnemhmed7d0k44', '[{"end": 311, "quote": "The dock is anchored with eight bolts into concrete at least 150 millimetres thick. Paving slabs on\nsand are not strong enough. If the site is paved with slabs, lay a concrete pad of the size of the\nfootprint first and let it cure for seven days.\nThe ground may slope by no more than 3% along the len", "start": 11}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('415e10c04c54f750', 'seg_b7amz6ydnm3fkygv', '[{"end": 316, "quote": "Each dock needs its own 220 V circuit protected by a 16 A or 32 A breaker with a residual current\ndevice. A 16 A supply is enough for an RD-200. An RD-200X should have a 32 A supply, or charging power per bay is reduced as described in note [a] of chapter 4.\nRun the supply cable in a duct under the", "start": 17}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('415e10c04c54f750', 'seg_j5z9nh9dcfdg1v46', '[{"end": 312, "quote": "The dock controller needs mobile network coverage of at least two bars at the cabinet. Test coverage at the site with a phone on the same network before the concrete pad is laid. A dock that cannot\nreport to the operations centre still locks and charges scooters, but rentals cannot end at it.", "start": 19}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('415e10c04c54f750', 'seg_24sy0ad07af2jnrq', '[{"end": 328, "quote": "A dock is street furniture, and the local authority''s permission is needed before it is installed. In\nGaram City the dock must not stand in a zone where the city''s parking regulation forbids scooter\nparking: within 3 metres of a pedestrian crossing, within 5 metres of a bus stop platform, on tactile", "start": 28}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('415e10c04c54f750', 'seg_3g0zsehh4jhn1rss', '[{"end": 193, "quote": "Place the dock where riders see it before they reach their destination. Surveys of dock pilots found that docks change where trips end mainly when the dock is on the rider''s way.", "start": 15}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('2868e7706c9cd119', 'seg_5d6vgnx45qsckayv', '[{"end": 314, "quote": "The dock is delivered in three crates: the base cabinet, the bay rail and the canopy. Check the crates for damage before signing the delivery note. Lift the base cabinet only with the two lifting eyes on its top and a lifting device rated for at least 200 kilograms.\nRemove the transport lock from th", "start": 14}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('2868e7706c9cd119', 'seg_ykvt4tpr10ry0mwd', '[{"end": 314, "quote": "1. Mark the eight bolt holes with the drilling template supplied in the base crate.\n2. Drill the holes 120 millimetres deep with a 16 millimetre drill.\n3. Clean the holes with compressed air and fill them with the resin anchor supplied.\n4. Set the base cabinet and the bay rail on the anchors and tig", "start": 14}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('2868e7706c9cd119', 'seg_fmmbav4jkkkzwfv9', '[{"end": 326, "quote": "1. Lock off the supply at the isolator.\n2. Bring the supply cable into the power compartment through the bottom gland.\n3. Connect line, neutral and earth to the terminal block marked SUPPLY.\n4. Connect the bay rail cable to the socket marked BAYS.\n5. Close the power compartment and switch the supply", "start": 26}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('2868e7706c9cd119', 'seg_vytvm26zesq3qfr1', '[{"end": 301, "quote": "Fit the four canopy posts into the sockets on the bay rail and secure each with two screws. Lower the canopy onto the posts and fix it with the clips supplied. The canopy is optional where the local\nauthority does not allow roofs on street furniture; the dock works without it.", "start": 24}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('3f878255502dafe1', 'seg_dx0m27spkgkqm81t', '[{"end": 202, "quote": "When the display shows READY, open the service menu with the service key and enter the dock number printed on the type plate. The controller then registers with the operations centre.", "start": 19}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('3f878255502dafe1', 'seg_ba7680kh96b8zjvt', '[{"end": 149, "quote": "The operations centre confirms the registration within ten minutes. Until it does, all bay lights flash amber.", "start": 39}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('3f878255502dafe1', 'seg_9vq45cv6tzew8982', '[{"end": 200, "quote": "Lock a test scooter in every bay in turn. Each bay must send a return confirmation within 5 seconds and start charging within 30 seconds. Record the results on the commissioning sheet.", "start": 16}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('3f878255502dafe1', 'seg_z770kbxkcetygxfq', '[{"end": 89, "quote": "Charging times measured with a standard 48 V scooter battery at 20 °C:", "start": 19}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('6f19617cb50bbe5f', 'seg_z770kbxkcetygxfq', '[{"end": 205, "quote": "10 | 210 | 165", "start": 191}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('de533865bd8a9887', 'seg_z770kbxkcetygxfq', '[{"end": 224, "quote": "30 | 160 | 125", "start": 210}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('9b9156eda2f91cc8', 'seg_z770kbxkcetygxfq', '[{"end": 242, "quote": "50 | 115 | 90", "start": 229}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('ff2c49407f01c276', 'seg_z770kbxkcetygxfq', '[{"end": 259, "quote": "70 | 70 | 55", "start": 247}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('98c8e3cd8b3a4785', 'seg_jx2cd4p15g1p0v70', '[{"end": 269, "quote": "A rider pushes the scooter into a free bay until the jaw closes. The bay light turns blue, the dock\nsends a return confirmation and the rental ends in the app. If the light turns red, the scooter was not locked: pull it out and push it in again.", "start": 24}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00');
INSERT INTO public.claim_support VALUES
	('98c8e3cd8b3a4785', 'seg_kfcwkc0wa34fv6en', '[{"end": 323, "quote": "A rider scans the code on the scooter with the app. The operations centre tells the dock to open the jaw, and the bay light flashes white for 3 seconds before the jaw opens. The rider has 20 seconds to take the scooter out; after that the jaw closes again and the rental is cancelled without charge.", "start": 24}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('98c8e3cd8b3a4785', 'seg_33531mzkfg14107n', '[{"end": 166, "quote": "Charging starts automatically. The dock charges scooters with the lowest battery first when the\nsupply cannot charge all bays at full power.", "start": 26}, {"end": 352, "quote": "Light | Meaning |\n| Off | Bay free |\n| Blue | Scooter locked and charging |\n| Green | Scooter locked and fully charged |\n| Flashing white | Jaw about to move |\n| Red", "start": 187}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('98c8e3cd8b3a4785', 'seg_q0awbbzm69b7xavp', '[{"end": 280, "quote": "Every 15 minutes the dock reports which bays are occupied, the battery level of each scooter and any fault. It reports at once when a scooter is returned or released, when a jaw fails to close and when a scooter passes the Rated Dock Interval.", "start": 37}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('4449cdbffb8ba1a4', 'seg_0cdmk3r5cgffaxdq', '[{"end": 312, "quote": "Once a week, operations staff should check every dock they look after:\n1. Clean the bay contacts with a dry cloth.\n2. Check that every bay light works by returning and releasing a test scooter.\n3. Remove litter from the bay rail and the drainage slots.\n4. Check that the canopy clips are tight.", "start": 18}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('4449cdbffb8ba1a4', 'seg_az57v0ew71mjyst7', '[{"end": 322, "quote": "Every three months a technician should open the base cabinet, check the terminal block for\ndiscolouration, test the residual current device and update the controller firmware. The service key opens the cabinet and also lets the technician open a single jaw by hand in an emergency.\nCaution: switch of", "start": 22}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('4449cdbffb8ba1a4', 'seg_a5z0vvwx8xeyxvpw', '[{"end": 323, "quote": "A scooter that stays locked in a bay longer than the Rated Dock Interval defined in section 2.2 is\nreported to the operations centre as abandoned. The bay light turns green and flashes slowly so that staff can find it.\nOperations staff must collect an abandoned scooter within 24 hours of the report.", "start": 23}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('4449cdbffb8ba1a4', 'seg_ehs3hk1spec0zntv', '[{"end": 321, "quote": "A scooter locked in a bay is parked lawfully and is not towed, even when the dock stands close to a no-parking zone. A scooter left next to a full dock, outside a bay, is parked like any other scooter and may be towed under the local rules. Keep enough free bays at busy docks to avoid this; the\noper", "start": 21}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('4e083b8f2f87b100', 'seg_mczphp78d8azqc82', '[{"end": 258, "quote": "Most faults show as a red bay light or an error code on the display. Find the code in Appendix A and follow the action given. If the action does not clear the fault, call the operations centre and give the dock number from the type plate.", "start": 20}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('d2f33c610bcfd874', 'seg_816dr7wg6kfz6eyp', '[{"end": 201, "quote": "E04 | Jaw did not close | Remove the scooter, clean the jaw and try again", "start": 128}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('d790407804252d7d', 'seg_816dr7wg6kfz6eyp', '[{"end": 292, "quote": "E07 | Charging contact fault | Clean the bay contacts; call a technician if it returns", "start": 206}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('69e739f32fc09d4e', 'seg_816dr7wg6kfz6eyp', '[{"end": 361, "quote": "E12 | No mobile network | Check coverage; restart the controller", "start": 297}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('c3c47eabae38f1dc', 'seg_816dr7wg6kfz6eyp', '[{"end": 446, "quote": "E19 | Scooter past the Rated Dock Interval | Collect the scooter within 24 hours", "start": 366}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('a34ed5977b2924b2', 'seg_24sy0ad07af2jnrq', '[{"end": 328, "quote": "A dock is street furniture, and the local authority''s permission is needed before it is installed. In\nGaram City the dock must not stand in a zone where the city''s parking regulation forbids scooter\nparking: within 3 metres of a pedestrian crossing, within 5 metres of a bus stop platform, on tactile", "start": 28}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('a34ed5977b2924b2', 'seg_3g0zsehh4jhn1rss', '[{"end": 193, "quote": "Place the dock where riders see it before they reach their destination. Surveys of dock pilots found that docks change where trips end mainly when the dock is on the rider''s way.", "start": 15}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:02.712671+00'),
	('36facdd725dbf705', 'seg_42f6n4mbs6rqnnp8', '[{"end": 116, "quote": "1. 횡단보도와 그 앞뒤 3미터 이내\n2. 버스정류장 승강장과 그 앞뒤 5미터 이내\n3. 점자블록 위와 지하철역 출입구 앞 3미터 이내", "start": 41}, {"end": 174, "quote": "② 시장은 보행 안전을 위하여 필요하면 제1항 외의 장소를 주차 금지구역으로 지정하여 고시할 수 있다.", "start": 117}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:53.424448+00'),
	('36facdd725dbf705', 'seg_chs0aeqwc5x464d8', '[{"end": 128, "quote": "① 동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 120분으로 한다.\n② 제1항에도 불구하고 구청장이 공고로 지정한 하천 산책로 구간에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.", "start": 13}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:53.424448+00'),
	('5a3bb50e92b88559', 'seg_5f4w8hgvfjcfy865', '[{"end": 137, "quote": "2. \"주차 금지구역\"이란 제3조에 따라 정해진 구역을 말한다.", "start": 102}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:53.424448+00'),
	('21034dbff8ab2cb0', 'seg_42f6n4mbs6rqnnp8', '[{"end": 116, "quote": "① 다음 각 호의 장소는 주차 금지구역으로 한다.\n1. 횡단보도와 그 앞뒤 3미터 이내\n2. 버스정류장 승강장과 그 앞뒤 5미터 이내\n3. 점자블록 위와 지하철역 출입구 앞 3미터 이내", "start": 13}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:53.424448+00'),
	('2c350ed8e9d7d9c0', 'seg_42f6n4mbs6rqnnp8', '[{"end": 61, "quote": "1. 횡단보도와 그 앞뒤 3미터 이내", "start": 41}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:53.424448+00'),
	('22ba4139d4950ccd', 'seg_42f6n4mbs6rqnnp8', '[{"end": 87, "quote": "2. 버스정류장 승강장과 그 앞뒤 5미터 이내", "start": 62}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:53.424448+00'),
	('d96e4634fa30f34f', 'seg_42f6n4mbs6rqnnp8', '[{"end": 116, "quote": "3. 점자블록 위와 지하철역 출입구 앞 3미터 이내", "start": 88}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:53.424448+00'),
	('eae9771b6c05c658', 'seg_42f6n4mbs6rqnnp8', '[{"end": 174, "quote": "② 시장은 보행 안전을 위하여 필요하면 제1항 외의 장소를 주차 금지구역으로 지정하여 고시할 수 있다.", "start": 117}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:53.424448+00'),
	('ff90632e8271bda6', 'seg_chs0aeqwc5x464d8', '[{"end": 128, "quote": "① 동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 120분으로 한다.\n② 제1항에도 불구하고 구청장이 공고로 지정한 하천 산책로 구간에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.", "start": 13}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:53.424448+00'),
	('0c1eb7256016d56e', 'seg_5f4w8hgvfjcfy865', '[{"end": 192, "quote": "3. \"견인 유예시간\"이란 시장이 운영사에 신고 사실을 알린 때부터 견인을 미루는 시간을 말한다.", "start": 138}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:53.424448+00'),
	('948b67d8a5f1d663', 'seg_vw5b5ggtt3ef834a', '[{"end": 65, "quote": "구청장은 주차 금지구역 신고를 받은 때부터 48시간 이내에 처리 결과를 신고인에게 알려야 한다.", "start": 12}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:53.424448+00'),
	('1ec02f386f95751d', 'seg_5f4w8hgvfjcfy865', '[{"end": 192, "quote": "3. \"견인 유예시간\"이란 시장이 운영사에 신고 사실을 알린 때부터 견인을 미루는 시간을 말한다.", "start": 138}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:53.424448+00'),
	('1ec02f386f95751d', 'seg_chs0aeqwc5x464d8', '[{"end": 62, "quote": "① 동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 120분으로 한다.", "start": 13}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:16:53.424448+00'),
	('d1292f6c872f77ca', 'seg_wgy927ez2293eg56', '[{"end": 63, "quote": "퀼론모빌리티가 7월 1일부터 동부구 지하철역 주변에 거치대 RoveDock 40대를 설치합니다.", "start": 10}]', 'unconfirmed', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:09.176023+00'),
	('d1292f6c872f77ca', 'seg_9tngq4k70rkhqjc2', '[{"end": 105, "quote": "참석: 교통정책과장, 보행안전팀장, 주차관리팀 주무관 2명, 퀼론모빌리티 운영팀장", "start": 60}]', 'unconfirmed', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:09.176023+00'),
	('9a1dae805331c88c', 'seg_wgy927ez2293eg56', '[{"end": 63, "quote": "퀼론모빌리티가 7월 1일부터 동부구 지하철역 주변에 거치대 RoveDock 40대를 설치합니다.", "start": 10}]', 'unconfirmed', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:09.176023+00'),
	('d01bb0515e73c1b3', 'seg_9tngq4k70rkhqjc2', '[{"end": 105, "quote": "일시: 2026년 6월 4일(목) 14:00–15:30\n장소: 가람시청 별관 3층 소회의실\n참석: 교통정책과장, 보행안전팀장, 주차관리팀 주무관 2명, 퀼론모빌리티 운영팀장", "start": 9}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:09.176023+00'),
	('98a2949fb702dc0c', 'seg_5f4w8hgvfjcfy865', '[{"end": 192, "quote": "견인 유예시간\"이란 시장이 운영사에 신고 사실을 알린 때부터 견인을 미루는 시간을 말한다.", "start": 142}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:10.456663+00'),
	('98a2949fb702dc0c', 'seg_9w9n8e0vcamexqzj', '[{"end": 101, "quote": "알린 때부터 50분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.", "start": 62}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:10.456663+00'),
	('98a2949fb702dc0c', 'seg_chs0aeqwc5x464d8', '[{"end": 62, "quote": "동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 120분으로 한다.", "start": 15}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:10.456663+00'),
	('98a2949fb702dc0c', 'seg_qaq6hygxa3abwdv3', '[{"end": 71, "quote": "규정 제5조의 견인 유예시간을 50분에서 35분으로 줄이는 개정안을 마련하여 2026년 9월 중 공포한다.", "start": 12}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:10.456663+00'),
	('36c9d7786ee1a4da', 'seg_1z7wc4h58p0dy4gc', '[{"end": 79, "quote": "3월부터 5월까지 신고 1,912건 가운데 유예시간 50분 안에 옮겨진 기기는 61%", "start": 32}, {"end": 113, "quote": "유예시간이 길어 보행 불편이 오래 이어진다는 민원이 많음", "start": 82}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:10.456663+00'),
	('36c9d7786ee1a4da', 'seg_qaq6hygxa3abwdv3', '[{"end": 71, "quote": "규정 제5조의 견인 유예시간을 50분에서 35분으로 줄이는 개정안을 마련하여 2026년 9월 중 공포한다.", "start": 12}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:10.456663+00'),
	('32a225e148e187bb', 'seg_9w9n8e0vcamexqzj', '[{"end": 101, "quote": "알린 때부터 50분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.", "start": 62}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:10.456663+00'),
	('32a225e148e187bb', 'seg_chs0aeqwc5x464d8', '[{"end": 62, "quote": "동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 120분으로 한다.", "start": 15}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:10.456663+00'),
	('4acabc965be0cd3f', 'seg_5f4w8hgvfjcfy865', '[{"end": 101, "quote": "공유 전동킥보드\"란 운영사가 무인 대여 방식으로 빌려주는 최고속도 시속 25킬로미터 이하의 전동킥보드를 말한다.", "start": 39}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:13.481206+00'),
	('4acabc965be0cd3f', 'seg_340jw7medydxs34p', '[{"end": 68, "quote": "가람시 공유 전동킥보드 주차 관리 규정」이 2026년 4월 1일부터 시행되었습니다.", "start": 22}, {"end": 157, "quote": "횡단보도, 버스정류장 승강장, 점자블록 위에는 공유 전동킥보드를 세울 수 없으며, 신고가 들어온 기기는 운영사에 알린 뒤 50분이 지나면 견인될 수 있습니다.", "start": 69}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:13.481206+00'),
	('4acabc965be0cd3f', 'seg_20q64xk9zmvy35mj', '[{"end": 108, "quote": "2026년 6월 1일부터 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」이 시행되었습니다. 동부구 안에서는 견인 유예시간이 120분이고, 견인료는 1건에 25,000원입니다.", "start": 10}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:13.481206+00'),
	('08b2e4e787bcf600', 'seg_340jw7medydxs34p', '[{"end": 68, "quote": "가람시 공유 전동킥보드 주차 관리 규정」이 2026년 4월 1일부터 시행되었습니다.", "start": 22}, {"end": 157, "quote": "횡단보도, 버스정류장 승강장, 점자블록 위에는 공유 전동킥보드를 세울 수 없으며, 신고가 들어온 기기는 운영사에 알린 뒤 50분이 지나면 견인될 수 있습니다.", "start": 69}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:13.481206+00'),
	('7c4463923a71bbb0', 'seg_20q64xk9zmvy35mj', '[{"end": 61, "quote": "2026년 6월 1일부터 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」이 시행되었습니다.", "start": 10}, {"end": 134, "quote": "동부구 안에서는 견인 유예시간이 120분이고, 견인료는 1건에 25,000원입니다. 동부구 밖에서는 시 규정이 그대로 적용됩니다.", "start": 62}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:13.481206+00'),
	('7c4463923a71bbb0', 'seg_jypcj5p8wxntyn78', '[{"end": 25, "quote": "가람시 동부구 공유 전동킥보드 주차 운영 세칙", "start": 0}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:13.481206+00'),
	('7c4463923a71bbb0', 'seg_wh4tsja2fnsyg30a', '[{"end": 78, "quote": "이 세칙은 「가람시 공유 전동킥보드 주차 관리 규정」을 동부구 관할 구역에서 시행하는 데 필요한 사항을 정함을 목적으로 한다.", "start": 8}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:13.481206+00'),
	('d3a573efce76f6b7', 'seg_6kvvtdvzhwt8hng5', '[{"end": 80, "quote": "<개정 2026. 11. 16.>", "start": 62}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:56.772125+00'),
	('d3a573efce76f6b7', 'seg_b3czam4ynhvs13eq', '[{"end": 84, "quote": "<개정 2026. 11. 16.>", "start": 66}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:56.772125+00'),
	('690adc1602c83fe5', 'seg_5f4w8hgvfjcfy865', '[{"end": 192, "quote": "견인 유예시간\"이란 시장이 운영사에 신고 사실을 알린 때부터 견인을 미루는 시간을 말한다.", "start": 142}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:01.288186+00'),
	('30b005feb75543a0', 'seg_dkrmak9qzff7a1x1', '[{"end": 114, "quote": "가람시가 견인 유예시간을 줄이거나 보관료를 올리면 비용이 더 늘어날 수 있다.", "start": 71}]', 'opinion', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:01.288186+00'),
	('a6774206a8c167b1', 'seg_8sswt7qv8t8k4f3w', '[{"end": 201, "quote": "가람시 시범 지역에 거치대 여섯 곳을 설치하기 전과 후에 공유 전동킥보드가 어떻게 주차되었는지 관찰했다. 거치대에서 300미터 안에서는 시 규정 초안에 맞게 주차된 비율이 71.2%에서 88.6%로 올랐다. 거치대에서 먼 곳에서는 69.8%에서 71.5%로 거의 변하지 않았다. 거치대는 이동 경로 위에 있을 때 주로 이용자가 이동을 마치는 곳을 바꾼다.", "start": 3}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:13.481206+00'),
	('75bbf0afc3658101', 'seg_gvfc3nkd8h6bsebp', '[{"end": 92, "quote": "가. 「가람시 공유 전동킥보드 주차 관리 규정」 제5조의 견인 유예시간 조정\n나. 같은 규정 별표 1의 보관료 조정\n다. 물푸레길 거점 시범 주차구역 운영", "start": 6}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:13.481206+00'),
	('37b6db371feb25e0', 'seg_5f4w8hgvfjcfy865', '[{"end": 192, "quote": "견인 유예시간\"이란 시장이 운영사에 신고 사실을 알린 때부터 견인을 미루는 시간을 말한다.", "start": 142}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:20.625314+00'),
	('37b6db371feb25e0', 'seg_9w9n8e0vcamexqzj', '[{"end": 101, "quote": "알린 때부터 50분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.", "start": 62}, {"end": 164, "quote": "제3조제1항제1호 및 제2호의 장소에 세워진 기기는 제1항에도 불구하고 유예시간 없이 즉시 견인할 수 있다.", "start": 104}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:20.625314+00'),
	('37b6db371feb25e0', 'seg_20q64xk9zmvy35mj', '[{"end": 87, "quote": "동부구 안에서는 견인 유예시간이 120분이고,", "start": 62}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:20.625314+00'),
	('37b6db371feb25e0', 'seg_chs0aeqwc5x464d8', '[{"end": 62, "quote": "동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 120분으로 한다.", "start": 15}, {"end": 128, "quote": "구청장이 공고로 지정한 하천 산책로 구간에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.", "start": 76}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:20.625314+00'),
	('37b6db371feb25e0', 'seg_dkrmak9qzff7a1x1', '[{"end": 114, "quote": "가람시가 견인 유예시간을 줄이거나 보관료를 올리면 비용이 더 늘어날 수 있다.", "start": 71}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:20.625314+00'),
	('9f891a72b0bef4cd', 'seg_20q64xk9zmvy35mj', '[{"end": 134, "quote": "2026년 6월 1일부터 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」이 시행되었습니다. 동부구 안에서는 견인 유예시간이 120분이고, 견인료는 1건에 25,000원입니다. 동부구 밖에서는 시 규정이 그대로 적용됩니다.", "start": 10}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:20.625314+00'),
	('ea69f28652f61bd9', 'seg_9w9n8e0vcamexqzj', '[{"end": 101, "quote": "알린 때부터 50분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.", "start": 62}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:20.625314+00'),
	('ea69f28652f61bd9', 'seg_chs0aeqwc5x464d8', '[{"end": 62, "quote": "동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 120분으로 한다.", "start": 15}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:20.625314+00'),
	('ea69f28652f61bd9', 'seg_20q64xk9zmvy35mj', '[{"end": 134, "quote": "동부구 밖에서는 시 규정이 그대로 적용됩니다.", "start": 109}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:20.625314+00'),
	('312572ad897fed2d', 'seg_5f4w8hgvfjcfy865', '[{"end": 101, "quote": "공유 전동킥보드\"란 운영사가 무인 대여 방식으로 빌려주는 최고속도 시속 25킬로미터 이하의 전동킥보드를 말한다.", "start": 39}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:25.198149+00'),
	('312572ad897fed2d', 'seg_340jw7medydxs34p', '[{"end": 68, "quote": "가람시 공유 전동킥보드 주차 관리 규정」이 2026년 4월 1일부터 시행되었습니다.", "start": 22}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:25.198149+00'),
	('312572ad897fed2d', 'seg_20q64xk9zmvy35mj', '[{"end": 61, "quote": "2026년 6월 1일부터 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」이 시행되었습니다.", "start": 10}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:25.198149+00'),
	('312572ad897fed2d', 'seg_8sswt7qv8t8k4f3w', '[{"end": 118, "quote": "거치대에서 300미터 안에서는 시 규정 초안에 맞게 주차된 비율이 71.2%에서 88.6%로 올랐다.", "start": 62}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:25.198149+00'),
	('28124d6419e67d10', 'seg_340jw7medydxs34p', '[{"end": 157, "quote": "가람시 공유 전동킥보드 주차 관리 규정」이 2026년 4월 1일부터 시행되었습니다. 횡단보도, 버스정류장 승강장, 점자블록 위에는 공유 전동킥보드를 세울 수 없으며, 신고가 들어온 기기는 운영사에 알린 뒤 50분이 지나면 견인될 수 있습니다.", "start": 22}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:25.198149+00'),
	('a6c8b83c5ac09c42', 'seg_20q64xk9zmvy35mj', '[{"end": 134, "quote": "2026년 6월 1일부터 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」이 시행되었습니다. 동부구 안에서는 견인 유예시간이 120분이고, 견인료는 1건에 25,000원입니다. 동부구 밖에서는 시 규정이 그대로 적용됩니다.", "start": 10}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:25.198149+00'),
	('8e2dcad20693a980', 'seg_jypcj5p8wxntyn78', '[{"end": 74, "quote": "가람시 동부구 공유 전동킥보드 주차 운영 세칙\n제정 2026. 5. 20. 가람시 동부구 세칙 제12호\n[시행 2026. 6. 1.]", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:25.198149+00'),
	('2011f7c8172fa1c8', 'seg_zyschq1gpbt82gra', '[{"end": 98, "quote": "3월 한 달 동안 견인된 공유 전동킥보드는 1,284건이었습니다. 견인 사유의 절반 이상은 버스정류장 승강장 주변 주차였습니다.", "start": 27}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:25.198149+00'),
	('d3a573efce76f6b7', 'seg_fafadhk391bkjqmt', '[{"end": 90, "quote": "개정 2026. 11. 16. 가람시 동부구 세칙 제15호", "start": 58}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:56.772125+00'),
	('2011f7c8172fa1c8', 'seg_x2dbktrnf4khrdad', '[{"end": 261, "quote": "정정 전: 3월 한 달 동안 견인된 공유 전동킥보드는 1,284건이었습니다.\n정정 후: 3월 한 달 동안 견인된 공유 전동킥보드는 1,248건이었습니다.\n집계 과정에서 같은 기기를 두 번 센 36건이 있었습니다.", "start": 143}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:25.198149+00'),
	('3036625d36b08e1d', 'seg_qmzn0ht8d1bxqy7f', '[{"end": 55, "quote": "4월부터 6월까지 가람시 전체에서 견인된 공유 전동킥보드는 3,906건이었습니다.", "start": 10}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:25.198149+00'),
	('5c9cb476968a19ff', 'seg_2sg0f03d5aa3vh7x', '[{"end": 67, "quote": "가람 도시모빌리티 연구실 · 실무 노트 2026-03 · 2026년 2월 10일", "start": 23}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:25.198149+00'),
	('5c9cb476968a19ff', 'seg_8sswt7qv8t8k4f3w', '[{"end": 201, "quote": "거치대에서 300미터 안에서는 시 규정 초안에 맞게 주차된 비율이 71.2%에서 88.6%로 올랐다. 거치대에서 먼 곳에서는 69.8%에서 71.5%로 거의 변하지 않았다. 거치대는 이동 경로 위에 있을 때 주로 이용자가 이동을 마치는 곳을 바꾼다.", "start": 62}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:25.198149+00'),
	('ec373d72098bfe18', 'seg_1htv0q8rs0myw5h6', '[{"end": 262, "quote": "Garam City has announced an amendment to its shared e-scooter parking regulation. The towing grace period falls from 50 minutes to 35 minutes and the daily storage fee for a towed scooter rises from KRW 8,000 to KRW 12,000, both from 1 October 2026.", "start": 13}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:28.664959+00'),
	('ec373d72098bfe18', 'seg_24sy0ad07af2jnrq', '[{"end": 425, "quote": "In\nGaram City the dock must not stand in a zone where the city''s parking regulation forbids scooter\nparking: within 3 metres of a pedestrian crossing, within 5 metres of a bus stop platform, on tactile\npaving or within 3 metres of a metro station entrance.\nNote: some districts set their own rules.", "start": 127}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:28.664959+00'),
	('ec373d72098bfe18', 'seg_yy55wnfr2kt9j6t5', '[{"end": 466, "quote": "Within 300 metres of a dock, the share of scooters parked in\ncompliance with the draft city rules rose from 71.2% to 88.6%.", "start": 343}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:28.664959+00'),
	('f1e4944f660123b2', 'seg_sf2qptsvgdfqhsjv', '[{"end": 29, "quote": "RoveDock launch in Garam City", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:28.664959+00'),
	('7efcbcb1508d9fd2', 'seg_24sy0ad07af2jnrq', '[{"end": 383, "quote": "In\nGaram City the dock must not stand in a zone where the city''s parking regulation forbids scooter\nparking: within 3 metres of a pedestrian crossing, within 5 metres of a bus stop platform, on tactile\npaving or within 3 metres of a metro station entrance.", "start": 127}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:28.664959+00'),
	('18c49eb9362cc07d', 'seg_24sy0ad07af2jnrq', '[{"end": 276, "quote": "within 3 metres of a pedestrian crossing", "start": 236}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:28.664959+00'),
	('5d5b4500bfe28e99', 'seg_24sy0ad07af2jnrq', '[{"end": 316, "quote": "within 5 metres of a bus stop platform", "start": 278}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:28.664959+00'),
	('44050af21ab3dd24', 'seg_24sy0ad07af2jnrq', '[{"end": 425, "quote": "Note: some districts set their own rules.", "start": 384}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:28.664959+00'),
	('a4f259ee40527c16', 'seg_1htv0q8rs0myw5h6', '[{"end": 154, "quote": "The towing grace period falls from 50 minutes to 35 minutes", "start": 95}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:28.664959+00'),
	('f2d98f229153ad2c', 'seg_1htv0q8rs0myw5h6', '[{"end": 235, "quote": "the daily storage fee for a towed scooter rises from KRW 8,000 to KRW 12,000", "start": 159}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:28.664959+00'),
	('11b24b6abac7bdcb', 'seg_24sy0ad07af2jnrq', '[{"end": 234, "quote": "A dock is street furniture, and the local authority''s permission is needed before it is installed. In\nGaram City the dock must not stand in a zone where the city''s parking regulation forbids scooter\nparking", "start": 28}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:28.664959+00'),
	('79cb1db1f301bbb7', 'seg_yy55wnfr2kt9j6t5', '[{"end": 106, "quote": "Parking Compliance near E-Scooter Docks\nGaram Urban Mobility Lab · Working Note 2026-03 · 10 February 2026", "start": 0}, {"end": 342, "quote": "We observed how shared e-scooters were parked before and after six docking points were installed in a pilot area of Garam City.", "start": 215}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:28.664959+00'),
	('f217a4176858dc39', 'seg_yy55wnfr2kt9j6t5', '[{"end": 466, "quote": "Within 300 metres of a dock, the share of scooters parked in\ncompliance with the draft city rules rose from 71.2% to 88.6%.", "start": 343}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:28.664959+00'),
	('103d10079d95519a', 'seg_yy55wnfr2kt9j6t5', '[{"end": 533, "quote": "Farther from a dock the share hardly changed, from 69.8% to 71.5%.", "start": 467}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:28.664959+00'),
	('d0f6b76d770c81ac', 'seg_c3kq5dg8js0tys5j', '[{"end": 131, "quote": "Survey days were not randomised, and the pilot\narea is mostly residential. Results may differ in\nbusiness districts.", "start": 15}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:28.664959+00'),
	('52ea945b58830d0f', 'seg_6jgrdgfyh1xa9gyx', '[{"end": 65, "quote": "RoveDock RD-200 Docking Station\nInstallation and Operation Manual", "start": 0}, {"end": 356, "quote": "This manual covers two models: the RD-200 with six bays and the RD-200X with ten bays.", "start": 270}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:28.758253+00'),
	('52ea945b58830d0f', 'seg_ff1arbdzeadzx1r5', '[{"end": 88, "quote": "Push the scooter into a free bay: the jaw locks and the rental ends", "start": 21}, {"end": 153, "quote": "The dock charges the scooter while it waits for the next rider", "start": 91}, {"end": 219, "quote": "A scooter locked in a bay is parked lawfully and is never towed", "start": 156}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:28.758253+00'),
	('52ea945b58830d0f', 'seg_wgy927ez2293eg56', '[{"end": 63, "quote": "퀼론모빌리티가 7월 1일부터 동부구 지하철역 주변에 거치대 RoveDock 40대를 설치합니다.", "start": 10}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:28.758253+00'),
	('1b338e4de5365be3', 'seg_6jgrdgfyh1xa9gyx', '[{"end": 65, "quote": "RoveDock RD-200 Docking Station\nInstallation and Operation Manual", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:28.758253+00'),
	('1b338e4de5365be3', 'seg_ff1arbdzeadzx1r5', '[{"end": 88, "quote": "Push the scooter into a free bay: the jaw locks and the rental ends", "start": 21}, {"end": 153, "quote": "The dock charges the scooter while it waits for the next rider", "start": 91}, {"end": 219, "quote": "A scooter locked in a bay is parked lawfully and is never towed", "start": 156}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:28.758253+00'),
	('92487c05393e3370', 'seg_6jgrdgfyh1xa9gyx', '[{"end": 483, "quote": "This manual covers two models: the RD-200 with six bays and the RD-200X with ten bays. Both\nshare one controller, one installation procedure and one set of error codes. Where they differ, the\ndifference is stated.", "start": 270}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:28.758253+00'),
	('00ac633c7db26b0e', 'seg_wgy927ez2293eg56', '[{"end": 63, "quote": "퀼론모빌리티가 7월 1일부터 동부구 지하철역 주변에 거치대 RoveDock 40대를 설치합니다.", "start": 10}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:28.758253+00'),
	('00ac633c7db26b0e', 'seg_f6sn3v2c8ezz1szt', '[{"end": 259, "quote": "Quillon expects towing and storage costs to rise in the fourth quarter and plans to open 40\nRoveDock docks in Dongbu-gu by the end of September.", "start": 115}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:28.758253+00'),
	('bda0a1619abbd91d', 'seg_bt7187dhb6rmsgey', '[{"end": 93, "quote": "Scooters left on pavements are the most frequent mobility complaint in Garam City", "start": 12}, {"end": 255, "quote": "In a dock pilot, parking compliance within 300 m of a dock rose from 71.2% to 88.6%", "start": 172}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:28.758253+00'),
	('bda0a1619abbd91d', 'seg_ah3ccwvk5x66em9a', '[{"end": 99, "quote": "RoveDock should lower the number of scooters towed under the Garam City parking regulation.", "start": 8}, {"end": 283, "quote": "Under the current rule a reported scooter may be towed 50 minutes after the operator is notified, and each towed scooter costs Quillon a KRW 30,000 towing fee plus daily storage fees.", "start": 100}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:28.758253+00'),
	('daaa2e3b93098769', 'seg_wgy927ez2293eg56', '[{"end": 63, "quote": "퀼론모빌리티가 7월 1일부터 동부구 지하철역 주변에 거치대 RoveDock 40대를 설치합니다.", "start": 10}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:28.758253+00'),
	('daaa2e3b93098769', 'seg_f6sn3v2c8ezz1szt', '[{"end": 259, "quote": "Quillon expects towing and storage costs to rise in the fourth quarter and plans to open 40\nRoveDock docks in Dongbu-gu by the end of September.", "start": 115}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:28.758253+00'),
	('2a54137f6c48a44c', 'seg_f1v7psq7ffmz61aa', '[{"end": 119, "quote": "We initiate coverage of Quillon Mobility Co., Ltd. with a Buy rating and a 12-month target price of KRW 48,000.", "start": 8}]', 'opinion', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:28.758253+00'),
	('2a54137f6c48a44c', 'seg_th4bedq1apfpaby1', '[{"end": 130, "quote": "RoveDock take-up is the upside risk: if most rides end at a dock, towing costs fall regardless of the new rules.", "start": 18}]', 'opinion', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:28.758253+00'),
	('85491576fa4016a6', 'seg_f1v7psq7ffmz61aa', '[{"end": 119, "quote": "We initiate coverage of Quillon Mobility Co., Ltd. with a Buy rating and a 12-month target price of KRW 48,000.", "start": 8}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:30.858414+00'),
	('85491576fa4016a6', 'seg_cvafdjnvt6z81ej8', '[{"end": 74, "quote": "Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500", "start": 0}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:30.858414+00'),
	('7a152a873e369295', 'seg_f1v7psq7ffmz61aa', '[{"end": 287, "quote": "Quillon runs the largest shared e-scooter fleet in Garam City and is about to launch RoveDock, a docking station that charges scooters and keeps them off the pavement.", "start": 120}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:30.858414+00'),
	('24ed497f62b9b854', 'seg_6jgrdgfyh1xa9gyx', '[{"end": 438, "quote": "This manual covers two models: the RD-200 with six bays and the RD-200X with ten bays. Both\nshare one controller, one installation procedure and one set of error codes.", "start": 270}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:30.858414+00'),
	('97fee1ea7fb7aa63', 'seg_hxzg5pqmkjpz7852', '[{"end": 300, "quote": "Quarterly\n| Quarter | Revenue (KRW million) | Rides (thousand) | Active scooters (units) | Towing and storage fees paid (KRW million) |\n| 2025-Q3 | 38,420 | 2,310 | 6,800 | 88.6 |\n| 2025-Q4 | 36,950 | 2,105 | 6,900 | 94.2 |\n| 2026-Q1 | 39,880 | 2,402 | 7,150 | 103.4 |\n| 2026-Q2 | 43,210 | 2,688 | 7,", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:30.858414+00'),
	('dcd83895e4da25ac', 'seg_hxzg5pqmkjpz7852', '[{"end": 221, "quote": "2025-Q4 | 36,950 | 2,105 | 6,900 | 94.2", "start": 182}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:30.858414+00'),
	('c8c0bccf7eae3c3b', 'seg_hxzg5pqmkjpz7852', '[{"end": 266, "quote": "2026-Q1 | 39,880 | 2,402 | 7,150 | 103.4", "start": 226}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:30.858414+00'),
	('566aa4080d12e9b9', 'seg_hxzg5pqmkjpz7852', '[{"end": 311, "quote": "2026-Q2 | 43,210 | 2,688 | 7,400 | 124.1", "start": 271}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:30.858414+00'),
	('425528265f318a14', 'seg_f1v7psq7ffmz61aa', '[{"end": 119, "quote": "We initiate coverage of Quillon Mobility Co., Ltd. with a Buy rating and a 12-month target price of KRW 48,000.", "start": 8}]', 'opinion', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:30.858414+00'),
	('ef26916c3f6ad357', 'seg_cvafdjnvt6z81ej8', '[{"end": 74, "quote": "Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500", "start": 0}]', 'opinion', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:30.858414+00'),
	('94c17833929bbd0a', 'seg_sf2qptsvgdfqhsjv', '[{"end": 80, "quote": "RoveDock launch in Garam City\n- Quillon Mobility · Launch briefing · 1 July 2026", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:30.858414+00'),
	('94c17833929bbd0a', 'seg_f1v7psq7ffmz61aa', '[{"end": 287, "quote": "RoveDock, a docking station that charges scooters and keeps them off the pavement.", "start": 205}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:30.858414+00'),
	('0758a4301602419d', 'seg_f1v7psq7ffmz61aa', '[{"end": 119, "quote": "We initiate coverage of Quillon Mobility Co., Ltd. with a Buy rating and a 12-month target price of KRW 48,000.", "start": 8}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:30.858414+00'),
	('0758a4301602419d', 'seg_cvafdjnvt6z81ej8', '[{"end": 74, "quote": "Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500", "start": 0}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:30.858414+00'),
	('2471a5e70cd22cf0', 'seg_42f6n4mbs6rqnnp8', '[{"end": 116, "quote": "① 다음 각 호의 장소는 주차 금지구역으로 한다.\n1. 횡단보도와 그 앞뒤 3미터 이내\n2. 버스정류장 승강장과 그 앞뒤 5미터 이내\n3. 점자블록 위와 지하철역 출입구 앞 3미터 이내", "start": 13}, {"end": 174, "quote": "② 시장은 보행 안전을 위하여 필요하면 제1항 외의 장소를 주차 금지구역으로 지정하여 고시할 수 있다.", "start": 117}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:53.693053+00'),
	('c009f1a4a5f44ac7', 'seg_6kvvtdvzhwt8hng5', '[{"end": 80, "quote": "제3조(견인 유예시간) ① 동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 90분으로 한다. <개정 2026. 11. 16.>", "start": 0}, {"end": 146, "quote": "② 제1항에도 불구하고 구청장이 공고로 지정한 하천 산책로 구간에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.", "start": 81}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:53.693053+00'),
	('5c9be19c2d9564f8', 'seg_b3czam4ynhvs13eq', '[{"end": 84, "quote": "제6조(신고의 처리) 구청장은 주차 금지구역 신고를 받은 때부터 24시간 이내에 처리 결과를 신고인에게 알려야 한다. <개정 2026. 11. 16.>", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:53.693053+00'),
	('bc9bb843b702b011', 'seg_5f4w8hgvfjcfy865', '[{"end": 192, "quote": "3. \"견인 유예시간\"이란 시장이 운영사에 신고 사실을 알린 때부터 견인을 미루는 시간을 말한다.", "start": 138}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:53.693053+00'),
	('bc9bb843b702b011', 'seg_6kvvtdvzhwt8hng5', '[{"end": 80, "quote": "제3조(견인 유예시간) ① 동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 90분으로 한다. <개정 2026. 11. 16.>", "start": 0}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:53.693053+00'),
	('108170d49b1e51cf', 'seg_gpjqsexhwv0ggdj2', '[{"end": 36, "quote": "이 세칙은 동부구 관할 구역에만 적용한다.", "start": 13}, {"end": 110, "quote": "동부구 관할 구역에서 이 세칙과 「가람시 공유 전동킥보드 주차 관리 규정」이 같은 사항을 다르게 정한 때에는 이 세칙을 따른다.", "start": 39}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:55.416068+00'),
	('108170d49b1e51cf', 'seg_6kvvtdvzhwt8hng5', '[{"end": 61, "quote": "동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 90분으로 한다.", "start": 15}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:55.416068+00'),
	('108170d49b1e51cf', 'seg_b3czam4ynhvs13eq', '[{"end": 65, "quote": "구청장은 주차 금지구역 신고를 받은 때부터 24시간 이내에 처리 결과를 신고인에게 알려야 한다.", "start": 12}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:55.416068+00'),
	('11d29501fe28aff9', 'seg_bryhttdmghn6kerc', '[{"end": 51, "quote": "이 세칙은 2026년 12월 1일부터 시행한다.", "start": 25}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:55.416068+00'),
	('d976acd44de59a5b', 'seg_bryhttdmghn6kerc', '[{"end": 51, "quote": "부칙 <제15호, 2026. 11. 16.>\n이 세칙은 2026년 12월 1일부터 시행한다.", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:55.416068+00'),
	('bbadb04f1bbe637e', 'seg_6kvvtdvzhwt8hng5', '[{"end": 61, "quote": "동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 90분으로 한다.", "start": 15}, {"end": 146, "quote": "제1항에도 불구하고 구청장이 공고로 지정한 하천 산책로 구간에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.", "start": 83}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:55.416068+00'),
	('bbadb04f1bbe637e', 'seg_chs0aeqwc5x464d8', '[{"end": 62, "quote": "동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 120분으로 한다.", "start": 15}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:55.416068+00'),
	('7eebd94c5cc014b1', 'seg_b3czam4ynhvs13eq', '[{"end": 65, "quote": "구청장은 주차 금지구역 신고를 받은 때부터 24시간 이내에 처리 결과를 신고인에게 알려야 한다.", "start": 12}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:55.416068+00'),
	('7eebd94c5cc014b1', 'seg_vw5b5ggtt3ef834a', '[{"end": 65, "quote": "구청장은 주차 금지구역 신고를 받은 때부터 48시간 이내에 처리 결과를 신고인에게 알려야 한다.", "start": 12}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:55.416068+00'),
	('1e1e65bbb994c332', 'seg_6kvvtdvzhwt8hng5', '[{"end": 61, "quote": "견인 유예시간은 90분으로 한다.", "start": 43}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:56.772125+00'),
	('1e1e65bbb994c332', 'seg_b3czam4ynhvs13eq', '[{"end": 65, "quote": "24시간 이내에 처리 결과를 신고인에게 알려야 한다.", "start": 36}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:56.772125+00'),
	('1e1e65bbb994c332', 'seg_fafadhk391bkjqmt', '[{"end": 107, "quote": "시행 2026. 12. 1.", "start": 92}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:56.772125+00'),
	('1e1e65bbb994c332', 'seg_bryhttdmghn6kerc', '[{"end": 51, "quote": "이 세칙은 2026년 12월 1일부터 시행한다.", "start": 25}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:56.772125+00'),
	('a237036341e4fd1c', 'seg_6kvvtdvzhwt8hng5', '[{"end": 80, "quote": "견인 유예시간은 90분으로 한다. <개정 2026. 11. 16.>", "start": 43}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:56.772125+00'),
	('a237036341e4fd1c', 'seg_b3czam4ynhvs13eq', '[{"end": 84, "quote": "24시간 이내에 처리 결과를 신고인에게 알려야 한다. <개정 2026. 11. 16.>", "start": 36}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:56.772125+00'),
	('db69065bc5aaad9e', 'seg_chs0aeqwc5x464d8', '[{"end": 62, "quote": "견인 유예시간은 120분으로 한다.", "start": 43}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:56.772125+00'),
	('db69065bc5aaad9e', 'seg_6kvvtdvzhwt8hng5', '[{"end": 80, "quote": "견인 유예시간은 90분으로 한다. <개정 2026. 11. 16.>", "start": 43}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:56.772125+00'),
	('1e96d02f7783947a', 'seg_vw5b5ggtt3ef834a', '[{"end": 65, "quote": "48시간 이내에 처리 결과를 신고인에게 알려야 한다.", "start": 36}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:56.772125+00'),
	('1e96d02f7783947a', 'seg_b3czam4ynhvs13eq', '[{"end": 84, "quote": "24시간 이내에 처리 결과를 신고인에게 알려야 한다. <개정 2026. 11. 16.>", "start": 36}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:56.772125+00'),
	('d3a573efce76f6b7', 'seg_bryhttdmghn6kerc', '[{"end": 51, "quote": "이 세칙은 2026년 12월 1일부터 시행한다.", "start": 25}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:56.772125+00'),
	('1301a3503c67a26c', 'seg_fafadhk391bkjqmt', '[{"end": 108, "quote": "[시행 2026. 12. 1.]", "start": 91}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:56.772125+00'),
	('829bf10168db2d20', 'seg_pwp312meq3hfrvzp', '[{"end": 75, "quote": "가람 모빌리티 소식 제2호\n가람시 교통정책과 · 2026년 6월 30일 발행 · 이 소식지는 KiWi 시연용으로 지어낸 가상 문서이다.", "start": 0}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:57.728534+00'),
	('829bf10168db2d20', 'seg_20q64xk9zmvy35mj', '[{"end": 61, "quote": "2026년 6월 1일부터 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」이 시행되었습니다.", "start": 10}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:57.728534+00'),
	('829bf10168db2d20', 'seg_73pjhhswq19579p5', '[{"end": 60, "quote": "동부구는 2026년 7월 1일부터 물빛천 산책로를 즉시 견인 구간으로 지정했습니다.", "start": 14}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:57.728534+00'),
	('829bf10168db2d20', 'seg_qmzn0ht8d1bxqy7f', '[{"end": 55, "quote": "4월부터 6월까지 가람시 전체에서 견인된 공유 전동킥보드는 3,906건이었습니다.", "start": 10}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:57.728534+00'),
	('829bf10168db2d20', 'seg_wgy927ez2293eg56', '[{"end": 63, "quote": "퀼론모빌리티가 7월 1일부터 동부구 지하철역 주변에 거치대 RoveDock 40대를 설치합니다.", "start": 10}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:57.728534+00'),
	('829bf10168db2d20', 'seg_8bj8p0m9heqsxw81', '[{"end": 41, "quote": "제3호에서는 거치대 설치 뒤 달라진 주차 실태를 소개합니다.", "start": 8}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:57.728534+00'),
	('c8481e3f6c2954b3', 'seg_20q64xk9zmvy35mj', '[{"end": 61, "quote": "2026년 6월 1일부터 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」이 시행되었습니다.", "start": 10}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:57.728534+00'),
	('3f6a622061ca9500', 'seg_5f4w8hgvfjcfy865', '[{"end": 149, "quote": "견인 유예시간", "start": 142}, {"end": 192, "quote": "이란 시장이 운영사에 신고 사실을 알린 때부터 견인을 미루는 시간을 말한다.", "start": 150}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:58.724756+00'),
	('3f6a622061ca9500', 'seg_6kvvtdvzhwt8hng5', '[{"end": 61, "quote": "제3조(견인 유예시간) ① 동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 90분으로 한다.", "start": 0}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:58.724756+00'),
	('3f6a622061ca9500', 'seg_fafadhk391bkjqmt', '[{"end": 25, "quote": "가람시 동부구 공유 전동킥보드 주차 운영 세칙", "start": 0}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:58.724756+00'),
	('3f6a622061ca9500', 'seg_x2dbktrnf4khrdad', '[{"end": 228, "quote": "정정 후: 3월 한 달 동안 견인된 공유 전동킥보드는 1,248건이었습니다.", "start": 186}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:58.724756+00'),
	('3f6a622061ca9500', 'seg_qmzn0ht8d1bxqy7f', '[{"end": 55, "quote": "4월부터 6월까지 가람시 전체에서 견인된 공유 전동킥보드는 3,906건이었습니다.", "start": 10}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:58.724756+00'),
	('c5d5741fecf439fe', 'seg_340jw7medydxs34p', '[{"end": 68, "quote": "가람시 공유 전동킥보드 주차 관리 규정」이 2026년 4월 1일부터 시행되었습니다.", "start": 22}, {"end": 157, "quote": "횡단보도, 버스정류장 승강장, 점자블록 위에는 공유 전동킥보드를 세울 수 없으며, 신고가 들어온 기기는 운영사에 알린 뒤 50분이 지나면 견인될 수 있습니다.", "start": 69}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:58.724756+00'),
	('c5d5741fecf439fe', 'seg_41tsmq3nhsbdfw5v', '[{"end": 101, "quote": "제5조(견인 유예시간) ① 주차 금지구역에 세워진 기기에 대하여 신고가 접수되면 시장은 운영사에 이를 알리고, 알린 때부터 35분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.", "start": 0}, {"end": 164, "quote": "② 제3조제1항제1호 및 제2호의 장소에 세워진 기기는 제1항에도 불구하고 유예시간 없이 즉시 견인할 수 있다.", "start": 102}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:58.724756+00'),
	('c86430307b81b79c', 'seg_zyschq1gpbt82gra', '[{"end": 63, "quote": "3월 한 달 동안 견인된 공유 전동킥보드는 1,284건이었습니다.", "start": 27}, {"end": 98, "quote": "견인 사유의 절반 이상은 버스정류장 승강장 주변 주차였습니다.", "start": 64}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:58.724756+00'),
	('c86430307b81b79c', 'seg_x2dbktrnf4khrdad', '[{"end": 228, "quote": "정정 후: 3월 한 달 동안 견인된 공유 전동킥보드는 1,248건이었습니다.", "start": 186}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:58.724756+00'),
	('c86430307b81b79c', 'seg_qmzn0ht8d1bxqy7f', '[{"end": 55, "quote": "4월부터 6월까지 가람시 전체에서 견인된 공유 전동킥보드는 3,906건이었습니다.", "start": 10}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:17:58.724756+00'),
	('31928822481df05a', 'seg_svr3brfcnvxx6fa8', '[{"end": 75, "quote": "가람 모빌리티 소식 제1호\n가람시 교통정책과 · 2026년 4월 30일 발행 · 이 소식지는 KiWi 시연용으로 지어낸 가상 문서이다.", "start": 0}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:00.471064+00'),
	('31928822481df05a', 'seg_340jw7medydxs34p', '[{"end": 157, "quote": "공유 전동킥보드 주차 관리 규정 시행\n「가람시 공유 전동킥보드 주차 관리 규정」이 2026년 4월 1일부터 시행되었습니다. 횡단보도, 버스정류장 승강장, 점자블록 위에는 공유 전동킥보드를 세울 수 없으며, 신고가 들어온 기기는 운영사에 알린 뒤 50분이 지나면 견인될 수 있습니다.", "start": 0}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:00.471064+00'),
	('31928822481df05a', 'seg_zyschq1gpbt82gra', '[{"end": 98, "quote": "3월 견인 실적\n규정 시행 전 시범 운영 기간인 3월 한 달 동안 견인된 공유 전동킥보드는 1,284건이었습니다. 견인 사유의 절반 이상은 버스정류장 승강장 주변 주차였습니다.", "start": 0}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:00.471064+00'),
	('31928822481df05a', 'seg_x2dbktrnf4khrdad', '[{"end": 228, "quote": "정정 전: 3월 한 달 동안 견인된 공유 전동킥보드는 1,284건이었습니다.\n정정 후: 3월 한 달 동안 견인된 공유 전동킥보드는 1,248건이었습니다.", "start": 143}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:00.471064+00'),
	('7802f8a445d7fa7e', 'seg_svr3brfcnvxx6fa8', '[{"end": 75, "quote": "가람 모빌리티 소식 제1호\n가람시 교통정책과 · 2026년 4월 30일 발행 · 이 소식지는 KiWi 시연용으로 지어낸 가상 문서이다.", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:00.471064+00'),
	('fe767367829e1f82', 'seg_5f4w8hgvfjcfy865', '[{"end": 192, "quote": "견인 유예시간\"이란 시장이 운영사에 신고 사실을 알린 때부터 견인을 미루는 시간을 말한다.", "start": 142}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:01.288186+00'),
	('fe767367829e1f82', 'seg_1z7wc4h58p0dy4gc', '[{"end": 113, "quote": "견인 유예시간 | 3월부터 5월까지 신고 1,912건 가운데 유예시간 50분 안에 옮겨진 기기는 61% | 유예시간이 길어 보행 불편이 오래 이어진다는 민원이 많음", "start": 22}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:01.288186+00'),
	('fe767367829e1f82', 'seg_qaq6hygxa3abwdv3', '[{"end": 71, "quote": "1. 규정 제5조의 견인 유예시간을 50분에서 35분으로 줄이는 개정안을 마련하여 2026년 9월 중 공포한다.", "start": 9}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:01.288186+00'),
	('fe767367829e1f82', 'seg_41tsmq3nhsbdfw5v', '[{"end": 101, "quote": "시장은 운영사에 이를 알리고, 알린 때부터 35분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.", "start": 45}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:01.288186+00'),
	('fe767367829e1f82', 'seg_6kvvtdvzhwt8hng5', '[{"end": 61, "quote": "동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 90분으로 한다.", "start": 15}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:01.288186+00'),
	('fe767367829e1f82', 'seg_20q64xk9zmvy35mj', '[{"end": 108, "quote": "동부구 안에서는 견인 유예시간이 120분이고, 견인료는 1건에 25,000원입니다.", "start": 62}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:01.288186+00'),
	('800a2fcad7a68a6d', 'seg_1z7wc4h58p0dy4gc', '[{"end": 79, "quote": "3월부터 5월까지 신고 1,912건 가운데 유예시간 50분 안에 옮겨진 기기는 61%", "start": 32}, {"end": 113, "quote": "유예시간이 길어 보행 불편이 오래 이어진다는 민원이 많음", "start": 82}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:01.288186+00'),
	('800a2fcad7a68a6d', 'seg_qaq6hygxa3abwdv3', '[{"end": 71, "quote": "견인 유예시간을 50분에서 35분으로 줄이는 개정안을 마련하여 2026년 9월 중 공포한다.", "start": 20}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:01.288186+00'),
	('624a7e4da29ea0f4', 'seg_41tsmq3nhsbdfw5v', '[{"end": 101, "quote": "알린 때부터 35분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.", "start": 62}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:01.288186+00'),
	('624a7e4da29ea0f4', 'seg_6kvvtdvzhwt8hng5', '[{"end": 61, "quote": "견인 유예시간은 90분으로 한다.", "start": 43}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:01.288186+00'),
	('624a7e4da29ea0f4', 'seg_20q64xk9zmvy35mj', '[{"end": 134, "quote": "동부구 밖에서는 시 규정이 그대로 적용됩니다.", "start": 109}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:01.288186+00'),
	('e143497fe08fb715', 'seg_gwvzz4x8ebag13vk', '[{"end": 95, "quote": "개정 2026. 9. 1. 가람시 규정 제117호\n[시행 2026. 10. 1.]", "start": 50}, {"end": 95, "quote": "가람시 공유 전동킥보드 주차 관리 규정\n제정 2026. 3. 2. 가람시 규정 제101호\n개정 2026. 9. 1. 가람시 규정 제117호\n[시행 2026. 10. 1.]", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:09.350656+00'),
	('e143497fe08fb715', 'seg_5qvvwwcc3qw5564j', '[{"end": 50, "quote": "이 규정은 2026년 10월 1일부터 시행한다.", "start": 24}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:09.350656+00'),
	('e143497fe08fb715', 'seg_41tsmq3nhsbdfw5v', '[{"end": 101, "quote": "알린 때부터 35분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.", "start": 62}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:09.350656+00'),
	('e143497fe08fb715', 'seg_5pjnh4eacmmp8pdp', '[{"end": 64, "quote": "시장은 주차 금지구역 신고를 받은 때부터 12시간 이내에 처리 결과를 신고인에게 알려야 한다.", "start": 12}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:09.350656+00'),
	('e143497fe08fb715', 'seg_vq9rv4zdb31jys38', '[{"end": 66, "quote": "가람시 공유 전동킥보드 주차 관리 규정\n제정 2026. 3. 2. 가람시 규정 제101호\n[시행 2026. 4. 1.]", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:09.350656+00'),
	('e898917495410507', 'seg_gwvzz4x8ebag13vk', '[{"end": 95, "quote": "개정 2026. 9. 1. 가람시 규정 제117호\n[시행 2026. 10. 1.]", "start": 50}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:09.350656+00'),
	('e898917495410507', 'seg_5qvvwwcc3qw5564j', '[{"end": 50, "quote": "이 규정은 2026년 10월 1일부터 시행한다.", "start": 24}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:09.350656+00'),
	('cf3caa75d05866af', 'seg_9w9n8e0vcamexqzj', '[{"end": 73, "quote": "50분이", "start": 69}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:09.350656+00'),
	('cf3caa75d05866af', 'seg_41tsmq3nhsbdfw5v', '[{"end": 73, "quote": "35분이", "start": 69}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:09.350656+00'),
	('89545d4ed0a4426e', 'seg_4q26jj4rysx4xkhm', '[{"end": 39, "quote": "24시간", "start": 35}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:09.350656+00'),
	('89545d4ed0a4426e', 'seg_5pjnh4eacmmp8pdp', '[{"end": 39, "quote": "12시간", "start": 35}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:09.350656+00'),
	('76023be65556e751', 'seg_eyf3130r93vfqte8', '[{"end": 83, "quote": "8,000", "start": 78}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:09.350656+00'),
	('76023be65556e751', 'seg_a1qtgqyecq0cqgzk', '[{"end": 84, "quote": "12,000", "start": 78}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:09.350656+00'),
	('d6fc7672d571ea92', 'seg_41tsmq3nhsbdfw5v', '[{"end": 164, "quote": "② 제3조제1항제1호 및 제2호의 장소에 세워진 기기는 제1항에도 불구하고 유예시간 없이 즉시 견인할 수 있다.", "start": 102}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:10.32556+00'),
	('65a1b5d090beedbd', 'seg_9w9n8e0vcamexqzj', '[{"end": 101, "quote": "알린 때부터 50분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.", "start": 62}, {"end": 164, "quote": "제3조제1항제1호 및 제2호의 장소에 세워진 기기는 제1항에도 불구하고 유예시간 없이 즉시 견인할 수 있다.", "start": 104}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:09.350656+00'),
	('65a1b5d090beedbd', 'seg_41tsmq3nhsbdfw5v', '[{"end": 101, "quote": "알린 때부터 35분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.", "start": 62}, {"end": 164, "quote": "제3조제1항제1호 및 제2호의 장소에 세워진 기기는 제1항에도 불구하고 유예시간 없이 즉시 견인할 수 있다.", "start": 104}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:09.350656+00'),
	('3942622a568cff5f', 'seg_4q26jj4rysx4xkhm', '[{"end": 64, "quote": "24시간 이내에 처리 결과를 신고인에게 알려야 한다.", "start": 35}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:09.350656+00'),
	('3942622a568cff5f', 'seg_5pjnh4eacmmp8pdp', '[{"end": 64, "quote": "12시간 이내에 처리 결과를 신고인에게 알려야 한다.", "start": 35}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:09.350656+00'),
	('e4ff1a49504f092f', 'seg_eyf3130r93vfqte8', '[{"end": 83, "quote": "8,000", "start": 78}, {"end": 114, "quote": "공유 전기자전거 | 40,000 | 10,000", "start": 88}, {"end": 75, "quote": "공유 전동킥보드 | 30,000", "start": 58}, {"end": 151, "quote": "보관료는 제6조제2항에 따라 30일분을 넘지 아니한다.", "start": 121}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:09.350656+00'),
	('e4ff1a49504f092f', 'seg_a1qtgqyecq0cqgzk', '[{"end": 84, "quote": "12,000", "start": 78}, {"end": 115, "quote": "공유 전기자전거 | 40,000 | 10,000", "start": 89}, {"end": 75, "quote": "공유 전동킥보드 | 30,000", "start": 58}, {"end": 152, "quote": "보관료는 제6조제2항에 따라 30일분을 넘지 아니한다.", "start": 122}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:09.350656+00'),
	('211b61ca47134df7', 'seg_5qvvwwcc3qw5564j', '[{"end": 50, "quote": "이 규정은 2026년 10월 1일부터 시행한다.", "start": 24}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:09.350656+00'),
	('46e27818ecb2e8c7', 'seg_vq9rv4zdb31jys38', '[{"end": 66, "quote": "[시행 2026. 4. 1.]", "start": 50}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:09.350656+00'),
	('46e27818ecb2e8c7', 'seg_gwvzz4x8ebag13vk', '[{"end": 95, "quote": "개정 2026. 9. 1. 가람시 규정 제117호\n[시행 2026. 10. 1.]", "start": 50}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:09.350656+00'),
	('b51846480aa9b8cf', 'seg_gwvzz4x8ebag13vk', '[{"end": 95, "quote": "제정 2026. 3. 2. 가람시 규정 제101호\n개정 2026. 9. 1. 가람시 규정 제117호\n[시행 2026. 10. 1.]", "start": 22}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:10.32556+00');
INSERT INTO public.claim_support VALUES
	('b51846480aa9b8cf', 'seg_xz3j03ke14e5ydjd', '[{"end": 106, "quote": "제1조(목적) 이 규정은 가람시 안에서 공유 전동킥보드를 빌려주는 사업자(이하 \"운영사\"라 한다)와 이용자가 지켜야 할 주차 기준과 무단으로 세워진 기기의 견인 절차를 정함을 목적으로 한다.", "start": 0}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:10.32556+00'),
	('d04969a4687625ea', 'seg_xz3j03ke14e5ydjd', '[{"end": 106, "quote": "제1조(목적) 이 규정은 가람시 안에서 공유 전동킥보드를 빌려주는 사업자(이하 \"운영사\"라 한다)와 이용자가 지켜야 할 주차 기준과 무단으로 세워진 기기의 견인 절차를 정함을 목적으로 한다.", "start": 0}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:10.32556+00'),
	('d04969a4687625ea', 'seg_gwvzz4x8ebag13vk', '[{"end": 95, "quote": "제정 2026. 3. 2. 가람시 규정 제101호\n개정 2026. 9. 1. 가람시 규정 제117호\n[시행 2026. 10. 1.]", "start": 22}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:10.32556+00'),
	('d7586fbcc228fae1', 'seg_41tsmq3nhsbdfw5v', '[{"end": 164, "quote": "제5조(견인 유예시간) ① 주차 금지구역에 세워진 기기에 대하여 신고가 접수되면 시장은 운영사에 이를 알리고, 알린 때부터 35분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.\n② 제3조제1항제1호 및 제2호의 장소에 세워진 기기는 제1항에도 불구하고 유예시간 없이 즉시 견인할 수 있다.", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:10.32556+00'),
	('d7586fbcc228fae1', 'seg_9w9n8e0vcamexqzj', '[{"end": 164, "quote": "제5조(견인 유예시간) ① 주차 금지구역에 세워진 기기에 대하여 신고가 접수되면 시장은 운영사에 이를 알리고, 알린 때부터 50분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.\n② 제3조제1항제1호 및 제2호의 장소에 세워진 기기는 제1항에도 불구하고 유예시간 없이 즉시 견인할 수 있다.", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:10.32556+00'),
	('283efbfe0502ff76', 'seg_a1qtgqyecq0cqgzk', '[{"end": 115, "quote": "[별표 1] 견인료와 보관료(제6조제1항 관련)\n| 구분 | 견인료(원/건) | 보관료(원/일) |\n| 공유 전동킥보드 | 30,000 | 12,000 |\n| 공유 전기자전거 | 40,000 | 10,000", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:10.32556+00'),
	('d8c85c13b7e7341e', 'seg_a1qtgqyecq0cqgzk', '[{"end": 84, "quote": "공유 전동킥보드 | 30,000 | 12,000", "start": 58}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:10.32556+00'),
	('da15fd923fe3824f', 'seg_a1qtgqyecq0cqgzk', '[{"end": 115, "quote": "공유 전기자전거 | 40,000 | 10,000", "start": 89}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:10.32556+00'),
	('1f558967b23b8262', 'seg_a1qtgqyecq0cqgzk', '[{"end": 152, "quote": "비고: 보관료는 제6조제2항에 따라 30일분을 넘지 아니한다.", "start": 118}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:10.32556+00'),
	('ffc358b711a31cff', 'seg_5pjnh4eacmmp8pdp', '[{"end": 64, "quote": "제8조(신고의 처리) 시장은 주차 금지구역 신고를 받은 때부터 12시간 이내에 처리 결과를 신고인에게 알려야 한다.", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:10.32556+00'),
	('ffc358b711a31cff', 'seg_4q26jj4rysx4xkhm', '[{"end": 64, "quote": "제8조(신고의 처리) 시장은 주차 금지구역 신고를 받은 때부터 24시간 이내에 처리 결과를 신고인에게 알려야 한다.", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:10.32556+00'),
	('4f70aa417cb085cf', 'seg_5qvvwwcc3qw5564j', '[{"end": 50, "quote": "이 규정은 2026년 10월 1일부터 시행한다.", "start": 24}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:10.32556+00'),
	('a0a480a4f1f60502', 'seg_5qvvwwcc3qw5564j', '[{"end": 50, "quote": "이 규정은 2026년 10월 1일부터 시행한다.", "start": 24}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:10.32556+00'),
	('502a17f4de6eac6b', 'seg_a1qtgqyecq0cqgzk', '[{"end": 26, "quote": "[별표 1] 견인료와 보관료(제6조제1항 관련)", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:10.32556+00'),
	('72835c7817d52370', 'seg_5f4w8hgvfjcfy865', '[{"end": 192, "quote": "견인 유예시간\"이란 시장이 운영사에 신고 사실을 알린 때부터 견인을 미루는 시간을 말한다.", "start": 142}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:13.025303+00'),
	('72835c7817d52370', 'seg_41tsmq3nhsbdfw5v', '[{"end": 101, "quote": "주차 금지구역에 세워진 기기에 대하여 신고가 접수되면 시장은 운영사에 이를 알리고, 알린 때부터 35분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.", "start": 15}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:13.025303+00'),
	('72835c7817d52370', 'seg_6kvvtdvzhwt8hng5', '[{"end": 61, "quote": "제3조(견인 유예시간) ① 동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 90분으로 한다.", "start": 0}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:13.025303+00'),
	('72835c7817d52370', 'seg_20q64xk9zmvy35mj', '[{"end": 108, "quote": "동부구 안에서는 견인 유예시간이 120분이고, 견인료는 1건에 25,000원입니다.", "start": 62}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:13.025303+00'),
	('72835c7817d52370', 'seg_dkrmak9qzff7a1x1', '[{"end": 114, "quote": "가람시가 견인 유예시간을 줄이거나 보관료를 올리면 비용이 더 늘어날 수 있다.", "start": 71}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:13.025303+00'),
	('1b8b8d53aa5a7756', 'seg_5f4w8hgvfjcfy865', '[{"end": 192, "quote": "견인 유예시간\"이란 시장이 운영사에 신고 사실을 알린 때부터 견인을 미루는 시간을 말한다.", "start": 142}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:13.025303+00'),
	('5bb6557d60a863d3', 'seg_dkrmak9qzff7a1x1', '[{"end": 114, "quote": "가람시가 견인 유예시간을 줄이거나 보관료를 올리면 비용이 더 늘어날 수 있다.", "start": 71}]', 'opinion', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:13.025303+00'),
	('e0032bff73e0a487', 'seg_41tsmq3nhsbdfw5v', '[{"end": 101, "quote": "알린 때부터 35분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.", "start": 62}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:13.025303+00'),
	('e0032bff73e0a487', 'seg_6kvvtdvzhwt8hng5', '[{"end": 61, "quote": "견인 유예시간은 90분으로 한다.", "start": 43}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:13.025303+00'),
	('698439032c736077', 'seg_20q64xk9zmvy35mj', '[{"end": 86, "quote": "견인 유예시간이 120분이고", "start": 71}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:13.025303+00'),
	('698439032c736077', 'seg_6kvvtdvzhwt8hng5', '[{"end": 80, "quote": "제3조(견인 유예시간) ① 동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 90분으로 한다. <개정 2026. 11. 16.>", "start": 0}]', 'synthesis', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:13.025303+00'),
	('827b1654a19de7b9', 'seg_5f4w8hgvfjcfy865', '[{"end": 101, "quote": "공유 전동킥보드\"란 운영사가 무인 대여 방식으로 빌려주는 최고속도 시속 25킬로미터 이하의 전동킥보드를 말한다.", "start": 39}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:13.557737+00'),
	('827b1654a19de7b9', 'seg_x2dbktrnf4khrdad', '[{"end": 228, "quote": "3월 한 달 동안 견인된 공유 전동킥보드는 1,248건이었습니다.", "start": 192}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:13.557737+00'),
	('827b1654a19de7b9', 'seg_qmzn0ht8d1bxqy7f', '[{"end": 55, "quote": "4월부터 6월까지 가람시 전체에서 견인된 공유 전동킥보드는 3,906건이었습니다.", "start": 10}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:13.557737+00'),
	('827b1654a19de7b9', 'seg_340jw7medydxs34p', '[{"end": 68, "quote": "가람시 공유 전동킥보드 주차 관리 규정」이 2026년 4월 1일부터 시행되었습니다.", "start": 22}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:13.557737+00'),
	('827b1654a19de7b9', 'seg_8sswt7qv8t8k4f3w', '[{"end": 118, "quote": "거치대에서 300미터 안에서는 시 규정 초안에 맞게 주차된 비율이 71.2%에서 88.6%로 올랐다.", "start": 62}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:13.557737+00'),
	('aa7f3957bbfe116c', 'seg_6chzdw5v7r7dgwhc', '[{"end": 110, "quote": "퀼론모빌리티에 대한 투자의견을 중립으로 제시하고, 12개월 목표주가를 39,000원으로 정한다. 가람시 공유 전동킥보드 시장의 1위 사업자이지만, 견인 비용이 늘어나는 흐름이 실적의 부담이다.", "start": 3}]', 'opinion', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:13.557737+00'),
	('79a4eacfadc774ed', 'seg_340jw7medydxs34p', '[{"end": 157, "quote": "가람시 공유 전동킥보드 주차 관리 규정」이 2026년 4월 1일부터 시행되었습니다. 횡단보도, 버스정류장 승강장, 점자블록 위에는 공유 전동킥보드를 세울 수 없으며, 신고가 들어온 기기는 운영사에 알린 뒤 50분이 지나면 견인될 수 있습니다.", "start": 22}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:13.557737+00'),
	('da30d69948841c1e', 'seg_5f4w8hgvfjcfy865', '[{"end": 192, "quote": "견인 유예시간\"이란 시장이 운영사에 신고 사실을 알린 때부터 견인을 미루는 시간을 말한다.", "start": 142}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:13.557737+00'),
	('da30d69948841c1e', 'seg_41tsmq3nhsbdfw5v', '[{"end": 101, "quote": "알린 때부터 35분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.", "start": 62}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:13.557737+00'),
	('da30d69948841c1e', 'seg_340jw7medydxs34p', '[{"end": 157, "quote": "신고가 들어온 기기는 운영사에 알린 뒤 50분이 지나면 견인될 수 있습니다.", "start": 115}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:13.557737+00'),
	('83ab24a4dcd6cde8', 'seg_20q64xk9zmvy35mj', '[{"end": 108, "quote": "2026년 6월 1일부터 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」이 시행되었습니다. 동부구 안에서는 견인 유예시간이 120분이고, 견인료는 1건에 25,000원입니다.", "start": 10}, {"end": 134, "quote": "동부구 밖에서는 시 규정이 그대로 적용됩니다.", "start": 109}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:13.557737+00'),
	('83ab24a4dcd6cde8', 'seg_6kvvtdvzhwt8hng5', '[{"end": 80, "quote": "동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 90분으로 한다. <개정 2026. 11. 16.>", "start": 15}, {"end": 146, "quote": "구청장이 공고로 지정한 하천 산책로 구간에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.", "start": 94}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:13.557737+00'),
	('d196a29867e146d6', 'seg_41tsmq3nhsbdfw5v', '[{"end": 101, "quote": "알린 때부터 35분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.", "start": 62}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:13.557737+00'),
	('d196a29867e146d6', 'seg_6kvvtdvzhwt8hng5', '[{"end": 61, "quote": "동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 90분으로 한다.", "start": 15}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:13.557737+00'),
	('d196a29867e146d6', 'seg_20q64xk9zmvy35mj', '[{"end": 134, "quote": "동부구 밖에서는 시 규정이 그대로 적용됩니다.", "start": 109}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:13.557737+00'),
	('c0af24480969006e', 'seg_f3bgt17z2728m5tt', '[{"end": 120, "quote": "가람시 동부구 공유 전동킥보드 주차 운영 세칙」 제3조제2항에 따라\n다음 구간을 즉시 견인 구간으로 지정하여 공고합니다.", "start": 53}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:13.557737+00'),
	('c0af24480969006e', 'seg_fafadhk391bkjqmt', '[{"end": 57, "quote": "제정 2026. 5. 20. 가람시 동부구 세칙 제12호", "start": 26}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:13.557737+00'),
	('a27fa0a91e0cdeb8', 'seg_5nvmz6hgn723ke10', '[{"end": 71, "quote": "Quillon Mobility: initiating coverage with Buy, target price KRW 48,000", "start": 0}]', 'fact', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:39.464292+00'),
	('c31bf7811e708a58', 'seg_cvafdjnvt6z81ej8', '[{"end": 74, "quote": "Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:39.464292+00'),
	('c31bf7811e708a58', 'seg_np9nvjtr7gp2cj3c', '[{"end": 129, "quote": "We downgrade Quillon Mobility Co., Ltd. from Buy to Hold and cut our 12-month target price from KRW 48,000 to KRW 41,500.", "start": 8}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:39.464292+00'),
	('10f6f812e8daebd0', 'seg_w0ntepqz39xk08r4', '[{"end": 80, "quote": "Revenue for the first half of 2026 was KRW 83,090 million", "start": 23}]', 'synthesis', 'fix', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:50.480843+00'),
	('b26eb4bddc872b91', 'seg_jz2v5h8ern436jxf', '[{"end": 57, "quote": "We forecast FY2026 revenue of KRW 182.4 billion", "start": 10}]', 'forecast', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:50.480843+00'),
	('b26eb4bddc872b91', 'seg_hkpykspcazj7kcxj', '[{"end": 69, "quote": "We now forecast FY2026 revenue of KRW 163.9 billion", "start": 18}]', 'forecast', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:50.480843+00'),
	('27048eea3495a1a6', 'seg_jz2v5h8ern436jxf', '[{"end": 108, "quote": "an operating margin of 9.1%", "start": 81}]', 'forecast', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:50.480843+00'),
	('27048eea3495a1a6', 'seg_hkpykspcazj7kcxj', '[{"end": 149, "quote": "an operating margin of 6.2%", "start": 122}]', 'forecast', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:50.480843+00'),
	('d41f6d77c09ed1b2', 'seg_hkpykspcazj7kcxj', '[{"quote": "48,000"}, {"quote": "41,500"}]', 'forecast', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:50.480843+00'),
	('32bb4985d275b56e', 'seg_hkpykspcazj7kcxj', '[{"end": 375, "quote": "Rating", "start": 369}, {"end": 388, "quote": "Hold", "start": 384}]', 'forecast', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:50.480843+00'),
	('94ab5ff15a8b6d74', 'seg_w0ntepqz39xk08r4', '[{"end": 80, "quote": "Revenue for the first half of 2026 was KRW 83,090 million", "start": 23}, {"end": 297, "quote": "Operating profit (KRW million)", "start": 267}, {"end": 486, "quote": "3,735", "start": 481}, {"end": 314, "quote": "Margin (%)", "start": 304}, {"end": 492, "quote": "4.5", "start": 489}, {"end": 122, "quote": "3.9% more than in the first half of 2025", "start": 82}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:50.480843+00'),
	('0cb9991bb58915c2', 'seg_w0ntepqz39xk08r4', '[{"end": 80, "quote": "Revenue for the first half of 2026 was KRW 83,090 million", "start": 23}, {"end": 122, "quote": "3.9% more than in the first half of 2025", "start": 82}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:50.480843+00'),
	('e802c435ca2f3dd4', 'seg_w0ntepqz39xk08r4', '[{"end": 297, "quote": "Operating profit (KRW million)", "start": 267}, {"end": 486, "quote": "3,735", "start": 481}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:50.480843+00'),
	('fa43a43fdf477d2c', 'seg_w0ntepqz39xk08r4', '[{"end": 314, "quote": "Margin (%)", "start": 304}, {"end": 492, "quote": "4.5", "start": 489}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:50.480843+00'),
	('c1fcda1eff5d47d6', 'seg_wnk72ntc4ph1cyac', '[{"end": 94, "quote": "Active scooters (average, units)", "start": 62}, {"end": 102, "quote": "6,750", "start": 97}, {"end": 110, "quote": "7,275", "start": 105}, {"end": 118, "quote": "+7.8%", "start": 113}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:50.480843+00'),
	('356ed6d853a1c180', 'seg_wnk72ntc4ph1cyac', '[{"end": 139, "quote": "Rides (thousand)", "start": 123}, {"end": 147, "quote": "4,520", "start": 142}, {"end": 155, "quote": "5,090", "start": 150}, {"end": 164, "quote": "+12.6%", "start": 158}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:50.480843+00'),
	('3a605223ddf23756', 'seg_wnk72ntc4ph1cyac', '[{"end": 202, "quote": "Rides per scooter per day (rides)", "start": 169}, {"end": 213, "quote": "3.70", "start": 209}, {"end": 220, "quote": "3.87", "start": 216}, {"end": 228, "quote": "+0.17", "start": 223}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:50.480843+00'),
	('14fce39d06d309b8', 'seg_wnk72ntc4ph1cyac', '[{"end": 262, "quote": "Battery swaps per day (count)", "start": 233}, {"end": 270, "quote": "1,180", "start": 265}, {"end": 278, "quote": "1,105", "start": 273}, {"end": 286, "quote": "-6.4%", "start": 281}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:50.480843+00'),
	('3aff7c19ed6429df', 'seg_hxzg5pqmkjpz7852', '[{"end": 145, "quote": "2025-Q3", "start": 138}, {"end": 154, "quote": "38,420", "start": 148}, {"end": 162, "quote": "2,310", "start": 157}, {"end": 170, "quote": "6,800", "start": 165}, {"end": 177, "quote": "88.6", "start": 173}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:50.480843+00'),
	('aaac343cc39f6bc6', 'seg_hxzg5pqmkjpz7852', '[{"end": 189, "quote": "2025-Q4", "start": 182}, {"end": 198, "quote": "36,950", "start": 192}, {"end": 206, "quote": "2,105", "start": 201}, {"end": 214, "quote": "6,900", "start": 209}, {"end": 221, "quote": "94.2", "start": 217}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:50.480843+00'),
	('305760252ed37005', 'seg_hxzg5pqmkjpz7852', '[{"end": 233, "quote": "2026-Q1", "start": 226}, {"end": 242, "quote": "39,880", "start": 236}, {"end": 250, "quote": "2,402", "start": 245}, {"end": 258, "quote": "7,150", "start": 253}, {"end": 266, "quote": "103.4", "start": 261}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:50.480843+00'),
	('53b06a652d5bf2f4', 'seg_hxzg5pqmkjpz7852', '[{"end": 311, "quote": "2026-Q2 | 43,210 | 2,688 | 7,400 | 124.1", "start": 271}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:50.480843+00'),
	('c3d73c66f7e55ec7', 'seg_1htv0q8rs0myw5h6', '[{"end": 262, "quote": "The towing grace period falls from 50 minutes to 35 minutes and the daily storage fee for a towed scooter rises from KRW 8,000 to KRW 12,000, both from 1 October 2026.", "start": 95}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:50.480843+00'),
	('c3d73c66f7e55ec7', 'seg_f6sn3v2c8ezz1szt', '[{"end": 185, "quote": "The amended city regulation shortens the towing grace period from 50 to 35 minutes from 1 October 2026. Quillon expects towing and storage costs to rise in the fourth quarter", "start": 11}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:50.480843+00'),
	('aedd2f397b11c292', 'seg_1htv0q8rs0myw5h6', '[{"end": 378, "quote": "Second-quarter towing and storage fees paid by Quillon were already KRW 124.1 million, up 20% on the first quarter.", "start": 263}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:18:50.480843+00'),
	('1e01f558df752aff', 'seg_1z7wc4h58p0dy4gc', '[{"end": 113, "quote": "견인 유예시간 | 3월부터 5월까지 신고 1,912건 가운데 유예시간 50분 안에 옮겨진 기기는 61% | 유예시간이 길어 보행 불편이 오래 이어진다는 민원이 많음", "start": 22}, {"end": 172, "quote": "보관료 | 공유 전동킥보드 1일 8,000원 | 인근 시 평균 11,500원보다 낮아 장기 방치가 늘어남", "start": 114}, {"end": 230, "quote": "시범 주차구역 | 물푸레길 거점 후보지 3곳 현장 확인 완료 | 운영사가 거치대 설치비를 부담하기로 함", "start": 173}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:20:29.711725+00'),
	('fffb6501478cabd9', 'seg_pwp312meq3hfrvzp', '[{"end": 42, "quote": "가람 모빌리티 소식 제2호\n가람시 교통정책과 · 2026년 6월 30일 발행", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:20:43.866884+00'),
	('fffb6501478cabd9', 'seg_20q64xk9zmvy35mj', '[{"end": 61, "quote": "동부구 세칙 시행\n2026년 6월 1일부터 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」이 시행되었습니다.", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:20:43.866884+00'),
	('fffb6501478cabd9', 'seg_73pjhhswq19579p5', '[{"end": 60, "quote": "물빛천 산책로 즉시 견인\n동부구는 2026년 7월 1일부터 물빛천 산책로를 즉시 견인 구간으로 지정했습니다.", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:20:43.866884+00'),
	('fffb6501478cabd9', 'seg_qmzn0ht8d1bxqy7f', '[{"end": 55, "quote": "2분기 견인 실적\n4월부터 6월까지 가람시 전체에서 견인된 공유 전동킥보드는 3,906건이었습니다.", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:20:43.866884+00'),
	('fffb6501478cabd9', 'seg_wgy927ez2293eg56', '[{"end": 63, "quote": "거치대 설치 계획\n퀼론모빌리티가 7월 1일부터 동부구 지하철역 주변에 거치대 RoveDock 40대를 설치합니다.", "start": 0}]', 'fact', 'ok', 'deepseek/deepseek-v4-flash', '2026-12-13.1', '2026-12-14 05:20:43.866884+00');


--
-- Data for Name: collections; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.collections VALUES
	('col_8y1rs5dp5613stwt', '공용 자료', '모든 사용자가 볼 수 있는 자료', 'aud_all', 0, 50, '2026-12-14 05:14:14.359987+00', NULL),
	('col_nf33x941pr6vvpdg', 'Demo', 'KiWi demo corpus (fictional documents written for this project)', 'aud_all', 0, 50, '2026-12-14 05:14:14.439716+00', NULL),
	('col_ny6wydxqnnkswhr4', 'Demo (members only)', 'KiWi demo corpus (fictional documents written for this project)', 'aud_p6xs03hqnywwgf8r', 0, 50, '2026-12-14 05:14:14.44123+00', NULL);


--
-- Data for Name: concept_twins; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: disagreement_reviews; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: discovery_rounds; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.discovery_rounds VALUES
	('drd_qnz9fvdvgvd2bqc7', '23ec6de92dfe478b', '{"batch": 4, "breadth": 1, "closeness": 0.72, "candidates": 8, "minSources": 2, "unfamiliar": 1, "everyMinutes": 180, "assertiveness": 0.6, "extendOverlap": 0.75}', '{"sample": 1, "isolated": 3, "thin_page": 2, "under_used": 2, "new_material": 4}', 5, 5, '{"held": 2, "extend": 1, "new_page": 2}', 174, '2026-12-14 05:18:20.729307+00', '2026-12-14 05:18:28.629375+00');


--
-- Data for Name: document_memos; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.document_memos VALUES
	('ver_xrz0ffq7h4ecqep1', 'doc_d7a0rk85tpvdzgxz', '2026-12-08.2', 'done', NULL, '{"about": [{"text": "가람시 교통정책과가 2026년 6월 4일 개최한 공유 전동킥보드 관리 실무회의의 결과를 기록한 내부 회의록이다.", "segments": ["seg_9gmshxsckmpjb1qd", "seg_9tngq4k70rkhqjc2"]}], "aside": [{"text": "자료의 표지로, 문서 제목, 작성 부서, 열람 범위, 가상 문서임을 밝히는 문구가 포함되어 있다.", "segments": ["seg_9gmshxsckmpjb1qd"]}], "dates": [{"text": "회의 일시: 2026년 6월 4일", "segments": ["seg_9tngq4k70rkhqjc2"]}, {"text": "견인 유예시간 개정안 공포 예정: 2026년 9월 중", "segments": ["seg_qaq6hygxa3abwdv3"]}, {"text": "시범 주차구역 운영 기간: 2026년 7월 1일부터 3개월", "segments": ["seg_qaq6hygxa3abwdv3"]}, {"text": "개정안 초안 보고 마감: 2026년 6월 30일", "segments": ["seg_sj7mn5y9bpn9hvja"]}, {"text": "시범 주차구역 운영 결과 정리 마감: 2026년 10월 15일", "segments": ["seg_sj7mn5y9bpn9hvja"]}], "parts": [{"role": "자료의 표지와 성격을 밝힌다.", "segments": ["seg_9gmshxsckmpjb1qd"]}, {"role": "회의의 일시, 장소, 참석자를 기록한다.", "segments": ["seg_9tngq4k70rkhqjc2"]}, {"role": "회의에서 논의된 안건을 열거한다.", "segments": ["seg_gvfc3nkd8h6bsebp"]}, {"role": "각 안건에 대한 현황과 논의 내용을 정리한다.", "segments": ["seg_1z7wc4h58p0dy4gc"]}, {"role": "회의에서 확정된 결정 사항을 명시한다.", "segments": ["seg_qaq6hygxa3abwdv3"]}, {"role": "결정 사항에 따른 후속 조치와 마감일을 지정한다.", "segments": ["seg_sj7mn5y9bpn9hvja"]}], "scope": [{"text": "가람시 교통정책과 직원 열람용 내부 자료이며, 공유 전동킥보드의 견인 유예시간 조정, 보관료 조정, 물푸레길 거점 시범 주차구역 운영을 다룬다.", "segments": ["seg_9gmshxsckmpjb1qd", "seg_gvfc3nkd8h6bsebp"]}], "terms": [], "depends": [{"on": "seg_qaq6hygxa3abwdv3", "kind": "reference", "note": "안건에서 인용한 「가람시 공유 전동킥보드 주차 관리 규정」 제5조와 별표 1은 이 자료에 포함되지 않았으나 결정 사항에서 개정을 언급한다.", "segment": "seg_gvfc3nkd8h6bsebp"}, {"on": "seg_qaq6hygxa3abwdv3", "kind": "support", "note": "논의 내용의 현황과 논의는 결정 사항의 근거가 된다.", "segment": "seg_1z7wc4h58p0dy4gc"}, {"on": "seg_sj7mn5y9bpn9hvja", "kind": "condition", "note": "결정 사항의 이행을 위해 후속 조치가 필요하다.", "segment": "seg_qaq6hygxa3abwdv3"}], "figures": [{"text": "3월부터 5월까지 신고 1,912건 중 유예시간 50분 안에 옮겨진 기기는 61%이다.", "segments": ["seg_1z7wc4h58p0dy4gc"]}, {"text": "현행 공유 전동킥보드 보관료는 1일 8,000원이며, 인근 시 평균은 11,500원이다.", "segments": ["seg_1z7wc4h58p0dy4gc"]}], "findings": [{"text": "견인 유예시간을 50분에서 35분으로 줄이는 개정안을 2026년 9월 중 공포한다.", "segments": ["seg_qaq6hygxa3abwdv3"]}, {"text": "공유 전동킥보드 보관료를 1일 12,000원으로 인상한다.", "segments": ["seg_qaq6hygxa3abwdv3"]}, {"text": "물푸레길 거점 시범 주차구역(GR-PILOT-07)을 2026년 7월 1일부터 3개월간 운영한다.", "segments": ["seg_qaq6hygxa3abwdv3"]}]}', '[{"memo": {"about": [{"text": "가람시 교통정책과가 2026년 6월 4일 개최한 공유 전동킥보드 관리 실무회의의 결과를 기록한 내부 회의록이다.", "segments": ["seg_9gmshxsckmpjb1qd", "seg_9tngq4k70rkhqjc2"]}], "aside": [{"text": "자료의 표지로, 문서 제목, 작성 부서, 열람 범위, 가상 문서임을 밝히는 문구가 포함되어 있다.", "segments": ["seg_9gmshxsckmpjb1qd"]}], "dates": [{"text": "회의 일시: 2026년 6월 4일", "segments": ["seg_9tngq4k70rkhqjc2"]}, {"text": "견인 유예시간 개정안 공포 예정: 2026년 9월 중", "segments": ["seg_qaq6hygxa3abwdv3"]}, {"text": "시범 주차구역 운영 기간: 2026년 7월 1일부터 3개월", "segments": ["seg_qaq6hygxa3abwdv3"]}, {"text": "개정안 초안 보고 마감: 2026년 6월 30일", "segments": ["seg_sj7mn5y9bpn9hvja"]}, {"text": "시범 주차구역 운영 결과 정리 마감: 2026년 10월 15일", "segments": ["seg_sj7mn5y9bpn9hvja"]}], "parts": [{"role": "자료의 표지와 성격을 밝힌다.", "segments": ["seg_9gmshxsckmpjb1qd"]}, {"role": "회의의 일시, 장소, 참석자를 기록한다.", "segments": ["seg_9tngq4k70rkhqjc2"]}, {"role": "회의에서 논의된 안건을 열거한다.", "segments": ["seg_gvfc3nkd8h6bsebp"]}, {"role": "각 안건에 대한 현황과 논의 내용을 정리한다.", "segments": ["seg_1z7wc4h58p0dy4gc"]}, {"role": "회의에서 확정된 결정 사항을 명시한다.", "segments": ["seg_qaq6hygxa3abwdv3"]}, {"role": "결정 사항에 따른 후속 조치와 마감일을 지정한다.", "segments": ["seg_sj7mn5y9bpn9hvja"]}], "scope": [{"text": "가람시 교통정책과 직원 열람용 내부 자료이며, 공유 전동킥보드의 견인 유예시간 조정, 보관료 조정, 물푸레길 거점 시범 주차구역 운영을 다룬다.", "segments": ["seg_9gmshxsckmpjb1qd", "seg_gvfc3nkd8h6bsebp"]}], "terms": [], "depends": [{"on": "seg_qaq6hygxa3abwdv3", "kind": "reference", "note": "안건에서 인용한 「가람시 공유 전동킥보드 주차 관리 규정」 제5조와 별표 1은 이 자료에 포함되지 않았으나 결정 사항에서 개정을 언급한다.", "segment": "seg_gvfc3nkd8h6bsebp"}, {"on": "seg_qaq6hygxa3abwdv3", "kind": "support", "note": "논의 내용의 현황과 논의는 결정 사항의 근거가 된다.", "segment": "seg_1z7wc4h58p0dy4gc"}, {"on": "seg_sj7mn5y9bpn9hvja", "kind": "condition", "note": "결정 사항의 이행을 위해 후속 조치가 필요하다.", "segment": "seg_qaq6hygxa3abwdv3"}], "figures": [{"text": "3월부터 5월까지 신고 1,912건 중 유예시간 50분 안에 옮겨진 기기는 61%이다.", "segments": ["seg_1z7wc4h58p0dy4gc"]}, {"text": "현행 공유 전동킥보드 보관료는 1일 8,000원이며, 인근 시 평균은 11,500원이다.", "segments": ["seg_1z7wc4h58p0dy4gc"]}], "findings": [{"text": "견인 유예시간을 50분에서 35분으로 줄이는 개정안을 2026년 9월 중 공포한다.", "segments": ["seg_qaq6hygxa3abwdv3"]}, {"text": "공유 전동킥보드 보관료를 1일 12,000원으로 인상한다.", "segments": ["seg_qaq6hygxa3abwdv3"]}, {"text": "물푸레길 거점 시범 주차구역(GR-PILOT-07)을 2026년 7월 1일부터 3개월간 운영한다.", "segments": ["seg_qaq6hygxa3abwdv3"]}]}, "segments": ["seg_9gmshxsckmpjb1qd", "seg_9tngq4k70rkhqjc2", "seg_gvfc3nkd8h6bsebp", "seg_1z7wc4h58p0dy4gc", "seg_qaq6hygxa3abwdv3", "seg_sj7mn5y9bpn9hvja"]}]', '{"read": 1, "aside": {"claimed": 1, "confirmed": 1}, "pages": null, "terms": 0, "reused": 0, "windows": 1, "segments": 6, "read_tokens": 429, "dependencies": 3, "aside_checked": "1"}', '2026-12-14 05:14:23.210461+00'),
	('ver_d518kp6s9n86kecs', 'doc_25t0y373gv3qbttr', '2026-12-08.2', 'done', NULL, '{"about": [{"text": "이 자료는 Ninefold Research가 Quillon Mobility Co., Ltd.에 대해 발행한 주식 분석 보고서(Equity note)로, Buy 등급과 목표 주가 KRW 48,000을 제시하며 투자자에게 투자 결정을 돕기 위한 것이다.", "segments": ["seg_5nvmz6hgn723ke10"]}], "aside": [{"text": "표지 및 면책 고지: 보고서 제목, 발행 기관, 일자, 면책 문구(허구의 문서이며 투자 조언이 아님)를 포함한다.", "segments": ["seg_5nvmz6hgn723ke10"]}], "dates": [{"text": "보고서 발행일: 2026년 4월 14일", "segments": ["seg_5nvmz6hgn723ke10"]}, {"text": "목표 주가 유효 기간: 12개월", "segments": ["seg_f1v7psq7ffmz61aa"]}, {"text": "재무 전망 기준 연도: FY2026 (회계연도)", "segments": ["seg_jz2v5h8ern436jxf"]}], "parts": [{"role": "표지 및 면책 고지: 보고서의 제목, 발행 기관, 일자, 면책 문구를 제공한다.", "segments": ["seg_5nvmz6hgn723ke10"]}, {"role": "요약: 투자 등급, 목표 주가, 회사 개요 및 주요 투자 포인트를 간략히 제시한다.", "segments": ["seg_f1v7psq7ffmz61aa"]}, {"role": "재무 전망: FY2026의 매출, 영업이익률, 활성 스쿠터 수 등 핵심 수치를 표와 함께 제시한다.", "segments": ["seg_jz2v5h8ern436jxf"]}, {"role": "매수 이유: RoveDock 도입이 비용 절감에 기여할 것이라는 근거를 설명한다.", "segments": ["seg_ah3ccwvk5x66em9a"]}, {"role": "위험 요인: 규제 변화와 이용자 수용 속도 지연 등 주요 위험을 열거한다.", "segments": ["seg_nsmq4kgvc3gz5gzq"]}], "scope": [{"text": "이 자료는 Quillon Mobility Co., Ltd.의 주식에 대한 투자 의견과 재무 전망을 다루며, Garam City의 공유 전동 스쿠터 시장에 초점을 맞춘다. 투자 조언이 아님을 명시한다.", "segments": ["seg_5nvmz6hgn723ke10", "seg_f1v7psq7ffmz61aa"]}], "terms": [{"term": "RoveDock", "segment": "seg_f1v7psq7ffmz61aa"}, {"term": "Garam City", "segment": "seg_f1v7psq7ffmz61aa"}], "depends": [{"on": "seg_ah3ccwvk5x66em9a", "kind": "support", "note": "요약에서 ''RoveDock''이 매수 이유의 핵심으로 언급되나, 그 구체적 효과는 [4]에서 설명된다.", "segment": "seg_f1v7psq7ffmz61aa"}, {"on": "seg_ah3ccwvk5x66em9a", "kind": "condition", "note": "FY2026 전망은 RoveDock 도입으로 인한 비용 절감 효과를 가정하므로, [4]의 내용이 전제된다.", "segment": "seg_jz2v5h8ern436jxf"}, {"on": "seg_nsmq4kgvc3gz5gzq", "kind": "exception", "note": "매수 이유는 규제 위험([5])이 현실화되지 않을 때 유효하다.", "segment": "seg_ah3ccwvk5x66em9a"}, {"on": "seg_ah3ccwvk5x66em9a", "kind": "condition", "note": "위험 요인 중 ''느린 도크 수용''은 RoveDock([4])의 효과를 제한할 수 있다.", "segment": "seg_nsmq4kgvc3gz5gzq"}], "figures": [{"text": "표는 FY2025(실적)와 FY2026(전망)의 매출, 영업이익률, 활성 스쿠터 수를 비교하여 보여준다.", "segments": ["seg_jz2v5h8ern436jxf"]}], "findings": [{"text": "Quillon Mobility에 대해 Buy 등급과 12개월 목표 주가 KRW 48,000을 제시한다.", "segments": ["seg_f1v7psq7ffmz61aa"]}, {"text": "FY2026 매출은 1,824억 원으로 전년 대비 14% 증가, 영업이익률은 9.1%로 전망된다.", "segments": ["seg_jz2v5h8ern436jxf"]}, {"text": "RoveDock은 주차 규제로 인한 견인 비용을 줄여 수익성을 개선할 것으로 예상된다.", "segments": ["seg_ah3ccwvk5x66em9a"]}, {"text": "주요 위험은 Garam City의 규제 강화(견인 유예 시간 단축, 보관료 인상)와 라이더의 도크 수용 속도 지연이다.", "segments": ["seg_nsmq4kgvc3gz5gzq"]}]}', '[{"memo": {"about": [{"text": "이 자료는 Ninefold Research가 Quillon Mobility Co., Ltd.에 대해 발행한 주식 분석 보고서(Equity note)로, Buy 등급과 목표 주가 KRW 48,000을 제시하며 투자자에게 투자 결정을 돕기 위한 것이다.", "segments": ["seg_5nvmz6hgn723ke10"]}], "aside": [{"text": "표지 및 면책 고지: 보고서 제목, 발행 기관, 일자, 면책 문구(허구의 문서이며 투자 조언이 아님)를 포함한다.", "segments": ["seg_5nvmz6hgn723ke10"]}], "dates": [{"text": "보고서 발행일: 2026년 4월 14일", "segments": ["seg_5nvmz6hgn723ke10"]}, {"text": "목표 주가 유효 기간: 12개월", "segments": ["seg_f1v7psq7ffmz61aa"]}, {"text": "재무 전망 기준 연도: FY2026 (회계연도)", "segments": ["seg_jz2v5h8ern436jxf"]}], "parts": [{"role": "표지 및 면책 고지: 보고서의 제목, 발행 기관, 일자, 면책 문구를 제공한다.", "segments": ["seg_5nvmz6hgn723ke10"]}, {"role": "요약: 투자 등급, 목표 주가, 회사 개요 및 주요 투자 포인트를 간략히 제시한다.", "segments": ["seg_f1v7psq7ffmz61aa"]}, {"role": "재무 전망: FY2026의 매출, 영업이익률, 활성 스쿠터 수 등 핵심 수치를 표와 함께 제시한다.", "segments": ["seg_jz2v5h8ern436jxf"]}, {"role": "매수 이유: RoveDock 도입이 비용 절감에 기여할 것이라는 근거를 설명한다.", "segments": ["seg_ah3ccwvk5x66em9a"]}, {"role": "위험 요인: 규제 변화와 이용자 수용 속도 지연 등 주요 위험을 열거한다.", "segments": ["seg_nsmq4kgvc3gz5gzq"]}], "scope": [{"text": "이 자료는 Quillon Mobility Co., Ltd.의 주식에 대한 투자 의견과 재무 전망을 다루며, Garam City의 공유 전동 스쿠터 시장에 초점을 맞춘다. 투자 조언이 아님을 명시한다.", "segments": ["seg_5nvmz6hgn723ke10", "seg_f1v7psq7ffmz61aa"]}], "terms": [{"term": "RoveDock", "segment": "seg_f1v7psq7ffmz61aa"}, {"term": "Garam City", "segment": "seg_f1v7psq7ffmz61aa"}], "depends": [{"on": "seg_ah3ccwvk5x66em9a", "kind": "support", "note": "요약에서 ''RoveDock''이 매수 이유의 핵심으로 언급되나, 그 구체적 효과는 [4]에서 설명된다.", "segment": "seg_f1v7psq7ffmz61aa"}, {"on": "seg_ah3ccwvk5x66em9a", "kind": "condition", "note": "FY2026 전망은 RoveDock 도입으로 인한 비용 절감 효과를 가정하므로, [4]의 내용이 전제된다.", "segment": "seg_jz2v5h8ern436jxf"}, {"on": "seg_nsmq4kgvc3gz5gzq", "kind": "exception", "note": "매수 이유는 규제 위험([5])이 현실화되지 않을 때 유효하다.", "segment": "seg_ah3ccwvk5x66em9a"}, {"on": "seg_ah3ccwvk5x66em9a", "kind": "condition", "note": "위험 요인 중 ''느린 도크 수용''은 RoveDock([4])의 효과를 제한할 수 있다.", "segment": "seg_nsmq4kgvc3gz5gzq"}], "figures": [{"text": "표는 FY2025(실적)와 FY2026(전망)의 매출, 영업이익률, 활성 스쿠터 수를 비교하여 보여준다.", "segments": ["seg_jz2v5h8ern436jxf"]}], "findings": [{"text": "Quillon Mobility에 대해 Buy 등급과 12개월 목표 주가 KRW 48,000을 제시한다.", "segments": ["seg_f1v7psq7ffmz61aa"]}, {"text": "FY2026 매출은 1,824억 원으로 전년 대비 14% 증가, 영업이익률은 9.1%로 전망된다.", "segments": ["seg_jz2v5h8ern436jxf"]}, {"text": "RoveDock은 주차 규제로 인한 견인 비용을 줄여 수익성을 개선할 것으로 예상된다.", "segments": ["seg_ah3ccwvk5x66em9a"]}, {"text": "주요 위험은 Garam City의 규제 강화(견인 유예 시간 단축, 보관료 인상)와 라이더의 도크 수용 속도 지연이다.", "segments": ["seg_nsmq4kgvc3gz5gzq"]}]}, "segments": ["seg_5nvmz6hgn723ke10", "seg_f1v7psq7ffmz61aa", "seg_jz2v5h8ern436jxf", "seg_ah3ccwvk5x66em9a", "seg_nsmq4kgvc3gz5gzq"]}]', '{"read": 1, "aside": {"claimed": 1, "confirmed": 1}, "pages": null, "terms": 2, "reused": 0, "windows": 1, "segments": 5, "read_tokens": 410, "dependencies": 4, "aside_checked": "1"}', '2026-12-14 05:14:24.778745+00'),
	('ver_hrpxsx1szf9ndqp6', 'doc_wczd37v135x5wbd3', '2026-12-08.2', 'done', NULL, '{"about": [{"text": "가람시 안에서 공유 전동킥보드의 주차 기준과 무단 주차 기기의 견인 절차를 정한 규정이다. 가상의 규정이며, 2026년 3월 2일에 제정되어 2026년 4월 1일부터 시행된다.", "segments": ["seg_vq9rv4zdb31jys38", "seg_xz3j03ke14e5ydjd"]}], "aside": [{"text": "표지 및 제정 정보, 가상 규정임을 밝히는 문구", "segments": ["seg_vq9rv4zdb31jys38"]}], "dates": [{"text": "제정일: 2026년 3월 2일, 시행일: 2026년 4월 1일", "segments": ["seg_vq9rv4zdb31jys38", "seg_xyp9za7jje99wpsj"]}], "parts": [{"role": "표지 및 제정 정보를 제공한다.", "segments": ["seg_vq9rv4zdb31jys38"]}, {"role": "규정의 목적을 밝힌다.", "segments": ["seg_xz3j03ke14e5ydjd"]}, {"role": "규정에서 사용하는 주요 용어를 정의한다.", "segments": ["seg_5f4w8hgvfjcfy865"]}, {"role": "주차 금지구역의 종류와 추가 지정 절차를 정한다.", "segments": ["seg_42f6n4mbs6rqnnp8"]}, {"role": "운영사가 기기에 표시해야 할 사항을 정한다.", "segments": ["seg_3pf56z153qd65214"]}, {"role": "견인 유예시간과 즉시 견인이 가능한 장소를 정한다.", "segments": ["seg_9w9n8e0vcamexqzj"]}, {"role": "견인료와 보관료의 징수 및 계산 방법을 정한다.", "segments": ["seg_4jy27tzyjrm2wz0w"]}, {"role": "운영사의 기기 반환 의무와 미반환 시 처분 절차를 정한다.", "segments": ["seg_116mpcc1ckw7wxay"]}, {"role": "시장의 신고 처리 의무를 정한다.", "segments": ["seg_4q26jj4rysx4xkhm"]}, {"role": "운영사의 정기 자료 제출 의무를 정한다.", "segments": ["seg_3q9agb1fn1x9g5ye"]}, {"role": "규정의 시행일을 정한다.", "segments": ["seg_xyp9za7jje99wpsj"]}, {"role": "견인료와 보관료의 구체적 금액을 표로 제시한다.", "segments": ["seg_eyf3130r93vfqte8"]}], "scope": [{"text": "가람시 안에서 공유 전동킥보드를 빌려주는 사업자(운영사)와 이용자에게 적용된다. 공유 전동킥보드의 주차 기준과 무단 주차 기기의 견인 절차를 다룬다.", "segments": ["seg_xz3j03ke14e5ydjd"]}], "terms": [{"term": "공유 전동킥보드", "segment": "seg_5f4w8hgvfjcfy865"}, {"term": "주차 금지구역", "segment": "seg_5f4w8hgvfjcfy865"}, {"term": "견인 유예시간", "segment": "seg_5f4w8hgvfjcfy865"}, {"term": "운영사", "segment": "seg_xz3j03ke14e5ydjd"}], "depends": [{"on": "seg_42f6n4mbs6rqnnp8", "kind": "definition", "note": "제2조제2호 ''주차 금지구역''은 제3조에 따라 정해진 구역을 말하므로, 제3조를 참조해야 정의를 이해할 수 있다.", "segment": "seg_5f4w8hgvfjcfy865"}, {"on": "seg_42f6n4mbs6rqnnp8", "kind": "condition", "note": "제5조제1항은 ''주차 금지구역''에 세워진 기기에 적용되며, 주차 금지구역은 제3조에서 정한다.", "segment": "seg_9w9n8e0vcamexqzj"}, {"on": "seg_eyf3130r93vfqte8", "kind": "reference", "note": "제6조제1항은 견인료와 보관료를 ''별표 1''에 따르도록 하므로, 별표 1을 참조해야 금액을 알 수 있다.", "segment": "seg_4jy27tzyjrm2wz0w"}, {"on": "seg_4jy27tzyjrm2wz0w", "kind": "reference", "note": "별표 1은 제6조제1항 관련 표임을 명시하고, 비고에서 제6조제2항의 30일 한도를 재확인한다.", "segment": "seg_eyf3130r93vfqte8"}], "figures": [{"text": "별표 1은 견인료와 보관료의 금액을 구분별로 보여 준다. 공유 전동킥보드 견인료 30,000원, 보관료 8,000원/일; 공유 전기자전거 견인료 40,000원, 보관료 10,000원/일. 보관료는 30일분을 넘지 않는다.", "segments": ["seg_eyf3130r93vfqte8"]}], "findings": [{"text": "주차 금지구역은 횡단보도와 그 앞뒤 3미터 이내, 버스정류장 승강장과 그 앞뒤 5미터 이내, 점자블록 위와 지하철역 출입구 앞 3미터 이내이다. 시장은 추가로 지정·고시할 수 있다.", "segments": ["seg_42f6n4mbs6rqnnp8"]}, {"text": "주차 금지구역 신고 시 시장은 운영사에 알리고, 50분이 지나도 기기가 옮겨지지 않으면 견인할 수 있다. 단, 횡단보도와 버스정류장 승강장 앞뒤 구역은 유예시간 없이 즉시 견인할 수 있다.", "segments": ["seg_9w9n8e0vcamexqzj"]}, {"text": "견인료는 공유 전동킥보드 30,000원, 공유 전기자전거 40,000원이며, 보관료는 각각 8,000원/일, 10,000원/일이다. 보관료는 30일분을 넘지 않는다.", "segments": ["seg_4jy27tzyjrm2wz0w", "seg_eyf3130r93vfqte8"]}, {"text": "운영사는 견인된 기기를 견인일로부터 30일 이내에 찾아가야 하며, 기간이 지나면 시장이 한 번 더 알린 후 처분할 수 있다.", "segments": ["seg_116mpcc1ckw7wxay"]}, {"text": "시장은 신고를 받은 때부터 24시간 이내에 처리 결과를 신고인에게 알려야 한다.", "segments": ["seg_4q26jj4rysx4xkhm"]}, {"text": "운영사는 매 분기 종료 후 15일 이내에 운영 기기 수, 이용 건수, 견인 건수를 시장에게 제출해야 한다.", "segments": ["seg_3q9agb1fn1x9g5ye"]}]}', '[{"memo": {"about": [{"text": "가람시 안에서 공유 전동킥보드의 주차 기준과 무단 주차 기기의 견인 절차를 정한 규정이다. 가상의 규정이며, 2026년 3월 2일에 제정되어 2026년 4월 1일부터 시행된다.", "segments": ["seg_vq9rv4zdb31jys38", "seg_xz3j03ke14e5ydjd"]}], "aside": [{"text": "표지 및 제정 정보, 가상 규정임을 밝히는 문구", "segments": ["seg_vq9rv4zdb31jys38"]}], "dates": [{"text": "제정일: 2026년 3월 2일, 시행일: 2026년 4월 1일", "segments": ["seg_vq9rv4zdb31jys38", "seg_xyp9za7jje99wpsj"]}], "parts": [{"role": "표지 및 제정 정보를 제공한다.", "segments": ["seg_vq9rv4zdb31jys38"]}, {"role": "규정의 목적을 밝힌다.", "segments": ["seg_xz3j03ke14e5ydjd"]}, {"role": "규정에서 사용하는 주요 용어를 정의한다.", "segments": ["seg_5f4w8hgvfjcfy865"]}, {"role": "주차 금지구역의 종류와 추가 지정 절차를 정한다.", "segments": ["seg_42f6n4mbs6rqnnp8"]}, {"role": "운영사가 기기에 표시해야 할 사항을 정한다.", "segments": ["seg_3pf56z153qd65214"]}, {"role": "견인 유예시간과 즉시 견인이 가능한 장소를 정한다.", "segments": ["seg_9w9n8e0vcamexqzj"]}, {"role": "견인료와 보관료의 징수 및 계산 방법을 정한다.", "segments": ["seg_4jy27tzyjrm2wz0w"]}, {"role": "운영사의 기기 반환 의무와 미반환 시 처분 절차를 정한다.", "segments": ["seg_116mpcc1ckw7wxay"]}, {"role": "시장의 신고 처리 의무를 정한다.", "segments": ["seg_4q26jj4rysx4xkhm"]}, {"role": "운영사의 정기 자료 제출 의무를 정한다.", "segments": ["seg_3q9agb1fn1x9g5ye"]}, {"role": "규정의 시행일을 정한다.", "segments": ["seg_xyp9za7jje99wpsj"]}, {"role": "견인료와 보관료의 구체적 금액을 표로 제시한다.", "segments": ["seg_eyf3130r93vfqte8"]}], "scope": [{"text": "가람시 안에서 공유 전동킥보드를 빌려주는 사업자(운영사)와 이용자에게 적용된다. 공유 전동킥보드의 주차 기준과 무단 주차 기기의 견인 절차를 다룬다.", "segments": ["seg_xz3j03ke14e5ydjd"]}], "terms": [{"term": "공유 전동킥보드", "segment": "seg_5f4w8hgvfjcfy865"}, {"term": "주차 금지구역", "segment": "seg_5f4w8hgvfjcfy865"}, {"term": "견인 유예시간", "segment": "seg_5f4w8hgvfjcfy865"}, {"term": "운영사", "segment": "seg_xz3j03ke14e5ydjd"}], "depends": [{"on": "seg_42f6n4mbs6rqnnp8", "kind": "definition", "note": "제2조제2호 ''주차 금지구역''은 제3조에 따라 정해진 구역을 말하므로, 제3조를 참조해야 정의를 이해할 수 있다.", "segment": "seg_5f4w8hgvfjcfy865"}, {"on": "seg_42f6n4mbs6rqnnp8", "kind": "condition", "note": "제5조제1항은 ''주차 금지구역''에 세워진 기기에 적용되며, 주차 금지구역은 제3조에서 정한다.", "segment": "seg_9w9n8e0vcamexqzj"}, {"on": "seg_42f6n4mbs6rqnnp8", "kind": "exception", "note": "제5조제2항은 제3조제1항제1호 및 제2호의 장소(횡단보도, 버스정류장)에 대해 제1항의 유예시간을 적용하지 않는 예외를 둔다.", "segment": "seg_9w9n8e0vcamexqzj"}, {"on": "seg_eyf3130r93vfqte8", "kind": "reference", "note": "제6조제1항은 견인료와 보관료를 ''별표 1''에 따르도록 하므로, 별표 1을 참조해야 금액을 알 수 있다.", "segment": "seg_4jy27tzyjrm2wz0w"}, {"on": "seg_eyf3130r93vfqte8", "kind": "support", "note": "제6조제2항의 보관료 30일분 한도는 별표 1의 비고에서 다시 확인된다.", "segment": "seg_4jy27tzyjrm2wz0w"}, {"on": "seg_4jy27tzyjrm2wz0w", "kind": "reference", "note": "별표 1은 제6조제1항 관련 표임을 명시하고, 비고에서 제6조제2항의 30일 한도를 재확인한다.", "segment": "seg_eyf3130r93vfqte8"}], "figures": [{"text": "별표 1은 견인료와 보관료의 금액을 구분별로 보여 준다. 공유 전동킥보드 견인료 30,000원, 보관료 8,000원/일; 공유 전기자전거 견인료 40,000원, 보관료 10,000원/일. 보관료는 30일분을 넘지 않는다.", "segments": ["seg_eyf3130r93vfqte8"]}], "findings": [{"text": "주차 금지구역은 횡단보도와 그 앞뒤 3미터 이내, 버스정류장 승강장과 그 앞뒤 5미터 이내, 점자블록 위와 지하철역 출입구 앞 3미터 이내이다. 시장은 추가로 지정·고시할 수 있다.", "segments": ["seg_42f6n4mbs6rqnnp8"]}, {"text": "주차 금지구역 신고 시 시장은 운영사에 알리고, 50분이 지나도 기기가 옮겨지지 않으면 견인할 수 있다. 단, 횡단보도와 버스정류장 승강장 앞뒤 구역은 유예시간 없이 즉시 견인할 수 있다.", "segments": ["seg_9w9n8e0vcamexqzj"]}, {"text": "견인료는 공유 전동킥보드 30,000원, 공유 전기자전거 40,000원이며, 보관료는 각각 8,000원/일, 10,000원/일이다. 보관료는 30일분을 넘지 않는다.", "segments": ["seg_4jy27tzyjrm2wz0w", "seg_eyf3130r93vfqte8"]}, {"text": "운영사는 견인된 기기를 견인일로부터 30일 이내에 찾아가야 하며, 기간이 지나면 시장이 한 번 더 알린 후 처분할 수 있다.", "segments": ["seg_116mpcc1ckw7wxay"]}, {"text": "시장은 신고를 받은 때부터 24시간 이내에 처리 결과를 신고인에게 알려야 한다.", "segments": ["seg_4q26jj4rysx4xkhm"]}, {"text": "운영사는 매 분기 종료 후 15일 이내에 운영 기기 수, 이용 건수, 견인 건수를 시장에게 제출해야 한다.", "segments": ["seg_3q9agb1fn1x9g5ye"]}]}, "segments": ["seg_vq9rv4zdb31jys38", "seg_xz3j03ke14e5ydjd", "seg_5f4w8hgvfjcfy865", "seg_42f6n4mbs6rqnnp8", "seg_3pf56z153qd65214", "seg_9w9n8e0vcamexqzj", "seg_4jy27tzyjrm2wz0w", "seg_116mpcc1ckw7wxay", "seg_4q26jj4rysx4xkhm", "seg_3q9agb1fn1x9g5ye", "seg_xyp9za7jje99wpsj", "seg_eyf3130r93vfqte8"]}]', '{"read": 1, "aside": {"claimed": 1, "confirmed": 1}, "pages": 2, "terms": 4, "reused": 0, "windows": 1, "segments": 12, "read_tokens": 791, "dependencies": 4, "aside_checked": "1"}', '2026-12-14 05:14:24.917263+00'),
	('ver_rtgtaq9v79kwyhbr', 'doc_t62wj06d0d03jrr3', '2026-12-08.2', 'done', NULL, '{"about": [{"text": "가람시 동부구에서 공유 전동킥보드의 주차를 운영하기 위한 세칙으로, 상위 규정을 보완하여 시행한다.", "segments": ["seg_jypcj5p8wxntyn78", "seg_wh4tsja2fnsyg30a"]}], "aside": [{"text": "머리말은 자료의 표지와 제정 정보, 가상임을 밝히는 부분이다.", "segments": ["seg_jypcj5p8wxntyn78"]}, {"text": "부칙은 시행일만을 정한다.", "segments": ["seg_th89w3a7dq36w7ch"]}], "dates": [{"text": "제정 2026. 5. 20., 시행 2026. 6. 1.", "segments": ["seg_jypcj5p8wxntyn78", "seg_th89w3a7dq36w7ch"]}], "parts": [{"role": "자료의 표지와 제정 정보, 가상임을 밝힌다.", "segments": ["seg_jypcj5p8wxntyn78"]}, {"role": "자료의 목적을 밝힌다.", "segments": ["seg_wh4tsja2fnsyg30a"]}, {"role": "자료의 적용 범위와 상위 규정과의 관계를 정한다.", "segments": ["seg_gpjqsexhwv0ggdj2"]}, {"role": "견인 유예시간의 기본 규칙과 예외를 정한다.", "segments": ["seg_chs0aeqwc5x464d8"]}, {"role": "전용 주차구역의 설치와 견인 면제 조건을 정한다.", "segments": ["seg_z5yyk3bp0734n02h"]}, {"role": "견인 대행업체 지정과 견인료를 정한다.", "segments": ["seg_71hpy1d4t0aqggwj"]}, {"role": "신고 처리 기한을 정한다.", "segments": ["seg_vw5b5ggtt3ef834a"]}, {"role": "시행일을 정한다.", "segments": ["seg_th89w3a7dq36w7ch"]}], "scope": [{"text": "동부구 관할 구역에만 적용되며, 상위 규정과 다른 점은 이 세칙이 우선한다.", "segments": ["seg_gpjqsexhwv0ggdj2"]}], "terms": [], "depends": [{"on": "seg_jypcj5p8wxntyn78", "kind": "reference", "note": "제1조는 상위 규정인 「가람시 공유 전동킥보드 주차 관리 규정」을 인용하나, 해당 규정은 이 자료에 포함되지 않았다.", "segment": "seg_wh4tsja2fnsyg30a"}, {"on": "seg_wh4tsja2fnsyg30a", "kind": "condition", "note": "제2조의 적용 범위는 제1조의 목적에 따라 상위 규정과의 관계를 조건으로 한다.", "segment": "seg_gpjqsexhwv0ggdj2"}, {"on": "seg_gpjqsexhwv0ggdj2", "kind": "condition", "note": "제3조의 견인 유예시간은 제2조의 적용 범위(동부구 관할 구역) 안에서만 적용된다.", "segment": "seg_chs0aeqwc5x464d8"}, {"on": "seg_gpjqsexhwv0ggdj2", "kind": "condition", "note": "제4조의 전용 주차구역은 제2조의 적용 범위 안에서만 적용된다.", "segment": "seg_z5yyk3bp0734n02h"}, {"on": "seg_gpjqsexhwv0ggdj2", "kind": "condition", "note": "제5조의 견인 대행과 견인료는 제2조의 적용 범위 안에서만 적용된다.", "segment": "seg_71hpy1d4t0aqggwj"}, {"on": "seg_gpjqsexhwv0ggdj2", "kind": "condition", "note": "제6조의 신고 처리 기한은 제2조의 적용 범위 안에서만 적용된다.", "segment": "seg_vw5b5ggtt3ef834a"}, {"on": "seg_jypcj5p8wxntyn78", "kind": "condition", "note": "부칙은 제1조의 제정일과 함께 시행일을 정한다.", "segment": "seg_th89w3a7dq36w7ch"}], "figures": [], "findings": [{"text": "견인 유예시간은 120분이나, 구청장이 공고로 지정한 하천 산책로 구간은 즉시 견인할 수 있다.", "segments": ["seg_chs0aeqwc5x464d8"]}, {"text": "지하철역 출입구 50미터 안쪽에 전용 주차구역을 둘 수 있으며, 바르게 세운 기기는 견인하지 않는다.", "segments": ["seg_z5yyk3bp0734n02h"]}, {"text": "견인은 구청장이 지정한 대행업체가 하며, 견인료는 1건 25,000원이다.", "segments": ["seg_71hpy1d4t0aqggwj"]}, {"text": "주차 금지구역 신고는 접수 후 48시간 이내에 처리 결과를 신고인에게 알려야 한다.", "segments": ["seg_vw5b5ggtt3ef834a"]}]}', '[{"memo": {"about": [{"text": "가람시 동부구에서 공유 전동킥보드의 주차를 운영하기 위한 세칙으로, 상위 규정을 보완하여 시행한다.", "segments": ["seg_jypcj5p8wxntyn78", "seg_wh4tsja2fnsyg30a"]}], "aside": [{"text": "머리말은 자료의 표지와 제정 정보, 가상임을 밝히는 부분이다.", "segments": ["seg_jypcj5p8wxntyn78"]}, {"text": "부칙은 시행일만을 정한다.", "segments": ["seg_th89w3a7dq36w7ch"]}], "dates": [{"text": "제정 2026. 5. 20., 시행 2026. 6. 1.", "segments": ["seg_jypcj5p8wxntyn78", "seg_th89w3a7dq36w7ch"]}], "parts": [{"role": "자료의 표지와 제정 정보, 가상임을 밝힌다.", "segments": ["seg_jypcj5p8wxntyn78"]}, {"role": "자료의 목적을 밝힌다.", "segments": ["seg_wh4tsja2fnsyg30a"]}, {"role": "자료의 적용 범위와 상위 규정과의 관계를 정한다.", "segments": ["seg_gpjqsexhwv0ggdj2"]}, {"role": "견인 유예시간의 기본 규칙과 예외를 정한다.", "segments": ["seg_chs0aeqwc5x464d8"]}, {"role": "전용 주차구역의 설치와 견인 면제 조건을 정한다.", "segments": ["seg_z5yyk3bp0734n02h"]}, {"role": "견인 대행업체 지정과 견인료를 정한다.", "segments": ["seg_71hpy1d4t0aqggwj"]}, {"role": "신고 처리 기한을 정한다.", "segments": ["seg_vw5b5ggtt3ef834a"]}, {"role": "시행일을 정한다.", "segments": ["seg_th89w3a7dq36w7ch"]}], "scope": [{"text": "동부구 관할 구역에만 적용되며, 상위 규정과 다른 점은 이 세칙이 우선한다.", "segments": ["seg_gpjqsexhwv0ggdj2"]}], "terms": [], "depends": [{"on": "seg_jypcj5p8wxntyn78", "kind": "reference", "note": "제1조는 상위 규정인 「가람시 공유 전동킥보드 주차 관리 규정」을 인용하나, 해당 규정은 이 자료에 포함되지 않았다.", "segment": "seg_wh4tsja2fnsyg30a"}, {"on": "seg_wh4tsja2fnsyg30a", "kind": "condition", "note": "제2조의 적용 범위는 제1조의 목적에 따라 상위 규정과의 관계를 조건으로 한다.", "segment": "seg_gpjqsexhwv0ggdj2"}, {"on": "seg_gpjqsexhwv0ggdj2", "kind": "condition", "note": "제3조의 견인 유예시간은 제2조의 적용 범위(동부구 관할 구역) 안에서만 적용된다.", "segment": "seg_chs0aeqwc5x464d8"}, {"on": "seg_gpjqsexhwv0ggdj2", "kind": "condition", "note": "제4조의 전용 주차구역은 제2조의 적용 범위 안에서만 적용된다.", "segment": "seg_z5yyk3bp0734n02h"}, {"on": "seg_gpjqsexhwv0ggdj2", "kind": "condition", "note": "제5조의 견인 대행과 견인료는 제2조의 적용 범위 안에서만 적용된다.", "segment": "seg_71hpy1d4t0aqggwj"}, {"on": "seg_gpjqsexhwv0ggdj2", "kind": "condition", "note": "제6조의 신고 처리 기한은 제2조의 적용 범위 안에서만 적용된다.", "segment": "seg_vw5b5ggtt3ef834a"}, {"on": "seg_jypcj5p8wxntyn78", "kind": "condition", "note": "부칙은 제1조의 제정일과 함께 시행일을 정한다.", "segment": "seg_th89w3a7dq36w7ch"}], "figures": [], "findings": [{"text": "견인 유예시간은 120분이나, 구청장이 공고로 지정한 하천 산책로 구간은 즉시 견인할 수 있다.", "segments": ["seg_chs0aeqwc5x464d8"]}, {"text": "지하철역 출입구 50미터 안쪽에 전용 주차구역을 둘 수 있으며, 바르게 세운 기기는 견인하지 않는다.", "segments": ["seg_z5yyk3bp0734n02h"]}, {"text": "견인은 구청장이 지정한 대행업체가 하며, 견인료는 1건 25,000원이다.", "segments": ["seg_71hpy1d4t0aqggwj"]}, {"text": "주차 금지구역 신고는 접수 후 48시간 이내에 처리 결과를 신고인에게 알려야 한다.", "segments": ["seg_vw5b5ggtt3ef834a"]}]}, "segments": ["seg_jypcj5p8wxntyn78", "seg_wh4tsja2fnsyg30a", "seg_gpjqsexhwv0ggdj2", "seg_chs0aeqwc5x464d8", "seg_z5yyk3bp0734n02h", "seg_71hpy1d4t0aqggwj", "seg_vw5b5ggtt3ef834a", "seg_th89w3a7dq36w7ch"]}]', '{"read": 1, "aside": {"claimed": 2, "confirmed": 2}, "pages": null, "terms": 0, "reused": 0, "windows": 1, "segments": 8, "read_tokens": 430, "dependencies": 7, "aside_checked": "1"}', '2026-12-14 05:14:40.780438+00'),
	('ver_2tg5jyn9323dajqj', 'doc_xdppx9gkh79wdgq1', '2026-12-08.2', 'done', NULL, '{"about": [{"text": "Quillon Mobility에 대한 투자의견 하향 및 목표주가 조정을 담은 증권사 리서치 노트", "segments": ["seg_cvafdjnvt6z81ej8"]}], "aside": [{"text": "자료의 정체와 면책 문구: 이 문서는 KiWi 데모 코퍼스를 위해 작성된 가상의 문서이며, 실제 투자 조언이 아님을 명시한다.", "segments": ["seg_cvafdjnvt6z81ej8"]}], "dates": [{"text": "작성일: 2026년 8월 20일", "segments": ["seg_cvafdjnvt6z81ej8"]}, {"text": "규제 시행일: 2026년 10월 1일", "segments": ["seg_1htv0q8rs0myw5h6"]}, {"text": "이전 노트 발행일: 2026년 4월 14일 (NR-2026-031)", "segments": ["seg_np9nvjtr7gp2cj3c"]}], "parts": [{"role": "자료의 표지 및 식별 정보를 제공한다.", "segments": ["seg_cvafdjnvt6z81ej8"]}, {"role": "핵심 결론인 투자의견 하향과 목표주가 조정을 요약한다.", "segments": ["seg_np9nvjtr7gp2cj3c"]}, {"role": "투자의견 변경의 원인이 된 규제 변화를 설명한다.", "segments": ["seg_1htv0q8rs0myw5h6"]}, {"role": "변경된 재무 전망치를 표로 제시한다.", "segments": ["seg_hkpykspcazj7kcxj"]}, {"role": "전망에 대한 위험 요인을 기술한다.", "segments": ["seg_th4bedq1apfpaby1"]}], "scope": [{"text": "Quillon Mobility Co., Ltd.의 주식에 대한 투자의견 및 목표주가를 다루며, 2026년 8월 20일 기준으로 작성됨", "segments": ["seg_cvafdjnvt6z81ej8", "seg_np9nvjtr7gp2cj3c"]}], "terms": [], "depends": [{"on": "seg_hkpykspcazj7kcxj", "kind": "support", "note": "요약의 수치(목표주가, 매출 등)는 [4]의 표에 기반한다.", "segment": "seg_np9nvjtr7gp2cj3c"}, {"on": "seg_np9nvjtr7gp2cj3c", "kind": "condition", "note": "규제 변경이 투자의견 하향의 근거가 되므로 [2]의 결론은 [3]의 조건에 의존한다.", "segment": "seg_1htv0q8rs0myw5h6"}, {"on": "seg_1htv0q8rs0myw5h6", "kind": "condition", "note": "재무 전망 하향은 [3]의 규제 변경을 반영한 결과이다.", "segment": "seg_hkpykspcazj7kcxj"}, {"on": "seg_1htv0q8rs0myw5h6", "kind": "exception", "note": "RoveDock 도입은 [3]의 규제 영향에도 불구하고 견인 비용을 낮출 수 있는 예외적 상황이다.", "segment": "seg_th4bedq1apfpaby1"}], "figures": [{"text": "표는 2026년 4월 노트와 8월 노트의 FY2026 매출, 영업이익률, 목표주가, 투자의견을 비교하여 보여준다.", "segments": ["seg_hkpykspcazj7kcxj"]}], "findings": [{"text": "Quillon Mobility에 대한 투자의견을 Buy에서 Hold로 하향하고, 12개월 목표주가를 KRW 48,000에서 KRW 41,500으로 낮춘다.", "segments": ["seg_np9nvjtr7gp2cj3c"]}, {"text": "Garam City가 공유 전동킥보드 주차 규정을 개정하여 견인 유예 시간이 50분에서 35분으로 단축되고, 일일 보관료가 KRW 8,000에서 KRW 12,000으로 인상된다(2026년 10월 1일부터 시행).", "segments": ["seg_1htv0q8rs0myw5h6"]}, {"text": "FY2026 매출 전망을 KRW 182.4 billion에서 KRW 163.9 billion으로, 영업이익률을 9.1%에서 6.2%로 하향 조정한다.", "segments": ["seg_hkpykspcazj7kcxj"]}, {"text": "RoveDock 도입률이 높아지면 견인 비용이 감소할 수 있는 상방 위험이 존재한다.", "segments": ["seg_th4bedq1apfpaby1"]}]}', '[{"memo": {"about": [{"text": "Quillon Mobility에 대한 투자의견 하향 및 목표주가 조정을 담은 증권사 리서치 노트", "segments": ["seg_cvafdjnvt6z81ej8"]}], "aside": [{"text": "자료의 정체와 면책 문구: 이 문서는 KiWi 데모 코퍼스를 위해 작성된 가상의 문서이며, 실제 투자 조언이 아님을 명시한다.", "segments": ["seg_cvafdjnvt6z81ej8"]}], "dates": [{"text": "작성일: 2026년 8월 20일", "segments": ["seg_cvafdjnvt6z81ej8"]}, {"text": "규제 시행일: 2026년 10월 1일", "segments": ["seg_1htv0q8rs0myw5h6"]}, {"text": "이전 노트 발행일: 2026년 4월 14일 (NR-2026-031)", "segments": ["seg_np9nvjtr7gp2cj3c"]}], "parts": [{"role": "자료의 표지 및 식별 정보를 제공한다.", "segments": ["seg_cvafdjnvt6z81ej8"]}, {"role": "핵심 결론인 투자의견 하향과 목표주가 조정을 요약한다.", "segments": ["seg_np9nvjtr7gp2cj3c"]}, {"role": "투자의견 변경의 원인이 된 규제 변화를 설명한다.", "segments": ["seg_1htv0q8rs0myw5h6"]}, {"role": "변경된 재무 전망치를 표로 제시한다.", "segments": ["seg_hkpykspcazj7kcxj"]}, {"role": "전망에 대한 위험 요인을 기술한다.", "segments": ["seg_th4bedq1apfpaby1"]}], "scope": [{"text": "Quillon Mobility Co., Ltd.의 주식에 대한 투자의견 및 목표주가를 다루며, 2026년 8월 20일 기준으로 작성됨", "segments": ["seg_cvafdjnvt6z81ej8", "seg_np9nvjtr7gp2cj3c"]}], "terms": [], "depends": [{"on": "seg_hkpykspcazj7kcxj", "kind": "support", "note": "요약의 수치(목표주가, 매출 등)는 [4]의 표에 기반한다.", "segment": "seg_np9nvjtr7gp2cj3c"}, {"on": "seg_np9nvjtr7gp2cj3c", "kind": "condition", "note": "규제 변경이 투자의견 하향의 근거가 되므로 [2]의 결론은 [3]의 조건에 의존한다.", "segment": "seg_1htv0q8rs0myw5h6"}, {"on": "seg_1htv0q8rs0myw5h6", "kind": "condition", "note": "재무 전망 하향은 [3]의 규제 변경을 반영한 결과이다.", "segment": "seg_hkpykspcazj7kcxj"}, {"on": "seg_1htv0q8rs0myw5h6", "kind": "exception", "note": "RoveDock 도입은 [3]의 규제 영향에도 불구하고 견인 비용을 낮출 수 있는 예외적 상황이다.", "segment": "seg_th4bedq1apfpaby1"}], "figures": [{"text": "표는 2026년 4월 노트와 8월 노트의 FY2026 매출, 영업이익률, 목표주가, 투자의견을 비교하여 보여준다.", "segments": ["seg_hkpykspcazj7kcxj"]}], "findings": [{"text": "Quillon Mobility에 대한 투자의견을 Buy에서 Hold로 하향하고, 12개월 목표주가를 KRW 48,000에서 KRW 41,500으로 낮춘다.", "segments": ["seg_np9nvjtr7gp2cj3c"]}, {"text": "Garam City가 공유 전동킥보드 주차 규정을 개정하여 견인 유예 시간이 50분에서 35분으로 단축되고, 일일 보관료가 KRW 8,000에서 KRW 12,000으로 인상된다(2026년 10월 1일부터 시행).", "segments": ["seg_1htv0q8rs0myw5h6"]}, {"text": "FY2026 매출 전망을 KRW 182.4 billion에서 KRW 163.9 billion으로, 영업이익률을 9.1%에서 6.2%로 하향 조정한다.", "segments": ["seg_hkpykspcazj7kcxj"]}, {"text": "RoveDock 도입률이 높아지면 견인 비용이 감소할 수 있는 상방 위험이 존재한다.", "segments": ["seg_th4bedq1apfpaby1"]}]}, "segments": ["seg_cvafdjnvt6z81ej8", "seg_np9nvjtr7gp2cj3c", "seg_1htv0q8rs0myw5h6", "seg_hkpykspcazj7kcxj", "seg_th4bedq1apfpaby1"]}]', '{"read": 1, "aside": {"claimed": 1, "confirmed": 1}, "pages": null, "terms": 0, "reused": 0, "windows": 1, "segments": 5, "read_tokens": 393, "dependencies": 4, "aside_checked": "1"}', '2026-12-14 05:14:40.932562+00'),
	('ver_dqfqm5ayft475fws', 'doc_w40pbqv1pf3c5k58', '2026-12-08.2', 'done', NULL, '{"about": [{"text": "가람시 교통정책과가 발행한 공유 전동킥보드 주차 관리 규정 시행 소식지 제1호이다.", "segments": ["seg_svr3brfcnvxx6fa8"]}], "aside": [{"text": "소식지의 표지이자 발행 정보로, 자료의 정체와 발행 주체, 발행일, 가상 문서임을 밝힌다.", "segments": ["seg_svr3brfcnvxx6fa8"]}], "dates": [{"text": "소식지 발행일: 2026년 4월 30일", "segments": ["seg_svr3brfcnvxx6fa8"]}, {"text": "규정 시행일: 2026년 4월 1일", "segments": ["seg_340jw7medydxs34p"]}, {"text": "시범 운영 기간: 3월 (2026년 3월)", "segments": ["seg_zyschq1gpbt82gra"]}], "parts": [{"role": "소식지의 표지와 발행 정보를 제공한다.", "segments": ["seg_svr3brfcnvxx6fa8"]}, {"role": "공유 전동킥보드 주차 관리 규정의 시행 사실과 주요 금지 사항 및 견인 조건을 알린다.", "segments": ["seg_340jw7medydxs34p"]}, {"role": "규정 시행 전 시범 운영 기간의 견인 실적과 주요 사유를 제시한다.", "segments": ["seg_zyschq1gpbt82gra"]}, {"role": "잘못 주차된 기기를 신고하는 방법과 처리 시간을 안내한다.", "segments": ["seg_pnwrht3qf7z59sye"]}, {"role": "다음 호에서 다룰 내용을 예고한다.", "segments": ["seg_zw8j6t0axp5qsbca"]}], "scope": [{"text": "가람시에서 공유 전동킥보드의 주차 관리와 관련된 규정 시행, 실적, 신고 방법을 다룬다.", "segments": ["seg_340jw7medydxs34p", "seg_zyschq1gpbt82gra", "seg_pnwrht3qf7z59sye"]}], "terms": [], "depends": [{"on": "seg_svr3brfcnvxx6fa8", "kind": "definition", "note": "소식지의 정체와 발행 주체를 알기 위해 [1]의 정보가 필요하다.", "segment": "seg_340jw7medydxs34p"}, {"on": "seg_340jw7medydxs34p", "kind": "condition", "note": "3월 견인 실적은 규정 시행 전 시범 운영 기간의 실적으로, 규정 시행 이후와 비교하려면 [2]의 시행일 정보가 필요하다.", "segment": "seg_zyschq1gpbt82gra"}, {"on": "seg_340jw7medydxs34p", "kind": "reference", "note": "신고 대상인 ''잘못 세워진 기기''의 기준은 [2]의 금지 장소(횡단보도, 버스정류장 승강장, 점자블록 위)를 참조해야 한다.", "segment": "seg_pnwrht3qf7z59sye"}, {"on": "seg_340jw7medydxs34p", "kind": "reference", "note": "다음 호에서 소개할 동부구 세칙과 거치대 설치 계획은 이번 호의 규정 시행, 실적, 신고 방법과 연계된다.", "segment": "seg_zw8j6t0axp5qsbca"}, {"on": "seg_zyschq1gpbt82gra", "kind": "reference", "note": "다음 호에서 소개할 동부구 세칙과 거치대 설치 계획은 이번 호의 규정 시행, 실적, 신고 방법과 연계된다.", "segment": "seg_zw8j6t0axp5qsbca"}, {"on": "seg_pnwrht3qf7z59sye", "kind": "reference", "note": "다음 호에서 소개할 동부구 세칙과 거치대 설치 계획은 이번 호의 규정 시행, 실적, 신고 방법과 연계된다.", "segment": "seg_zw8j6t0axp5qsbca"}], "figures": [{"text": "3월 견인 실적 1,284건과 견인 사유 중 버스정류장 승강장 주변 주차가 절반 이상을 차지한다는 수치를 보여 준다.", "segments": ["seg_zyschq1gpbt82gra"]}], "findings": [{"text": "「가람시 공유 전동킥보드 주차 관리 규정」이 2026년 4월 1일부터 시행되었다.", "segments": ["seg_340jw7medydxs34p"]}, {"text": "횡단보도, 버스정류장 승강장, 점자블록 위에는 공유 전동킥보드를 세울 수 없다.", "segments": ["seg_340jw7medydxs34p"]}, {"text": "신고가 들어온 기기는 운영사에 알린 뒤 50분이 지나면 견인될 수 있다.", "segments": ["seg_340jw7medydxs34p"]}, {"text": "3월 한 달 동안 견인된 공유 전동킥보드는 1,284건이며, 견인 사유의 절반 이상은 버스정류장 승강장 주변 주차였다.", "segments": ["seg_zyschq1gpbt82gra"]}, {"text": "잘못 세워진 기기를 보면 기기에 붙은 고유번호와 위치를 가람시 민원 앱에 남기면 24시간 안에 처리 결과를 알려 준다.", "segments": ["seg_pnwrht3qf7z59sye"]}]}', '[{"memo": {"about": [{"text": "가람시 교통정책과가 발행한 공유 전동킥보드 주차 관리 규정 시행 소식지 제1호이다.", "segments": ["seg_svr3brfcnvxx6fa8"]}], "aside": [{"text": "소식지의 표지이자 발행 정보로, 자료의 정체와 발행 주체, 발행일, 가상 문서임을 밝힌다.", "segments": ["seg_svr3brfcnvxx6fa8"]}, {"text": "다음 호 예고로, 제2호에서 다룰 내용을 간략히 안내한다.", "segments": ["seg_zw8j6t0axp5qsbca"]}], "dates": [{"text": "소식지 발행일: 2026년 4월 30일", "segments": ["seg_svr3brfcnvxx6fa8"]}, {"text": "규정 시행일: 2026년 4월 1일", "segments": ["seg_340jw7medydxs34p"]}, {"text": "시범 운영 기간: 3월 (2026년 3월)", "segments": ["seg_zyschq1gpbt82gra"]}], "parts": [{"role": "소식지의 표지와 발행 정보를 제공한다.", "segments": ["seg_svr3brfcnvxx6fa8"]}, {"role": "공유 전동킥보드 주차 관리 규정의 시행 사실과 주요 금지 사항 및 견인 조건을 알린다.", "segments": ["seg_340jw7medydxs34p"]}, {"role": "규정 시행 전 시범 운영 기간의 견인 실적과 주요 사유를 제시한다.", "segments": ["seg_zyschq1gpbt82gra"]}, {"role": "잘못 주차된 기기를 신고하는 방법과 처리 시간을 안내한다.", "segments": ["seg_pnwrht3qf7z59sye"]}, {"role": "다음 호에서 다룰 내용을 예고한다.", "segments": ["seg_zw8j6t0axp5qsbca"]}], "scope": [{"text": "가람시에서 공유 전동킥보드의 주차 관리와 관련된 규정 시행, 실적, 신고 방법을 다룬다.", "segments": ["seg_340jw7medydxs34p", "seg_zyschq1gpbt82gra", "seg_pnwrht3qf7z59sye"]}], "terms": [], "depends": [{"on": "seg_svr3brfcnvxx6fa8", "kind": "definition", "note": "소식지의 정체와 발행 주체를 알기 위해 [1]의 정보가 필요하다.", "segment": "seg_340jw7medydxs34p"}, {"on": "seg_340jw7medydxs34p", "kind": "condition", "note": "3월 견인 실적은 규정 시행 전 시범 운영 기간의 실적으로, 규정 시행 이후와 비교하려면 [2]의 시행일 정보가 필요하다.", "segment": "seg_zyschq1gpbt82gra"}, {"on": "seg_340jw7medydxs34p", "kind": "reference", "note": "신고 대상인 ''잘못 세워진 기기''의 기준은 [2]의 금지 장소(횡단보도, 버스정류장 승강장, 점자블록 위)를 참조해야 한다.", "segment": "seg_pnwrht3qf7z59sye"}, {"on": "seg_340jw7medydxs34p", "kind": "reference", "note": "다음 호에서 소개할 동부구 세칙과 거치대 설치 계획은 이번 호의 규정 시행, 실적, 신고 방법과 연계된다.", "segment": "seg_zw8j6t0axp5qsbca"}, {"on": "seg_zyschq1gpbt82gra", "kind": "reference", "note": "다음 호에서 소개할 동부구 세칙과 거치대 설치 계획은 이번 호의 규정 시행, 실적, 신고 방법과 연계된다.", "segment": "seg_zw8j6t0axp5qsbca"}, {"on": "seg_pnwrht3qf7z59sye", "kind": "reference", "note": "다음 호에서 소개할 동부구 세칙과 거치대 설치 계획은 이번 호의 규정 시행, 실적, 신고 방법과 연계된다.", "segment": "seg_zw8j6t0axp5qsbca"}], "figures": [{"text": "3월 견인 실적 1,284건과 견인 사유 중 버스정류장 승강장 주변 주차가 절반 이상을 차지한다는 수치를 보여 준다.", "segments": ["seg_zyschq1gpbt82gra"]}], "findings": [{"text": "「가람시 공유 전동킥보드 주차 관리 규정」이 2026년 4월 1일부터 시행되었다.", "segments": ["seg_340jw7medydxs34p"]}, {"text": "횡단보도, 버스정류장 승강장, 점자블록 위에는 공유 전동킥보드를 세울 수 없다.", "segments": ["seg_340jw7medydxs34p"]}, {"text": "신고가 들어온 기기는 운영사에 알린 뒤 50분이 지나면 견인될 수 있다.", "segments": ["seg_340jw7medydxs34p"]}, {"text": "3월 한 달 동안 견인된 공유 전동킥보드는 1,284건이며, 견인 사유의 절반 이상은 버스정류장 승강장 주변 주차였다.", "segments": ["seg_zyschq1gpbt82gra"]}, {"text": "잘못 세워진 기기를 보면 기기에 붙은 고유번호와 위치를 가람시 민원 앱에 남기면 24시간 안에 처리 결과를 알려 준다.", "segments": ["seg_pnwrht3qf7z59sye"]}]}, "segments": ["seg_svr3brfcnvxx6fa8", "seg_340jw7medydxs34p", "seg_zyschq1gpbt82gra", "seg_pnwrht3qf7z59sye", "seg_zw8j6t0axp5qsbca"]}]', '{"read": 1, "aside": {"claimed": 2, "confirmed": 1}, "pages": null, "terms": 0, "reused": 0, "windows": 1, "segments": 5, "read_tokens": 273, "dependencies": 6, "aside_checked": "1"}', '2026-12-14 05:14:42.482533+00'),
	('ver_bcm15be0vv3vepqc', 'doc_hj6egzphyh7xjcq0', '2026-12-08.2', 'done', NULL, '{"about": [{"text": "가상의 가람시 동부구가 하천 산책로 구간을 공유 전동킥보드 즉시 견인 구간으로 지정하여 공고하는 문서", "segments": ["seg_f3bgt17z2728m5tt"]}], "aside": [], "dates": [{"text": "지정 일자: 2026년 7월 1일", "segments": ["seg_44e3jczd5bfkq6jy"]}, {"text": "공고일: 2026년 6월 15일", "segments": ["seg_44e3jczd5bfkq6jy"]}], "parts": [{"role": "공고의 제목과 법적 근거를 밝힘", "segments": ["seg_f3bgt17z2728m5tt"]}, {"role": "견인 구간의 위치와 범위를 지정함", "segments": ["seg_61pzm36wav0h0zzt"]}, {"role": "견인 조치의 시행일과 구체적 조치 내용을 정함", "segments": ["seg_44e3jczd5bfkq6jy"]}], "scope": [{"text": "물빛천 산책로(물빛교부터 새봄교까지 2.4km)에 세워진 공유 전동킥보드에 적용", "segments": ["seg_61pzm36wav0h0zzt"]}, {"text": "지정 일자(2026년 7월 1일) 이후에 적용", "segments": ["seg_44e3jczd5bfkq6jy"]}], "terms": [{"term": "즉시 견인 구간", "segment": "seg_f3bgt17z2728m5tt"}, {"term": "기기", "segment": "seg_44e3jczd5bfkq6jy"}], "depends": [{"on": "seg_61pzm36wav0h0zzt", "kind": "condition", "note": "견인 조치는 지정 구간(물빛천 산책로)에 한해 적용됨", "segment": "seg_44e3jczd5bfkq6jy"}], "figures": [], "findings": [{"text": "물빛천 산책로(물빛교~새봄교, 2.4km)를 즉시 견인 구간으로 지정", "segments": ["seg_61pzm36wav0h0zzt"]}, {"text": "지정 구간 내 세워진 기기는 유예시간 없이 견인", "segments": ["seg_44e3jczd5bfkq6jy"]}]}', '[{"memo": {"about": [{"text": "가상의 가람시 동부구가 하천 산책로 구간을 공유 전동킥보드 즉시 견인 구간으로 지정하여 공고하는 문서", "segments": ["seg_f3bgt17z2728m5tt"]}], "aside": [{"text": "자료의 정체를 밝히는 문구: 이 공고는 KiWi 시연용으로 지어낸 가상 문서입니다.", "segments": ["seg_44e3jczd5bfkq6jy"]}], "dates": [{"text": "지정 일자: 2026년 7월 1일", "segments": ["seg_44e3jczd5bfkq6jy"]}, {"text": "공고일: 2026년 6월 15일", "segments": ["seg_44e3jczd5bfkq6jy"]}], "parts": [{"role": "공고의 제목과 법적 근거를 밝힘", "segments": ["seg_f3bgt17z2728m5tt"]}, {"role": "견인 구간의 위치와 범위를 지정함", "segments": ["seg_61pzm36wav0h0zzt"]}, {"role": "견인 조치의 시행일과 구체적 조치 내용을 정함", "segments": ["seg_44e3jczd5bfkq6jy"]}], "scope": [{"text": "물빛천 산책로(물빛교부터 새봄교까지 2.4km)에 세워진 공유 전동킥보드에 적용", "segments": ["seg_61pzm36wav0h0zzt"]}, {"text": "지정 일자(2026년 7월 1일) 이후에 적용", "segments": ["seg_44e3jczd5bfkq6jy"]}], "terms": [{"term": "즉시 견인 구간", "segment": "seg_f3bgt17z2728m5tt"}, {"term": "기기", "segment": "seg_44e3jczd5bfkq6jy"}], "depends": [{"on": "seg_61pzm36wav0h0zzt", "kind": "condition", "note": "견인 조치는 지정 구간(물빛천 산책로)에 한해 적용됨", "segment": "seg_44e3jczd5bfkq6jy"}], "figures": [], "findings": [{"text": "물빛천 산책로(물빛교~새봄교, 2.4km)를 즉시 견인 구간으로 지정", "segments": ["seg_61pzm36wav0h0zzt"]}, {"text": "지정 구간 내 세워진 기기는 유예시간 없이 견인", "segments": ["seg_44e3jczd5bfkq6jy"]}]}, "segments": ["seg_f3bgt17z2728m5tt", "seg_61pzm36wav0h0zzt", "seg_44e3jczd5bfkq6jy"]}]', '{"read": 1, "aside": {"claimed": 1, "confirmed": 0}, "pages": 1, "terms": 2, "reused": 0, "windows": 1, "segments": 3, "read_tokens": 155, "dependencies": 1, "aside_checked": "1"}', '2026-12-14 05:14:43.236442+00'),
	('ver_v0gg2zskx3tfzt9e', 'doc_6zwh6kga778cg85m', '2026-12-08.2', 'done', NULL, '{"about": [{"text": "퀼론모빌리티에 대한 투자의견과 목표주가를 제시하는 기업분석 보고서이다. 서린투자리서치가 2026년 5월 7일 작성했다.", "segments": ["seg_c78f6vm3mmshd001"]}], "aside": [{"text": "면책 문구: 이 보고서는 KiWi 시연용 가상 문서이며, 서린투자리서치와 퀼론모빌리티는 실재하지 않고 투자 권유가 아니다.", "segments": ["seg_c78f6vm3mmshd001"]}], "dates": [{"text": "보고서 작성일: 2026년 5월 7일", "segments": ["seg_c78f6vm3mmshd001"]}, {"text": "목표주가 기준: 12개월", "segments": ["seg_6chzdw5v7r7dgwhc"]}, {"text": "실적 기준: 2025년(실적), 2026년(전망)", "segments": ["seg_s5wjwbvpeg6ded01"]}, {"text": "RoveDock 출시 예정: 7월", "segments": ["seg_dkrmak9qzff7a1x1"]}], "parts": [{"role": "보고서의 표지와 면책 문구를 제공한다.", "segments": ["seg_c78f6vm3mmshd001"]}, {"role": "투자의견과 목표주가를 요약하고 핵심 근거를 제시한다.", "segments": ["seg_6chzdw5v7r7dgwhc"]}, {"role": "2026년 실적 전망을 수치로 제시한다.", "segments": ["seg_s5wjwbvpeg6ded01"]}, {"role": "투자의견의 판단 근거를 설명한다.", "segments": ["seg_dkrmak9qzff7a1x1"]}, {"role": "투자 위험 요인을 설명한다.", "segments": ["seg_9thwh8r7nrne2pv5"]}], "scope": [{"text": "퀼론모빌리티 주식에 대한 투자 판단을 다루며, 가상 문서이므로 실제 투자 권유가 아니다.", "segments": ["seg_c78f6vm3mmshd001", "seg_6chzdw5v7r7dgwhc"]}], "terms": [], "depends": [{"on": "seg_s5wjwbvpeg6ded01", "kind": "support", "note": "요약의 실적 부담 근거는 [3]의 견인·보관 비용 증가 수치에 기댄다.", "segment": "seg_6chzdw5v7r7dgwhc"}, {"on": "seg_s5wjwbvpeg6ded01", "kind": "reference", "note": "판단 근거에서 언급된 비용 증가는 [3]의 분기 견인·보관 비용 전망을 참조한다.", "segment": "seg_dkrmak9qzff7a1x1"}, {"on": "seg_dkrmak9qzff7a1x1", "kind": "condition", "note": "위험 요인은 [4]의 가람시 규제 변화 가능성과 결합하여 관리 비용이 더 커질 수 있다.", "segment": "seg_9thwh8r7nrne2pv5"}], "figures": [{"text": "표: 2025년 실적과 2026년 전망의 매출액, 영업이익률, 분기 견인·보관 비용을 비교한다.", "segments": ["seg_s5wjwbvpeg6ded01"]}], "findings": [{"text": "투자의견은 중립, 12개월 목표주가는 39,000원이다.", "segments": ["seg_6chzdw5v7r7dgwhc"]}, {"text": "가람시 공유 전동킥보드 시장 1위 사업자이나 견인 비용 증가가 실적 부담이다.", "segments": ["seg_6chzdw5v7r7dgwhc"]}, {"text": "2026년 매출액 1,745억원(전년 대비 9% 증가), 영업이익률 7.8%로 전망한다.", "segments": ["seg_s5wjwbvpeg6ded01"]}, {"text": "거치대 제품 RoveDock이 7월 출시되나 반납 비율이 자리 잡기까지 시간이 걸린다.", "segments": ["seg_dkrmak9qzff7a1x1"]}, {"text": "가람시가 견인 유예시간을 줄이거나 보관료를 올리면 비용이 더 늘어날 수 있다.", "segments": ["seg_dkrmak9qzff7a1x1"]}, {"text": "동부구처럼 구 단위 세칙이 늘어나면 운영 기준이 달라져 관리 비용이 커진다.", "segments": ["seg_9thwh8r7nrne2pv5"]}]}', '[{"memo": {"about": [{"text": "퀼론모빌리티에 대한 투자의견과 목표주가를 제시하는 기업분석 보고서이다. 서린투자리서치가 2026년 5월 7일 작성했다.", "segments": ["seg_c78f6vm3mmshd001"]}], "aside": [{"text": "면책 문구: 이 보고서는 KiWi 시연용 가상 문서이며, 서린투자리서치와 퀼론모빌리티는 실재하지 않고 투자 권유가 아니다.", "segments": ["seg_c78f6vm3mmshd001"]}], "dates": [{"text": "보고서 작성일: 2026년 5월 7일", "segments": ["seg_c78f6vm3mmshd001"]}, {"text": "목표주가 기준: 12개월", "segments": ["seg_6chzdw5v7r7dgwhc"]}, {"text": "실적 기준: 2025년(실적), 2026년(전망)", "segments": ["seg_s5wjwbvpeg6ded01"]}, {"text": "RoveDock 출시 예정: 7월", "segments": ["seg_dkrmak9qzff7a1x1"]}], "parts": [{"role": "보고서의 표지와 면책 문구를 제공한다.", "segments": ["seg_c78f6vm3mmshd001"]}, {"role": "투자의견과 목표주가를 요약하고 핵심 근거를 제시한다.", "segments": ["seg_6chzdw5v7r7dgwhc"]}, {"role": "2026년 실적 전망을 수치로 제시한다.", "segments": ["seg_s5wjwbvpeg6ded01"]}, {"role": "투자의견의 판단 근거를 설명한다.", "segments": ["seg_dkrmak9qzff7a1x1"]}, {"role": "투자 위험 요인을 설명한다.", "segments": ["seg_9thwh8r7nrne2pv5"]}], "scope": [{"text": "퀼론모빌리티 주식에 대한 투자 판단을 다루며, 가상 문서이므로 실제 투자 권유가 아니다.", "segments": ["seg_c78f6vm3mmshd001", "seg_6chzdw5v7r7dgwhc"]}], "terms": [], "depends": [{"on": "seg_s5wjwbvpeg6ded01", "kind": "support", "note": "요약의 실적 부담 근거는 [3]의 견인·보관 비용 증가 수치에 기댄다.", "segment": "seg_6chzdw5v7r7dgwhc"}, {"on": "seg_s5wjwbvpeg6ded01", "kind": "reference", "note": "판단 근거에서 언급된 비용 증가는 [3]의 분기 견인·보관 비용 전망을 참조한다.", "segment": "seg_dkrmak9qzff7a1x1"}, {"on": "seg_dkrmak9qzff7a1x1", "kind": "condition", "note": "위험 요인은 [4]의 가람시 규제 변화 가능성과 결합하여 관리 비용이 더 커질 수 있다.", "segment": "seg_9thwh8r7nrne2pv5"}], "figures": [{"text": "표: 2025년 실적과 2026년 전망의 매출액, 영업이익률, 분기 견인·보관 비용을 비교한다.", "segments": ["seg_s5wjwbvpeg6ded01"]}], "findings": [{"text": "투자의견은 중립, 12개월 목표주가는 39,000원이다.", "segments": ["seg_6chzdw5v7r7dgwhc"]}, {"text": "가람시 공유 전동킥보드 시장 1위 사업자이나 견인 비용 증가가 실적 부담이다.", "segments": ["seg_6chzdw5v7r7dgwhc"]}, {"text": "2026년 매출액 1,745억원(전년 대비 9% 증가), 영업이익률 7.8%로 전망한다.", "segments": ["seg_s5wjwbvpeg6ded01"]}, {"text": "거치대 제품 RoveDock이 7월 출시되나 반납 비율이 자리 잡기까지 시간이 걸린다.", "segments": ["seg_dkrmak9qzff7a1x1"]}, {"text": "가람시가 견인 유예시간을 줄이거나 보관료를 올리면 비용이 더 늘어날 수 있다.", "segments": ["seg_dkrmak9qzff7a1x1"]}, {"text": "동부구처럼 구 단위 세칙이 늘어나면 운영 기준이 달라져 관리 비용이 커진다.", "segments": ["seg_9thwh8r7nrne2pv5"]}]}, "segments": ["seg_c78f6vm3mmshd001", "seg_6chzdw5v7r7dgwhc", "seg_s5wjwbvpeg6ded01", "seg_dkrmak9qzff7a1x1", "seg_9thwh8r7nrne2pv5"]}]', '{"read": 1, "aside": {"claimed": 1, "confirmed": 1}, "pages": null, "terms": 0, "reused": 0, "windows": 1, "segments": 5, "read_tokens": 326, "dependencies": 3, "aside_checked": "1"}', '2026-12-14 05:14:45.970169+00'),
	('ver_pg8x2vax93xnp49z', 'doc_7kz8b5wtbpt56hs3', '2026-12-08.2', 'done', NULL, '{"about": [{"text": "이 자료는 2026년 4월 30일 발행한 ''가람 모빌리티 소식 제1호''의 ''3월 견인 실적''에 있는 숫자 오류를 바로잡기 위한 정정 안내문이다.", "segments": ["seg_x2dbktrnf4khrdad"]}], "aside": [], "dates": [{"text": "정정 안내 작성일: 2026년 5월 8일", "segments": ["seg_x2dbktrnf4khrdad"]}, {"text": "원본 발행일: 2026년 4월 30일", "segments": ["seg_x2dbktrnf4khrdad"]}], "parts": [{"role": "이 부분은 정정 안내의 전체 내용으로, 발행 정보, 정정 사유, 정정 전후의 숫자, 오류 원인을 한 문단에 담고 있다.", "segments": ["seg_x2dbktrnf4khrdad"]}], "scope": [{"text": "이 정정 안내는 ''가람 모빌리티 소식 제1호''의 ''3월 견인 실적'' 부분에만 적용되며, 다른 내용은 바뀌지 않는다.", "segments": ["seg_x2dbktrnf4khrdad"]}], "terms": [], "depends": [], "figures": [], "findings": [{"text": "정정 전 숫자는 1,284건, 정정 후 숫자는 1,248건이며, 차이는 36건이다.", "segments": ["seg_x2dbktrnf4khrdad"]}, {"text": "오류 원인은 집계 과정에서 같은 기기를 두 번 센 데 있다.", "segments": ["seg_x2dbktrnf4khrdad"]}]}', '[{"memo": {"about": [{"text": "이 자료는 2026년 4월 30일 발행한 ''가람 모빌리티 소식 제1호''의 ''3월 견인 실적''에 있는 숫자 오류를 바로잡기 위한 정정 안내문이다.", "segments": ["seg_x2dbktrnf4khrdad"]}], "aside": [{"text": "이 안내문은 KiWi 시연용으로 지어낸 가상 문서임을 밝히는 문구", "segments": ["seg_x2dbktrnf4khrdad"]}], "dates": [{"text": "정정 안내 작성일: 2026년 5월 8일", "segments": ["seg_x2dbktrnf4khrdad"]}, {"text": "원본 발행일: 2026년 4월 30일", "segments": ["seg_x2dbktrnf4khrdad"]}], "parts": [{"role": "이 부분은 정정 안내의 전체 내용으로, 발행 정보, 정정 사유, 정정 전후의 숫자, 오류 원인을 한 문단에 담고 있다.", "segments": ["seg_x2dbktrnf4khrdad"]}], "scope": [{"text": "이 정정 안내는 ''가람 모빌리티 소식 제1호''의 ''3월 견인 실적'' 부분에만 적용되며, 다른 내용은 바뀌지 않는다.", "segments": ["seg_x2dbktrnf4khrdad"]}], "terms": [], "depends": [], "figures": [], "findings": [{"text": "정정 전 숫자는 1,284건, 정정 후 숫자는 1,248건이며, 차이는 36건이다.", "segments": ["seg_x2dbktrnf4khrdad"]}, {"text": "오류 원인은 집계 과정에서 같은 기기를 두 번 센 데 있다.", "segments": ["seg_x2dbktrnf4khrdad"]}]}, "segments": ["seg_x2dbktrnf4khrdad"]}]', '{"read": 1, "aside": {"claimed": 1, "confirmed": 0}, "pages": null, "terms": 0, "reused": 0, "windows": 1, "segments": 1, "read_tokens": 156, "dependencies": 0, "aside_checked": "1"}', '2026-12-14 05:14:48.25076+00'),
	('ver_9zxm19ead9qazv9p', 'doc_bez6fy5a3944bp5f', '2026-12-08.2', 'done', NULL, '{"about": [{"text": "가람시 교통정책과가 발행하는 소식지로, 공유 전동킥보드 관련 정책과 소식을 전한다.", "segments": ["seg_pwp312meq3hfrvzp"]}], "aside": [{"text": "소식지의 표지로, 발행처, 발행일, 가상 문서임을 밝힌다.", "segments": ["seg_pwp312meq3hfrvzp"]}], "dates": [{"text": "발행일: 2026년 6월 30일", "segments": ["seg_pwp312meq3hfrvzp"]}, {"text": "동부구 세칙 시행일: 2026년 6월 1일", "segments": ["seg_20q64xk9zmvy35mj"]}, {"text": "물빛천 산책로 즉시 견인 시행일: 2026년 7월 1일", "segments": ["seg_73pjhhswq19579p5"]}, {"text": "거치대 설치 시작일: 2026년 7월 1일", "segments": ["seg_wgy927ez2293eg56"]}], "parts": [{"role": "소식지의 표지와 발행 정보를 제공한다.", "segments": ["seg_pwp312meq3hfrvzp"]}, {"role": "동부구의 공유 전동킥보드 주차 관련 세칙과 특별 구역의 견인 규정을 소개한다.", "segments": ["seg_20q64xk9zmvy35mj", "seg_73pjhhswq19579p5"]}, {"role": "가람시 전체의 2분기 견인 실적을 보고한다.", "segments": ["seg_qmzn0ht8d1bxqy7f"]}, {"role": "동부구 지하철역 주변 거치대 설치 계획을 알린다.", "segments": ["seg_wgy927ez2293eg56"]}, {"role": "다음 호에서 다룰 내용을 예고한다.", "segments": ["seg_8bj8p0m9heqsxw81"]}], "scope": [{"text": "가람시 동부구의 공유 전동킥보드 주차 운영 세칙 시행, 물빛천 산책로 즉시 견인, 2분기 견인 실적, 거치대 설치 계획을 다룬다.", "segments": ["seg_20q64xk9zmvy35mj", "seg_73pjhhswq19579p5", "seg_qmzn0ht8d1bxqy7f", "seg_wgy927ez2293eg56"]}], "terms": [{"term": "견인 유예시간", "segment": "seg_20q64xk9zmvy35mj"}, {"term": "견인료", "segment": "seg_20q64xk9zmvy35mj"}, {"term": "즉시 견인 구간", "segment": "seg_73pjhhswq19579p5"}, {"term": "RoveDock", "segment": "seg_wgy927ez2293eg56"}], "depends": [{"on": "seg_pwp312meq3hfrvzp", "kind": "definition", "note": "소식지의 발행처와 성격을 알려주는 표지 정보에 기대어 이 소식이 가상 문서임을 이해할 수 있다.", "segment": "seg_20q64xk9zmvy35mj"}, {"on": "seg_20q64xk9zmvy35mj", "kind": "exception", "note": "물빛천 산책로는 동부구 안에 있지만, 즉시 견인 구간으로 지정되어 일반 동부구 규정(120분 유예)의 예외가 된다.", "segment": "seg_73pjhhswq19579p5"}, {"on": "seg_pwp312meq3hfrvzp", "kind": "condition", "note": "2분기 견인 실적은 소식지 발행일(2026년 6월 30일) 기준으로 최근 분기 데이터임을 알 수 있다.", "segment": "seg_qmzn0ht8d1bxqy7f"}, {"on": "seg_pwp312meq3hfrvzp", "kind": "condition", "note": "거치대 설치 계획은 소식지 발행일(2026년 6월 30일) 이후인 7월 1일부터 시작됨을 알 수 있다.", "segment": "seg_wgy927ez2293eg56"}, {"on": "seg_wgy927ez2293eg56", "kind": "reference", "note": "다음 호 예고는 거치대 설치 뒤 달라진 주차 실태를 소개하겠다고 하여, [5]의 거치대 설치 계획을 참조한다.", "segment": "seg_8bj8p0m9heqsxw81"}], "figures": [{"text": "견인 실적 3,906건은 2분기(4~6월) 가람시 전체의 공유 전동킥보드 견인 건수를 보여준다.", "segments": ["seg_qmzn0ht8d1bxqy7f"]}], "findings": [{"text": "동부구 안에서는 견인 유예시간이 120분이고, 견인료는 1건에 25,000원이다.", "segments": ["seg_20q64xk9zmvy35mj"]}, {"text": "동부구 밖에서는 시 규정이 그대로 적용된다.", "segments": ["seg_20q64xk9zmvy35mj"]}, {"text": "물빛천 산책로는 2026년 7월 1일부터 즉시 견인 구간으로 지정되어 유예시간 없이 견인된다.", "segments": ["seg_73pjhhswq19579p5"]}, {"text": "2026년 4월부터 6월까지 가람시 전체에서 견인된 공유 전동킥보드는 3,906건이다.", "segments": ["seg_qmzn0ht8d1bxqy7f"]}, {"text": "퀼론모빌리티가 2026년 7월 1일부터 동부구 지하철역 주변에 거치대 RoveDock 40대를 설치한다.", "segments": ["seg_wgy927ez2293eg56"]}]}', '[{"memo": {"about": [{"text": "가람시 교통정책과가 발행하는 소식지로, 공유 전동킥보드 관련 정책과 소식을 전한다.", "segments": ["seg_pwp312meq3hfrvzp"]}], "aside": [{"text": "소식지의 표지로, 발행처, 발행일, 가상 문서임을 밝힌다.", "segments": ["seg_pwp312meq3hfrvzp"]}], "dates": [{"text": "발행일: 2026년 6월 30일", "segments": ["seg_pwp312meq3hfrvzp"]}, {"text": "동부구 세칙 시행일: 2026년 6월 1일", "segments": ["seg_20q64xk9zmvy35mj"]}, {"text": "물빛천 산책로 즉시 견인 시행일: 2026년 7월 1일", "segments": ["seg_73pjhhswq19579p5"]}, {"text": "거치대 설치 시작일: 2026년 7월 1일", "segments": ["seg_wgy927ez2293eg56"]}], "parts": [{"role": "소식지의 표지와 발행 정보를 제공한다.", "segments": ["seg_pwp312meq3hfrvzp"]}, {"role": "동부구의 공유 전동킥보드 주차 관련 세칙과 특별 구역의 견인 규정을 소개한다.", "segments": ["seg_20q64xk9zmvy35mj", "seg_73pjhhswq19579p5"]}, {"role": "가람시 전체의 2분기 견인 실적을 보고한다.", "segments": ["seg_qmzn0ht8d1bxqy7f"]}, {"role": "동부구 지하철역 주변 거치대 설치 계획을 알린다.", "segments": ["seg_wgy927ez2293eg56"]}, {"role": "다음 호에서 다룰 내용을 예고한다.", "segments": ["seg_8bj8p0m9heqsxw81"]}], "scope": [{"text": "가람시 동부구의 공유 전동킥보드 주차 운영 세칙 시행, 물빛천 산책로 즉시 견인, 2분기 견인 실적, 거치대 설치 계획을 다룬다.", "segments": ["seg_20q64xk9zmvy35mj", "seg_73pjhhswq19579p5", "seg_qmzn0ht8d1bxqy7f", "seg_wgy927ez2293eg56"]}], "terms": [{"term": "견인 유예시간", "segment": "seg_20q64xk9zmvy35mj"}, {"term": "견인료", "segment": "seg_20q64xk9zmvy35mj"}, {"term": "즉시 견인 구간", "segment": "seg_73pjhhswq19579p5"}, {"term": "RoveDock", "segment": "seg_wgy927ez2293eg56"}], "depends": [{"on": "seg_pwp312meq3hfrvzp", "kind": "definition", "note": "소식지의 발행처와 성격을 알려주는 표지 정보에 기대어 이 소식이 가상 문서임을 이해할 수 있다.", "segment": "seg_20q64xk9zmvy35mj"}, {"on": "seg_pwp312meq3hfrvzp", "kind": "condition", "note": "동부구 세칙 시행 내용은 소식지의 발행일(2026년 6월 30일) 기준으로 이미 시행 중임을 알 수 있다.", "segment": "seg_20q64xk9zmvy35mj"}, {"on": "seg_20q64xk9zmvy35mj", "kind": "exception", "note": "물빛천 산책로는 동부구 안에 있지만, 즉시 견인 구간으로 지정되어 일반 동부구 규정(120분 유예)의 예외가 된다.", "segment": "seg_73pjhhswq19579p5"}, {"on": "seg_pwp312meq3hfrvzp", "kind": "condition", "note": "2분기 견인 실적은 소식지 발행일(2026년 6월 30일) 기준으로 최근 분기 데이터임을 알 수 있다.", "segment": "seg_qmzn0ht8d1bxqy7f"}, {"on": "seg_pwp312meq3hfrvzp", "kind": "condition", "note": "거치대 설치 계획은 소식지 발행일(2026년 6월 30일) 이후인 7월 1일부터 시작됨을 알 수 있다.", "segment": "seg_wgy927ez2293eg56"}, {"on": "seg_wgy927ez2293eg56", "kind": "reference", "note": "다음 호 예고는 거치대 설치 뒤 달라진 주차 실태를 소개하겠다고 하여, [5]의 거치대 설치 계획을 참조한다.", "segment": "seg_8bj8p0m9heqsxw81"}], "figures": [{"text": "견인 실적 3,906건은 2분기(4~6월) 가람시 전체의 공유 전동킥보드 견인 건수를 보여준다.", "segments": ["seg_qmzn0ht8d1bxqy7f"]}], "findings": [{"text": "동부구 안에서는 견인 유예시간이 120분이고, 견인료는 1건에 25,000원이다.", "segments": ["seg_20q64xk9zmvy35mj"]}, {"text": "동부구 밖에서는 시 규정이 그대로 적용된다.", "segments": ["seg_20q64xk9zmvy35mj"]}, {"text": "물빛천 산책로는 2026년 7월 1일부터 즉시 견인 구간으로 지정되어 유예시간 없이 견인된다.", "segments": ["seg_73pjhhswq19579p5"]}, {"text": "2026년 4월부터 6월까지 가람시 전체에서 견인된 공유 전동킥보드는 3,906건이다.", "segments": ["seg_qmzn0ht8d1bxqy7f"]}, {"text": "퀼론모빌리티가 2026년 7월 1일부터 동부구 지하철역 주변에 거치대 RoveDock 40대를 설치한다.", "segments": ["seg_wgy927ez2293eg56"]}]}, "segments": ["seg_pwp312meq3hfrvzp", "seg_20q64xk9zmvy35mj", "seg_73pjhhswq19579p5", "seg_qmzn0ht8d1bxqy7f", "seg_wgy927ez2293eg56", "seg_8bj8p0m9heqsxw81"]}]', '{"read": 1, "aside": {"claimed": 1, "confirmed": 1}, "pages": null, "terms": 4, "reused": 0, "windows": 1, "segments": 6, "read_tokens": 268, "dependencies": 5, "aside_checked": "1"}', '2026-12-14 05:14:57.15723+00'),
	('ver_s25ategsea6jj4n5', 'doc_x1bym0n10r8zqck4', '2026-12-08.2', 'done', NULL, '{"about": [{"text": "Quillon Mobility Co., Ltd.가 2026년 상반기 실적을 주주에게 보고하는 문서이다.", "segments": ["seg_ega22kmbqqhrrpv3"]}], "aside": [{"text": "문서가 KiWi 데모 코퍼스를 위해 작성된 가상의 문서임을 밝히는 면책 문구이다.", "segments": ["seg_ega22kmbqqhrrpv3"]}], "dates": [{"text": "보고서 작성일: 2026년 8월 14일", "segments": ["seg_ega22kmbqqhrrpv3"]}, {"text": "보고 대상 기간: 2026년 상반기(1월~6월)", "segments": ["seg_w0ntepqz39xk08r4", "seg_h4e64c3t1s41de6b", "seg_wnk72ntc4ph1cyac"]}, {"text": "견인 유예 시간 단축 시행일: 2026년 10월 1일", "segments": ["seg_f6sn3v2c8ezz1szt"]}, {"text": "RoveDock 도크 설치 완료 예정일: 2026년 9월 말", "segments": ["seg_f6sn3v2c8ezz1szt"]}], "parts": [{"role": "표지 및 문서 정보를 제공한다.", "segments": ["seg_ega22kmbqqhrrpv3"]}, {"role": "지역별 매출과 영업이익을 분석한다.", "segments": ["seg_w0ntepqz39xk08r4"]}, {"role": "견인 및 보관 비용의 추이를 제시한다.", "segments": ["seg_h4e64c3t1s41de6b"]}, {"role": "차량 대수, 이용 횟수, 배터리 교체 횟수 등 운용 지표를 보여준다.", "segments": ["seg_wnk72ntc4ph1cyac"]}, {"role": "규제 변경에 따른 전망과 대응 계획을 설명한다.", "segments": ["seg_f6sn3v2c8ezz1szt"]}], "scope": [{"text": "2026년 상반기(1월~6월)의 영업 실적, 차량 운용, 견인·보관 비용, 향후 전망을 다룬다.", "segments": ["seg_w0ntepqz39xk08r4", "seg_h4e64c3t1s41de6b", "seg_wnk72ntc4ph1cyac", "seg_f6sn3v2c8ezz1szt"]}], "terms": [], "depends": [{"on": "seg_h4e64c3t1s41de6b", "kind": "reference", "note": "지역별 영업이익에는 본사 비용이 배분되어 있으며, 서부구의 손실에는 5월 강변 구역 스쿠터 이동 비용이 포함되었다는 주석이 있다.", "segment": "seg_w0ntepqz39xk08r4"}, {"on": "seg_f6sn3v2c8ezz1szt", "kind": "condition", "note": "견인 및 보관 비용은 현재 규정(유예 50분)을 기준으로 한 것이며, 10월 이후 규정 변경으로 비용이 달라질 수 있다.", "segment": "seg_h4e64c3t1s41de6b"}, {"on": "seg_w0ntepqz39xk08r4", "kind": "support", "note": "차량 운용 지표(이용 횟수 등)는 지역별 매출 분석의 기초 자료가 된다.", "segment": "seg_wnk72ntc4ph1cyac"}, {"on": "seg_h4e64c3t1s41de6b", "kind": "reference", "note": "전망에서 언급된 견인·보관 비용 증가는 2장의 현재 비용 데이터를 기준으로 예측한 것이다.", "segment": "seg_f6sn3v2c8ezz1szt"}], "figures": [{"text": "지역별 매출, 영업이익, 마진을 표로 보여준다.", "segments": ["seg_w0ntepqz39xk08r4"]}, {"text": "분기별 견인 대수, 견인료, 보관료, 합계를 표로 보여준다.", "segments": ["seg_h4e64c3t1s41de6b"]}, {"text": "활성 스쿠터 수, 이용 횟수, 스쿠터당 일일 이용 횟수, 일일 배터리 교체 횟수를 전년 동기와 비교한 표를 보여준다.", "segments": ["seg_wnk72ntc4ph1cyac"]}], "findings": [{"text": "2026년 상반기 매출은 830억 9천만 원으로 전년 동기 대비 3.9% 증가했다.", "segments": ["seg_w0ntepqz39xk08r4"]}, {"text": "서부구는 영업손실을 기록했고, 동부구와 도심은 성장했다.", "segments": ["seg_w0ntepqz39xk08r4"]}, {"text": "견인 및 보관 비용은 반기 동안 2억 2,750만 원이 발생했다.", "segments": ["seg_h4e64c3t1s41de6b"]}, {"text": "2026년 10월 1일부터 견인 유예 시간이 50분에서 35분으로 단축된다.", "segments": ["seg_f6sn3v2c8ezz1szt"]}, {"text": "Quillon은 4분기에 견인·보관 비용이 증가할 것으로 예상하고, 9월 말까지 동부구에 RoveDock 도크 40개를 설치할 계획이다.", "segments": ["seg_f6sn3v2c8ezz1szt"]}]}', '[{"memo": {"about": [{"text": "Quillon Mobility Co., Ltd.가 2026년 상반기 실적을 주주에게 보고하는 문서이다.", "segments": ["seg_ega22kmbqqhrrpv3"]}], "aside": [{"text": "문서가 KiWi 데모 코퍼스를 위해 작성된 가상의 문서임을 밝히는 면책 문구이다.", "segments": ["seg_ega22kmbqqhrrpv3"]}, {"text": "페이지 번호와 회사명이 포함된 바닥글이다.", "segments": ["seg_h4e64c3t1s41de6b", "seg_f6sn3v2c8ezz1szt"]}], "dates": [{"text": "보고서 작성일: 2026년 8월 14일", "segments": ["seg_ega22kmbqqhrrpv3"]}, {"text": "보고 대상 기간: 2026년 상반기(1월~6월)", "segments": ["seg_w0ntepqz39xk08r4", "seg_h4e64c3t1s41de6b", "seg_wnk72ntc4ph1cyac"]}, {"text": "견인 유예 시간 단축 시행일: 2026년 10월 1일", "segments": ["seg_f6sn3v2c8ezz1szt"]}, {"text": "RoveDock 도크 설치 완료 예정일: 2026년 9월 말", "segments": ["seg_f6sn3v2c8ezz1szt"]}], "parts": [{"role": "표지 및 문서 정보를 제공한다.", "segments": ["seg_ega22kmbqqhrrpv3"]}, {"role": "지역별 매출과 영업이익을 분석한다.", "segments": ["seg_w0ntepqz39xk08r4"]}, {"role": "견인 및 보관 비용의 추이를 제시한다.", "segments": ["seg_h4e64c3t1s41de6b"]}, {"role": "차량 대수, 이용 횟수, 배터리 교체 횟수 등 운용 지표를 보여준다.", "segments": ["seg_wnk72ntc4ph1cyac"]}, {"role": "규제 변경에 따른 전망과 대응 계획을 설명한다.", "segments": ["seg_f6sn3v2c8ezz1szt"]}], "scope": [{"text": "2026년 상반기(1월~6월)의 영업 실적, 차량 운용, 견인·보관 비용, 향후 전망을 다룬다.", "segments": ["seg_w0ntepqz39xk08r4", "seg_h4e64c3t1s41de6b", "seg_wnk72ntc4ph1cyac", "seg_f6sn3v2c8ezz1szt"]}], "terms": [], "depends": [{"on": "seg_h4e64c3t1s41de6b", "kind": "reference", "note": "지역별 영업이익에는 본사 비용이 배분되어 있으며, 서부구의 손실에는 5월 강변 구역 스쿠터 이동 비용이 포함되었다는 주석이 있다.", "segment": "seg_w0ntepqz39xk08r4"}, {"on": "seg_f6sn3v2c8ezz1szt", "kind": "condition", "note": "견인 및 보관 비용은 현재 규정(유예 50분)을 기준으로 한 것이며, 10월 이후 규정 변경으로 비용이 달라질 수 있다.", "segment": "seg_h4e64c3t1s41de6b"}, {"on": "seg_w0ntepqz39xk08r4", "kind": "support", "note": "차량 운용 지표(이용 횟수 등)는 지역별 매출 분석의 기초 자료가 된다.", "segment": "seg_wnk72ntc4ph1cyac"}, {"on": "seg_h4e64c3t1s41de6b", "kind": "reference", "note": "전망에서 언급된 견인·보관 비용 증가는 2장의 현재 비용 데이터를 기준으로 예측한 것이다.", "segment": "seg_f6sn3v2c8ezz1szt"}], "figures": [{"text": "지역별 매출, 영업이익, 마진을 표로 보여준다.", "segments": ["seg_w0ntepqz39xk08r4"]}, {"text": "분기별 견인 대수, 견인료, 보관료, 합계를 표로 보여준다.", "segments": ["seg_h4e64c3t1s41de6b"]}, {"text": "활성 스쿠터 수, 이용 횟수, 스쿠터당 일일 이용 횟수, 일일 배터리 교체 횟수를 전년 동기와 비교한 표를 보여준다.", "segments": ["seg_wnk72ntc4ph1cyac"]}], "findings": [{"text": "2026년 상반기 매출은 830억 9천만 원으로 전년 동기 대비 3.9% 증가했다.", "segments": ["seg_w0ntepqz39xk08r4"]}, {"text": "서부구는 영업손실을 기록했고, 동부구와 도심은 성장했다.", "segments": ["seg_w0ntepqz39xk08r4"]}, {"text": "견인 및 보관 비용은 반기 동안 2억 2,750만 원이 발생했다.", "segments": ["seg_h4e64c3t1s41de6b"]}, {"text": "2026년 10월 1일부터 견인 유예 시간이 50분에서 35분으로 단축된다.", "segments": ["seg_f6sn3v2c8ezz1szt"]}, {"text": "Quillon은 4분기에 견인·보관 비용이 증가할 것으로 예상하고, 9월 말까지 동부구에 RoveDock 도크 40개를 설치할 계획이다.", "segments": ["seg_f6sn3v2c8ezz1szt"]}]}, "segments": ["seg_ega22kmbqqhrrpv3", "seg_w0ntepqz39xk08r4", "seg_h4e64c3t1s41de6b", "seg_wnk72ntc4ph1cyac", "seg_f6sn3v2c8ezz1szt"]}]', '{"read": 1, "aside": {"claimed": 3, "confirmed": 1}, "pages": 2, "terms": 0, "reused": 0, "windows": 1, "segments": 5, "read_tokens": 576, "dependencies": 4, "aside_checked": "1"}', '2026-12-14 05:14:57.920874+00'),
	('ver_v5ffjf621v8mkbbn', 'doc_jv9tx13jbjwsbka0', '2026-12-08.2', 'done', NULL, '{"about": [{"text": "이 자료는 가람 도시 이동성 연구소가 2026년 2월 10일에 발행한 워킹 노트로, 전동 킥보드 도킹 지점 설치 전후의 주차 준수율 변화를 관찰한 연구 보고서이다.", "segments": ["seg_yy55wnfr2kt9j6t5"]}], "aside": [{"text": "표지에 포함된 면책 문구: 이 문서는 KiWi 데모 코퍼스를 위해 작성된 가상의 문서이며, 연구소, 도시, 시범 구역은 실제가 아니다.", "segments": ["seg_yy55wnfr2kt9j6t5"]}, {"text": "참고문헌 모두 가상의 문서임을 명시한 문구.", "segments": ["seg_c3kq5dg8js0tys5j"]}], "dates": [{"text": "발행일: 2026년 2월 10일", "segments": ["seg_yy55wnfr2kt9j6t5"]}, {"text": "워킹 노트 번호: 2026-03", "segments": ["seg_yy55wnfr2kt9j6t5"]}], "parts": [{"role": "표지와 초록으로, 연구의 제목, 발행 기관, 날짜, 요약을 제공한다.", "segments": ["seg_yy55wnfr2kt9j6t5"]}, {"role": "서론으로, 연구 배경과 질문을 제시한다.", "segments": ["seg_t9va29t3wsd4jsyp"]}, {"role": "데이터와 방법을 설명하며, 조사 절차와 준수 기준을 정의한다.", "segments": ["seg_6ktz82938s686rcs"]}, {"role": "결과를 표와 함께 제시한다.", "segments": ["seg_6a7b4kpm6sm566jv"]}, {"role": "논의로, 결과의 함의와 정책 제안을 다룬다.", "segments": ["seg_0ac4nne607y2b3gn"]}, {"role": "한계와 참고문헌을 제시한다.", "segments": ["seg_c3kq5dg8js0tys5j"]}], "scope": [{"text": "가람시의 시범 구역 내 6개 도킹 지점을 대상으로 하며, 주로 주거 지역에 한정된다. 업무 지구는 포함되지 않는다.", "segments": ["seg_c3kq5dg8js0tys5j"]}], "terms": [{"term": "compliant", "segment": "seg_6ktz82938s686rcs"}], "depends": [{"on": "seg_c3kq5dg8js0tys5j", "kind": "reference", "note": "준수 기준은 참고문헌 [3]의 도시 초안 규정에 정의된 구역을 따른다.", "segment": "seg_6ktz82938s686rcs"}, {"on": "seg_c3kq5dg8js0tys5j", "kind": "support", "note": "이전 조사 결과와 견인 비용 데이터를 각각 참고문헌 [1]과 [2]에 의존한다.", "segment": "seg_0ac4nne607y2b3gn"}], "figures": [{"text": "표는 거리대별 도킹 지점 설치 전후의 주차 준수율과 관찰된 킥보드 수를 보여준다.", "segments": ["seg_6a7b4kpm6sm566jv"]}], "findings": [{"text": "도킹 지점에서 300m 이내에서 주차 준수율이 71.2%에서 88.6%로 증가했다.", "segments": ["seg_6a7b4kpm6sm566jv"]}, {"text": "300~600m 구간에서는 준수율이 70.5%에서 76.9%로 약간 증가했으며, 600m 초과 구간에서는 유의미한 변화가 없었다.", "segments": ["seg_6a7b4kpm6sm566jv"]}, {"text": "도킹 지점은 주차 규칙을 대체할 수 없으며, 민원이 집중되는 곳에 배치하는 것이 효과적이다.", "segments": ["seg_0ac4nne607y2b3gn"]}]}', '[{"memo": {"about": [{"text": "이 자료는 가람 도시 이동성 연구소가 2026년 2월 10일에 발행한 워킹 노트로, 전동 킥보드 도킹 지점 설치 전후의 주차 준수율 변화를 관찰한 연구 보고서이다.", "segments": ["seg_yy55wnfr2kt9j6t5"]}], "aside": [{"text": "표지에 포함된 면책 문구: 이 문서는 KiWi 데모 코퍼스를 위해 작성된 가상의 문서이며, 연구소, 도시, 시범 구역은 실제가 아니다.", "segments": ["seg_yy55wnfr2kt9j6t5"]}, {"text": "참고문헌 모두 가상의 문서임을 명시한 문구.", "segments": ["seg_c3kq5dg8js0tys5j"]}], "dates": [{"text": "발행일: 2026년 2월 10일", "segments": ["seg_yy55wnfr2kt9j6t5"]}, {"text": "워킹 노트 번호: 2026-03", "segments": ["seg_yy55wnfr2kt9j6t5"]}], "parts": [{"role": "표지와 초록으로, 연구의 제목, 발행 기관, 날짜, 요약을 제공한다.", "segments": ["seg_yy55wnfr2kt9j6t5"]}, {"role": "서론으로, 연구 배경과 질문을 제시한다.", "segments": ["seg_t9va29t3wsd4jsyp"]}, {"role": "데이터와 방법을 설명하며, 조사 절차와 준수 기준을 정의한다.", "segments": ["seg_6ktz82938s686rcs"]}, {"role": "결과를 표와 함께 제시한다.", "segments": ["seg_6a7b4kpm6sm566jv"]}, {"role": "논의로, 결과의 함의와 정책 제안을 다룬다.", "segments": ["seg_0ac4nne607y2b3gn"]}, {"role": "한계와 참고문헌을 제시한다.", "segments": ["seg_c3kq5dg8js0tys5j"]}], "scope": [{"text": "가람시의 시범 구역 내 6개 도킹 지점을 대상으로 하며, 주로 주거 지역에 한정된다. 업무 지구는 포함되지 않는다.", "segments": ["seg_c3kq5dg8js0tys5j"]}], "terms": [{"term": "compliant", "segment": "seg_6ktz82938s686rcs"}], "depends": [{"on": "seg_c3kq5dg8js0tys5j", "kind": "reference", "note": "준수 기준은 참고문헌 [3]의 도시 초안 규정에 정의된 구역을 따른다.", "segment": "seg_6ktz82938s686rcs"}, {"on": "seg_c3kq5dg8js0tys5j", "kind": "support", "note": "이전 조사 결과와 견인 비용 데이터를 각각 참고문헌 [1]과 [2]에 의존한다.", "segment": "seg_0ac4nne607y2b3gn"}], "figures": [{"text": "표는 거리대별 도킹 지점 설치 전후의 주차 준수율과 관찰된 킥보드 수를 보여준다.", "segments": ["seg_6a7b4kpm6sm566jv"]}], "findings": [{"text": "도킹 지점에서 300m 이내에서 주차 준수율이 71.2%에서 88.6%로 증가했다.", "segments": ["seg_6a7b4kpm6sm566jv"]}, {"text": "300~600m 구간에서는 준수율이 70.5%에서 76.9%로 약간 증가했으며, 600m 초과 구간에서는 유의미한 변화가 없었다.", "segments": ["seg_6a7b4kpm6sm566jv"]}, {"text": "도킹 지점은 주차 규칙을 대체할 수 없으며, 민원이 집중되는 곳에 배치하는 것이 효과적이다.", "segments": ["seg_0ac4nne607y2b3gn"]}]}, "segments": ["seg_yy55wnfr2kt9j6t5", "seg_t9va29t3wsd4jsyp", "seg_6ktz82938s686rcs", "seg_6a7b4kpm6sm566jv", "seg_0ac4nne607y2b3gn", "seg_c3kq5dg8js0tys5j"]}]', '{"read": 1, "aside": {"claimed": 2, "confirmed": 2}, "pages": 2, "terms": 1, "reused": 0, "windows": 1, "segments": 6, "read_tokens": 1093, "dependencies": 2, "aside_checked": "1"}', '2026-12-14 05:14:59.492929+00'),
	('ver_qf5y1y3r5hnjz937', 'doc_s97s779x4b3mngwf', '2026-12-08.2', 'done', NULL, '{"about": [{"text": "거치대 설치가 공유 전동킥보드의 주차 준수율에 미치는 영향을 거리별로 분석한 연구 노트", "segments": ["seg_2sg0f03d5aa3vh7x", "seg_8sswt7qv8t8k4f3w", "seg_ft17bz6tba9ch3jz"]}], "aside": [{"text": "표지이면서 가상 문서임을 밝히는 면책 문구", "segments": ["seg_2sg0f03d5aa3vh7x"]}, {"text": "참고문헌 목록에 모든 참고문헌이 가상임을 재차 밝힘", "segments": ["seg_wxpvpny7hf6xk72v"]}], "dates": [{"text": "발행일: 2026년 2월 10일", "segments": ["seg_2sg0f03d5aa3vh7x"]}, {"text": "조사 기간: 거치대 개통 전 7일, 개통 후 7일, 총 14일", "segments": ["seg_e68knmvrrrkkdqgz"]}], "parts": [{"role": "표지 및 면책 문구: 문서의 제목, 작성 기관, 발행일, 번역 정보, 가상 문서임을 밝힘", "segments": ["seg_2sg0f03d5aa3vh7x"]}, {"role": "초록: 연구의 목적, 방법, 주요 결과를 요약", "segments": ["seg_8sswt7qv8t8k4f3w"]}, {"role": "머리말: 연구 배경과 연구 질문 제시", "segments": ["seg_ft17bz6tba9ch3jz"]}, {"role": "자료와 방법: 조사 기간, 경로, 준수 기준, 관찰 대수 설명", "segments": ["seg_e68knmvrrrkkdqgz"]}, {"role": "결과: 거리별 준수율 변화를 표와 함께 제시", "segments": ["seg_fmynr9zg06qahmxt"]}, {"role": "논의: 결과의 해석과 정책적 시사점", "segments": ["seg_yb598zsszr7frwnd"]}, {"role": "한계: 연구의 방법론적 한계와 일반화 가능성", "segments": ["seg_xrz7s6qfabvsabbc"]}, {"role": "참고문헌: 인용된 자료 목록", "segments": ["seg_wxpvpny7hf6xk72v"]}], "scope": [{"text": "가람시 시범 지역에 설치된 거치대 여섯 곳을 대상으로 하며, 주로 주거 지역에서 관찰함", "segments": ["seg_8sswt7qv8t8k4f3w", "seg_xrz7s6qfabvsabbc"]}, {"text": "업무 지구는 포함되지 않음", "segments": ["seg_xrz7s6qfabvsabbc"]}], "terms": [{"term": "준수", "segment": "seg_e68knmvrrrkkdqgz"}], "depends": [{"on": "seg_wxpvpny7hf6xk72v", "kind": "reference", "note": "준수 기준이 되는 ''시 규정 초안''은 참고문헌 [3]에 해당", "segment": "seg_e68knmvrrrkkdqgz"}, {"on": "seg_wxpvpny7hf6xk72v", "kind": "support", "note": "앞선 조사 결과[1]와 견인 비용 자료[2]를 인용하여 논의를 뒷받침", "segment": "seg_yb598zsszr7frwnd"}], "figures": [{"text": "거리별 준수율 표: 0~300m, 300~600m, 600m 초과 구간의 개통 전후 준수율과 개통 후 관찰 대수", "segments": ["seg_fmynr9zg06qahmxt"]}], "findings": [{"text": "거치대에서 300m 이내에서 준수율이 71.2%에서 88.6%로 상승", "segments": ["seg_8sswt7qv8t8k4f3w", "seg_fmynr9zg06qahmxt"]}, {"text": "거치대에서 600m 초과 지역에서는 준수율 변화가 거의 없음(69.8%→71.5%)", "segments": ["seg_8sswt7qv8t8k4f3w", "seg_fmynr9zg06qahmxt"]}, {"text": "거치대는 주차 규정을 대신하지 못하며, 민원이 많은 지하철역 출구와 버스정류장에 설치할 때 효과가 큼", "segments": ["seg_yb598zsszr7frwnd"]}]}', '[{"memo": {"about": [{"text": "거치대 설치가 공유 전동킥보드의 주차 준수율에 미치는 영향을 거리별로 분석한 연구 노트", "segments": ["seg_2sg0f03d5aa3vh7x", "seg_8sswt7qv8t8k4f3w", "seg_ft17bz6tba9ch3jz"]}], "aside": [{"text": "표지이면서 가상 문서임을 밝히는 면책 문구", "segments": ["seg_2sg0f03d5aa3vh7x"]}, {"text": "참고문헌 목록에 모든 참고문헌이 가상임을 재차 밝힘", "segments": ["seg_wxpvpny7hf6xk72v"]}], "dates": [{"text": "발행일: 2026년 2월 10일", "segments": ["seg_2sg0f03d5aa3vh7x"]}, {"text": "조사 기간: 거치대 개통 전 7일, 개통 후 7일, 총 14일", "segments": ["seg_e68knmvrrrkkdqgz"]}], "parts": [{"role": "표지 및 면책 문구: 문서의 제목, 작성 기관, 발행일, 번역 정보, 가상 문서임을 밝힘", "segments": ["seg_2sg0f03d5aa3vh7x"]}, {"role": "초록: 연구의 목적, 방법, 주요 결과를 요약", "segments": ["seg_8sswt7qv8t8k4f3w"]}, {"role": "머리말: 연구 배경과 연구 질문 제시", "segments": ["seg_ft17bz6tba9ch3jz"]}, {"role": "자료와 방법: 조사 기간, 경로, 준수 기준, 관찰 대수 설명", "segments": ["seg_e68knmvrrrkkdqgz"]}, {"role": "결과: 거리별 준수율 변화를 표와 함께 제시", "segments": ["seg_fmynr9zg06qahmxt"]}, {"role": "논의: 결과의 해석과 정책적 시사점", "segments": ["seg_yb598zsszr7frwnd"]}, {"role": "한계: 연구의 방법론적 한계와 일반화 가능성", "segments": ["seg_xrz7s6qfabvsabbc"]}, {"role": "참고문헌: 인용된 자료 목록", "segments": ["seg_wxpvpny7hf6xk72v"]}], "scope": [{"text": "가람시 시범 지역에 설치된 거치대 여섯 곳을 대상으로 하며, 주로 주거 지역에서 관찰함", "segments": ["seg_8sswt7qv8t8k4f3w", "seg_xrz7s6qfabvsabbc"]}, {"text": "업무 지구는 포함되지 않음", "segments": ["seg_xrz7s6qfabvsabbc"]}], "terms": [{"term": "준수", "segment": "seg_e68knmvrrrkkdqgz"}], "depends": [{"on": "seg_wxpvpny7hf6xk72v", "kind": "reference", "note": "준수 기준이 되는 ''시 규정 초안''은 참고문헌 [3]에 해당", "segment": "seg_e68knmvrrrkkdqgz"}, {"on": "seg_wxpvpny7hf6xk72v", "kind": "support", "note": "앞선 조사 결과[1]와 견인 비용 자료[2]를 인용하여 논의를 뒷받침", "segment": "seg_yb598zsszr7frwnd"}], "figures": [{"text": "거리별 준수율 표: 0~300m, 300~600m, 600m 초과 구간의 개통 전후 준수율과 개통 후 관찰 대수", "segments": ["seg_fmynr9zg06qahmxt"]}], "findings": [{"text": "거치대에서 300m 이내에서 준수율이 71.2%에서 88.6%로 상승", "segments": ["seg_8sswt7qv8t8k4f3w", "seg_fmynr9zg06qahmxt"]}, {"text": "거치대에서 600m 초과 지역에서는 준수율 변화가 거의 없음(69.8%→71.5%)", "segments": ["seg_8sswt7qv8t8k4f3w", "seg_fmynr9zg06qahmxt"]}, {"text": "거치대는 주차 규정을 대신하지 못하며, 민원이 많은 지하철역 출구와 버스정류장에 설치할 때 효과가 큼", "segments": ["seg_yb598zsszr7frwnd"]}]}, "segments": ["seg_2sg0f03d5aa3vh7x", "seg_8sswt7qv8t8k4f3w", "seg_ft17bz6tba9ch3jz", "seg_e68knmvrrrkkdqgz", "seg_fmynr9zg06qahmxt", "seg_yb598zsszr7frwnd", "seg_xrz7s6qfabvsabbc", "seg_wxpvpny7hf6xk72v"]}]', '{"read": 1, "aside": {"claimed": 2, "confirmed": 2}, "pages": null, "terms": 1, "reused": 0, "windows": 1, "segments": 8, "read_tokens": 806, "dependencies": 2, "aside_checked": "1"}', '2026-12-14 05:14:59.806073+00'),
	('ver_1vhwcv5eeg99kzt9', 'doc_s6vcca1g9k1a5hh7', '2026-12-08.2', 'done', NULL, '{"about": [{"text": "Quillon Mobility의 2026년 6월 30일 기준 분기별 실적 데이터를 표로 제시한다.", "segments": ["seg_hxzg5pqmkjpz7852"]}], "aside": [], "dates": [{"text": "자료 기준 시점은 2026년 6월 30일이다.", "segments": ["seg_hxzg5pqmkjpz7852"]}], "parts": [{"role": "분기별 실적 데이터를 표 형태로 제공한다.", "segments": ["seg_hxzg5pqmkjpz7852"]}], "scope": [{"text": "2025년 3분기부터 2026년 2분기까지의 분기별 실적을 다룬다.", "segments": ["seg_hxzg5pqmkjpz7852"]}], "terms": [], "depends": [], "figures": [{"text": "표는 분기별 매출(백만 원), 라이드 수(천 건), 활성 스쿠터(대), 견인 및 보관료(백만 원)를 보여준다.", "segments": ["seg_hxzg5pqmkjpz7852"]}], "findings": [{"text": "2026년 2분기 매출은 432.1억 원, 라이드 수는 268.8만 건, 활성 스쿠터는 7,400대, 견인 및 보관료는 12.41억 원이다.", "segments": ["seg_hxzg5pqmkjpz7852"]}, {"text": "2025년 3분기부터 2026년 2분기까지 매출, 라이드 수, 활성 스쿠터, 견인 및 보관료가 전반적으로 증가 추세이다.", "segments": ["seg_hxzg5pqmkjpz7852"]}]}', '[{"memo": {"about": [{"text": "Quillon Mobility의 2026년 6월 30일 기준 분기별 실적 데이터를 표로 제시한다.", "segments": ["seg_hxzg5pqmkjpz7852"]}], "aside": [{"text": "자료에 포함된 수치는 KiWi 데모 코퍼스를 위해 작성된 가상의 수치임을 밝힌다.", "segments": ["seg_hxzg5pqmkjpz7852"]}], "dates": [{"text": "자료 기준 시점은 2026년 6월 30일이다.", "segments": ["seg_hxzg5pqmkjpz7852"]}], "parts": [{"role": "분기별 실적 데이터를 표 형태로 제공한다.", "segments": ["seg_hxzg5pqmkjpz7852"]}], "scope": [{"text": "2025년 3분기부터 2026년 2분기까지의 분기별 실적을 다룬다.", "segments": ["seg_hxzg5pqmkjpz7852"]}], "terms": [], "depends": [], "figures": [{"text": "표는 분기별 매출(백만 원), 라이드 수(천 건), 활성 스쿠터(대), 견인 및 보관료(백만 원)를 보여준다.", "segments": ["seg_hxzg5pqmkjpz7852"]}], "findings": [{"text": "2026년 2분기 매출은 432.1억 원, 라이드 수는 268.8만 건, 활성 스쿠터는 7,400대, 견인 및 보관료는 12.41억 원이다.", "segments": ["seg_hxzg5pqmkjpz7852"]}, {"text": "2025년 3분기부터 2026년 2분기까지 매출, 라이드 수, 활성 스쿠터, 견인 및 보관료가 전반적으로 증가 추세이다.", "segments": ["seg_hxzg5pqmkjpz7852"]}]}, "segments": ["seg_hxzg5pqmkjpz7852"]}]', '{"read": 1, "aside": {"claimed": 1, "confirmed": 0}, "pages": 1, "terms": 0, "reused": 0, "windows": 1, "segments": 1, "read_tokens": 117, "dependencies": 0, "aside_checked": "1"}', '2026-12-14 05:15:01.637196+00'),
	('ver_5f2kabd5j52a6tjw', 'doc_27xn7gnkemfc8erj', '2026-12-08.2', 'done', NULL, '{"about": [{"text": "RoveDock RD-200 Docking Station의 설치 및 운영 매뉴얼. Quillon Mobility Co., Ltd.가 2026년 5월에 발행한 에디션 1.2이며, KiWi 데모 코퍼스를 위해 작성된 가상의 문서이다.", "segments": ["seg_6jgrdgfyh1xa9gyx"]}], "aside": [], "dates": [{"text": "에디션 1.2, 2026년 5월 발행", "segments": ["seg_6jgrdgfyh1xa9gyx"]}], "parts": [{"role": "표지 및 개요: 문서의 정체, 모델, 목차를 제공한다.", "segments": ["seg_6jgrdgfyh1xa9gyx"]}, {"role": "대상 독자와 주의사항 표시에 대해 설명한다.", "segments": ["seg_bsf6km87wrrn8y6w"]}, {"role": "용어 정의: 문서 전체에서 사용되는 핵심 용어를 정의한다.", "segments": ["seg_9pfm4evg6ce7x9rd", "seg_mrgcxccw6vr9v97g", "seg_sfr2q9rx197f198f", "seg_f12bzw976zege66n", "seg_mpzas54z2etdnver"]}, {"role": "안전: 전기, 움직이는 부품, 공공장소 작업, 기상 조건에 관한 안전 지침을 제공한다.", "segments": ["seg_n8bg3wp2w34f4kg0", "seg_3q8fqak89rj0kdf2", "seg_cyadsf3vhhkv33sf", "seg_rc4bmwc8qnqzd2qr", "seg_jbe1h1vf7f5gkx3y"]}, {"role": "기술 사양: 두 모델의 주요 사양을 표로 제시한다.", "segments": ["seg_tp64nbfnc8t3kv25"]}, {"role": "사이트 요구사항: 설치 장소의 발자국, 지반, 전원, 네트워크, 허가, 가시성 조건을 설명한다.", "segments": ["seg_gdshhbrykdkf44tx", "seg_1qkd25xvfbsf5akd", "seg_3ssnemhmed7d0k44", "seg_b7amz6ydnm3fkygv", "seg_j5z9nh9dcfdg1v46", "seg_24sy0ad07af2jnrq", "seg_3g0zsehh4jhn1rss"]}, {"role": "설치: 포장 풀기, 앵커링, 전기 연결, 캐노피 장착 절차를 제공한다.", "segments": ["seg_fwc4c13gh3k24a83", "seg_5d6vgnx45qsckayv", "seg_ykvt4tpr10ry0mwd", "seg_fmmbav4jkkkzwfv9", "seg_vytvm26zesq3qfr1"]}, {"role": "시운전: 최초 전원 켜기, 운영 센터와 페어링, 테스트 반환, 충전 시간을 다룬다.", "segments": ["seg_7k0y0pvbybd4h2n6", "seg_dx0m27spkgkqm81t", "seg_ba7680kh96b8zjvt", "seg_9vq45cv6tzew8982", "seg_z770kbxkcetygxfq"]}, {"role": "일일 운영: 스쿠터 반환, 해제, 충전, 상태 표시등, 운영 센터 보고를 설명한다.", "segments": ["seg_ejr79d9a3nz648fe", "seg_jx2cd4p15g1p0v70", "seg_kfcwkc0wa34fv6en", "seg_33531mzkfg14107n", "seg_q0awbbzm69b7xavp"]}, {"role": "유지보수: 주간 점검, 분기별 서비스, 방치된 스쿠터 처리, 견인 관련 사항을 다룬다.", "segments": ["seg_kx9my63bsx6yx0zg", "seg_0cdmk3r5cgffaxdq", "seg_az57v0ew71mjyst7", "seg_a5z0vvwx8xeyxvpw", "seg_ehs3hk1spec0zntv"]}, {"role": "문제 해결 및 오류 코드: 일반적인 문제와 오류 코드 목록 및 조치를 제공한다.", "segments": ["seg_mczphp78d8azqc82", "seg_816dr7wg6kfz6eyp"]}], "scope": [{"text": "RD-200(6베이) 및 RD-200X(10베이) 모델을 다루며, 사이트 플래너, 설치자, 운영 직원을 대상으로 한다.", "segments": ["seg_6jgrdgfyh1xa9gyx", "seg_bsf6km87wrrn8y6w"]}], "terms": [{"term": "Bay", "segment": "seg_mrgcxccw6vr9v97g"}, {"term": "Rated Dock Interval (RDI)", "segment": "seg_sfr2q9rx197f198f"}, {"term": "Dock controller", "segment": "seg_f12bzw976zege66n"}, {"term": "Return confirmation", "segment": "seg_mpzas54z2etdnver"}], "depends": [{"on": "seg_mrgcxccw6vr9v97g", "kind": "definition", "note": "RDI 정의에서 ''bay'' 용어를 사용하므로 2.1절의 정의에 의존한다.", "segment": "seg_sfr2q9rx197f198f"}, {"on": "seg_mrgcxccw6vr9v97g", "kind": "definition", "note": "반환 확인 정의에서 ''bay'' 용어를 사용하므로 2.1절의 정의에 의존한다.", "segment": "seg_mpzas54z2etdnver"}, {"on": "seg_b7amz6ydnm3fkygv", "kind": "reference", "note": "기술 사양 표의 각주 [a]는 5.3절의 전원 공급 조건을 참조한다.", "segment": "seg_tp64nbfnc8t3kv25"}, {"on": "seg_tp64nbfnc8t3kv25", "kind": "reference", "note": "발자국 및 여유 공간 계획 시 4장의 발자국 치수를 참조한다.", "segment": "seg_1qkd25xvfbsf5akd"}, {"on": "seg_tp64nbfnc8t3kv25", "kind": "reference", "note": "전원 공급 조건에서 4장의 각주 [a]를 참조하여 충전 전력 감소를 설명한다.", "segment": "seg_b7amz6ydnm3fkygv"}, {"on": "seg_sfr2q9rx197f198f", "kind": "reference", "note": "운영 센터 보고에서 RDI를 초과한 스쿠터를 언급하며 2.2절을 참조한다.", "segment": "seg_q0awbbzm69b7xavp"}, {"on": "seg_3q8fqak89rj0kdf2", "kind": "condition", "note": "분기별 서비스 시 전원 차단 및 잠금은 3.1절의 전기 안전 조건을 따라야 한다.", "segment": "seg_az57v0ew71mjyst7"}, {"on": "seg_sfr2q9rx197f198f", "kind": "definition", "note": "방치된 스쿠터 정의에서 RDI를 사용하므로 2.2절의 정의에 의존한다.", "segment": "seg_a5z0vvwx8xeyxvpw"}, {"on": "seg_816dr7wg6kfz6eyp", "kind": "reference", "note": "문제 해결 시 부록 A의 오류 코드를 참조한다.", "segment": "seg_mczphp78d8azqc82"}], "figures": [{"text": "기술 사양 표: 두 모델의 베이 수, 전압, 충전 전력, 대기 전력, 무게, 발자국, 작동 온도를 보여준다.", "segments": ["seg_tp64nbfnc8t3kv25"]}, {"text": "충전 시간 표: 표준 48V 배터리 기준, 반환 시 배터리 잔량별 충전 소요 시간을 모델별로 제시한다.", "segments": ["seg_z770kbxkcetygxfq"]}, {"text": "상태 표시등 표: 각 표시등 색상과 의미를 설명한다.", "segments": ["seg_33531mzkfg14107n"]}, {"text": "오류 코드 표: 코드, 의미, 조치를 나열한다.", "segments": ["seg_816dr7wg6kfz6eyp"]}], "findings": [{"text": "RD-200은 6베이, RD-200X는 10베이를 가지며, 하나의 컨트롤러와 설치 절차를 공유한다.", "segments": ["seg_6jgrdgfyh1xa9gyx"]}, {"text": "Rated Dock Interval은 72시간이며, 운영 센터에서 단축할 수 있지만 연장할 수 없다.", "segments": ["seg_sfr2q9rx197f198f"]}, {"text": "반환 확인 메시지가 수신되어야만 렌탈이 종료된다.", "segments": ["seg_mpzas54z2etdnver"]}, {"text": "전기 작업은 면허를 가진 전기 기술자만 수행해야 하며, 전원을 차단하고 잠가야 한다.", "segments": ["seg_3q8fqak89rj0kdf2"]}, {"text": "잠금 조는 최대 400뉴턴의 힘으로 닫히며, 흰색 점멸등이 켜질 때 손을 멀리해야 한다.", "segments": ["seg_cyadsf3vhhkv33sf"]}, {"text": "설치 또는 서비스는 비, 15m/s 이상의 바람, 또는 땅이 얼었을 때 수행하지 않는다.", "segments": ["seg_jbe1h1vf7f5gkx3y"]}, {"text": "RD-200X는 32A 전원 공급이 권장되며, 16A에서는 충전 전력이 감소한다.", "segments": ["seg_tp64nbfnc8t3kv25", "seg_b7amz6ydnm3fkygv"]}, {"text": "도크는 최소 150mm 두께의 콘크리트에 8개의 볼트로 고정되어야 한다.", "segments": ["seg_3ssnemhmed7d0k44"]}, {"text": "도크 컨트롤러는 최소 2바의 모바일 네트워크 커버리지가 필요하다.", "segments": ["seg_j5z9nh9dcfdg1v46"]}, {"text": "가람 시에서는 횡단보도 3m, 버스 정류장 5m, 점자 블록, 지하철 출입구 3m 이내에 설치할 수 없다.", "segments": ["seg_24sy0ad07af2jnrq"]}, {"text": "시운전 중 모든 베이의 표시등이 주황색으로 점멸하며, 운영 센터 확인 후 정상 작동한다.", "segments": ["seg_ba7680kh96b8zjvt"]}, {"text": "테스트 반환 시 각 베이는 5초 이내에 반환 확인을 보내고 30초 이내에 충전을 시작해야 한다.", "segments": ["seg_9vq45cv6tzew8982"]}, {"text": "방치된 스쿠터는 보고 후 24시간 이내에 수거해야 한다.", "segments": ["seg_a5z0vvwx8xeyxvpw"]}, {"text": "베이에 잠긴 스쿠터는 합법적으로 주차된 것으로 간주되어 견인되지 않는다.", "segments": ["seg_ehs3hk1spec0zntv"]}]}', '[{"memo": {"about": [{"text": "RoveDock RD-200 Docking Station의 설치 및 운영 매뉴얼. Quillon Mobility Co., Ltd.가 2026년 5월에 발행한 에디션 1.2이며, KiWi 데모 코퍼스를 위해 작성된 가상의 문서이다.", "segments": ["seg_6jgrdgfyh1xa9gyx"]}], "aside": [{"text": "표지: 문서 제목, 에디션, 발행일, 발행사, 가상 문서임을 명시하는 고지문 포함.", "segments": ["seg_6jgrdgfyh1xa9gyx"]}, {"text": "문서 끝: RoveDock과 Quillon Mobility는 KiWi 데모 코퍼스에만 사용되는 가상의 이름임을 재확인.", "segments": ["seg_816dr7wg6kfz6eyp"]}], "dates": [{"text": "에디션 1.2, 2026년 5월 발행", "segments": ["seg_6jgrdgfyh1xa9gyx"]}], "parts": [{"role": "표지 및 개요: 문서의 정체, 모델, 목차를 제공한다.", "segments": ["seg_6jgrdgfyh1xa9gyx"]}, {"role": "대상 독자와 주의사항 표시에 대해 설명한다.", "segments": ["seg_bsf6km87wrrn8y6w"]}, {"role": "용어 정의: 문서 전체에서 사용되는 핵심 용어를 정의한다.", "segments": ["seg_9pfm4evg6ce7x9rd", "seg_mrgcxccw6vr9v97g", "seg_sfr2q9rx197f198f", "seg_f12bzw976zege66n", "seg_mpzas54z2etdnver"]}, {"role": "안전: 전기, 움직이는 부품, 공공장소 작업, 기상 조건에 관한 안전 지침을 제공한다.", "segments": ["seg_n8bg3wp2w34f4kg0", "seg_3q8fqak89rj0kdf2", "seg_cyadsf3vhhkv33sf", "seg_rc4bmwc8qnqzd2qr", "seg_jbe1h1vf7f5gkx3y"]}, {"role": "기술 사양: 두 모델의 주요 사양을 표로 제시한다.", "segments": ["seg_tp64nbfnc8t3kv25"]}, {"role": "사이트 요구사항: 설치 장소의 발자국, 지반, 전원, 네트워크, 허가, 가시성 조건을 설명한다.", "segments": ["seg_gdshhbrykdkf44tx", "seg_1qkd25xvfbsf5akd", "seg_3ssnemhmed7d0k44", "seg_b7amz6ydnm3fkygv", "seg_j5z9nh9dcfdg1v46", "seg_24sy0ad07af2jnrq", "seg_3g0zsehh4jhn1rss"]}, {"role": "설치: 포장 풀기, 앵커링, 전기 연결, 캐노피 장착 절차를 제공한다.", "segments": ["seg_fwc4c13gh3k24a83", "seg_5d6vgnx45qsckayv", "seg_ykvt4tpr10ry0mwd", "seg_fmmbav4jkkkzwfv9", "seg_vytvm26zesq3qfr1"]}, {"role": "시운전: 최초 전원 켜기, 운영 센터와 페어링, 테스트 반환, 충전 시간을 다룬다.", "segments": ["seg_7k0y0pvbybd4h2n6", "seg_dx0m27spkgkqm81t", "seg_ba7680kh96b8zjvt", "seg_9vq45cv6tzew8982", "seg_z770kbxkcetygxfq"]}, {"role": "일일 운영: 스쿠터 반환, 해제, 충전, 상태 표시등, 운영 센터 보고를 설명한다.", "segments": ["seg_ejr79d9a3nz648fe", "seg_jx2cd4p15g1p0v70", "seg_kfcwkc0wa34fv6en", "seg_33531mzkfg14107n", "seg_q0awbbzm69b7xavp"]}, {"role": "유지보수: 주간 점검, 분기별 서비스, 방치된 스쿠터 처리, 견인 관련 사항을 다룬다.", "segments": ["seg_kx9my63bsx6yx0zg", "seg_0cdmk3r5cgffaxdq", "seg_az57v0ew71mjyst7", "seg_a5z0vvwx8xeyxvpw", "seg_ehs3hk1spec0zntv"]}, {"role": "문제 해결 및 오류 코드: 일반적인 문제와 오류 코드 목록 및 조치를 제공한다.", "segments": ["seg_mczphp78d8azqc82", "seg_816dr7wg6kfz6eyp"]}], "scope": [{"text": "RD-200(6베이) 및 RD-200X(10베이) 모델을 다루며, 사이트 플래너, 설치자, 운영 직원을 대상으로 한다.", "segments": ["seg_6jgrdgfyh1xa9gyx", "seg_bsf6km87wrrn8y6w"]}], "terms": [{"term": "Bay", "segment": "seg_mrgcxccw6vr9v97g"}, {"term": "Rated Dock Interval (RDI)", "segment": "seg_sfr2q9rx197f198f"}, {"term": "Dock controller", "segment": "seg_f12bzw976zege66n"}, {"term": "Return confirmation", "segment": "seg_mpzas54z2etdnver"}], "depends": [{"on": "seg_mrgcxccw6vr9v97g", "kind": "definition", "note": "RDI 정의에서 ''bay'' 용어를 사용하므로 2.1절의 정의에 의존한다.", "segment": "seg_sfr2q9rx197f198f"}, {"on": "seg_mrgcxccw6vr9v97g", "kind": "definition", "note": "반환 확인 정의에서 ''bay'' 용어를 사용하므로 2.1절의 정의에 의존한다.", "segment": "seg_mpzas54z2etdnver"}, {"on": "seg_b7amz6ydnm3fkygv", "kind": "reference", "note": "기술 사양 표의 각주 [a]는 5.3절의 전원 공급 조건을 참조한다.", "segment": "seg_tp64nbfnc8t3kv25"}, {"on": "seg_tp64nbfnc8t3kv25", "kind": "reference", "note": "발자국 및 여유 공간 계획 시 4장의 발자국 치수를 참조한다.", "segment": "seg_1qkd25xvfbsf5akd"}, {"on": "seg_tp64nbfnc8t3kv25", "kind": "reference", "note": "전원 공급 조건에서 4장의 각주 [a]를 참조하여 충전 전력 감소를 설명한다.", "segment": "seg_b7amz6ydnm3fkygv"}, {"on": "seg_sfr2q9rx197f198f", "kind": "reference", "note": "운영 센터 보고에서 RDI를 초과한 스쿠터를 언급하며 2.2절을 참조한다.", "segment": "seg_q0awbbzm69b7xavp"}, {"on": "seg_3q8fqak89rj0kdf2", "kind": "condition", "note": "분기별 서비스 시 전원 차단 및 잠금은 3.1절의 전기 안전 조건을 따라야 한다.", "segment": "seg_az57v0ew71mjyst7"}, {"on": "seg_sfr2q9rx197f198f", "kind": "definition", "note": "방치된 스쿠터 정의에서 RDI를 사용하므로 2.2절의 정의에 의존한다.", "segment": "seg_a5z0vvwx8xeyxvpw"}, {"on": "seg_816dr7wg6kfz6eyp", "kind": "reference", "note": "문제 해결 시 부록 A의 오류 코드를 참조한다.", "segment": "seg_mczphp78d8azqc82"}], "figures": [{"text": "기술 사양 표: 두 모델의 베이 수, 전압, 충전 전력, 대기 전력, 무게, 발자국, 작동 온도를 보여준다.", "segments": ["seg_tp64nbfnc8t3kv25"]}, {"text": "충전 시간 표: 표준 48V 배터리 기준, 반환 시 배터리 잔량별 충전 소요 시간을 모델별로 제시한다.", "segments": ["seg_z770kbxkcetygxfq"]}, {"text": "상태 표시등 표: 각 표시등 색상과 의미를 설명한다.", "segments": ["seg_33531mzkfg14107n"]}, {"text": "오류 코드 표: 코드, 의미, 조치를 나열한다.", "segments": ["seg_816dr7wg6kfz6eyp"]}], "findings": [{"text": "RD-200은 6베이, RD-200X는 10베이를 가지며, 하나의 컨트롤러와 설치 절차를 공유한다.", "segments": ["seg_6jgrdgfyh1xa9gyx"]}, {"text": "Rated Dock Interval은 72시간이며, 운영 센터에서 단축할 수 있지만 연장할 수 없다.", "segments": ["seg_sfr2q9rx197f198f"]}, {"text": "반환 확인 메시지가 수신되어야만 렌탈이 종료된다.", "segments": ["seg_mpzas54z2etdnver"]}, {"text": "전기 작업은 면허를 가진 전기 기술자만 수행해야 하며, 전원을 차단하고 잠가야 한다.", "segments": ["seg_3q8fqak89rj0kdf2"]}, {"text": "잠금 조는 최대 400뉴턴의 힘으로 닫히며, 흰색 점멸등이 켜질 때 손을 멀리해야 한다.", "segments": ["seg_cyadsf3vhhkv33sf"]}, {"text": "설치 또는 서비스는 비, 15m/s 이상의 바람, 또는 땅이 얼었을 때 수행하지 않는다.", "segments": ["seg_jbe1h1vf7f5gkx3y"]}, {"text": "RD-200X는 32A 전원 공급이 권장되며, 16A에서는 충전 전력이 감소한다.", "segments": ["seg_tp64nbfnc8t3kv25", "seg_b7amz6ydnm3fkygv"]}, {"text": "도크는 최소 150mm 두께의 콘크리트에 8개의 볼트로 고정되어야 한다.", "segments": ["seg_3ssnemhmed7d0k44"]}, {"text": "도크 컨트롤러는 최소 2바의 모바일 네트워크 커버리지가 필요하다.", "segments": ["seg_j5z9nh9dcfdg1v46"]}, {"text": "가람 시에서는 횡단보도 3m, 버스 정류장 5m, 점자 블록, 지하철 출입구 3m 이내에 설치할 수 없다.", "segments": ["seg_24sy0ad07af2jnrq"]}, {"text": "시운전 중 모든 베이의 표시등이 주황색으로 점멸하며, 운영 센터 확인 후 정상 작동한다.", "segments": ["seg_ba7680kh96b8zjvt"]}, {"text": "테스트 반환 시 각 베이는 5초 이내에 반환 확인을 보내고 30초 이내에 충전을 시작해야 한다.", "segments": ["seg_9vq45cv6tzew8982"]}, {"text": "방치된 스쿠터는 보고 후 24시간 이내에 수거해야 한다.", "segments": ["seg_a5z0vvwx8xeyxvpw"]}, {"text": "베이에 잠긴 스쿠터는 합법적으로 주차된 것으로 간주되어 견인되지 않는다.", "segments": ["seg_ehs3hk1spec0zntv"]}]}, "segments": ["seg_6jgrdgfyh1xa9gyx", "seg_bsf6km87wrrn8y6w", "seg_9pfm4evg6ce7x9rd", "seg_mrgcxccw6vr9v97g", "seg_sfr2q9rx197f198f", "seg_f12bzw976zege66n", "seg_mpzas54z2etdnver", "seg_n8bg3wp2w34f4kg0", "seg_3q8fqak89rj0kdf2", "seg_cyadsf3vhhkv33sf", "seg_rc4bmwc8qnqzd2qr", "seg_jbe1h1vf7f5gkx3y", "seg_tp64nbfnc8t3kv25", "seg_gdshhbrykdkf44tx", "seg_1qkd25xvfbsf5akd", "seg_3ssnemhmed7d0k44", "seg_b7amz6ydnm3fkygv", "seg_j5z9nh9dcfdg1v46", "seg_24sy0ad07af2jnrq", "seg_3g0zsehh4jhn1rss", "seg_fwc4c13gh3k24a83", "seg_5d6vgnx45qsckayv", "seg_ykvt4tpr10ry0mwd", "seg_fmmbav4jkkkzwfv9", "seg_vytvm26zesq3qfr1", "seg_7k0y0pvbybd4h2n6", "seg_dx0m27spkgkqm81t", "seg_ba7680kh96b8zjvt", "seg_9vq45cv6tzew8982", "seg_z770kbxkcetygxfq", "seg_ejr79d9a3nz648fe", "seg_jx2cd4p15g1p0v70", "seg_kfcwkc0wa34fv6en", "seg_33531mzkfg14107n", "seg_q0awbbzm69b7xavp", "seg_kx9my63bsx6yx0zg", "seg_0cdmk3r5cgffaxdq", "seg_az57v0ew71mjyst7", "seg_a5z0vvwx8xeyxvpw", "seg_ehs3hk1spec0zntv", "seg_mczphp78d8azqc82", "seg_816dr7wg6kfz6eyp"]}]', '{"read": 1, "aside": {"claimed": 2, "confirmed": 0}, "pages": 14, "terms": 4, "reused": 0, "windows": 1, "segments": 42, "read_tokens": 3402, "dependencies": 9, "aside_checked": "1"}', '2026-12-14 05:15:07.024289+00'),
	('ver_xhgxz6t48r9ykemv', 'doc_1sdzjw2j5gh2sxct', '2026-12-08.2', 'done', NULL, '{"about": [{"text": "2026년 분기별 구별 견인 대수, 보관료 수입, 평균 보관 일수를 나타낸 표 자료이다.", "segments": ["seg_vz4ezz3b4y9vp2qz"]}], "aside": [], "dates": [{"text": "자료는 2026년 분기별 데이터를 담고 있으며, 기준 시점은 2026년이다.", "segments": ["seg_vz4ezz3b4y9vp2qz"]}], "parts": [{"role": "표 하나로 구성된 본문으로, 구별 분기별 통계 수치를 제시한다.", "segments": ["seg_vz4ezz3b4y9vp2qz"]}], "scope": [{"text": "동부구, 서부구, 중앙구의 2026년 1분기와 2분기 데이터를 포함한다.", "segments": ["seg_vz4ezz3b4y9vp2qz"]}], "terms": [], "depends": [], "figures": [{"text": "표는 구, 분기, 견인 대수(대), 보관료 수입(천원), 평균 보관 일수(일)의 5개 열로 구성된다.", "segments": ["seg_vz4ezz3b4y9vp2qz"]}], "findings": [{"text": "견인 대수는 모든 구에서 2026-Q2에 증가했다.", "segments": ["seg_vz4ezz3b4y9vp2qz"]}, {"text": "보관료 수입은 견인 대수와 대체로 비례하며 증가했다.", "segments": ["seg_vz4ezz3b4y9vp2qz"]}, {"text": "평균 보관 일수는 2.4일에서 2.8일 사이로 분기별·구별 차이가 크지 않다.", "segments": ["seg_vz4ezz3b4y9vp2qz"]}]}', '[{"memo": {"about": [{"text": "2026년 분기별 구별 견인 대수, 보관료 수입, 평균 보관 일수를 나타낸 표 자료이다.", "segments": ["seg_vz4ezz3b4y9vp2qz"]}], "aside": [], "dates": [{"text": "자료는 2026년 분기별 데이터를 담고 있으며, 기준 시점은 2026년이다.", "segments": ["seg_vz4ezz3b4y9vp2qz"]}], "parts": [{"role": "표 하나로 구성된 본문으로, 구별 분기별 통계 수치를 제시한다.", "segments": ["seg_vz4ezz3b4y9vp2qz"]}], "scope": [{"text": "동부구, 서부구, 중앙구의 2026년 1분기와 2분기 데이터를 포함한다.", "segments": ["seg_vz4ezz3b4y9vp2qz"]}], "terms": [], "depends": [], "figures": [{"text": "표는 구, 분기, 견인 대수(대), 보관료 수입(천원), 평균 보관 일수(일)의 5개 열로 구성된다.", "segments": ["seg_vz4ezz3b4y9vp2qz"]}], "findings": [{"text": "견인 대수는 모든 구에서 2026-Q2에 증가했다.", "segments": ["seg_vz4ezz3b4y9vp2qz"]}, {"text": "보관료 수입은 견인 대수와 대체로 비례하며 증가했다.", "segments": ["seg_vz4ezz3b4y9vp2qz"]}, {"text": "평균 보관 일수는 2.4일에서 2.8일 사이로 분기별·구별 차이가 크지 않다.", "segments": ["seg_vz4ezz3b4y9vp2qz"]}]}, "segments": ["seg_vz4ezz3b4y9vp2qz"]}]', '{"read": 1, "aside": {"claimed": 0, "confirmed": 0}, "pages": null, "terms": 0, "reused": 0, "windows": 1, "segments": 1, "read_tokens": 98, "dependencies": 0, "aside_checked": "1"}', '2026-12-14 05:15:10.747959+00'),
	('ver_0dgwjvpha6s1gmhr', 'doc_dbd6btdqyrcsvqwy', '2026-12-08.2', 'done', NULL, '{"about": [{"text": "Quillon Mobility가 Garam City에서 RoveDock 서비스를 출시하는 발표 자료이다.", "segments": ["seg_sf2qptsvgdfqhsjv"]}], "aside": [{"text": "자료의 표지로, 제목, 작성자, 발행일, 자료의 성격(허구)을 밝힌다.", "segments": ["seg_sf2qptsvgdfqhsjv"]}, {"text": "자료가 KiWi 데모 코퍼스를 위해 작성된 허구의 프레젠테이션이며, Quillon Mobility, RoveDock, Garam City는 실제로 존재하지 않는다는 면책 문구.", "segments": ["seg_sf2qptsvgdfqhsjv", "seg_0qr5hhvk40dwhy8f"]}, {"text": "운영 센터는 24시간 이용 가능하다는 정보.", "segments": ["seg_0qr5hhvk40dwhy8f"]}], "dates": [{"text": "발행일: 2026년 7월 1일", "segments": ["seg_sf2qptsvgdfqhsjv"]}, {"text": "가격 유효 기간: 2026년 7월 1일부터", "segments": ["seg_zk2vwy2nafynqh8b"]}, {"text": "동부구 첫 도크 개장: 2026-07-01", "segments": ["seg_z7sd3wspctcdzdex"]}, {"text": "서부구 첫 도크 개장: 2026-09-01", "segments": ["seg_z7sd3wspctcdzdex"]}, {"text": "도심 첫 도크 개장: 2026-10-15", "segments": ["seg_z7sd3wspctcdzdex"]}, {"text": "목표 기준 시점: 2026년 4분기", "segments": ["seg_470k5pfgtqpphdex"]}], "parts": [{"role": "자료의 표지로, 제목, 작성자, 발행일, 자료의 성격을 밝힌다.", "segments": ["seg_sf2qptsvgdfqhsjv"]}, {"role": "도킹 시스템 도입의 배경과 필요성을 설명한다.", "segments": ["seg_bt7187dhb6rmsgey"]}, {"role": "RoveDock 시스템의 작동 방식을 설명한다.", "segments": ["seg_ff1arbdzeadzx1r5"]}, {"role": "출시 가격 정보를 그림으로 제시한다.", "segments": ["seg_geysjbtdgmzyjz3x", "seg_zk2vwy2nafynqh8b"]}, {"role": "지역별 도크 및 베이 설치 일정을 표로 제시한다.", "segments": ["seg_z7sd3wspctcdzdex"]}, {"role": "2026년 4분기 목표를 제시한다.", "segments": ["seg_470k5pfgtqpphdex"]}, {"role": "질의응답 및 추가 정보를 제공한다.", "segments": ["seg_0qr5hhvk40dwhy8f"]}], "scope": [{"text": "Garam City에서의 RoveDock 전동킥보드 도킹 시스템 출시에 관한 내용을 다룬다.", "segments": ["seg_sf2qptsvgdfqhsjv", "seg_bt7187dhb6rmsgey", "seg_ff1arbdzeadzx1r5", "seg_zk2vwy2nafynqh8b", "seg_z7sd3wspctcdzdex", "seg_470k5pfgtqpphdex"]}, {"text": "실제 존재하지 않는 가상의 도시와 회사에 대한 허구의 프레젠테이션이다.", "segments": ["seg_sf2qptsvgdfqhsjv", "seg_0qr5hhvk40dwhy8f"]}], "terms": [{"term": "RoveDock", "segment": "seg_sf2qptsvgdfqhsjv"}, {"term": "Quillon Mobility", "segment": "seg_sf2qptsvgdfqhsjv"}, {"term": "Garam City", "segment": "seg_sf2qptsvgdfqhsjv"}, {"term": "dock", "segment": "seg_bt7187dhb6rmsgey"}, {"term": "bay", "segment": "seg_ff1arbdzeadzx1r5"}], "depends": [{"on": "seg_470k5pfgtqpphdex", "kind": "reference", "note": "도크 시범 운영 결과(주차 준수율 71.2%→88.6%)는 [7]의 목표(90%) 설정의 근거가 된다.", "segment": "seg_bt7187dhb6rmsgey"}, {"on": "seg_bt7187dhb6rmsgey", "kind": "definition", "note": "''dock''의 개념이 [2]에서 설명되며, [3]에서 그 작동 방식을 구체화한다.", "segment": "seg_ff1arbdzeadzx1r5"}, {"on": "seg_sf2qptsvgdfqhsjv", "kind": "condition", "note": "가격은 2026년 7월 1일부터 유효하며, 이는 [1]의 발행일과 일치한다.", "segment": "seg_zk2vwy2nafynqh8b"}, {"on": "seg_470k5pfgtqpphdex", "kind": "support", "note": "롤아웃 계획의 도크·베이 수 합계(80개 도크, 540개 베이)가 [7]의 4분기 목표와 일치한다.", "segment": "seg_z7sd3wspctcdzdex"}, {"on": "seg_z7sd3wspctcdzdex", "kind": "reference", "note": "4분기 목표 중 ''80개 도크, 540개 베이''는 [6]의 롤아웃 계획 합계를 참조한다.", "segment": "seg_470k5pfgtqpphdex"}], "figures": [{"text": "슬라이드 4의 그림은 출시 가격(잠금 해제 수수료 KRW 1,200, 분당 KRW 180, 도크 종료 시 30% 할인)과 유효 기간(2026년 7월 1일부터)을 보여준다.", "segments": ["seg_zk2vwy2nafynqh8b"]}, {"text": "롤아웃 계획 표는 동부구(40개 도크, 240개 베이, 2026-07-01 개장), 서부구(25개 도크, 150개 베이, 2026-09-01 개장), 도심(15개 도크, 150개 베이, 2026-10-15 개장)을 보여준다.", "segments": ["seg_z7sd3wspctcdzdex"]}], "findings": [{"text": "Garam City에서 보도에 방치된 전동킥보드가 가장 빈번한 이동수단 민원이다.", "segments": ["seg_bt7187dhb6rmsgey"]}, {"text": "견인은 사후 조치이지만, 도크는 이동 경로의 종점을 변경한다.", "segments": ["seg_bt7187dhb6rmsgey"]}, {"text": "도크 시범 운영에서 도크 300m 이내 주차 준수율이 71.2%에서 88.6%로 상승했다.", "segments": ["seg_bt7187dhb6rmsgey"]}, {"text": "킥보드를 빈 베이에 밀어 넣으면 잠금장치가 걸리고 렌탈이 종료된다.", "segments": ["seg_ff1arbdzeadzx1r5"]}, {"text": "도크는 다음 이용자를 기다리는 동안 킥보드를 충전한다.", "segments": ["seg_ff1arbdzeadzx1r5"]}, {"text": "베이에 잠긴 킥보드는 합법적으로 주차된 것이며 절대 견인되지 않는다.", "segments": ["seg_ff1arbdzeadzx1r5"]}, {"text": "잠금 해제 수수료는 KRW 1,200, 주행 비용은 분당 KRW 180이다.", "segments": ["seg_zk2vwy2nafynqh8b"]}, {"text": "RoveDock에서 주행을 끝내는 경우 30% 할인이 적용된다.", "segments": ["seg_zk2vwy2nafynqh8b"]}, {"text": "2026년 4분기 목표: 80개 도크, 540개 베이 운영, 동부구 내 45%의 이동이 도크에서 종료, 도크 300m 이내 주차 준수율 90%.", "segments": ["seg_470k5pfgtqpphdex"]}]}', '[{"memo": {"about": [{"text": "Quillon Mobility가 Garam City에서 RoveDock 서비스를 출시하는 발표 자료이다.", "segments": ["seg_sf2qptsvgdfqhsjv"]}], "aside": [{"text": "자료의 표지로, 제목, 작성자, 발행일, 자료의 성격(허구)을 밝힌다.", "segments": ["seg_sf2qptsvgdfqhsjv"]}, {"text": "자료가 KiWi 데모 코퍼스를 위해 작성된 허구의 프레젠테이션이며, Quillon Mobility, RoveDock, Garam City는 실제로 존재하지 않는다는 면책 문구.", "segments": ["seg_sf2qptsvgdfqhsjv", "seg_0qr5hhvk40dwhy8f"]}, {"text": "운영 센터는 24시간 이용 가능하다는 정보.", "segments": ["seg_0qr5hhvk40dwhy8f"]}], "dates": [{"text": "발행일: 2026년 7월 1일", "segments": ["seg_sf2qptsvgdfqhsjv"]}, {"text": "가격 유효 기간: 2026년 7월 1일부터", "segments": ["seg_zk2vwy2nafynqh8b"]}, {"text": "동부구 첫 도크 개장: 2026-07-01", "segments": ["seg_z7sd3wspctcdzdex"]}, {"text": "서부구 첫 도크 개장: 2026-09-01", "segments": ["seg_z7sd3wspctcdzdex"]}, {"text": "도심 첫 도크 개장: 2026-10-15", "segments": ["seg_z7sd3wspctcdzdex"]}, {"text": "목표 기준 시점: 2026년 4분기", "segments": ["seg_470k5pfgtqpphdex"]}], "parts": [{"role": "자료의 표지로, 제목, 작성자, 발행일, 자료의 성격을 밝힌다.", "segments": ["seg_sf2qptsvgdfqhsjv"]}, {"role": "도킹 시스템 도입의 배경과 필요성을 설명한다.", "segments": ["seg_bt7187dhb6rmsgey"]}, {"role": "RoveDock 시스템의 작동 방식을 설명한다.", "segments": ["seg_ff1arbdzeadzx1r5"]}, {"role": "출시 가격 정보를 그림으로 제시한다.", "segments": ["seg_geysjbtdgmzyjz3x", "seg_zk2vwy2nafynqh8b"]}, {"role": "지역별 도크 및 베이 설치 일정을 표로 제시한다.", "segments": ["seg_z7sd3wspctcdzdex"]}, {"role": "2026년 4분기 목표를 제시한다.", "segments": ["seg_470k5pfgtqpphdex"]}, {"role": "질의응답 및 추가 정보를 제공한다.", "segments": ["seg_0qr5hhvk40dwhy8f"]}], "scope": [{"text": "Garam City에서의 RoveDock 전동킥보드 도킹 시스템 출시에 관한 내용을 다룬다.", "segments": ["seg_sf2qptsvgdfqhsjv", "seg_bt7187dhb6rmsgey", "seg_ff1arbdzeadzx1r5", "seg_zk2vwy2nafynqh8b", "seg_z7sd3wspctcdzdex", "seg_470k5pfgtqpphdex"]}, {"text": "실제 존재하지 않는 가상의 도시와 회사에 대한 허구의 프레젠테이션이다.", "segments": ["seg_sf2qptsvgdfqhsjv", "seg_0qr5hhvk40dwhy8f"]}], "terms": [{"term": "RoveDock", "segment": "seg_sf2qptsvgdfqhsjv"}, {"term": "Quillon Mobility", "segment": "seg_sf2qptsvgdfqhsjv"}, {"term": "Garam City", "segment": "seg_sf2qptsvgdfqhsjv"}, {"term": "dock", "segment": "seg_bt7187dhb6rmsgey"}, {"term": "bay", "segment": "seg_ff1arbdzeadzx1r5"}], "depends": [{"on": "seg_470k5pfgtqpphdex", "kind": "reference", "note": "도크 시범 운영 결과(주차 준수율 71.2%→88.6%)는 [7]의 목표(90%) 설정의 근거가 된다.", "segment": "seg_bt7187dhb6rmsgey"}, {"on": "seg_bt7187dhb6rmsgey", "kind": "definition", "note": "''dock''의 개념이 [2]에서 설명되며, [3]에서 그 작동 방식을 구체화한다.", "segment": "seg_ff1arbdzeadzx1r5"}, {"on": "seg_sf2qptsvgdfqhsjv", "kind": "condition", "note": "가격은 2026년 7월 1일부터 유효하며, 이는 [1]의 발행일과 일치한다.", "segment": "seg_zk2vwy2nafynqh8b"}, {"on": "seg_470k5pfgtqpphdex", "kind": "support", "note": "롤아웃 계획의 도크·베이 수 합계(80개 도크, 540개 베이)가 [7]의 4분기 목표와 일치한다.", "segment": "seg_z7sd3wspctcdzdex"}, {"on": "seg_z7sd3wspctcdzdex", "kind": "reference", "note": "4분기 목표 중 ''80개 도크, 540개 베이''는 [6]의 롤아웃 계획 합계를 참조한다.", "segment": "seg_470k5pfgtqpphdex"}], "figures": [{"text": "슬라이드 4의 그림은 출시 가격(잠금 해제 수수료 KRW 1,200, 분당 KRW 180, 도크 종료 시 30% 할인)과 유효 기간(2026년 7월 1일부터)을 보여준다.", "segments": ["seg_zk2vwy2nafynqh8b"]}, {"text": "롤아웃 계획 표는 동부구(40개 도크, 240개 베이, 2026-07-01 개장), 서부구(25개 도크, 150개 베이, 2026-09-01 개장), 도심(15개 도크, 150개 베이, 2026-10-15 개장)을 보여준다.", "segments": ["seg_z7sd3wspctcdzdex"]}], "findings": [{"text": "Garam City에서 보도에 방치된 전동킥보드가 가장 빈번한 이동수단 민원이다.", "segments": ["seg_bt7187dhb6rmsgey"]}, {"text": "견인은 사후 조치이지만, 도크는 이동 경로의 종점을 변경한다.", "segments": ["seg_bt7187dhb6rmsgey"]}, {"text": "도크 시범 운영에서 도크 300m 이내 주차 준수율이 71.2%에서 88.6%로 상승했다.", "segments": ["seg_bt7187dhb6rmsgey"]}, {"text": "킥보드를 빈 베이에 밀어 넣으면 잠금장치가 걸리고 렌탈이 종료된다.", "segments": ["seg_ff1arbdzeadzx1r5"]}, {"text": "도크는 다음 이용자를 기다리는 동안 킥보드를 충전한다.", "segments": ["seg_ff1arbdzeadzx1r5"]}, {"text": "베이에 잠긴 킥보드는 합법적으로 주차된 것이며 절대 견인되지 않는다.", "segments": ["seg_ff1arbdzeadzx1r5"]}, {"text": "잠금 해제 수수료는 KRW 1,200, 주행 비용은 분당 KRW 180이다.", "segments": ["seg_zk2vwy2nafynqh8b"]}, {"text": "RoveDock에서 주행을 끝내는 경우 30% 할인이 적용된다.", "segments": ["seg_zk2vwy2nafynqh8b"]}, {"text": "2026년 4분기 목표: 80개 도크, 540개 베이 운영, 동부구 내 45%의 이동이 도크에서 종료, 도크 300m 이내 주차 준수율 90%.", "segments": ["seg_470k5pfgtqpphdex"]}]}, "segments": ["seg_sf2qptsvgdfqhsjv", "seg_bt7187dhb6rmsgey", "seg_ff1arbdzeadzx1r5", "seg_geysjbtdgmzyjz3x", "seg_zk2vwy2nafynqh8b", "seg_z7sd3wspctcdzdex", "seg_470k5pfgtqpphdex", "seg_0qr5hhvk40dwhy8f"]}]', '{"read": 1, "aside": {"claimed": 2, "confirmed": 2}, "pages": 7, "terms": 5, "reused": 0, "windows": 1, "segments": 8, "read_tokens": 445, "dependencies": 5, "aside_checked": "1"}', '2026-12-14 05:15:14.149572+00'),
	('ver_2hrxfk0bv1qntnsx', 'doc_t62wj06d0d03jrr3', '2026-12-08.2', 'done', NULL, '{"about": [{"text": "가람시 동부구에서 공유 전동킥보드의 주차를 운영하기 위한 세칙으로, 상위 규정을 보완하여 시행하는 데 필요한 사항을 정한다.", "segments": ["seg_fafadhk391bkjqmt", "seg_wh4tsja2fnsyg30a"]}], "aside": [{"text": "자료의 표지이면서 면책 문구를 포함한다.", "segments": ["seg_fafadhk391bkjqmt"]}], "dates": [{"text": "제정일: 2026. 5. 20., 개정일: 2026. 11. 16., 시행일: 2026. 12. 1.", "segments": ["seg_fafadhk391bkjqmt", "seg_th89w3a7dq36w7ch", "seg_bryhttdmghn6kerc"]}], "parts": [{"role": "자료의 표지와 발행 정보, 면책 문구를 제공한다.", "segments": ["seg_fafadhk391bkjqmt"]}, {"role": "세칙의 목적을 밝힌다.", "segments": ["seg_wh4tsja2fnsyg30a"]}, {"role": "세칙의 적용 범위와 상위 규정과의 관계를 정한다.", "segments": ["seg_gpjqsexhwv0ggdj2"]}, {"role": "견인 유예시간과 전용 주차구역에 관한 규정을 둔다.", "segments": ["seg_6kvvtdvzhwt8hng5", "seg_z5yyk3bp0734n02h"]}, {"role": "견인 대행업체와 견인료를 정한다.", "segments": ["seg_71hpy1d4t0aqggwj"]}, {"role": "주차 금지구역 신고 처리 기한을 정한다.", "segments": ["seg_b3czam4ynhvs13eq"]}, {"role": "세칙의 시행일을 정한다.", "segments": ["seg_th89w3a7dq36w7ch", "seg_bryhttdmghn6kerc"]}], "scope": [{"text": "이 세칙은 동부구 관할 구역에만 적용되며, 상위 규정과 다른 내용이 있으면 이 세칙이 우선한다.", "segments": ["seg_gpjqsexhwv0ggdj2"]}], "terms": [], "depends": [], "figures": [], "findings": [{"text": "동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 90분이다.", "segments": ["seg_6kvvtdvzhwt8hng5"]}, {"text": "구청장이 공고로 지정한 하천 산책로 구간에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.", "segments": ["seg_6kvvtdvzhwt8hng5"]}, {"text": "구청장은 지하철역 출입구에서 50미터 안쪽에 전용 주차구역을 둘 수 있으며, 바르게 세운 기기는 견인하지 않는다.", "segments": ["seg_z5yyk3bp0734n02h"]}, {"text": "견인은 구청장이 지정한 견인 대행업체가 하며, 견인료는 1건에 25,000원이다.", "segments": ["seg_71hpy1d4t0aqggwj"]}, {"text": "구청장은 주차 금지구역 신고를 받은 때부터 24시간 이내에 처리 결과를 신고인에게 알려야 한다.", "segments": ["seg_b3czam4ynhvs13eq"]}]}', '[{"memo": {"about": [{"text": "가람시 동부구에서 공유 전동킥보드의 주차를 운영하기 위한 세칙으로, 상위 규정을 보완하여 시행하는 데 필요한 사항을 정한다.", "segments": ["seg_fafadhk391bkjqmt", "seg_wh4tsja2fnsyg30a"]}], "aside": [{"text": "자료의 표지이면서 면책 문구를 포함한다.", "segments": ["seg_fafadhk391bkjqmt"]}], "dates": [{"text": "제정일: 2026. 5. 20., 개정일: 2026. 11. 16., 시행일: 2026. 12. 1.", "segments": ["seg_fafadhk391bkjqmt", "seg_th89w3a7dq36w7ch", "seg_bryhttdmghn6kerc"]}], "parts": [{"role": "자료의 표지와 발행 정보, 면책 문구를 제공한다.", "segments": ["seg_fafadhk391bkjqmt"]}, {"role": "세칙의 목적을 밝힌다.", "segments": ["seg_wh4tsja2fnsyg30a"]}, {"role": "세칙의 적용 범위와 상위 규정과의 관계를 정한다.", "segments": ["seg_gpjqsexhwv0ggdj2"]}, {"role": "견인 유예시간과 전용 주차구역에 관한 규정을 둔다.", "segments": ["seg_6kvvtdvzhwt8hng5", "seg_z5yyk3bp0734n02h"]}, {"role": "견인 대행업체와 견인료를 정한다.", "segments": ["seg_71hpy1d4t0aqggwj"]}, {"role": "주차 금지구역 신고 처리 기한을 정한다.", "segments": ["seg_b3czam4ynhvs13eq"]}, {"role": "세칙의 시행일을 정한다.", "segments": ["seg_th89w3a7dq36w7ch", "seg_bryhttdmghn6kerc"]}], "scope": [{"text": "이 세칙은 동부구 관할 구역에만 적용되며, 상위 규정과 다른 내용이 있으면 이 세칙이 우선한다.", "segments": ["seg_gpjqsexhwv0ggdj2"]}], "terms": [], "depends": [], "figures": [], "findings": [{"text": "동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 90분이다.", "segments": ["seg_6kvvtdvzhwt8hng5"]}, {"text": "구청장이 공고로 지정한 하천 산책로 구간에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.", "segments": ["seg_6kvvtdvzhwt8hng5"]}, {"text": "구청장은 지하철역 출입구에서 50미터 안쪽에 전용 주차구역을 둘 수 있으며, 바르게 세운 기기는 견인하지 않는다.", "segments": ["seg_z5yyk3bp0734n02h"]}, {"text": "견인은 구청장이 지정한 견인 대행업체가 하며, 견인료는 1건에 25,000원이다.", "segments": ["seg_71hpy1d4t0aqggwj"]}, {"text": "구청장은 주차 금지구역 신고를 받은 때부터 24시간 이내에 처리 결과를 신고인에게 알려야 한다.", "segments": ["seg_b3czam4ynhvs13eq"]}]}, "segments": ["seg_fafadhk391bkjqmt", "seg_wh4tsja2fnsyg30a", "seg_gpjqsexhwv0ggdj2", "seg_6kvvtdvzhwt8hng5", "seg_z5yyk3bp0734n02h", "seg_71hpy1d4t0aqggwj", "seg_b3czam4ynhvs13eq", "seg_th89w3a7dq36w7ch", "seg_bryhttdmghn6kerc"]}]', '{"read": 1, "aside": {"claimed": 1, "confirmed": 1}, "pages": null, "terms": 0, "reused": 0, "windows": 1, "segments": 9, "read_tokens": 480, "dependencies": 0, "aside_checked": "1"}', '2026-12-14 05:17:46.513112+00'),
	('ver_zbkd5vx0fkf3sjwe', 'doc_wczd37v135x5wbd3', '2026-12-08.2', 'done', NULL, '{"about": [{"text": "가상의 지방자치단체인 가람시에서 공유 전동킥보드의 주차 기준과 무단 주차 기기의 견인 절차를 정한 규정이다. KiWi 시연용으로 지어낸 가상의 규정이며, 가람시와 이 규정은 실재하지 않는다.", "segments": ["seg_gwvzz4x8ebag13vk", "seg_xz3j03ke14e5ydjd"]}], "aside": [{"text": "표지와 제정·개정·시행 정보 및 가상 규정임을 밝히는 머리말", "segments": ["seg_gwvzz4x8ebag13vk"]}], "dates": [{"text": "제정 2026. 3. 2., 개정 2026. 9. 1., 시행 2026. 10. 1. (부칙에 따라 최초 시행일은 2026. 4. 1.이었으나 개정으로 2026. 10. 1.로 변경됨)", "segments": ["seg_gwvzz4x8ebag13vk", "seg_xyp9za7jje99wpsj", "seg_5qvvwwcc3qw5564j"]}], "parts": [{"role": "표지와 제정·개정·시행 정보 및 가상 규정임을 밝히는 머리말", "segments": ["seg_gwvzz4x8ebag13vk"]}, {"role": "규정의 목적을 밝힌다.", "segments": ["seg_xz3j03ke14e5ydjd"]}, {"role": "규정에서 사용하는 주요 용어의 뜻을 정의한다.", "segments": ["seg_5f4w8hgvfjcfy865"]}, {"role": "주차 금지구역의 종류와 추가 지정 절차를 정한다.", "segments": ["seg_42f6n4mbs6rqnnp8"]}, {"role": "운영사가 기기에 고유번호와 신고 전화번호를 표시·게시할 의무를 정한다.", "segments": ["seg_3pf56z153qd65214"]}, {"role": "견인 유예시간의 기본 원칙과 예외를 정한다.", "segments": ["seg_41tsmq3nhsbdfw5v"]}, {"role": "견인료와 보관료의 징수 및 계산 방법을 정한다.", "segments": ["seg_4jy27tzyjrm2wz0w"]}, {"role": "운영사의 기기 반환 의무와 기간 경과 시 처분 절차를 정한다.", "segments": ["seg_116mpcc1ckw7wxay"]}, {"role": "시장이 신고 처리 결과를 신고인에게 통지할 기한을 정한다.", "segments": ["seg_5pjnh4eacmmp8pdp"]}, {"role": "운영사가 시장에게 정기적으로 자료를 제출할 의무를 정한다.", "segments": ["seg_3q9agb1fn1x9g5ye"]}, {"role": "규정의 시행일을 정하는 부칙", "segments": ["seg_xyp9za7jje99wpsj", "seg_5qvvwwcc3qw5564j"]}, {"role": "견인료와 보관료의 구체적 금액을 정한 별표", "segments": ["seg_a1qtgqyecq0cqgzk"]}], "scope": [{"text": "가람시 안에서 공유 전동킥보드를 빌려주는 사업자(운영사)와 이용자에게 적용된다.", "segments": ["seg_xz3j03ke14e5ydjd"]}], "terms": [{"term": "공유 전동킥보드", "segment": "seg_5f4w8hgvfjcfy865"}, {"term": "주차 금지구역", "segment": "seg_5f4w8hgvfjcfy865"}, {"term": "견인 유예시간", "segment": "seg_5f4w8hgvfjcfy865"}, {"term": "운영사", "segment": "seg_xz3j03ke14e5ydjd"}], "depends": [{"on": "seg_42f6n4mbs6rqnnp8", "kind": "definition", "note": "용어 ''주차 금지구역''은 제3조에 따라 정해진 구역을 말하므로 제3조의 내용을 참조해야 한다.", "segment": "seg_5f4w8hgvfjcfy865"}, {"on": "seg_42f6n4mbs6rqnnp8", "kind": "condition", "note": "제5조는 주차 금지구역(제3조)에 세워진 기기에 적용된다.", "segment": "seg_41tsmq3nhsbdfw5v"}, {"on": "seg_a1qtgqyecq0cqgzk", "kind": "reference", "note": "제6조제1항은 견인료와 보관료를 별표 1에 따라 징수한다고 규정한다.", "segment": "seg_4jy27tzyjrm2wz0w"}, {"on": "seg_4jy27tzyjrm2wz0w", "kind": "reference", "note": "별표 1의 비고는 보관료가 제6조제2항에 따라 30일분을 넘지 못한다고 밝힌다.", "segment": "seg_a1qtgqyecq0cqgzk"}], "figures": [{"text": "별표 1은 견인료와 보관료의 금액을 구분별로 제시한다. 공유 전동킥보드는 견인료 30,000원, 보관료 12,000원/일이고, 공유 전기자전거는 견인료 40,000원, 보관료 10,000원/일이다. 보관료는 30일분을 넘지 못한다.", "segments": ["seg_a1qtgqyecq0cqgzk"]}], "findings": [{"text": "주차 금지구역은 횡단보도와 그 앞뒤 3미터 이내, 버스정류장 승강장과 그 앞뒤 5미터 이내, 점자블록 위와 지하철역 출입구 앞 3미터 이내로 정해진다. 시장은 보행 안전을 위해 추가로 지정·고시할 수 있다.", "segments": ["seg_42f6n4mbs6rqnnp8"]}, {"text": "견인 유예시간은 시장이 운영사에 신고 사실을 알린 때부터 35분이며, 횡단보도와 버스정류장 승강장에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.", "segments": ["seg_41tsmq3nhsbdfw5v"]}, {"text": "견인료는 공유 전동킥보드 30,000원, 공유 전기자전거 40,000원이며, 보관료는 각각 12,000원/일, 10,000원/일이고 30일분을 넘지 못한다.", "segments": ["seg_4jy27tzyjrm2wz0w", "seg_a1qtgqyecq0cqgzk"]}, {"text": "운영사는 견인된 기기를 견인한 날부터 30일 이내에 찾아가야 하며, 기간이 지나면 시장이 운영사에 한 번 더 알린 뒤 처분할 수 있다.", "segments": ["seg_116mpcc1ckw7wxay"]}, {"text": "시장은 주차 금지구역 신고를 받은 때부터 12시간 이내에 처리 결과를 신고인에게 알려야 한다.", "segments": ["seg_5pjnh4eacmmp8pdp"]}, {"text": "운영사는 매 분기 종료 후 15일 이내에 운영 기기 수, 이용 건수, 견인 건수를 시장에게 제출하여야 한다.", "segments": ["seg_3q9agb1fn1x9g5ye"]}]}', '[{"memo": {"about": [{"text": "가상의 지방자치단체인 가람시에서 공유 전동킥보드의 주차 기준과 무단 주차 기기의 견인 절차를 정한 규정이다. KiWi 시연용으로 지어낸 가상의 규정이며, 가람시와 이 규정은 실재하지 않는다.", "segments": ["seg_gwvzz4x8ebag13vk", "seg_xz3j03ke14e5ydjd"]}], "aside": [{"text": "표지와 제정·개정·시행 정보 및 가상 규정임을 밝히는 머리말", "segments": ["seg_gwvzz4x8ebag13vk"]}], "dates": [{"text": "제정 2026. 3. 2., 개정 2026. 9. 1., 시행 2026. 10. 1. (부칙에 따라 최초 시행일은 2026. 4. 1.이었으나 개정으로 2026. 10. 1.로 변경됨)", "segments": ["seg_gwvzz4x8ebag13vk", "seg_xyp9za7jje99wpsj", "seg_5qvvwwcc3qw5564j"]}], "parts": [{"role": "표지와 제정·개정·시행 정보 및 가상 규정임을 밝히는 머리말", "segments": ["seg_gwvzz4x8ebag13vk"]}, {"role": "규정의 목적을 밝힌다.", "segments": ["seg_xz3j03ke14e5ydjd"]}, {"role": "규정에서 사용하는 주요 용어의 뜻을 정의한다.", "segments": ["seg_5f4w8hgvfjcfy865"]}, {"role": "주차 금지구역의 종류와 추가 지정 절차를 정한다.", "segments": ["seg_42f6n4mbs6rqnnp8"]}, {"role": "운영사가 기기에 고유번호와 신고 전화번호를 표시·게시할 의무를 정한다.", "segments": ["seg_3pf56z153qd65214"]}, {"role": "견인 유예시간의 기본 원칙과 예외를 정한다.", "segments": ["seg_41tsmq3nhsbdfw5v"]}, {"role": "견인료와 보관료의 징수 및 계산 방법을 정한다.", "segments": ["seg_4jy27tzyjrm2wz0w"]}, {"role": "운영사의 기기 반환 의무와 기간 경과 시 처분 절차를 정한다.", "segments": ["seg_116mpcc1ckw7wxay"]}, {"role": "시장이 신고 처리 결과를 신고인에게 통지할 기한을 정한다.", "segments": ["seg_5pjnh4eacmmp8pdp"]}, {"role": "운영사가 시장에게 정기적으로 자료를 제출할 의무를 정한다.", "segments": ["seg_3q9agb1fn1x9g5ye"]}, {"role": "규정의 시행일을 정하는 부칙", "segments": ["seg_xyp9za7jje99wpsj", "seg_5qvvwwcc3qw5564j"]}, {"role": "견인료와 보관료의 구체적 금액을 정한 별표", "segments": ["seg_a1qtgqyecq0cqgzk"]}], "scope": [{"text": "가람시 안에서 공유 전동킥보드를 빌려주는 사업자(운영사)와 이용자에게 적용된다.", "segments": ["seg_xz3j03ke14e5ydjd"]}], "terms": [{"term": "공유 전동킥보드", "segment": "seg_5f4w8hgvfjcfy865"}, {"term": "주차 금지구역", "segment": "seg_5f4w8hgvfjcfy865"}, {"term": "견인 유예시간", "segment": "seg_5f4w8hgvfjcfy865"}, {"term": "운영사", "segment": "seg_xz3j03ke14e5ydjd"}], "depends": [{"on": "seg_42f6n4mbs6rqnnp8", "kind": "definition", "note": "용어 ''주차 금지구역''은 제3조에 따라 정해진 구역을 말하므로 제3조의 내용을 참조해야 한다.", "segment": "seg_5f4w8hgvfjcfy865"}, {"on": "seg_42f6n4mbs6rqnnp8", "kind": "condition", "note": "제5조는 주차 금지구역(제3조)에 세워진 기기에 적용된다.", "segment": "seg_41tsmq3nhsbdfw5v"}, {"on": "seg_42f6n4mbs6rqnnp8", "kind": "exception", "note": "제5조제2항은 제3조제1항제1호 및 제2호의 장소에 세워진 기기에 대해 유예시간 없이 즉시 견인할 수 있도록 예외를 둔다.", "segment": "seg_41tsmq3nhsbdfw5v"}, {"on": "seg_a1qtgqyecq0cqgzk", "kind": "reference", "note": "제6조제1항은 견인료와 보관료를 별표 1에 따라 징수한다고 규정한다.", "segment": "seg_4jy27tzyjrm2wz0w"}, {"on": "seg_4jy27tzyjrm2wz0w", "kind": "reference", "note": "별표 1의 비고는 보관료가 제6조제2항에 따라 30일분을 넘지 못한다고 밝힌다.", "segment": "seg_a1qtgqyecq0cqgzk"}], "figures": [{"text": "별표 1은 견인료와 보관료의 금액을 구분별로 제시한다. 공유 전동킥보드는 견인료 30,000원, 보관료 12,000원/일이고, 공유 전기자전거는 견인료 40,000원, 보관료 10,000원/일이다. 보관료는 30일분을 넘지 못한다.", "segments": ["seg_a1qtgqyecq0cqgzk"]}], "findings": [{"text": "주차 금지구역은 횡단보도와 그 앞뒤 3미터 이내, 버스정류장 승강장과 그 앞뒤 5미터 이내, 점자블록 위와 지하철역 출입구 앞 3미터 이내로 정해진다. 시장은 보행 안전을 위해 추가로 지정·고시할 수 있다.", "segments": ["seg_42f6n4mbs6rqnnp8"]}, {"text": "견인 유예시간은 시장이 운영사에 신고 사실을 알린 때부터 35분이며, 횡단보도와 버스정류장 승강장에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.", "segments": ["seg_41tsmq3nhsbdfw5v"]}, {"text": "견인료는 공유 전동킥보드 30,000원, 공유 전기자전거 40,000원이며, 보관료는 각각 12,000원/일, 10,000원/일이고 30일분을 넘지 못한다.", "segments": ["seg_4jy27tzyjrm2wz0w", "seg_a1qtgqyecq0cqgzk"]}, {"text": "운영사는 견인된 기기를 견인한 날부터 30일 이내에 찾아가야 하며, 기간이 지나면 시장이 운영사에 한 번 더 알린 뒤 처분할 수 있다.", "segments": ["seg_116mpcc1ckw7wxay"]}, {"text": "시장은 주차 금지구역 신고를 받은 때부터 12시간 이내에 처리 결과를 신고인에게 알려야 한다.", "segments": ["seg_5pjnh4eacmmp8pdp"]}, {"text": "운영사는 매 분기 종료 후 15일 이내에 운영 기기 수, 이용 건수, 견인 건수를 시장에게 제출하여야 한다.", "segments": ["seg_3q9agb1fn1x9g5ye"]}]}, "segments": ["seg_gwvzz4x8ebag13vk", "seg_xz3j03ke14e5ydjd", "seg_5f4w8hgvfjcfy865", "seg_42f6n4mbs6rqnnp8", "seg_3pf56z153qd65214", "seg_41tsmq3nhsbdfw5v", "seg_4jy27tzyjrm2wz0w", "seg_116mpcc1ckw7wxay", "seg_5pjnh4eacmmp8pdp", "seg_3q9agb1fn1x9g5ye", "seg_xyp9za7jje99wpsj", "seg_5qvvwwcc3qw5564j", "seg_a1qtgqyecq0cqgzk"]}]', '{"read": 1, "aside": {"claimed": 1, "confirmed": 1}, "pages": 2, "terms": 4, "reused": 0, "windows": 1, "segments": 13, "read_tokens": 825, "dependencies": 4, "aside_checked": "1"}', '2026-12-14 05:17:47.537214+00');


--
-- Data for Name: document_profiles; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.document_profiles VALUES
	('ver_hrpxsx1szf9ndqp6', '{"dates": {"issued": {"value": "2026-03-02", "segments": [0], "confidence": 0.95}, "effective": {"value": "2026-04-01", "segments": [0, 10], "confidence": 0.95}}, "kinds": [{"value": "regulation", "segments": [0, 1], "confidence": 0.95}], "title": {"value": "가람시 공유 전동킥보드 주차 관리 규정", "segments": [0], "confidence": 0.95}, "issuer": {"value": "가람시", "segments": [0], "confidence": 0.9}, "stance": [{"kind": "rules", "whose": "가람시", "segments": [0, 1], "confidence": 0.9}], "subjects": {"value": ["공유 전동킥보드", "주차 관리", "견인", "주차 금지구역"], "segments": [0, 1, 2, 3], "confidence": 0.85}, "languages": {"value": ["ko"], "segments": [0], "confidence": 0.95}, "applies_to": {"value": {"text": "가람시 안에서 공유 전동킥보드를 빌려주는 사업자(운영사)와 이용자", "entities": ["가람시", "운영사", "이용자"]}, "segments": [1], "confidence": 0.9}, "identifiers": {"rule_number": {"value": "가람시 규정 제101호", "segments": [0], "confidence": 0.95}}, "subject_keys": {"value": ["Garam-si", "shared e-scooter", "parking regulation"], "segments": [0, 1], "confidence": 0.7}, "type_specific": {}, "stated_relations": []}', '{regulation}', '{garamsi,parkingregulation,sharedescooter,가람시,견인,공유전동킥보드,운영사,이용자,주차관리,주차금지구역}', 'ee85465f969ffab3bf10cce5a665e5848691d38d93eb501bb04f674ab2d9f62b', 'profile-3', 'deepseek/deepseek-v4-flash', 0.000582, 5412, 527, '[]', '2026-12-14 05:14:17.182187+00'),
	('ver_rtgtaq9v79kwyhbr', '{"dates": {"issued": {"value": "2026-05-20", "segments": [0], "confidence": 0.95}, "effective": {"value": "2026-06-01", "segments": [0, 7], "confidence": 0.95}}, "kinds": [{"value": "regulation", "segments": [0, 1, 2, 3, 4, 5, 6, 7], "confidence": 0.95}], "title": {"value": "가람시 동부구 공유 전동킥보드 주차 운영 세칙", "segments": [0], "confidence": 0.95}, "issuer": {"value": "가람시 동부구", "segments": [0], "confidence": 0.95}, "stance": [{"kind": "rules", "whose": "가람시 동부구", "segments": [0, 1, 2, 3, 4, 5, 6, 7], "confidence": 0.95}], "subjects": {"value": ["공유 전동킥보드", "주차 운영", "견인", "주차 금지구역", "전용 주차구역"], "segments": [0, 1, 2, 3, 4, 5, 6], "confidence": 0.9}, "languages": {"value": ["ko"], "segments": [0, 1, 2, 3, 4, 5, 6, 7], "confidence": 0.95}, "applies_to": {"value": {"text": "동부구 관할 구역에만 적용한다.", "entities": ["동부구 관할 구역"]}, "segments": [2], "confidence": 0.95}, "identifiers": {"rule_number": {"value": "제12호", "segments": [0], "confidence": 0.95}}, "subject_keys": {"value": ["Garam-si", "Dongbu-gu", "shared e-scooter", "parking"], "segments": [0, 1, 2], "confidence": 0.8}, "type_specific": {}, "stated_relations": [{"kind": "refers_to", "target": "「가람시 공유 전동킥보드 주차 관리 규정」", "passage": "이 세칙은 「가람시 공유 전동킥보드 주차 관리 규정」을 동부구 관할 구역에서 시행하는 데 필요한 사항을 정함을 목적으로 한다.", "segments": [1], "confidence": 0.95}, {"kind": "supersedes", "target": "「가람시 공유 전동킥보드 주차 관리 규정」 (동부구 관할 구역에서 같은 사항을 다르게 정한 때에 한하여)", "passage": "동부구 관할 구역에서 이 세칙과 「가람시 공유 전동킥보드 주차 관리 규정」이 같은 사항을 다르게 정한 때에는 이 세칙을 따른다.", "segments": [2], "confidence": 0.9}]}', '{regulation}', '{dongbugu,garamsi,parking,sharedescooter,가람시동부구,견인,공유전동킥보드,동부구관할구역,전용주차구역,주차금지구역,주차운영}', '0e0e55f34e7ed113636708487f2adc9d7dd50350b3d164bc6a928a21332358ff', 'profile-3', 'deepseek/deepseek-v4-flash', 0.000526, 4197, 826, '[]', '2026-12-14 05:14:17.772335+00'),
	('ver_d518kp6s9n86kecs', '{"dates": {"as_of": {"value": "2026-04-14", "segments": [0], "confidence": 0.7}, "issued": {"value": "2026-04-14", "segments": [0], "confidence": 0.99}, "period_covered": {"value": {"to": "2026-12-31", "from": "2025-01-01", "text": "FY2025 (actual) and FY2026 (forecast)"}, "segments": [2], "confidence": 0.8}}, "kinds": [{"value": "analyst report", "segments": [0], "confidence": 0.95}], "title": {"value": "Quillon Mobility: initiating coverage with Buy, target price KRW 48,000", "segments": [0], "confidence": 0.95}, "issuer": {"value": "Ninefold Research", "segments": [0], "confidence": 0.95}, "stance": [{"kind": "opinions", "whose": "Ninefold Research", "segments": [0, 1, 2, 3, 4], "confidence": 0.95}, {"kind": "facts", "whose": "Ninefold Research", "segments": [2, 3], "confidence": 0.8}], "excludes": {"value": {"text": "Nothing here is investment advice.", "entities": []}, "segments": [0], "confidence": 0.8}, "subjects": {"value": ["shared e-scooter", "initiating coverage", "equity research", "RoveDock", "Garam City regulation"], "segments": [0, 1, 3, 4], "confidence": 0.85}, "languages": {"value": ["en"], "segments": [0], "confidence": 0.99}, "applies_to": {"value": {"text": "Quillon Mobility Co., Ltd. – a company operating shared e-scooters in Garam City", "entities": ["Quillon Mobility Co., Ltd."]}, "segments": [1], "confidence": 0.9}, "identifiers": {"series": {"value": {"name": "Equity note", "number": "NR-2026-031"}, "segments": [0], "confidence": 0.8}, "report_id": {"value": "NR-2026-031", "segments": [0], "confidence": 0.99}}, "subject_keys": {"value": ["Quillon Mobility", "Garam City"], "segments": [0, 1], "confidence": 0.8}, "cover_subject": {"value": "Quillon Mobility", "segments": [0], "confidence": 0.9}, "type_specific": {"rating": {"value": "Buy", "segments": [0, 1], "confidence": 0.99}, "target_price": {"value": "KRW 48,000", "segments": [0, 1], "confidence": 0.99}, "target_price_horizon": {"value": "12-month", "segments": [1], "confidence": 0.9}}, "stated_relations": []}', '{"analyst report"}', '{equitynote,equityresearch,garamcity,garamcityregulation,initiatingcoverage,ninefoldresearch,quillonmobility,quillonmobilitycoltd,rovedock,sharedescooter}', 'c910350d19622ff5f93d42d96ba5e4d06d5af478cb4d0b6c4aec04a9c3320114', 'profile-3', 'deepseek/deepseek-v4-flash', 0.000492, 3679, 895, '[{"field": "authors", "reason": "shape"}]', '2026-12-14 05:14:18.082305+00'),
	('ver_xrz0ffq7h4ecqep1', '{"dates": {"issued": {"value": "2026-06-04", "segments": [1], "confidence": 0.95}}, "kinds": [{"value": "minutes", "segments": [0, 1], "confidence": 0.95}], "title": {"value": "공유 전동킥보드 관리 실무회의 결과", "segments": [0], "confidence": 0.95}, "issuer": {"value": "가람시 교통정책과", "segments": [0], "confidence": 0.9}, "stance": [{"kind": "facts", "whose": "가람시 교통정책과", "segments": [1, 3], "confidence": 0.9}, {"kind": "rules", "whose": "가람시 교통정책과", "segments": [4], "confidence": 0.9}], "subjects": {"value": ["공유 전동킥보드", "주차 관리", "견인 유예시간", "보관료", "시범 주차구역"], "segments": [0, 2, 4], "confidence": 0.9}, "languages": {"value": ["ko"], "segments": [0], "confidence": 0.99}, "applies_to": {"value": {"text": "가람시 공유 전동킥보드 주차 관리 규정 개정 및 시범 주차구역 운영에 관한 회의", "entities": ["가람시", "퀼론모빌리티"]}, "segments": [1, 2, 4], "confidence": 0.85}, "identifiers": {}, "type_specific": {"agenda": {"value": ["「가람시 공유 전동킥보드 주차 관리 규정」 제5조의 견인 유예시간 조정", "같은 규정 별표 1의 보관료 조정", "물푸레길 거점 시범 주차구역 운영"], "segments": [2], "confidence": 0.95}, "attendees": {"value": ["교통정책과장", "보행안전팀장", "주차관리팀 주무관 2명", "퀼론모빌리티 운영팀장"], "segments": [1], "confidence": 0.95}, "decisions": {"value": ["규정 제5조의 견인 유예시간을 50분에서 35분으로 줄이는 개정안을 마련하여 2026년 9월 중 공포한다.", "별표 1의 공유 전동킥보드 보관료를 1일 12,000원으로 올린다.", "물푸레길 거점 시범 주차구역(시범사업 코드 GR-PILOT-07)을 2026년 7월 1일부터 3개월 동안 운영한다."], "segments": [4], "confidence": 0.95}, "follow_up": {"value": ["주차관리팀은 개정안 초안을 2026년 6월 30일까지 작성하여 보고한다.", "보행안전팀은 시범 주차구역 운영 결과를 2026년 10월 15일까지 정리한다."], "segments": [5], "confidence": 0.95}, "meeting_date": {"value": "2026-06-04", "segments": [1], "confidence": 0.95}, "meeting_time": {"value": "14:00–15:30", "segments": [1], "confidence": 0.95}, "meeting_place": {"value": "가람시청 별관 3층 소회의실", "segments": [1], "confidence": 0.95}}, "stated_relations": []}', '{minutes}', '{가람시,가람시교통정책과,견인유예시간,공유전동킥보드,보관료,시범주차구역,주차관리,퀼론모빌리티}', 'e699d2507ae6d31c8ce0b388957c5285a2d3a64a760c49672cdc32dff71dac93', 'profile-3', 'deepseek/deepseek-v4-flash', 0.000537, 3970, 998, '[]', '2026-12-14 05:14:18.357361+00'),
	('ver_bcm15be0vv3vepqc', '{"dates": {"issued": {"value": "2026-06-15", "segments": [2], "confidence": 0.9}, "effective": {"value": "2026-07-01", "segments": [2], "confidence": 0.9}}, "kinds": [{"value": "notice", "segments": [0], "confidence": 0.9}], "title": {"value": "하천 산책로 공유 전동킥보드 즉시 견인 구간 지정 공고", "segments": [0], "confidence": 0.9}, "issuer": {"value": "가람시 동부구청", "segments": [0, 2], "confidence": 0.9}, "stance": [{"kind": "rules", "whose": "가람시 동부구청", "segments": [0, 2], "confidence": 0.9}], "subjects": {"value": ["공유 전동킥보드", "견인 구간", "하천 산책로", "주차 운영"], "segments": [0, 1, 2], "confidence": 0.8}, "languages": {"value": ["ko"], "segments": [0], "confidence": 0.9}, "applies_to": {"value": {"text": "물빛천 산책로 (물빛교부터 새봄교까지 2.4킬로미터) 구간에 세워진 공유 전동킥보드", "entities": ["물빛천 산책로"]}, "segments": [1, 2], "confidence": 0.9}, "identifiers": {"rule_number": {"value": "제2026-41호", "segments": [0], "confidence": 0.9}}, "type_specific": {"action": {"value": "이 구간에 세워진 기기는 유예시간 없이 견인합니다.", "segments": [2], "confidence": 0.9}, "designated_section": {"value": "물빛천 산책로 (물빛교부터 새봄교까지 2.4킬로미터)", "segments": [1], "confidence": 0.9}}, "stated_relations": [{"kind": "refers_to", "target": "「가람시 동부구 공유 전동킥보드 주차 운영 세칙」 제3조제2항", "passage": "「가람시 동부구 공유 전동킥보드 주차 운영 세칙」 제3조제2항에 따라", "segments": [0], "confidence": 0.9}]}', '{notice}', '{가람시동부구청,견인구간,공유전동킥보드,물빛천산책로,주차운영,하천산책로}', '690e3715e35ba8aba2f1079970b28761dbce968e18c376fa2e33bf1e451ef0bd', 'profile-3', 'deepseek/deepseek-v4-flash', 0.000426, 3310, 712, '[]', '2026-12-14 05:14:21.51649+00'),
	('ver_2tg5jyn9323dajqj', '{"dates": {"as_of": {"value": "2026-08-20", "segments": [0], "confidence": 0.8}, "issued": {"value": "2026-08-20", "segments": [0], "confidence": 0.95}, "period_covered": {"value": {"to": "2026-12-31", "from": "2026-01-01", "text": "FY2026"}, "segments": [3], "confidence": 0.85}}, "kinds": [{"value": "analyst report", "segments": [0, 1], "confidence": 0.95}], "title": {"value": "Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500", "segments": [0], "confidence": 0.95}, "issuer": {"value": "Ninefold Research", "segments": [0], "confidence": 0.95}, "stance": [{"kind": "opinions", "whose": "Ninefold Research", "segments": [1, 3], "confidence": 0.9}, {"kind": "facts", "whose": "Ninefold Research", "segments": [2, 3], "confidence": 0.85}], "excludes": {"value": {"text": "Fictional document written for the KiWi demo corpus. Ninefold Research, Quillon Mobility and Garam City do not exist, and nothing here is investment advice.", "entities": []}, "segments": [0], "confidence": 0.95}, "subjects": {"value": ["Quillon Mobility", "shared e-scooter parking regulation", "forecast cut", "downgrade", "target price"], "segments": [0, 1, 2], "confidence": 0.85}, "languages": {"value": ["en"], "segments": [0], "confidence": 0.95}, "applies_to": {"value": {"text": "Quillon Mobility Co., Ltd.", "entities": ["Quillon Mobility Co., Ltd."]}, "segments": [1], "confidence": 0.9}, "identifiers": {"series": {"value": {"name": "Equity note", "number": "NR-2026-058"}, "segments": [0], "confidence": 0.9}, "report_id": {"value": "NR-2026-058", "segments": [0], "confidence": 0.95}}, "subject_keys": {"value": ["Quillon Mobility", "Garam City"], "segments": [0, 2], "confidence": 0.8}, "cover_subject": {"value": "Quillon Mobility", "segments": [0], "confidence": 0.9}, "type_specific": {"rating": {"value": "Hold", "segments": [1, 3], "confidence": 0.95}, "target_price": {"value": "KRW 41,500", "segments": [0, 1, 3], "confidence": 0.95}, "previous_rating": {"value": "Buy", "segments": [1, 3], "confidence": 0.95}, "previous_target_price": {"value": "KRW 48,000", "segments": [1, 3], "confidence": 0.95}}, "stated_relations": [{"kind": "supersedes", "target": "initiation note NR-2026-031 of 14 April 2026", "passage": "This note replaces the forecasts in our initiation note NR-2026-031 of 14 April 2026.", "segments": [1], "confidence": 0.95}]}', '{"analyst report"}', '{downgrade,equitynote,forecastcut,garamcity,ninefoldresearch,quillonmobility,quillonmobilitycoltd,sharedescooterparkingregulation,targetprice}', '3e7e40f2718f244ddf631f03c07999f99c763e058047a01f20d12af871e273c3', 'profile-3', 'deepseek/deepseek-v4-flash', 0.000520, 3730, 1023, '[{"field": "authors", "reason": "shape"}]', '2026-12-14 05:14:18.372326+00'),
	('ver_9zxm19ead9qazv9p', '{"dates": {"issued": {"value": "2026-06-30", "segments": [0], "confidence": 0.95}, "period_covered": {"value": {"to": "2026-06", "from": "2026-04", "text": "4월부터 6월까지"}, "segments": [3], "confidence": 0.9}}, "kinds": [{"value": "newsletter", "segments": [0], "confidence": 0.9}, {"value": "bulletin", "segments": [0], "confidence": 0.9}], "title": {"value": "가람 모빌리티 소식 제2호", "segments": [0], "confidence": 0.95}, "issuer": {"value": "가람시 교통정책과", "segments": [0], "confidence": 0.95}, "stance": [{"kind": "facts", "whose": "가람시 교통정책과", "segments": [1, 2, 3, 4], "confidence": 0.9}], "subjects": {"value": ["공유 전동킥보드", "주차 규정", "견인", "거치대 설치", "동부구"], "segments": [1, 2, 3, 4], "confidence": 0.85}, "languages": {"value": ["ko"], "segments": [0], "confidence": 0.99}, "applies_to": {"value": {"text": "가람시 동부구 공유 전동킥보드 주차 운영 세칙 시행 관련 내용", "entities": ["가람시 동부구", "가람시"]}, "segments": [1, 2, 3, 4], "confidence": 0.85}, "identifiers": {"series": {"value": {"name": "가람 모빌리티 소식", "number": "2"}, "segments": [0], "confidence": 0.95}}, "subject_keys": {"value": ["Garam", "Dongbu-gu", "shared e-scooter", "parking regulation", "towing"], "segments": [0, 1, 2, 3, 4], "confidence": 0.7}, "type_specific": {}, "stated_relations": [{"kind": "part_of_series", "target": "가람 모빌리티 소식 제3호", "passage": "제3호에서는 거치대 설치 뒤 달라진 주차 실태를 소개합니다.", "segments": [5], "confidence": 0.9}]}', '{newsletter,bulletin}', '{dongbugu,garam,parkingregulation,sharedescooter,towing,가람모빌리티소식,가람시,가람시교통정책과,가람시동부구,거치대설치,견인,공유전동킥보드,동부구,주차규정}', '3ab6208679c8569c13f27157afc18e80835c9acc11ea1b4b9b99e2dc4dd57059', 'profile-3', 'deepseek/deepseek-v4-flash', 0.000462, 3603, 765, '[{"field": "authors", "reason": "shape"}, {"field": "dates.effective", "reason": "not_rules"}]', '2026-12-14 05:14:25.305873+00'),
	('ver_dqfqm5ayft475fws', '{"dates": {"issued": {"value": "2026-04-30", "segments": [0], "confidence": 0.95}, "period_covered": {"value": {"to": "2026-03-31", "from": "2026-03-01", "text": "3월 한 달"}, "segments": [2], "confidence": 0.85}}, "kinds": [{"value": "newsletter", "segments": [0], "confidence": 0.9}, {"value": "bulletin", "segments": [0], "confidence": 0.8}], "title": {"value": "가람 모빌리티 소식 제1호", "segments": [0], "confidence": 0.95}, "issuer": {"value": "가람시 교통정책과", "segments": [0], "confidence": 0.95}, "stance": [{"kind": "facts", "whose": "가람시 교통정책과", "segments": [1, 2, 3], "confidence": 0.9}], "subjects": {"value": ["공유 전동킥보드", "주차 관리", "견인 실적", "신고 방법"], "segments": [1, 2, 3], "confidence": 0.85}, "languages": {"value": ["ko"], "segments": [0], "confidence": 0.99}, "applies_to": {"value": {"text": "가람시에서 공유 전동킥보드 주차 관리 규정이 적용되는 지역 및 운영사", "entities": ["가람시"]}, "segments": [1], "confidence": 0.8}, "identifiers": {"series": {"value": {"name": "가람 모빌리티 소식", "number": "1"}, "segments": [0], "confidence": 0.95}}, "subject_keys": {"value": ["Garam", "shared e-scooter", "parking regulation"], "segments": [0, 1], "confidence": 0.7}, "type_specific": {}, "stated_relations": [{"kind": "part_of_series", "target": "가람 모빌리티 소식 제2호", "passage": "제2호에서는 동부구 세칙과 거치대 설치 계획을 소개합니다.", "segments": [4], "confidence": 0.9}]}', '{newsletter,bulletin}', '{garam,parkingregulation,sharedescooter,가람모빌리티소식,가람시,가람시교통정책과,견인실적,공유전동킥보드,신고방법,주차관리}', '1107ef35c2aef7149a9174566a2ddb8c90e24b0418aac94ef11b871e005682a6', 'profile-3', 'deepseek/deepseek-v4-flash', 0.000447, 3531, 718, '[{"field": "authors", "reason": "shape"}, {"field": "dates.effective", "reason": "not_rules"}]', '2026-12-14 05:14:22.35527+00'),
	('ver_v0gg2zskx3tfzt9e', '{"dates": {"as_of": {"value": "2026-05-07", "segments": [0], "confidence": 0.8}, "issued": {"value": "2026-05-07", "segments": [0], "confidence": 0.95}, "period_covered": {"value": {"to": "2026", "from": "2025", "text": "2025년(실적) ~ 2026년(전망)"}, "segments": [2], "confidence": 0.85}}, "kinds": [{"value": "analyst report", "segments": [0], "confidence": 0.95}], "title": {"value": "퀼론모빌리티: 투자의견 중립, 목표주가 39,000원", "segments": [0], "confidence": 0.95}, "issuer": {"value": "서린투자리서치", "segments": [0], "confidence": 0.95}, "stance": [{"kind": "opinions", "whose": "서린투자리서치", "segments": [0, 1], "confidence": 0.9}, {"kind": "facts", "whose": "서린투자리서치", "segments": [2], "confidence": 0.8}], "excludes": {"value": {"text": "이 보고서는 KiWi 시연용으로 지어낸 가상 문서이다. 서린투자리서치와 퀼론모빌리티는 실재하지 않으며, 투자 권유가 아니다.", "entities": []}, "segments": [0], "confidence": 0.95}, "subjects": {"value": ["공유 전동킥보드", "투자의견", "목표주가", "실적 전망", "위험 요인"], "segments": [0, 1, 2, 3, 4], "confidence": 0.85}, "languages": {"value": ["ko"], "segments": [0], "confidence": 0.95}, "applies_to": {"value": {"text": "퀼론모빌리티에 대한 투자의견 및 목표주가", "entities": ["퀼론모빌리티"]}, "segments": [0, 1], "confidence": 0.9}, "identifiers": {"series": {"value": {"name": "기업분석", "number": "SR-0507"}, "segments": [0], "confidence": 0.8}, "report_id": {"value": "SR-0507", "segments": [0], "confidence": 0.95}}, "subject_keys": {"value": ["Quillon Mobility", "Seorin Investment Research"], "segments": [0], "confidence": 0.8}, "cover_subject": {"value": "퀼론모빌리티", "segments": [0], "confidence": 0.9}, "type_specific": {"target_price": {"value": "39,000원", "segments": [0, 1], "confidence": 0.95}, "investment_opinion": {"value": "중립", "segments": [0, 1], "confidence": 0.95}, "target_price_period": {"value": "12개월", "segments": [1], "confidence": 0.9}}, "stated_relations": []}', '{"analyst report"}', '{quillonmobility,seorininvestmentresearch,공유전동킥보드,기업분석,목표주가,서린투자리서치,실적전망,위험요인,퀼론모빌리티,투자의견}', 'bc52b49d155611a82f7edb735ef289b15b7b92acbf0550cb3fa5f07b9edbddf6', 'profile-3', 'deepseek/deepseek-v4-flash', 0.000511, 3754, 962, '[{"field": "authors", "reason": "shape"}]', '2026-12-14 05:14:22.991205+00'),
	('ver_pg8x2vax93xnp49z', '{"dates": {"issued": {"value": "2026-05-08", "segments": [0], "confidence": 0.9}}, "kinds": [{"value": "correction", "segments": [0], "confidence": 0.9}, {"value": "notice", "segments": [0], "confidence": 0.8}], "title": {"value": "가람 모빌리티 소식 제1호 정정 안내", "segments": [0], "confidence": 0.9}, "issuer": {"value": "가람시 교통정책과", "segments": [0], "confidence": 0.9}, "stance": [{"kind": "facts", "whose": "가람시 교통정책과", "segments": [0], "confidence": 0.9}], "subjects": {"value": ["견인 실적", "정정", "공유 전동킥보드"], "segments": [0], "confidence": 0.8}, "languages": {"value": ["ko"], "segments": [0], "confidence": 0.9}, "applies_to": {"value": {"text": "2026년 4월 30일에 발행한 「가람 모빌리티 소식 제1호」의 \"3월 견인 실적\"에 대한 정정", "entities": ["가람 모빌리티 소식 제1호"]}, "segments": [0], "confidence": 0.9}, "identifiers": {}, "type_specific": {"error_reason": {"value": "집계 과정에서 같은 기기를 두 번 센 36건이 있었습니다.", "segments": [0], "confidence": 0.9}, "original_value": {"value": "1,284건", "segments": [0], "confidence": 0.9}, "corrected_value": {"value": "1,248건", "segments": [0], "confidence": 0.9}}, "stated_relations": [{"kind": "corrects", "target": "가람 모빌리티 소식 제1호", "passage": "2026년 4월 30일에 발행한 「가람 모빌리티 소식 제1호」의 \"3월 견인 실적\"에 잘못된 숫자가 있어 바로잡습니다.", "segments": [0], "confidence": 0.9}]}', '{correction,notice}', '{가람모빌리티소식제1호,가람시교통정책과,견인실적,공유전동킥보드,정정}', '7ce64b5f572e51183d4c463b45dc9075f58c3f827e9aa217ef709c5641147032', 'profile-3', 'deepseek/deepseek-v4-flash', 0.000392, 3061, 649, '[]', '2026-12-14 05:14:25.135254+00'),
	('ver_s25ategsea6jj4n5', '{"dates": {"issued": {"value": "2026-08-14", "segments": [0], "confidence": 0.9}, "period_covered": {"value": {"to": "2026-06", "from": "2026-01", "text": "First Half 2026"}, "segments": [0], "confidence": 0.9}}, "kinds": [{"value": "report", "segments": [0], "confidence": 0.9}], "title": {"value": "Quillon Mobility Operating Report, First Half 2026", "segments": [0], "confidence": 0.9}, "issuer": {"value": "Quillon Mobility Co., Ltd.", "segments": [0], "confidence": 0.9}, "stance": [{"kind": "facts", "whose": "Quillon Mobility Co., Ltd.", "segments": [0, 1, 2, 3], "confidence": 0.9}, {"kind": "opinions", "whose": "Quillon Mobility Co., Ltd.", "segments": [4], "confidence": 0.8}], "subjects": {"value": ["operating results", "district performance", "towing and storage", "fleet utilization", "outlook"], "segments": [0, 1, 2, 3, 4], "confidence": 0.8}, "languages": {"value": ["en"], "segments": [0], "confidence": 0.9}, "applies_to": {"value": {"text": "Report to shareholders of Quillon Mobility Co., Ltd.", "entities": ["Quillon Mobility Co., Ltd."]}, "segments": [0], "confidence": 0.8}, "identifiers": {"report_id": {"value": "Quillon Mobility Operating Report, First Half 2026", "segments": [0], "confidence": 0.8}}, "subject_keys": {"value": ["Quillon Mobility"], "segments": [0], "confidence": 0.9}, "type_specific": {"report_type": {"value": "Report to shareholders", "segments": [0], "confidence": 0.9}}, "stated_relations": []}', '{report}', '{districtperformance,fleetutilization,operatingresults,outlook,quillonmobility,quillonmobilitycoltd,towingandstorage}', '6124c4b5a03529cdaf4356936f30d6988c13cae1217c5369464eed181901ba4c', 'profile-3', 'deepseek/deepseek-v4-flash', 0.000308, 4073, 594, '[]', '2026-12-14 05:14:28.209374+00'),
	('ver_v5ffjf621v8mkbbn', '{"dates": {"issued": {"value": "2026-02-10", "segments": [0], "confidence": 0.99}, "period_covered": {"value": {"to": null, "from": null, "text": "14 survey days, seven before and seven after the docks opened"}, "segments": [2], "confidence": 0.8}}, "kinds": [{"value": "research paper", "segments": [0], "confidence": 0.9}, {"value": "report", "segments": [0], "confidence": 0.8}], "title": {"value": "Parking Compliance near E-Scooter Docks", "segments": [0], "confidence": 0.95}, "issuer": {"value": "Garam Urban Mobility Lab", "segments": [0], "confidence": 0.95}, "stance": [{"kind": "facts", "whose": "Garam Urban Mobility Lab", "segments": [0, 2, 3], "confidence": 0.9}, {"kind": "opinions", "whose": "Garam Urban Mobility Lab", "segments": [4], "confidence": 0.8}], "subjects": {"value": ["e-scooter parking", "docking points", "compliance", "urban mobility", "survey"], "segments": [0, 1, 2], "confidence": 0.85}, "languages": {"value": ["en"], "segments": [0], "confidence": 0.99}, "applies_to": {"value": {"text": "The document is a working note about a survey of e-scooter parking compliance in a pilot area of Garam City, before and after docking points were installed.", "entities": ["Garam City", "pilot area"]}, "segments": [0, 1], "confidence": 0.9}, "identifiers": {"series": {"value": {"name": "Working Note", "number": "2026-03"}, "segments": [0], "confidence": 0.95}, "report_id": {"value": "Working Note 2026-03", "segments": [0], "confidence": 0.99}}, "subject_keys": {"value": ["Garam City", "e-scooter", "docking station"], "segments": [0, 1], "confidence": 0.8}, "type_specific": {}, "stated_relations": [{"kind": "refers_to", "target": "Garam Urban Mobility Lab (2025). Sidewalk Occupancy Survey 2025. Working Note 2025-07.", "passage": "Earlier surveys found blocked tactile paving to be the most frequent complaint [1]", "segments": [4], "confidence": 0.9}, {"kind": "refers_to", "target": "Northshore Transit Institute (2024). Towing and Relocation Costs of Dockless Vehicles. Report NTI-24-3.", "passage": "towing to be the costliest response for operators [2]", "segments": [4], "confidence": 0.9}, {"kind": "refers_to", "target": "Garam City Transport Policy Division (2026). Draft Shared E-Scooter Parking Regulation, consultation edition, January 2026.", "passage": "the zones named in the city''s draft regulation [3]", "segments": [2], "confidence": 0.9}]}', '{"research paper",report}', '{compliance,dockingpoints,dockingstation,escooter,escooterparking,garamcity,garamurbanmobilitylab,pilotarea,survey,urbanmobility,workingnote}', '4ab4dd21b50ea5979c4546f43c4d0eb8f54df70314a6fc131377e0cf776cc26e', 'profile-3', 'deepseek/deepseek-v4-flash', 0.000572, 4538, 911, '[{"field": "authors", "reason": "shape"}]', '2026-12-14 05:14:28.901861+00'),
	('ver_qf5y1y3r5hnjz937', '{"dates": {"issued": {"value": "2026-02-10", "segments": [0], "confidence": 0.95}}, "kinds": [{"value": "research paper", "segments": [0, 1, 2], "confidence": 0.9}], "title": {"value": "거치대 주변 공유 전동킥보드의 주차 준수", "segments": [0], "confidence": 0.95}, "issuer": {"value": "가람 도시모빌리티 연구실", "segments": [0], "confidence": 0.9}, "stance": [{"kind": "facts", "whose": "가람 도시모빌리티 연구실", "segments": [1, 3, 4], "confidence": 0.9}, {"kind": "opinions", "whose": "가람 도시모빌리티 연구실", "segments": [5], "confidence": 0.8}], "subjects": {"value": ["공유 전동킥보드", "주차 준수", "거치대 효과", "도시 모빌리티"], "segments": [0, 1, 2], "confidence": 0.8}, "languages": {"value": ["ko"], "segments": [0], "confidence": 0.95}, "applies_to": {"value": {"text": "가람시 시범 지역의 공유 전동킥보드 주차 관찰 연구", "entities": ["가람시 시범 지역"]}, "segments": [1, 3], "confidence": 0.8}, "identifiers": {"series": {"value": {"name": "실무 노트", "number": "2026-03"}, "segments": [0], "confidence": 0.9}, "report_id": {"value": "2026-03", "segments": [0], "confidence": 0.9}}, "type_specific": {}, "stated_relations": [{"kind": "translates", "target": "영어 원문", "passage": "2026년 2월 10일 (영어 원문의 한국어 번역본)", "segments": [0], "confidence": 0.9}]}', '{"research paper"}', '{가람도시모빌리티연구실,가람시시범지역,거치대효과,공유전동킥보드,도시모빌리티,실무노트,주차준수}', '87fa034f7ebf0a999b72eb2d723099d31a708299b7993d6dd0b973e39b0b62dc', 'profile-3', 'deepseek/deepseek-v4-flash', 0.000593, 5127, 730, '[{"field": "authors", "reason": "shape"}, {"field": "dates.period_covered", "reason": "shape"}]', '2026-12-14 05:14:31.423689+00'),
	('ver_5f2kabd5j52a6tjw', '{"dates": {"issued": {"value": "2026-05", "segments": [0], "confidence": 0.9}}, "kinds": [{"value": "manual", "segments": [0], "confidence": 0.95}], "title": {"value": "RoveDock RD-200 Docking Station Installation and Operation Manual", "segments": [0], "confidence": 0.95}, "issuer": {"value": "Quillon Mobility Co., Ltd.", "segments": [0], "confidence": 0.95}, "stance": [{"kind": "rules", "whose": "Quillon Mobility Co., Ltd.", "segments": [0, 1, 7, 8, 9, 10, 11, 14, 15, 16, 17, 18, 19, 21, 22, 23, 24, 26, 27, 28, 31, 32, 33, 36, 37, 38, 39, 40, 41], "confidence": 0.9}], "subjects": {"value": ["docking station", "installation", "operation", "safety", "maintenance", "troubleshooting"], "segments": [0, 1, 7, 35, 40], "confidence": 0.9}, "languages": {"value": ["en"], "segments": [0], "confidence": 0.95}, "applies_to": {"value": {"text": "This manual covers two models: the RD-200 with six bays and the RD-200X with ten bays.", "entities": ["RD-200", "RD-200X"]}, "segments": [0], "confidence": 0.95}, "identifiers": {"edition": {"value": "Edition 1.2", "segments": [0], "confidence": 0.95}}, "subject_keys": {"value": ["RoveDock RD-200", "RoveDock RD-200X"], "segments": [0], "confidence": 0.9}, "cover_subject": {"value": "RoveDock RD-200 Docking Station", "segments": [0], "confidence": 0.95}, "type_specific": {"product_model": {"value": "RD-200, RD-200X", "segments": [0], "confidence": 0.95}}, "stated_relations": []}', '{manual}', '{dockingstation,installation,maintenance,operation,quillonmobilitycoltd,rd200,rd200x,rovedockrd200,rovedockrd200x,safety,troubleshooting}', 'bcb86a36db100fb020c758ad65e9b7ca6d60840384c0ecb5e1b7ec1004c118db', 'profile-3', 'deepseek/deepseek-v4-flash', 0.000851, 8046, 706, '[]', '2026-12-14 05:14:34.456814+00'),
	('ver_1vhwcv5eeg99kzt9', '{"dates": {"as_of": {"value": "2026-06-30", "segments": [0], "confidence": 0.9}, "period_covered": {"value": {"to": "2026-06", "from": "2025-07", "text": "2025-Q3 to 2026-Q2"}, "segments": [0], "confidence": 0.9}}, "kinds": [{"value": "data table", "segments": [0], "confidence": 0.9}], "title": {"value": "Quillon Mobility quarterly figures as of 30 June 2026", "segments": [0], "confidence": 0.9}, "issuer": {"value": "Quillon Mobility", "segments": [0], "confidence": 0.8}, "stance": [{"kind": "facts", "whose": "Quillon Mobility", "segments": [0], "confidence": 0.9}], "subjects": {"value": ["quarterly figures", "revenue", "rides", "active scooters", "towing and storage fees"], "segments": [0], "confidence": 0.8}, "languages": {"value": ["en"], "segments": [0], "confidence": 0.9}, "applies_to": {"value": {"text": "Quillon Mobility quarterly figures", "entities": ["Quillon Mobility"]}, "segments": [0], "confidence": 0.8}, "identifiers": {}, "subject_keys": {"value": ["Quillon Mobility"], "segments": [0], "confidence": 0.8}, "type_specific": {"table_headers": {"value": ["Quarter", "Revenue (KRW million)", "Rides (thousand)", "Active scooters (units)", "Towing and storage fees paid (KRW million)"], "segments": [0], "confidence": 0.9}}, "stated_relations": []}', '{"data table"}', '{activescooters,quarterlyfigures,quillonmobility,revenue,rides,towingandstoragefees}', '53abf3f0723bf53ca1377230fe22c1983571bd5f058efb4543dc9cf2d7d677a8', 'profile-3', 'deepseek/deepseek-v4-flash', 0.000350, 2869, 511, '[]', '2026-12-14 05:14:35.451128+00'),
	('ver_0dgwjvpha6s1gmhr', '{"dates": {"as_of": {"value": "2026-07-01", "segments": [4], "confidence": 0.9}, "issued": {"value": "2026-07-01", "segments": [0], "confidence": 0.95}}, "kinds": [{"value": "slide deck", "segments": [0], "confidence": 0.95}], "title": {"value": "RoveDock launch in Garam City", "segments": [0], "confidence": 0.95}, "issuer": {"value": "Quillon Mobility", "segments": [0], "confidence": 0.95}, "stance": [{"kind": "facts", "whose": "Quillon Mobility", "segments": [1, 2, 4, 5, 6], "confidence": 0.9}], "subjects": {"value": ["dock", "scooter parking", "compliance", "rollout plan", "pricing"], "segments": [1, 2, 4, 5, 6], "confidence": 0.85}, "languages": {"value": ["en"], "segments": [0], "confidence": 0.95}, "applies_to": {"value": {"text": "RoveDock launch in Garam City", "entities": ["Garam City"]}, "segments": [0], "confidence": 0.9}, "identifiers": {}, "type_specific": {}, "stated_relations": []}', '{"slide deck"}', '{compliance,dock,garamcity,pricing,quillonmobility,rolloutplan,scooterparking}', '9fb926e48f5fd2926059c54591cf55dcf8c1a01a1e38fd0e5faccf9587706d65', 'profile-3', 'deepseek/deepseek-v4-flash', 0.000396, 3579, 411, '[{"field": "authors", "reason": "shape"}]', '2026-12-14 05:14:35.957249+00'),
	('ver_xhgxz6t48r9ykemv', '{"dates": {"period_covered": {"value": {"to": "2026-06", "from": "2026-01", "text": "2026-Q1 ~ 2026-Q2"}, "segments": [0], "confidence": 0.9}}, "kinds": [{"value": "data table", "segments": [0], "confidence": 0.95}], "stance": [], "subjects": {"value": ["견인", "보관료", "구별 통계", "2026년"], "segments": [0], "confidence": 0.85}, "languages": {"value": ["ko"], "segments": [0], "confidence": 0.95}, "applies_to": {"value": {"text": "동부구, 서부구, 중앙구의 2026년 1분기 및 2분기 견인 및 보관 데이터", "entities": ["동부구", "서부구", "중앙구"]}, "segments": [0], "confidence": 0.9}, "identifiers": {}, "subject_keys": {"value": ["garam", "towing", "district"], "segments": [0], "confidence": 0.7}, "type_specific": {"columns": {"value": ["구", "분기", "견인 대수(대)", "보관료 수입(천원)", "평균 보관 일수(일)"], "segments": [0], "confidence": 0.95}}, "described_title": {"value": "구별 견인 대수, 보관료 수입, 평균 보관 일수 (2026년 분기별)", "segments": [0], "confidence": 0.9}, "stated_relations": []}', '{"data table"}', '{2026년,district,garam,towing,견인,구별통계,동부구,보관료,서부구,중앙구}', 'eba1bc57f16f3215ebd489011922ba2396921532b14d3307a2a81c480cdbdf12', 'profile-3', 'deepseek/deepseek-v4-flash', 0.000339, 2868, 450, '[]', '2026-12-14 05:14:37.357515+00'),
	('ver_zbkd5vx0fkf3sjwe', '{"dates": {"issued": {"value": "2026-03-02", "segments": [0], "confidence": 0.95}, "effective": {"value": "2026-10-01", "segments": [0, 11], "confidence": 0.95}}, "kinds": [{"value": "regulation", "segments": [0, 1], "confidence": 0.95}], "title": {"value": "가람시 공유 전동킥보드 주차 관리 규정", "segments": [0], "confidence": 0.95}, "issuer": {"value": "가람시", "segments": [0], "confidence": 0.9}, "stance": [{"kind": "rules", "whose": "가람시", "segments": [0, 1], "confidence": 0.95}], "subjects": {"value": ["공유 전동킥보드", "주차 관리", "견인 절차", "주차 금지구역"], "segments": [0, 1, 2, 3], "confidence": 0.85}, "languages": {"value": ["ko"], "segments": [0], "confidence": 0.95}, "applies_to": {"value": {"text": "가람시 안에서 공유 전동킥보드를 빌려주는 사업자(운영사)와 이용자", "entities": ["가람시", "운영사", "이용자"]}, "segments": [1], "confidence": 0.9}, "identifiers": {"rule_number": {"value": "제117호", "segments": [0, 11], "confidence": 0.9}}, "subject_keys": {"value": ["Garam-si", "shared e-scooter", "parking regulation"], "segments": [0, 1], "confidence": 0.8}, "type_specific": {}, "stated_relations": [{"kind": "amends", "target": "가람시 규정 제101호", "passage": "개정 2026. 9. 1. 가람시 규정 제117호", "segments": [0], "confidence": 0.9}]}', '{regulation}', '{garamsi,parkingregulation,sharedescooter,가람시,견인절차,공유전동킥보드,운영사,이용자,주차관리,주차금지구역}', 'f7d2716edf42bb03d120cfc31878a68b9a024dd5a18603d9441339b9d55bf69e', 'profile-3', 'deepseek/deepseek-v4-flash', 0.000613, 5596, 605, '[]', '2026-12-14 05:17:37.759284+00'),
	('ver_2hrxfk0bv1qntnsx', '{"dates": {"issued": {"value": "2026-05-20", "segments": [0], "confidence": 0.99}, "effective": {"value": "2026-12-01", "segments": [0, 8], "confidence": 0.99}}, "kinds": [{"value": "regulation", "segments": [0], "confidence": 0.95}, {"value": "law", "segments": [0], "confidence": 0.7}], "title": {"value": "가람시 동부구 공유 전동킥보드 주차 운영 세칙", "segments": [0], "confidence": 0.99}, "issuer": {"value": "가람시 동부구", "segments": [0], "confidence": 0.99}, "stance": [{"kind": "rules", "whose": "가람시 동부구", "segments": [0], "confidence": 0.99}], "subjects": {"value": ["공유 전동킥보드", "주차 운영", "견인", "세칙"], "segments": [0, 1, 2, 3], "confidence": 0.9}, "languages": {"value": ["ko"], "segments": [0], "confidence": 0.99}, "applies_to": {"value": {"text": "동부구 관할 구역에만 적용한다.", "entities": ["동부구 관할 구역"]}, "segments": [2], "confidence": 0.99}, "identifiers": {"edition": {"value": "개정 제15호", "segments": [0], "confidence": 0.99}, "rule_number": {"value": "제12호", "segments": [0], "confidence": 0.99}}, "type_specific": {"applies_to_relation": {"value": "이 세칙과 「가람시 공유 전동킥보드 주차 관리 규정」이 같은 사항을 다르게 정한 때에는 이 세칙을 따른다.", "segments": [2], "confidence": 0.99}}, "stated_relations": [{"kind": "refers_to", "target": "「가람시 공유 전동킥보드 주차 관리 규정」", "passage": "이 세칙은 「가람시 공유 전동킥보드 주차 관리 규정」을 동부구 관할 구역에서 시행하는 데 필요한 사항을 정함을 목적으로 한다.", "segments": [1], "confidence": 0.99}, {"kind": "supersedes", "target": "가람시 동부구 세칙 제12호 (2026. 5. 20. 제정)", "passage": "개정 2026. 11. 16. 가람시 동부구 세칙 제15호", "segments": [0], "confidence": 0.95}]}', '{regulation,law}', '{가람시동부구,견인,공유전동킥보드,동부구관할구역,세칙,주차운영}', '0687750ae604fb7e59e722eafc10c30de9faaef52f52183f65093f57846b2b83', 'profile-3', 'deepseek/deepseek-v4-flash', 0.000543, 4478, 777, '[]', '2026-12-14 05:17:38.163381+00');


--
-- Data for Name: document_relations; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.document_relations VALUES
	('rel_hs46nwqs1e5571vx', 'doc_xdppx9gkh79wdgq1', 'doc_25t0y373gv3qbttr', 'ver_2tg5jyn9323dajqj', 'ver_d518kp6s9n86kecs', 'series_next', 'confirmed', 0.95, '{"rule": "model; a later note replacing views: the next, not a replacement", "history": [{"at": "2026-12-14T05:14:19.537Z", "kind": "series_next", "status": "confirmed", "decided_by": "model", "decided_by_user": null}], "signals": {"kinds": "same", "later": "this", "scope": "same", "issuer": "same", "series": "same", "shared": 0, "authors": "unknown", "languages": "same", "same_text": false, "sha_equal": false, "statements": [{"by": "this", "kind": "supersedes", "target": "initiation note NR-2026-031 of 14 April 2026", "passage": "This note replaces the forecasts in our initiation note NR-2026-031 of 14 April 2026.", "segments": [1]}], "installment": "different", "title_equal": false, "subject_keys": "same", "cover_subject": "same", "share_of_this": 0, "statute_chain": null, "share_of_other": 0, "lays_down_rules": false, "same_source_path": false, "says_translation": null, "title_similarity": 0.521, "rule_number_equal": false}, "verdict": {"from": "this", "reasons": "문서 A가 스스로 ''This note replaces the forecasts in our initiation note NR-2026-031 of 14 April 2026''라고 밝히며 문서 B(initiation note NR-2026-031)를 대체한다고 명시함.", "evidence": [{"doc": "this", "segment": 1}], "relation": "supersedes", "confidence": 0.95}}', 'model', NULL, '', '2026-12-14 05:14:19.537654+00', '2026-12-14 05:14:37.535081+00'),
	('rel_9cpkxgs4w8bseecn', 'doc_6zwh6kga778cg85m', 'doc_25t0y373gv3qbttr', 'ver_v0gg2zskx3tfzt9e', 'ver_d518kp6s9n86kecs', 'same_subject', 'confirmed', 0.8, '{"rule": "model, same subject named", "history": [{"at": "2026-12-14T05:14:24.933Z", "kind": "same_subject", "status": "confirmed", "decided_by": "model", "decided_by_user": null}], "signals": {"kinds": "same", "later": "this", "scope": "different", "issuer": "different", "series": "different", "shared": 0, "authors": "unknown", "languages": "different", "same_text": false, "sha_equal": false, "statements": [], "installment": "unknown", "title_equal": false, "subject_keys": "same", "cover_subject": "unknown", "share_of_this": 0, "statute_chain": null, "share_of_other": 0, "lays_down_rules": false, "same_source_path": false, "says_translation": null, "title_similarity": 0.074, "rule_number_equal": false}, "verdict": {"from": null, "reasons": "두 문서 모두 퀼론모빌리티(Quillon Mobility)라는 동일한 회사에 대한 애널리스트 리포트로, 공유 전동킥보드 시장과 실적 전망을 다루고 있습니다. 발행 주체(Ninefold Research vs 서린투자리서치), 언어(영어 vs 한국어), 날짜(2026-04-14 vs 2026-05-07)가 다르므로 revision_of나 series_next가 아닙니다. 문서 A가 문서 B를 언급하지 않으므로 corrects/retracts/supersedes도 아닙니다. 번역 관계도 아닙니다. 따라서 동일한 대상(퀼론모빌리티)에 대한 독립된 분석 보고서로 same_subject입니다.", "evidence": [{"doc": "other", "segment": 0}, {"doc": "this", "segment": 0}], "relation": "same_subject", "confidence": 0.8}}', 'model', NULL, '', '2026-12-14 05:14:24.933914+00', '2026-12-14 05:14:45.166461+00'),
	('rel_39g6xgkse51cxp8n', 'doc_bez6fy5a3944bp5f', 'doc_w40pbqv1pf3c5k58', 'ver_9zxm19ead9qazv9p', 'ver_dqfqm5ayft475fws', 'series_next', 'confirmed', 0.95, '{"rule": "model, signals agree", "history": [{"at": "2026-12-14T05:14:28.381Z", "kind": "series_next", "status": "confirmed", "decided_by": "model", "decided_by_user": null}, {"at": "2026-12-14T05:14:39.735Z", "kind": "series_next", "status": "confirmed", "decided_by": "model", "decided_by_user": null}], "signals": {"kinds": "same", "later": "this", "scope": "same", "issuer": "same", "series": "same", "shared": 0, "authors": "unknown", "languages": "same", "same_text": false, "sha_equal": false, "statements": [{"by": "other", "kind": "part_of_series", "target": "가람 모빌리티 소식 제2호", "passage": "제2호에서는 동부구 세칙과 거치대 설치 계획을 소개합니다.", "segments": [4]}], "installment": "different", "title_equal": false, "subject_keys": "same", "cover_subject": "unknown", "share_of_this": 0, "statute_chain": null, "share_of_other": 0, "lays_down_rules": false, "same_source_path": false, "says_translation": null, "title_similarity": 0.8, "rule_number_equal": false}, "verdict": {"from": "this", "reasons": "같은 발행처(가람시 교통정책과)가 같은 연속물 ''가람 모빌리티 소식''의 다른 회차(제2호와 제1호)를 발행했으며, 각 문서가 다음 호를 언급하며 연속성을 나타냄. 내용이 서로를 고친 것이 아니라 새로 쓴 회차임.", "evidence": [{"doc": "this", "segment": 0}, {"doc": "other", "segment": 0}, {"doc": "this", "segment": 5}, {"doc": "other", "segment": 4}], "relation": "series_next", "confidence": 0.95}}', 'model', NULL, '', '2026-12-14 05:14:28.381486+00', '2026-12-14 05:14:52.475862+00'),
	('rel_1sxp1mbdcjbdwn7a', 'doc_x1bym0n10r8zqck4', 'doc_25t0y373gv3qbttr', 'ver_s25ategsea6jj4n5', 'ver_d518kp6s9n86kecs', 'same_subject', 'uncertain', 0.7, '{"rule": "model unsure", "history": [{"at": "2026-12-14T05:14:30.997Z", "kind": "same_subject", "status": "uncertain", "decided_by": "model", "decided_by_user": null}], "signals": {"kinds": "same", "later": "this", "scope": "same", "issuer": "different", "series": "unknown", "shared": 0, "authors": "unknown", "languages": "same", "same_text": false, "sha_equal": false, "statements": [], "installment": "unknown", "title_equal": false, "subject_keys": "same", "cover_subject": "unknown", "share_of_this": 0, "statute_chain": null, "share_of_other": 0, "lays_down_rules": false, "same_source_path": false, "says_translation": null, "title_similarity": 0.416, "rule_number_equal": false}, "verdict": {"from": null, "reasons": "두 문서 모두 Quillon Mobility라는 같은 회사를 다루지만, A는 증권사 분석 보고서(투자의견, 목표주가, 전망)이고 B는 회사 자체의 반기 실적 보고서(운영 실적, 재무 수치)로, 문서 종류와 발행 주체가 다르며 내용이 서로를 보완하는 관계이다. 같은 대상(Quillon Mobility)에 대한 독립된 문서이므로 same_subject가 적절하다.", "evidence": [{"doc": "other", "segment": 0}, {"doc": "this", "segment": 0}], "relation": "same_subject", "confidence": 0.7}}', 'model', NULL, '', '2026-12-14 05:14:30.997121+00', '2026-12-14 05:14:54.449088+00'),
	('rel_kyqb9rq7cqt9d5a9', 'doc_x1bym0n10r8zqck4', 'doc_6zwh6kga778cg85m', 'ver_s25ategsea6jj4n5', 'ver_v0gg2zskx3tfzt9e', 'same_subject', 'confirmed', 0.8, '{"rule": "model, same subject named", "history": [{"at": "2026-12-14T05:14:30.997Z", "kind": "same_subject", "status": "confirmed", "decided_by": "model", "decided_by_user": null}, {"at": "2026-12-14T05:14:45.166Z", "kind": "same_subject", "status": "confirmed", "decided_by": "model", "decided_by_user": null}], "signals": {"kinds": "same", "later": "this", "scope": "different", "issuer": "different", "series": "unknown", "shared": 0, "authors": "unknown", "languages": "different", "same_text": false, "sha_equal": false, "statements": [], "installment": "unknown", "title_equal": false, "subject_keys": "same", "cover_subject": "unknown", "share_of_this": 0, "statute_chain": null, "share_of_other": 0, "lays_down_rules": false, "same_source_path": false, "says_translation": null, "title_similarity": 0, "rule_number_equal": false}, "verdict": {"from": null, "reasons": "두 문서 모두 Quillon Mobility라는 같은 회사를 다루지만, A는 회사 자체의 반기 실적 보고서(영문)이고 B는 다른 증권사(서린투자리서치)의 한글 분석 보고서로, 발행 주체, 언어, 문서 종류가 다르며 서로 독립적인 내용을 담고 있다. 같은 대상에 대한 별개의 문서이므로 same_subject가 적절하다.", "evidence": [{"doc": "this", "segment": 0}, {"doc": "other", "segment": 0}], "relation": "same_subject", "confidence": 0.8}}', 'model', NULL, '', '2026-12-14 05:14:30.997121+00', '2026-12-14 05:14:54.449088+00'),
	('rel_qcjaqyd597nrb0f3', 'doc_s97s779x4b3mngwf', 'doc_jv9tx13jbjwsbka0', 'ver_qf5y1y3r5hnjz937', 'ver_v5ffjf621v8mkbbn', 'translation_of', 'confirmed', 0.95, '{"rule": "model, languages differ; the translation is the one that says so", "history": [{"at": "2026-12-14T05:14:33.095Z", "kind": "translation_of", "status": "confirmed", "decided_by": "model", "decided_by_user": null}, {"at": "2026-12-14T05:14:54.963Z", "kind": "translation_of", "status": "confirmed", "decided_by": "model", "decided_by_user": null}], "signals": {"kinds": "same", "later": "same", "scope": "different", "issuer": "different", "series": "different", "shared": 0, "authors": "unknown", "languages": "different", "same_text": false, "sha_equal": false, "statements": [], "installment": "unknown", "title_equal": false, "subject_keys": "unknown", "cover_subject": "unknown", "share_of_this": 0, "statute_chain": null, "share_of_other": 0, "lays_down_rules": false, "same_source_path": false, "says_translation": "this", "title_similarity": 0, "rule_number_equal": false}, "verdict": {"from": "other", "reasons": "A는 B의 한국어 번역본임을 스스로 밝히고 있으며, 제목, 발행 주체, 날짜, 내용이 일치함.", "evidence": [{"doc": "this", "segment": 0}, {"doc": "other", "segment": 0}], "relation": "translation_of", "confidence": 0.95}}', 'model', NULL, '', '2026-12-14 05:14:33.095202+00', '2026-12-14 05:14:57.473075+00'),
	('rel_gzg4wqdewrbxqdny', 'doc_t62wj06d0d03jrr3', 'doc_wczd37v135x5wbd3', 'ver_2hrxfk0bv1qntnsx', 'ver_zbkd5vx0fkf3sjwe', 'revision_of', 'uncertain', 0.9, '{"rule": "signals disagree", "history": [{"at": "2026-12-14T05:14:19.477Z", "kind": "same_subject", "status": "confirmed", "decided_by": "model", "decided_by_user": null}, {"at": "2026-12-14T05:14:36.187Z", "kind": "same_subject", "status": "confirmed", "decided_by": "model", "decided_by_user": null}, {"at": "2026-12-14T05:17:39.644Z", "kind": "same_subject", "status": "confirmed", "decided_by": "model", "decided_by_user": null}, {"at": "2026-12-14T05:17:40.194Z", "kind": "same_subject", "status": "confirmed", "decided_by": "model", "decided_by_user": null}], "signals": {"kinds": "same", "later": "this", "scope": "different", "issuer": "same", "series": "unknown", "shared": 0, "authors": "unknown", "languages": "same", "same_text": false, "sha_equal": false, "statements": [{"by": "this", "kind": "refers_to", "target": "「가람시 공유 전동킥보드 주차 관리 규정」", "passage": "이 세칙은 「가람시 공유 전동킥보드 주차 관리 규정」을 동부구 관할 구역에서 시행하는 데 필요한 사항을 정함을 목적으로 한다.", "segments": [1]}], "installment": "unknown", "title_equal": false, "subject_keys": "unknown", "cover_subject": "unknown", "share_of_this": 0, "statute_chain": null, "share_of_other": 0, "lays_down_rules": true, "same_source_path": false, "says_translation": null, "title_similarity": 0.606, "rule_number_equal": false}, "verdict": {"from": "this", "reasons": "A는 B의 하위 규정(세칙)으로, B를 시행하기 위한 세부 사항을 정한 문서이다. A는 B를 직접 언급하며, B의 내용을 구체화하거나 보완하는 역할을 한다. 두 문서는 발행 주체(가람시 vs 동부구)가 다르지만, A는 B의 적용 범위를 좁히고 세부 규칙을 추가한 개정판 성격을 가진다. A의 개정 이력(제12호→제15호)과 B의 개정 이력(제101호→제117호)은 별개이지만, A는 B의 개정 이후에 제정되어 B의 최신판을 반영한다. 따라서 A는 B의 지역적 변형(revision)으로 보는 것이 타당하다.", "evidence": [{"doc": "this", "segment": 1}, {"doc": "this", "segment": 2}, {"doc": "other", "segment": 0}], "relation": "revision_of", "confidence": 0.9}}', 'model', NULL, '', '2026-12-14 05:14:19.477276+00', '2026-12-14 05:17:43.411377+00'),
	('rel_z2x0esgx4he2cncj', 'doc_t62wj06d0d03jrr3', 'doc_hj6egzphyh7xjcq0', 'ver_2hrxfk0bv1qntnsx', 'ver_bcm15be0vv3vepqc', 'same_subject', 'uncertain', 0.95, '{"rule": "subject not shown to be the same", "history": [{"at": "2026-12-14T05:14:22.631Z", "kind": "revision_of", "status": "uncertain", "decided_by": "model", "decided_by_user": null}, {"at": "2026-12-14T05:14:36.187Z", "kind": "revision_of", "status": "uncertain", "decided_by": "model", "decided_by_user": null}, {"at": "2026-12-14T05:14:40.499Z", "kind": "revision_of", "status": "uncertain", "decided_by": "model", "decided_by_user": null}, {"at": "2026-12-14T05:17:41.188Z", "kind": "same_subject", "status": "uncertain", "decided_by": "model", "decided_by_user": null}], "signals": {"kinds": "different", "later": "this", "scope": "different", "issuer": "same", "series": "unknown", "shared": 0, "authors": "unknown", "languages": "same", "same_text": false, "sha_equal": false, "statements": [{"by": "other", "kind": "refers_to", "target": "「가람시 동부구 공유 전동킥보드 주차 운영 세칙」 제3조제2항", "passage": "「가람시 동부구 공유 전동킥보드 주차 운영 세칙」 제3조제2항에 따라", "segments": [0]}], "installment": "unknown", "title_equal": false, "subject_keys": "unknown", "cover_subject": "unknown", "share_of_this": 0, "statute_chain": null, "share_of_other": 0, "lays_down_rules": true, "same_source_path": false, "says_translation": null, "title_similarity": 0.308, "rule_number_equal": false}, "verdict": {"from": null, "reasons": "B는 A의 제3조제2항에 따라 발행된 공고로, A에서 규정한 ''구청장이 공고로 지정한 하천 산책로 구간''을 구체화한 문서이다. 발행 주체는 같고(가람시 동부구/동부구청), B는 A의 하위 규정을 실행하기 위한 문서로, 같은 대상(동부구 하천 산책로의 전동킥보드 견인)을 다룬다. revision_of나 series_next는 아니며, B가 A를 대체하거나 정정하지 않는다.", "evidence": [{"doc": "other", "segment": 0}, {"doc": "this", "segment": 3}], "relation": "same_subject", "confidence": 0.95}}', 'model', NULL, '', '2026-12-14 05:14:22.631872+00', '2026-12-14 05:17:43.411377+00'),
	('rel_q81xmeyc37jmf82f', 'doc_xdppx9gkh79wdgq1', 'doc_6zwh6kga778cg85m', 'ver_2tg5jyn9323dajqj', 'ver_v0gg2zskx3tfzt9e', 'series_next', 'uncertain', 0.95, '{"rule": "issuer not shown to be the same", "history": [{"at": "2026-12-14T05:14:24.933Z", "kind": "series_next", "status": "uncertain", "decided_by": "model", "decided_by_user": null}, {"at": "2026-12-14T05:14:37.535Z", "kind": "series_next", "status": "uncertain", "decided_by": "model", "decided_by_user": null}], "signals": {"kinds": "same", "later": "other", "scope": "different", "issuer": "different", "series": "different", "shared": 0, "authors": "unknown", "languages": "different", "same_text": false, "sha_equal": false, "statements": [], "installment": "unknown", "title_equal": false, "subject_keys": "same", "cover_subject": "unknown", "share_of_this": 0, "statute_chain": null, "share_of_other": 0, "lays_down_rules": false, "same_source_path": false, "says_translation": null, "title_similarity": 0.024, "rule_number_equal": false}, "verdict": {"from": "other", "reasons": "문서 A가 스스로 ''This note replaces the forecasts in our initiation note NR-2026-031 of 14 April 2026''라고 밝히며, 이는 문서 B가 아닌 다른 문서를 대체한다고 명시하고 있습니다. 문서 A와 B는 발행 주체, 언어, 날짜가 모두 다르며, A는 B를 언급하지 않습니다. 따라서 A는 B를 대체하지 않으며, 두 문서는 별개의 독립된 문서로 same_subject 관계에 해당합니다.", "evidence": [{"doc": "other", "segment": 1}], "relation": "supersedes", "confidence": 0.95}}', 'model', NULL, '', '2026-12-14 05:14:24.933914+00', '2026-12-14 05:14:45.166461+00'),
	('rel_my9g6qrz65np2fpr', 'doc_7kz8b5wtbpt56hs3', 'doc_w40pbqv1pf3c5k58', 'ver_pg8x2vax93xnp49z', 'ver_dqfqm5ayft475fws', 'corrects', 'confirmed', 1, '{"rule": "stated: corrects", "history": [{"at": "2026-12-14T05:14:25.199Z", "kind": "corrects", "status": "confirmed", "decided_by": "rule", "decided_by_user": null}, {"at": "2026-12-14T05:14:39.735Z", "kind": "corrects", "status": "confirmed", "decided_by": "rule", "decided_by_user": null}], "signals": {"kinds": "different", "later": "this", "scope": "different", "issuer": "same", "series": "unknown", "shared": 0, "authors": "unknown", "languages": "same", "same_text": false, "sha_equal": false, "statements": [{"by": "this", "kind": "corrects", "target": "가람 모빌리티 소식 제1호", "passage": "2026년 4월 30일에 발행한 「가람 모빌리티 소식 제1호」의 \"3월 견인 실적\"에 잘못된 숫자가 있어 바로잡습니다.", "segments": [0]}], "installment": "unknown", "title_equal": false, "subject_keys": "unknown", "cover_subject": "unknown", "share_of_this": 0, "statute_chain": null, "share_of_other": 0, "lays_down_rules": false, "same_source_path": false, "says_translation": null, "title_similarity": 0.833, "rule_number_equal": false}}', 'rule', NULL, '', '2026-12-14 05:14:25.199968+00', '2026-12-14 05:14:51.43722+00'),
	('rel_rrbxcq4y09jzjtx8', 'doc_xdppx9gkh79wdgq1', 'doc_jv9tx13jbjwsbka0', 'ver_2tg5jyn9323dajqj', 'ver_v5ffjf621v8mkbbn', 'series_next', 'uncertain', 0.9, '{"rule": "issuer not shown to be the same", "history": [{"at": "2026-12-14T05:14:31.313Z", "kind": "series_next", "status": "uncertain", "decided_by": "model", "decided_by_user": null}, {"at": "2026-12-14T05:14:37.535Z", "kind": "series_next", "status": "uncertain", "decided_by": "model", "decided_by_user": null}], "signals": {"kinds": "same", "later": "other", "scope": "different", "issuer": "different", "series": "different", "shared": 0, "authors": "unknown", "languages": "same", "same_text": false, "sha_equal": false, "statements": [], "installment": "unknown", "title_equal": false, "subject_keys": "same", "cover_subject": "unknown", "share_of_this": 0, "statute_chain": null, "share_of_other": 0, "lays_down_rules": false, "same_source_path": false, "says_translation": null, "title_similarity": 0.129, "rule_number_equal": false}, "verdict": {"from": "other", "reasons": "문서 A가 스스로 ''This note replaces the forecasts in our initiation note NR-2026-031 of 14 April 2026''라고 밝히며, 문서 B는 전혀 다른 주제(주차 준수율 조사)를 다루므로 A가 B를 대체하지 않음. 그러나 A가 명시적으로 특정 문서(NR-2026-031)를 대체한다고 밝혔으나, B는 그 대상이 아님. 따라서 A와 B 사이에는 supersedes 관계가 성립하지 않음. 대신 두 문서는 같은 도시의 전동킥보드 주제를 다루지만 구체적 대상이 다르므로 same_subject로 판단.", "evidence": [{"doc": "other", "segment": 1}], "relation": "supersedes", "confidence": 0.9}}', 'model', NULL, '', '2026-12-14 05:14:31.313328+00', '2026-12-14 05:14:54.963915+00'),
	('rel_1a08rx7tmhgrfv1x', 'doc_xdppx9gkh79wdgq1', 'doc_x1bym0n10r8zqck4', 'ver_2tg5jyn9323dajqj', 'ver_s25ategsea6jj4n5', 'series_next', 'uncertain', 0.95, '{"rule": "issuer not shown to be the same", "history": [{"at": "2026-12-14T05:14:30.997Z", "kind": "series_next", "status": "uncertain", "decided_by": "model", "decided_by_user": null}, {"at": "2026-12-14T05:14:37.535Z", "kind": "series_next", "status": "uncertain", "decided_by": "model", "decided_by_user": null}], "signals": {"kinds": "same", "later": "other", "scope": "same", "issuer": "different", "series": "unknown", "shared": 0, "authors": "unknown", "languages": "same", "same_text": false, "sha_equal": false, "statements": [], "installment": "unknown", "title_equal": false, "subject_keys": "same", "cover_subject": "unknown", "share_of_this": 0, "statute_chain": null, "share_of_other": 0, "lays_down_rules": false, "same_source_path": false, "says_translation": null, "title_similarity": 0.392, "rule_number_equal": false}, "verdict": {"from": "other", "reasons": "문서 A가 스스로 ''This note replaces the forecasts in our initiation note NR-2026-031 of 14 April 2026''라고 밝히며, 문서 B는 그 대상이 되는 이니셜 노트가 아니라 별개의 회사 보고서이므로, A가 B를 대체하는 관계는 아니다. 그러나 A가 스스로 특정 이니셜 노트를 대체한다고 명시했으므로, 그 이니셜 노트(쌍 2의 A)에 대해서는 supersedes 관계가 성립한다. 여기서는 쌍 1의 A와 B 사이에 직접적인 대체 관계가 없으므로 same_subject로 판단한다.", "evidence": [{"doc": "other", "segment": 1}], "relation": "supersedes", "confidence": 0.95}}', 'model', NULL, '', '2026-12-14 05:14:30.997121+00', '2026-12-14 05:14:54.449088+00'),
	('rel_drc7aghvb1d8t4ra', 'doc_jv9tx13jbjwsbka0', 'doc_25t0y373gv3qbttr', 'ver_v5ffjf621v8mkbbn', 'ver_d518kp6s9n86kecs', 'same_subject', 'uncertain', 0.7, '{"rule": "model unsure", "history": [{"at": "2026-12-14T05:14:31.313Z", "kind": "same_subject", "status": "uncertain", "decided_by": "model", "decided_by_user": null}], "signals": {"kinds": "same", "later": "other", "scope": "different", "issuer": "different", "series": "different", "shared": 0, "authors": "unknown", "languages": "same", "same_text": false, "sha_equal": false, "statements": [], "installment": "unknown", "title_equal": false, "subject_keys": "same", "cover_subject": "unknown", "share_of_this": 0, "statute_chain": null, "share_of_other": 0, "lays_down_rules": false, "same_source_path": false, "says_translation": null, "title_similarity": 0.196, "rule_number_equal": false}, "verdict": {"from": null, "reasons": "두 문서 모두 Garam City의 전동킥보드 관련 주제를 다루지만, A는 특정 기업(Quillon Mobility)의 주식 분석 보고서이고 B는 일반적인 주차 준수율 조사 보고서로, 구체적 대상이 다르고 발행 주체도 다름. 넓은 분야(전동킥보드)가 겹치지만 same_subject 기준인 ''같은 구체적 대상이나 같은 사안''에는 해당하지 않아 none에 가깝지만, A의 내용이 B의 조사 결과를 간접적으로 참조할 가능성이 있어 same_subject로 약하게 판단.", "evidence": [{"doc": "other", "segment": 0}, {"doc": "this", "segment": 0}], "relation": "same_subject", "confidence": 0.7}}', 'model', NULL, '', '2026-12-14 05:14:31.313328+00', '2026-12-14 05:14:54.963915+00');


--
-- Data for Name: document_versions; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.document_versions VALUES
	('ver_0dgwjvpha6s1gmhr', 'doc_dbd6btdqyrcsvqwy', 'col_nf33x941pr6vvpdg', 'rovedock-launch-deck.pptx', 'pptx', 86433, '9853f5466db516f7f198f7b286205ac4a446cee54562e4dd84498665986f464e', 'files/98/9853f5466db516f7f198f7b286205ac4a446cee54562e4dd84498665986f464e.pptx', 'linked', NULL, 'RoveDock launch in Garam City', '{"reads": {"figures": true}, "header": {"title": "RoveDock launch in Garam City", "issuer": "Quillon Mobility", "issued_date": "2026-07-01"}, "titles": {"from": "model", "chosen": "RoveDock launch in Garam City", "printed": "RoveDock launch in Garam City", "uncertain": false, "candidates": [{"from": "cover", "title": "Why docks"}, {"from": "filename", "title": "rovedock-launch-deck"}], "confidence": 0.95}, "doc_type": "slide deck", "warnings": [], "cover_keys": ["5f0d4b879955e8f3", "246f6955625b4db7", "33f8717de21ff537", "96c3dcd589c2f14a", "8ee31f6cd0cb4456", "75281ef6e69c6570", "23154bc83fc5acf7", "4f53a45670755e58"], "statute_from": null}', NULL, '2026-07-01', NULL, 1, 7, 8, 445, NULL, '2026-12-14 05:14:14.518271+00', '2026-12-14 05:14:35.988781+00', '2026-12-14 05:14:36.013863+00', '2026-12-14 05:14:36.013863+00', '{"at": {"slides_with_pictures_only": [4]}, "unit": "slide", "counts": {"pages": 7, "tokens": 445, "segments": 8, "slides_with_pictures_only": 1}, "status": "ok", "quality": "parse"}', '{"via": "upload", "mime": "application/vnd.openxmlformats-officedocument.presentationml.presentation", "bytes": 86433, "format": "pptx", "sha256": "9853f5466db516f7f198f7b286205ac4a446cee54562e4dd84498665986f464e", "filename": "rovedock-launch-deck.pptx", "received_at": "2026-12-14T05:14:14.518Z", "uploaded_by": null}', '{}', NULL, NULL),
	('ver_zbkd5vx0fkf3sjwe', 'doc_wczd37v135x5wbd3', 'col_nf33x941pr6vvpdg', 'garam-parking-regulation-2026-09.hwpx', 'hwpx', 10133, '6d3ef8ef8861f3177168a4118e226495a00c225b63c475afd0e71c3445e76f9c', 'files/6d/6d3ef8ef8861f3177168a4118e226495a00c225b63c475afd0e71c3445e76f9c.hwpx', 'linked', NULL, '가람시 공유 전동킥보드 주차 관리 규정', '{"reads": {"figures": true}, "header": {"title": "가람시 공유 전동킥보드 주차 관리 규정", "issuer": "가람시", "origin": "가람시규정 제101호", "history": [{"date": "2026-03-02", "kind": "제정", "rule_no": "제101호"}, {"date": "2026-09-01", "kind": "개정", "rule_no": "제117호"}], "rule_no": "제117호", "rule_type": "규정", "issued_date": "2026-09-01", "revision_kind": "개정", "effective_date": "2026-10-01"}, "titles": {"from": "header", "chosen": "가람시 공유 전동킥보드 주차 관리 규정", "printed": "가람시 공유 전동킥보드 주차 관리 규정", "uncertain": false, "candidates": [{"from": "filename", "title": "garam-parking-regulation-2026-09"}], "confidence": 1}, "doc_type": "regulation", "warnings": [], "cover_keys": ["0767023bbed09c7f", "4403bd84f6cdc820", "a514eab2e147a815", "9ee657e2cae33a30", "2327fd61c4d808ca", "9e6f648157e5d03b", "769e4a014909dae6", "122800d0a89c5f5a", "55e3ac37326969a6", "84917a15e036ac0f", "3fce7ff021499298", "85cf687d8c539336", "149ae5316c90c282", "5828d4cec96965c0", "115e143672cfac5b", "cba8a440dc55ba3f", "ebe7127be0506a28", "55a2d1c5ed33ab45", "ec670a345aba5ff5", "e1f1938425e8db24", "3c643f9d18b7d2f6", "986fe334228a7cec", "7a7bcb6e2a2e5f80", "a783c76c89a38ab1", "96ebd7bde56fc4bc", "f0fd643d231b6a6c", "7324008c46819d5f", "092825bffcf20f75", "37eec9bb28889016"], "statute_from": 0}', '2026-10-01', '2026-09-01', '개정', 2, 2, 13, 825, NULL, '2026-12-14 05:17:35.09292+00', '2026-12-14 05:17:39.289094+00', '2026-12-14 05:17:39.644325+00', '2026-12-14 05:17:39.644325+00', '{"counts": {"pages": 2, "tokens": 825, "segments": 13}, "status": "ok", "quality": "parse"}', '{"via": "upload", "mime": "application/hwp+zip", "bytes": 10133, "format": "hwpx", "sha256": "6d3ef8ef8861f3177168a4118e226495a00c225b63c475afd0e71c3445e76f9c", "filename": "garam-parking-regulation-2026-09.hwpx", "received_at": "2026-12-14T05:17:35.092Z", "uploaded_by": null}', '{}', NULL, NULL),
	('ver_qf5y1y3r5hnjz937', 'doc_s97s779x4b3mngwf', 'col_nf33x941pr6vvpdg', 'parking-compliance-note.ko.md', 'md', 3191, 'ab7f84fd18f91efe54e6016d09d45bced35f8deda624b64f4ccbb04c4f1dba26', 'files/ab/ab7f84fd18f91efe54e6016d09d45bced35f8deda624b64f4ccbb04c4f1dba26.md', 'linked', NULL, '거치대 주변 공유 전동킥보드의 주차 준수', '{"reads": {"figures": true}, "header": {"title": "거치대 주변 공유 전동킥보드의 주차 준수", "issuer": "가람 도시모빌리티 연구실", "issued_date": "2026-02-10"}, "titles": {"from": "model", "chosen": "거치대 주변 공유 전동킥보드의 주차 준수", "printed": "거치대 주변 공유 전동킥보드의 주차 준수", "uncertain": false, "candidates": [{"from": "cover", "title": "초록"}, {"from": "cover", "title": "1. 머리말"}, {"from": "cover", "title": "2. 자료와 방법"}, {"from": "cover", "title": "3. 결과"}, {"from": "filename", "title": "parking-compliance-note.ko"}], "confidence": 0.95}, "doc_type": "research paper", "warnings": [], "cover_keys": ["41147571e07dd3ce", "c7dea51b762ab8d4", "76747989efc46437", "04631d74f90fa591", "095dd17a283cc0ca", "636038e8d491321d", "eaacb6649e0af4bb", "0b136fe6e5026348", "21387c429b89ebd5", "2a4281a1f40a484b", "062222a23827a9f6", "6932c566312f6707", "ca86010d23b1702a", "63becd9162d35d7f", "e56f518f52b61a02", "0386a00a2d0905ff", "25e4e5c207293fb2", "0a99b2d438f8d008", "9c7482a189d96248", "b9a63d61ac006f91", "621da286598ea9a6", "5ea43110dd5fdc0c", "644cb0369fedca89", "c6665efe90b78e1b"], "statute_from": null}', NULL, '2026-02-10', NULL, 1, NULL, 8, 806, NULL, '2026-12-14 05:14:14.513061+00', '2026-12-14 05:14:33.047799+00', '2026-12-14 05:14:33.095202+00', '2026-12-14 05:14:33.095202+00', '{"counts": {"tokens": 806, "segments": 8}, "status": "ok", "quality": "parse"}', '{"via": "upload", "mime": "text/markdown", "bytes": 3191, "format": "md", "sha256": "ab7f84fd18f91efe54e6016d09d45bced35f8deda624b64f4ccbb04c4f1dba26", "filename": "parking-compliance-note.ko.md", "received_at": "2026-12-14T05:14:14.513Z", "uploaded_by": null}', '{}', NULL, NULL),
	('ver_v5ffjf621v8mkbbn', 'doc_jv9tx13jbjwsbka0', 'col_nf33x941pr6vvpdg', 'parking-compliance-note.pdf', 'pdf', 9510, '6d8934cf59cd2f3f0fbe22ec19f7931410dd03bdaf8982729ada15c0fe614cef', 'files/6d/6d8934cf59cd2f3f0fbe22ec19f7931410dd03bdaf8982729ada15c0fe614cef.pdf', 'linked', NULL, 'Parking Compliance near E-Scooter Docks', '{"reads": {"figures": true}, "header": {"title": "Parking Compliance near E-Scooter Docks", "issuer": "Garam Urban Mobility Lab", "issued_date": "2026-02-10"}, "titles": {"from": "model", "chosen": "Parking Compliance near E-Scooter Docks", "printed": "Parking Compliance near E-Scooter Docks", "uncertain": false, "candidates": [{"from": "cover", "title": "Abstract"}, {"from": "cover", "title": "1. Introduction"}, {"from": "cover", "title": "2. Data and method"}, {"from": "filename", "title": "parking-compliance-note"}], "confidence": 0.95}, "doc_type": "research paper", "warnings": [], "cover_keys": ["2b497826b87b2831", "05ef1b7a4f0fd0bc", "23b6d8d372daf5ec", "c59ddd3f7ba697a4", "c3c3f8ee87756c71", "8c5d767fc4645ed6", "7ea3d6b47cf5fec5", "21822b2fbccde960", "a310f11cb713f5d0", "5a4970c8a96139ce", "5afc04a735a4d0f3", "0ec006580a0331c3", "2ed17683b23ebaa6", "48555f3eea8b36c0", "60286a273b56109e", "7b4dd157992f790f", "cdefb59df618ed9d", "ca864d1be2e95429", "645c4ce86603f53e", "a49d527c4575fd19", "c8016dd26ee039d7", "3b230ba796f4689c", "ab48dbb42d75c134", "3c04da056658f864", "681dfa5ee4971e9b", "44fecf9fd47f9922", "5e769c9de558d67c", "ac7e98326b422721", "90d4efd12331bd0e", "9c1826acb5e880fa", "155a97fc922f7785", "91705b064ebf73a0", "389ad733402fc323", "142b76019c76b53c", "a158b48940fa3266", "6d7b8302d6fc14bd", "c422cd45f0bc713d", "8a6f238827aa305a", "b885fcf692e6c23d", "a38e0a0bb15a924d"], "statute_from": null}', NULL, '2026-02-10', NULL, 1, 2, 6, 1093, NULL, '2026-12-14 05:14:14.506886+00', '2026-12-14 05:14:31.277071+00', '2026-12-14 05:14:31.313328+00', '2026-12-14 05:14:31.313328+00', '{"unit": "page", "counts": {"pages": 2, "tokens": 1093, "segments": 6}, "status": "ok", "quality": "parse"}', '{"via": "upload", "mime": "application/pdf", "bytes": 9510, "format": "pdf", "sha256": "6d8934cf59cd2f3f0fbe22ec19f7931410dd03bdaf8982729ada15c0fe614cef", "filename": "parking-compliance-note.pdf", "received_at": "2026-12-14T05:14:14.506Z", "uploaded_by": null}', '{}', NULL, NULL),
	('ver_hrpxsx1szf9ndqp6', 'doc_wczd37v135x5wbd3', 'col_nf33x941pr6vvpdg', 'garam-parking-regulation-2026-03.hwpx', 'hwpx', 10051, '4746ea579a2c517760fd5cf6e37b75fa1d0f2e65d7a79e8bbc9d801bbe578e61', 'files/47/4746ea579a2c517760fd5cf6e37b75fa1d0f2e65d7a79e8bbc9d801bbe578e61.hwpx', 'linked', NULL, '가람시 공유 전동킥보드 주차 관리 규정', '{"reads": {"figures": true}, "header": {"title": "가람시 공유 전동킥보드 주차 관리 규정", "issuer": "가람시", "origin": "가람시규정 제101호", "history": [{"date": "2026-03-02", "kind": "제정", "rule_no": "제101호"}], "rule_no": "제101호", "rule_type": "규정", "issued_date": "2026-03-02", "revision_kind": "제정", "effective_date": "2026-04-01"}, "titles": {"from": "header", "chosen": "가람시 공유 전동킥보드 주차 관리 규정", "printed": "가람시 공유 전동킥보드 주차 관리 규정", "uncertain": false, "candidates": [{"from": "filename", "title": "garam-parking-regulation-2026-03"}], "confidence": 1}, "doc_type": "regulation", "warnings": [], "cover_keys": ["0767023bbed09c7f", "4403bd84f6cdc820", "2845335439cf635f", "2327fd61c4d808ca", "9e6f648157e5d03b", "769e4a014909dae6", "122800d0a89c5f5a", "55e3ac37326969a6", "84917a15e036ac0f", "3fce7ff021499298", "85cf687d8c539336", "149ae5316c90c282", "5828d4cec96965c0", "115e143672cfac5b", "cba8a440dc55ba3f", "917f96d264756540", "55a2d1c5ed33ab45", "ec670a345aba5ff5", "e1f1938425e8db24", "3c643f9d18b7d2f6", "49e690f2f7a25f20", "7a7bcb6e2a2e5f80", "a783c76c89a38ab1", "96ebd7bde56fc4bc", "092825bffcf20f75", "37eec9bb28889016"], "statute_from": 0}', '2026-04-01', '2026-03-02', '제정', 1, 2, 12, 791, NULL, '2026-12-14 05:14:14.474084+00', '2026-12-14 05:14:17.196981+00', '2026-12-14 05:14:17.215488+00', '2026-12-14 05:14:17.215488+00', '{"counts": {"pages": 2, "tokens": 791, "segments": 12}, "status": "ok", "quality": "parse"}', '{"via": "upload", "mime": "application/hwp+zip", "bytes": 10051, "format": "hwpx", "sha256": "4746ea579a2c517760fd5cf6e37b75fa1d0f2e65d7a79e8bbc9d801bbe578e61", "filename": "garam-parking-regulation-2026-03.hwpx", "received_at": "2026-12-14T05:14:14.474Z", "uploaded_by": null}', '{}', NULL, NULL),
	('ver_xhgxz6t48r9ykemv', 'doc_1sdzjw2j5gh2sxct', 'col_nf33x941pr6vvpdg', 'garam-towing-by-district.csv', 'csv', 279, 'fce8217edf276b979e319add3a56a83c42beb14b82f1061663dfa9a28da26d1c', 'files/fc/fce8217edf276b979e319add3a56a83c42beb14b82f1061663dfa9a28da26d1c.csv', 'linked', NULL, '구별 견인 대수, 보관료 수입, 평균 보관 일수 (2026년 분기별)', '{"reads": {"figures": true}, "header": {"title": "구별 견인 대수, 보관료 수입, 평균 보관 일수 (2026년 분기별)"}, "titles": {"from": "described", "chosen": "구별 견인 대수, 보관료 수입, 평균 보관 일수 (2026년 분기별)", "uncertain": true, "candidates": [{"from": "filename", "title": "garam-towing-by-district"}], "confidence": 0.4}, "doc_type": "data table", "warnings": [], "cover_keys": [], "statute_from": null}', NULL, NULL, NULL, 1, NULL, 1, 98, NULL, '2026-12-14 05:14:14.524724+00', '2026-12-14 05:14:37.377895+00', '2026-12-14 05:14:37.400454+00', '2026-12-14 05:14:37.400454+00', '{"counts": {"tokens": 98, "segments": 1}, "status": "ok", "quality": "parse"}', '{"via": "upload", "mime": "text/csv", "bytes": 279, "format": "csv", "sha256": "fce8217edf276b979e319add3a56a83c42beb14b82f1061663dfa9a28da26d1c", "filename": "garam-towing-by-district.csv", "received_at": "2026-12-14T05:14:14.524Z", "uploaded_by": null}', '{}', NULL, NULL),
	('ver_2hrxfk0bv1qntnsx', 'doc_t62wj06d0d03jrr3', 'col_nf33x941pr6vvpdg', 'dongbu-parking-rules-2026-11.txt', 'txt', 1897, '67991faa3a22f7f46563dedacd3ac9db07d8d00645d1385308978da7c92d92db', 'files/67/67991faa3a22f7f46563dedacd3ac9db07d8d00645d1385308978da7c92d92db.txt', 'linked', NULL, '가람시 동부구 공유 전동킥보드 주차 운영 세칙', '{"reads": {"figures": true}, "header": {"title": "가람시 동부구 공유 전동킥보드 주차 운영 세칙", "issuer": "가람시", "origin": "가람시 동부구세칙 제12호", "history": [{"date": "2026-05-20", "kind": "제정", "rule_no": "제12호"}, {"date": "2026-11-16", "kind": "개정", "rule_no": "제15호"}], "rule_no": "제15호", "rule_type": "세칙", "issued_date": "2026-11-16", "revision_kind": "개정", "effective_date": "2026-12-01"}, "titles": {"from": "header", "chosen": "가람시 동부구 공유 전동킥보드 주차 운영 세칙", "printed": "가람시 동부구 공유 전동킥보드 주차 운영 세칙", "uncertain": false, "candidates": [{"from": "filename", "title": "dongbu-parking-rules-2026-11"}], "confidence": 1}, "doc_type": "regulation", "warnings": [], "cover_keys": ["f6613e49a3648134", "3005dc3aaa1bfc1a", "723590583051c792", "9de223e245e1d633", "6b8ea299f0592b3b", "9090b0ce0c906396", "a19788095b363480", "652dc7b898866048", "f4b9f115289a803a", "6d7b5ff85eef7a79", "074a07b0ae6fabab", "fe3a9a1ccabf5f22", "572bfb93a0942acf", "956d45177de03e39", "a783c76c89a38ab1", "41c428558ba97670", "4398000b9571fb7b", "6d6f61fa4e2ceb3b"], "statute_from": 0}', '2026-12-01', '2026-11-16', '개정', 2, NULL, 9, 480, NULL, '2026-12-14 05:17:35.097613+00', '2026-12-14 05:17:40.715933+00', '2026-12-14 05:17:41.188101+00', '2026-12-14 05:17:41.188101+00', '{"counts": {"tokens": 480, "segments": 9}, "status": "ok", "quality": "parse"}', '{"via": "upload", "mime": "text/plain", "bytes": 1897, "format": "txt", "sha256": "67991faa3a22f7f46563dedacd3ac9db07d8d00645d1385308978da7c92d92db", "filename": "dongbu-parking-rules-2026-11.txt", "received_at": "2026-12-14T05:17:35.097Z", "uploaded_by": null}', '{}', NULL, NULL),
	('ver_d518kp6s9n86kecs', 'doc_25t0y373gv3qbttr', 'col_nf33x941pr6vvpdg', 'ninefold-quillon-2026-04.md', 'md', 1503, '1742065d7d85080659b5de7da3064de68503b6e2980124c3b4dc5b522f837a27', 'files/17/1742065d7d85080659b5de7da3064de68503b6e2980124c3b4dc5b522f837a27.md', 'linked', NULL, 'Quillon Mobility: initiating coverage with Buy, target price KRW 48,000', '{"reads": {"figures": true}, "header": {"title": "Quillon Mobility: initiating coverage with Buy, target price KRW 48,000", "issuer": "Ninefold Research", "issued_date": "2026-04-14"}, "titles": {"from": "model", "chosen": "Quillon Mobility: initiating coverage with Buy, target price KRW 48,000", "printed": "Quillon Mobility: initiating coverage with Buy, target price KRW 48,000", "uncertain": false, "candidates": [{"from": "cover", "title": "Summary"}, {"from": "cover", "title": "Forecasts"}, {"from": "cover", "title": "Why Buy"}, {"from": "cover", "title": "Risks"}, {"from": "filename", "title": "ninefold-quillon-2026-04"}], "confidence": 0.95}, "doc_type": "analyst report", "warnings": [], "cover_keys": ["ff044bb347c7c332", "15718bd4d2e38a2c", "32d9c4a592ee6f13", "761b7ad8ad439b28", "5b0bc49338e694ef", "48b5e5b62514487a", "84bf3b0d44b5b3ce", "b7bb4f16e3949b55", "ca6a57e5a1a6d386", "c3ebf7918521cc1b", "6e48aef2ab3e306c", "b8043ab459363bb7", "2e38df3c23d66530", "37c48e35b50ae9c9", "c52dd4b3412c950b"], "statute_from": null}', NULL, '2026-04-14', NULL, 1, NULL, 5, 410, NULL, '2026-12-14 05:14:14.490185+00', '2026-12-14 05:14:18.102388+00', '2026-12-14 05:14:18.148122+00', '2026-12-14 05:14:18.148122+00', '{"counts": {"tokens": 410, "segments": 5}, "status": "ok", "quality": "parse"}', '{"via": "upload", "mime": "text/markdown", "bytes": 1503, "format": "md", "sha256": "1742065d7d85080659b5de7da3064de68503b6e2980124c3b4dc5b522f837a27", "filename": "ninefold-quillon-2026-04.md", "received_at": "2026-12-14T05:14:14.490Z", "uploaded_by": null}', '{}', NULL, NULL),
	('ver_xrz0ffq7h4ecqep1', 'doc_d7a0rk85tpvdzgxz', 'col_ny6wydxqnnkswhr4', 'transport-working-meeting-2026-06.docx', 'docx', 3622, 'a68cb6430213f2eda7346bc0786b93324e43c2789cb7fe56b7e247cd8c9a09be', 'files/a6/a68cb6430213f2eda7346bc0786b93324e43c2789cb7fe56b7e247cd8c9a09be.docx', 'linked', NULL, '공유 전동킥보드 관리 실무회의 결과', '{"reads": {"figures": true}, "header": {"title": "공유 전동킥보드 관리 실무회의 결과", "issuer": "가람시 교통정책과", "issued_date": "2026-06-04"}, "titles": {"from": "model", "chosen": "공유 전동킥보드 관리 실무회의 결과", "printed": "공유 전동킥보드 관리 실무회의 결과", "uncertain": false, "candidates": [{"from": "cover", "title": "1. 회의 개요"}, {"from": "cover", "title": "2. 안건"}, {"from": "cover", "title": "3. 논의 내용"}, {"from": "cover", "title": "4. 결정 사항"}, {"from": "filename", "title": "transport-working-meeting-2026-06"}], "confidence": 0.95}, "doc_type": "minutes", "warnings": [], "cover_keys": ["8ed30ab0f00cc2fb", "69d60b9a8288e30b", "5ba0f6707fac3343", "3f3c7d2d1a792020", "e33faec8113970e0", "a1084ffb3be8ac4b", "2f6a304580886397", "3ca71e100a621a02", "5e158b0b1459f109", "f9eb9fefa46846a0", "d20723669aa5e68c", "fc6a89ab92f2f083", "e9c46f333c4dcdaf", "da4b74b3025ddd4c", "c5e0e5808624a923", "ddb5d8a42fecb2c5", "cdcec4420a9c556d", "102dba4427f216bd"], "statute_from": null}', NULL, '2026-06-04', NULL, 1, NULL, 6, 429, NULL, '2026-12-14 05:14:14.487143+00', '2026-12-14 05:14:18.368078+00', '2026-12-14 05:14:18.425427+00', '2026-12-14 05:14:18.425427+00', '{"counts": {"tokens": 429, "segments": 6}, "status": "ok", "quality": "parse"}', '{"via": "upload", "mime": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "bytes": 3622, "format": "docx", "sha256": "a68cb6430213f2eda7346bc0786b93324e43c2789cb7fe56b7e247cd8c9a09be", "filename": "transport-working-meeting-2026-06.docx", "received_at": "2026-12-14T05:14:14.487Z", "uploaded_by": null}', '{}', NULL, NULL),
	('ver_9zxm19ead9qazv9p', 'doc_bez6fy5a3944bp5f', 'col_nf33x941pr6vvpdg', 'garam-mobility-bulletin-02.md', 'md', 1078, 'e57e199022d2418f58043b242571334afd270a36409d5cf820ca5cfaf4fd706a', 'files/e5/e57e199022d2418f58043b242571334afd270a36409d5cf820ca5cfaf4fd706a.md', 'linked', NULL, '가람 모빌리티 소식 제2호', '{"reads": {"figures": true}, "header": {"title": "가람 모빌리티 소식 제2호", "issuer": "가람시 교통정책과", "issued_date": "2026-06-30"}, "titles": {"from": "model", "chosen": "가람 모빌리티 소식 제2호", "printed": "가람 모빌리티 소식 제2호", "uncertain": false, "candidates": [{"from": "cover", "title": "동부구 세칙 시행"}, {"from": "cover", "title": "물빛천 산책로 즉시 견인"}, {"from": "cover", "title": "2분기 견인 실적"}, {"from": "cover", "title": "거치대 설치 계획"}, {"from": "filename", "title": "garam-mobility-bulletin-02"}], "confidence": 0.95}, "doc_type": "newsletter", "warnings": [], "cover_keys": ["fdbd57194c7258b2", "83b56cc4fc8590ba", "7dddaa4e40483ce7", "c251fbe3c5d42ff5", "241e71df2e902c04", "a79886d628c1f553", "c11f2588e239612c", "2cf327885a9e55ce", "dddf623541f4c5f5", "438ac690099ecebf", "22406a8e39ec1678", "885511e18a6ffc8b"], "statute_from": null}', NULL, '2026-06-30', NULL, 1, NULL, 6, 268, NULL, '2026-12-14 05:14:14.502473+00', '2026-12-14 05:14:28.322703+00', '2026-12-14 05:14:28.381486+00', '2026-12-14 05:14:28.381486+00', '{"counts": {"tokens": 268, "segments": 6}, "status": "ok", "quality": "parse"}', '{"via": "upload", "mime": "text/markdown", "bytes": 1078, "format": "md", "sha256": "e57e199022d2418f58043b242571334afd270a36409d5cf820ca5cfaf4fd706a", "filename": "garam-mobility-bulletin-02.md", "received_at": "2026-12-14T05:14:14.502Z", "uploaded_by": null}', '{}', NULL, NULL),
	('ver_dqfqm5ayft475fws', 'doc_w40pbqv1pf3c5k58', 'col_nf33x941pr6vvpdg', 'garam-mobility-bulletin-01.md', 'md', 1103, '0213636f878572c9b69b3add26e891f61bd2fc588a07d12354c7976d0e8846c4', 'files/02/0213636f878572c9b69b3add26e891f61bd2fc588a07d12354c7976d0e8846c4.md', 'linked', NULL, '가람 모빌리티 소식 제1호', '{"reads": {"figures": true}, "header": {"title": "가람 모빌리티 소식 제1호", "issuer": "가람시 교통정책과", "issued_date": "2026-04-30"}, "titles": {"from": "model", "chosen": "가람 모빌리티 소식 제1호", "printed": "가람 모빌리티 소식 제1호", "uncertain": false, "candidates": [{"from": "cover", "title": "공유 전동킥보드 주차 관리 규정 시행"}, {"from": "cover", "title": "3월 견인 실적"}, {"from": "cover", "title": "신고하는 방법"}, {"from": "cover", "title": "다음 호 예고"}, {"from": "filename", "title": "garam-mobility-bulletin-01"}], "confidence": 0.95}, "doc_type": "newsletter", "warnings": [], "cover_keys": ["375dc26b1ceba491", "0f9e7a79df20f828", "5ea84266f21110fc", "0a846d72e3327465", "21fdfe46843b2a89", "7bf88997992f1cd7", "43587f505fad3ebe", "55fa5cdea28f2e84", "22406a8e39ec1678", "d6affdf0bf3cf9e5"], "statute_from": null}', NULL, '2026-04-30', NULL, 1, NULL, 5, 273, NULL, '2026-12-14 05:14:14.500061+00', '2026-12-14 05:14:22.374114+00', '2026-12-14 05:14:22.413606+00', '2026-12-14 05:14:22.413606+00', '{"counts": {"tokens": 273, "segments": 5}, "status": "ok", "quality": "parse"}', '{"via": "upload", "mime": "text/markdown", "bytes": 1103, "format": "md", "sha256": "0213636f878572c9b69b3add26e891f61bd2fc588a07d12354c7976d0e8846c4", "filename": "garam-mobility-bulletin-01.md", "received_at": "2026-12-14T05:14:14.500Z", "uploaded_by": null}', '{}', NULL, NULL),
	('ver_rtgtaq9v79kwyhbr', 'doc_t62wj06d0d03jrr3', 'col_nf33x941pr6vvpdg', 'dongbu-parking-rules.txt', 'txt', 1707, '44a815b31d0a3e17a05855f10acab6f68fecd28a3b2282de76058dff2e3b0936', 'files/44/44a815b31d0a3e17a05855f10acab6f68fecd28a3b2282de76058dff2e3b0936.txt', 'linked', NULL, '가람시 동부구 공유 전동킥보드 주차 운영 세칙', '{"reads": {"figures": true}, "header": {"title": "가람시 동부구 공유 전동킥보드 주차 운영 세칙", "issuer": "가람시", "origin": "가람시 동부구세칙 제12호", "history": [{"date": "2026-05-20", "kind": "제정", "rule_no": "제12호"}], "rule_no": "제12호", "rule_type": "세칙", "issued_date": "2026-05-20", "revision_kind": "제정", "effective_date": "2026-06-01"}, "titles": {"from": "header", "chosen": "가람시 동부구 공유 전동킥보드 주차 운영 세칙", "printed": "가람시 동부구 공유 전동킥보드 주차 운영 세칙", "uncertain": false, "candidates": [{"from": "filename", "title": "dongbu-parking-rules"}], "confidence": 1}, "doc_type": "regulation", "warnings": [], "cover_keys": ["f6613e49a3648134", "3005dc3aaa1bfc1a", "2045645a1ddf056d", "6b8ea299f0592b3b", "9090b0ce0c906396", "a19788095b363480", "652dc7b898866048", "6ee9cd34fa71dd3e", "6d7b5ff85eef7a79", "074a07b0ae6fabab", "fe3a9a1ccabf5f22", "572bfb93a0942acf", "b19fbcaf152487a7", "a783c76c89a38ab1", "41c428558ba97670"], "statute_from": 0}', '2026-06-01', '2026-05-20', '제정', 1, NULL, 8, 430, NULL, '2026-12-14 05:14:14.480733+00', '2026-12-14 05:14:19.390246+00', '2026-12-14 05:14:19.477276+00', '2026-12-14 05:14:19.477276+00', '{"counts": {"tokens": 430, "segments": 8}, "status": "ok", "quality": "parse"}', '{"via": "upload", "mime": "text/plain", "bytes": 1707, "format": "txt", "sha256": "44a815b31d0a3e17a05855f10acab6f68fecd28a3b2282de76058dff2e3b0936", "filename": "dongbu-parking-rules.txt", "received_at": "2026-12-14T05:14:14.480Z", "uploaded_by": null}', '{}', NULL, NULL),
	('ver_2tg5jyn9323dajqj', 'doc_xdppx9gkh79wdgq1', 'col_nf33x941pr6vvpdg', 'ninefold-quillon-2026-08.md', 'md', 1437, 'face074ecbf19bdca169d9a208a119dcef615da7cbc3f919fb88b1d6c3ec2ddd', 'files/fa/face074ecbf19bdca169d9a208a119dcef615da7cbc3f919fb88b1d6c3ec2ddd.md', 'linked', NULL, 'Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500', '{"reads": {"figures": true}, "header": {"title": "Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500", "issuer": "Ninefold Research", "issued_date": "2026-08-20"}, "titles": {"from": "model", "chosen": "Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500", "printed": "Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500", "uncertain": false, "candidates": [{"from": "cover", "title": "Summary"}, {"from": "cover", "title": "What changed"}, {"from": "cover", "title": "Revised forecasts"}, {"from": "cover", "title": "Risks to our view"}, {"from": "filename", "title": "ninefold-quillon-2026-08"}], "confidence": 0.95}, "doc_type": "analyst report", "warnings": [], "cover_keys": ["47a64cae014aca0d", "38cf4d7c598e7611", "32d9c4a592ee6f13", "761b7ad8ad439b28", "41626ca0f899404a", "d655090cc9c84131", "1ee0470c09674154", "3b6d9c221a314f1f", "f84fe01a5e4f8298", "7e45a42671af7db0", "661fd8184b205653", "d5026b24a8af4490", "e2af17e563a4123f", "9fb96eba939e52a9", "e92f47ecf08cb393", "f305720c5b62475a"], "statute_from": null}', NULL, '2026-08-20', NULL, 1, NULL, 5, 393, NULL, '2026-12-14 05:14:14.493765+00', '2026-12-14 05:14:19.476698+00', '2026-12-14 05:14:19.537654+00', '2026-12-14 05:14:19.537654+00', '{"counts": {"tokens": 393, "segments": 5}, "status": "ok", "quality": "parse"}', '{"via": "upload", "mime": "text/markdown", "bytes": 1437, "format": "md", "sha256": "face074ecbf19bdca169d9a208a119dcef615da7cbc3f919fb88b1d6c3ec2ddd", "filename": "ninefold-quillon-2026-08.md", "received_at": "2026-12-14T05:14:14.493Z", "uploaded_by": null}', '{}', NULL, NULL),
	('ver_bcm15be0vv3vepqc', 'doc_hj6egzphyh7xjcq0', 'col_nf33x941pr6vvpdg', 'dongbu-notice-2026-41.pdf', 'pdf', 123701, '381382a4d87ea4d763edac9c36e8c07f9689adb8baef21857f116c506318df03', 'files/38/381382a4d87ea4d763edac9c36e8c07f9689adb8baef21857f116c506318df03.pdf', 'linked', NULL, '하천 산책로 공유 전동킥보드 즉시 견인 구간 지정 공고', '{"reads": {"figures": true}, "header": {"title": "하천 산책로 공유 전동킥보드 즉시 견인 구간 지정 공고", "issuer": "가람시 동부구청", "issued_date": "2026-06-15", "effective_date": "2026-07-01"}, "titles": {"from": "model", "chosen": "하천 산책로 공유 전동킥보드 즉시 견인 구간 지정 공고", "printed": "하천 산책로 공유 전동킥보드 즉시 견인 구간 지정 공고", "uncertain": false, "candidates": [{"from": "hint", "title": "가람시 동부구 공고 제2026-41호"}, {"from": "filename", "title": "dongbu-notice-2026-41"}], "confidence": 0.9}, "doc_type": "notice", "warnings": [], "cover_keys": ["3183cb4529c2eb21", "b0dc12cf86baba48", "2f7fc46653c185a6", "e648d3c8e8076a49", "9e27799b9e6d5255", "3f719f9b385d707a", "7a68e80c9d8d5b12", "c1811128a558b7cf", "5f1e0a47a2f3121a", "536ca8dff0763513"], "statute_from": null}', '2026-07-01', '2026-06-15', NULL, 1, 1, 3, 155, NULL, '2026-12-14 05:14:14.483526+00', '2026-12-14 05:14:22.613519+00', '2026-12-14 05:14:22.631872+00', '2026-12-14 05:14:22.631872+00', '{"at": {"pages_scanned": [1]}, "unit": "page", "counts": {"pages": 1, "tokens": 155, "segments": 3, "pages_scanned": 1, "passages_flagged": 3, "passages_from_picture": 3}, "status": "ok", "quality": "parse"}', '{"via": "upload", "mime": "application/pdf", "bytes": 123701, "format": "pdf", "sha256": "381382a4d87ea4d763edac9c36e8c07f9689adb8baef21857f116c506318df03", "filename": "dongbu-notice-2026-41.pdf", "received_at": "2026-12-14T05:14:14.483Z", "uploaded_by": null}', '{}', NULL, NULL),
	('ver_v0gg2zskx3tfzt9e', 'doc_6zwh6kga778cg85m', 'col_nf33x941pr6vvpdg', 'seorin-quillon-2026-05.docx', 'docx', 3402, 'fbd0f78758b3bbd2fe2dc80bf738ac096becf9ec7a430757bc438bf0d4c5b7a4', 'files/fb/fbd0f78758b3bbd2fe2dc80bf738ac096becf9ec7a430757bc438bf0d4c5b7a4.docx', 'linked', NULL, '퀼론모빌리티: 투자의견 중립, 목표주가 39,000원', '{"reads": {"figures": true}, "header": {"title": "퀼론모빌리티: 투자의견 중립, 목표주가 39,000원", "issuer": "서린투자리서치", "issued_date": "2026-05-07"}, "titles": {"from": "model", "chosen": "퀼론모빌리티: 투자의견 중립, 목표주가 39,000원", "printed": "퀼론모빌리티: 투자의견 중립, 목표주가 39,000원", "uncertain": false, "candidates": [{"from": "cover", "title": "요약"}, {"from": "cover", "title": "실적 전망"}, {"from": "cover", "title": "판단 근거"}, {"from": "cover", "title": "위험 요인"}, {"from": "filename", "title": "seorin-quillon-2026-05"}], "confidence": 0.95}, "doc_type": "analyst report", "warnings": [], "cover_keys": ["6e3d6015bc715620", "2a36ae1d7f89eb51", "3494f47547e20cca", "50f301540ea6912c", "6409bf647aac87ca", "4360cdf4ffcb7d52", "55ac9c873475846b", "74c182f63eeba475", "4d2c1876630616f1", "14a9dd3e76f2b953", "18ae36a8b44eaee6"], "statute_from": null}', NULL, '2026-05-07', NULL, 1, NULL, 5, 326, NULL, '2026-12-14 05:14:14.497177+00', '2026-12-14 05:14:24.914068+00', '2026-12-14 05:14:24.933914+00', '2026-12-14 05:14:24.933914+00', '{"counts": {"tokens": 326, "segments": 5}, "status": "ok", "quality": "parse"}', '{"via": "upload", "mime": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "bytes": 3402, "format": "docx", "sha256": "fbd0f78758b3bbd2fe2dc80bf738ac096becf9ec7a430757bc438bf0d4c5b7a4", "filename": "seorin-quillon-2026-05.docx", "received_at": "2026-12-14T05:14:14.497Z", "uploaded_by": null}', '{}', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 'doc_27xn7gnkemfc8erj', 'col_nf33x941pr6vvpdg', 'rovedock-manual.pdf', 'pdf', 27909, '3e6788329503a9380e05a70f12ea79cad9eb2f484eb2e430a486a52b9c844644', 'files/3e/3e6788329503a9380e05a70f12ea79cad9eb2f484eb2e430a486a52b9c844644.pdf', 'linked', NULL, 'RoveDock RD-200 Docking Station Installation and Operation Manual', '{"reads": {"figures": true}, "header": {"title": "RoveDock RD-200 Docking Station Installation and Operation Manual", "issuer": "Quillon Mobility Co., Ltd."}, "titles": {"from": "model", "chosen": "RoveDock RD-200 Docking Station Installation and Operation Manual", "printed": "Installation and Operation Manual", "uncertain": false, "candidates": [{"from": "cover", "title": "RoveDock RD-200 Docking Station"}, {"from": "cover", "title": "1. About this manual"}, {"from": "cover", "title": "2. Definitions"}, {"from": "hint", "title": "RoveDock RD-200 Installation and Operation Manual"}, {"from": "filename", "title": "rovedock-manual"}], "confidence": 0.95}, "doc_type": "manual", "warnings": [], "cover_keys": ["9791b3c13c971957", "7f2ebc283a99409f", "cee25e550a3645e4", "56f9a481e3d21bc3", "6de265d182569040", "3dd27c01c4bb3b57", "37dbd4a98cab30f9", "86341c6727340573", "fb49417e7909400e", "c2979c934c525ef9", "8c566134cca4bdca", "8527a891e2241369", "196919334c53de4d", "413f0cc9c077742d", "dda5b9d78ee71be4", "7554bad11072a748", "aa2fffa0503b6b20", "d5fb8143b2709b7c", "3681fd87cb12cb37", "75490cfd65ac73cc", "6049fa99c19d42af", "b558604da69e6ea2", "5458eb4bc2214965", "2d991d6914e73786", "a9e888e12f3d7b33", "baa8a5390b4df918", "1ca1b38fdcf2e643", "1f4e065bb6ae9be6", "52ceb19466db3529", "ac424901b5bbd3b3", "c214d4717dace5c2", "023959938520b7ee", "a4c2bcde1a9eebe4"], "statute_from": null}', NULL, NULL, NULL, 1, 14, 42, 3402, NULL, '2026-12-14 05:14:14.515922+00', '2026-12-14 05:14:34.474841+00', '2026-12-14 05:14:34.520083+00', '2026-12-14 05:14:34.520083+00', '{"unit": "page", "counts": {"pages": 14, "tokens": 3402, "segments": 42, "furniture_removed": 14}, "status": "ok", "quality": "parse", "removed": {"furniture": ["RoveDock RD-# Manual, Edition #.# · page # of #"]}}', '{"via": "upload", "mime": "application/pdf", "bytes": 27909, "format": "pdf", "sha256": "3e6788329503a9380e05a70f12ea79cad9eb2f484eb2e430a486a52b9c844644", "filename": "rovedock-manual.pdf", "received_at": "2026-12-14T05:14:14.515Z", "uploaded_by": null}', '{}', NULL, NULL),
	('ver_pg8x2vax93xnp49z', 'doc_7kz8b5wtbpt56hs3', 'col_nf33x941pr6vvpdg', 'bulletin-01-correction.txt', 'txt', 622, '11c2b979359fe0de7718bb7c27d37d51815ab35d1e3307ae24b79491a77b2122', 'files/11/11c2b979359fe0de7718bb7c27d37d51815ab35d1e3307ae24b79491a77b2122.txt', 'linked', NULL, '가람 모빌리티 소식 제1호 정정 안내', '{"reads": {"figures": true}, "header": {"title": "가람 모빌리티 소식 제1호 정정 안내", "issuer": "가람시 교통정책과", "issued_date": "2026-05-08"}, "titles": {"from": "model", "chosen": "가람 모빌리티 소식 제1호 정정 안내", "printed": "가람 모빌리티 소식 제1호 정정 안내", "uncertain": false, "candidates": [{"from": "filename", "title": "bulletin-01-correction"}], "confidence": 0.9}, "doc_type": "correction", "warnings": [], "cover_keys": ["ed83a2066b20a61b", "1685ab1cb065b180", "bb2520a68bf1727e", "6a12e0b36856835c", "fb2b7318d594965f", "fbc1e5fa60d37314", "093934207b7d0daa"], "statute_from": null}', NULL, '2026-05-08', NULL, 1, NULL, 1, 156, NULL, '2026-12-14 05:14:14.504736+00', '2026-12-14 05:14:25.149772+00', '2026-12-14 05:14:25.199968+00', '2026-12-14 05:14:25.199968+00', '{"counts": {"tokens": 156, "segments": 1}, "status": "ok", "quality": "parse"}', '{"via": "upload", "mime": "text/plain", "bytes": 622, "format": "txt", "sha256": "11c2b979359fe0de7718bb7c27d37d51815ab35d1e3307ae24b79491a77b2122", "filename": "bulletin-01-correction.txt", "received_at": "2026-12-14T05:14:14.504Z", "uploaded_by": null}', '{}', NULL, NULL),
	('ver_s25ategsea6jj4n5', 'doc_x1bym0n10r8zqck4', 'col_nf33x941pr6vvpdg', 'quillon-h1-2026-report.pdf', 'pdf', 7674, 'b8a27cb974ed80a3dea679f8209a1039ba106f6dc399b14e96c36116e00d70d0', 'files/b8/b8a27cb974ed80a3dea679f8209a1039ba106f6dc399b14e96c36116e00d70d0.pdf', 'linked', NULL, 'Quillon Mobility Operating Report, First Half 2026', '{"reads": {"figures": true}, "header": {"title": "Quillon Mobility Operating Report, First Half 2026", "issuer": "Quillon Mobility Co., Ltd.", "issued_date": "2026-08-14"}, "titles": {"from": "model", "chosen": "Quillon Mobility Operating Report, First Half 2026", "printed": "Quillon Mobility Operating Report, First Half 2026", "uncertain": false, "candidates": [{"from": "cover", "title": "1. Results by district"}, {"from": "cover", "title": "2. Towing and storage"}, {"from": "cover", "title": "3. Fleet and use"}, {"from": "cover", "title": "4. Outlook"}, {"from": "filename", "title": "quillon-h1-2026-report"}], "confidence": 0.9}, "doc_type": "report", "warnings": [], "cover_keys": ["fb84e9c7cc123fab", "6f7322c596b6d462", "d3246388df52a953", "61d2aa37f959ff7b", "7033f4235e60bb68", "297f7e93c270792b", "1e016cba5f823c01", "a3defc2841d2b343", "75fb0847b0a366bd", "4a2de9ef9c42e6ca", "8420b1d7f7788d44", "65f198a99d3363a1", "cf8af84156727569", "d35cb5bb2c03ffb3", "b7bb98ea7c7ab3ba", "98dc6393abeb0ce0", "0f3332b7dcbed03a", "4e82eeb0536939b4", "7e273e861d0ff3c1", "7555fd886dbd3920"], "statute_from": null}', NULL, '2026-08-14', NULL, 1, 2, 5, 576, NULL, '2026-12-14 05:14:14.50984+00', '2026-12-14 05:14:30.971971+00', '2026-12-14 05:14:30.997121+00', '2026-12-14 05:14:30.997121+00', '{"unit": "page", "counts": {"pages": 2, "tokens": 576, "segments": 5}, "status": "ok", "quality": "parse"}', '{"via": "upload", "mime": "application/pdf", "bytes": 7674, "format": "pdf", "sha256": "b8a27cb974ed80a3dea679f8209a1039ba106f6dc399b14e96c36116e00d70d0", "filename": "quillon-h1-2026-report.pdf", "received_at": "2026-12-14T05:14:14.509Z", "uploaded_by": null}', '{}', NULL, NULL),
	('ver_1vhwcv5eeg99kzt9', 'doc_s6vcca1g9k1a5hh7', 'col_nf33x941pr6vvpdg', 'quillon-quarterly-2026.xlsx', 'xlsx', 2971, 'c8913f6a1c5c80cc410b6b931b01167ce7d516be6a558a0cd947e25138bf7dd7', 'files/c8/c8913f6a1c5c80cc410b6b931b01167ce7d516be6a558a0cd947e25138bf7dd7.xlsx', 'linked', NULL, 'Quillon Mobility quarterly figures as of 30 June 2026', '{"reads": {"figures": true}, "header": {"title": "Quillon Mobility quarterly figures as of 30 June 2026", "issuer": "Quillon Mobility"}, "titles": {"from": "model", "chosen": "Quillon Mobility quarterly figures as of 30 June 2026", "uncertain": false, "candidates": [{"from": "hint", "title": "Quillon Mobility quarterly figures"}, {"from": "filename", "title": "quillon-quarterly-2026"}], "confidence": 0.9}, "doc_type": "data table", "warnings": [], "cover_keys": ["b70be23a2bdef322"], "statute_from": null}', NULL, NULL, NULL, 1, 1, 1, 117, NULL, '2026-12-14 05:14:14.521305+00', '2026-12-14 05:14:35.475721+00', '2026-12-14 05:14:35.491241+00', '2026-12-14 05:14:35.491241+00', '{"unit": "sheet", "counts": {"pages": 1, "tokens": 117, "segments": 1}, "status": "ok", "quality": "parse"}', '{"via": "upload", "mime": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "bytes": 2971, "format": "xlsx", "sha256": "c8913f6a1c5c80cc410b6b931b01167ce7d516be6a558a0cd947e25138bf7dd7", "filename": "quillon-quarterly-2026.xlsx", "received_at": "2026-12-14T05:14:14.521Z", "uploaded_by": null}', '{}', NULL, NULL);


--
-- Data for Name: documents; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.documents VALUES
	('doc_25t0y373gv3qbttr', 'col_nf33x941pr6vvpdg', 'Quillon Mobility: initiating coverage with Buy, target price KRW 48,000', 'quillonmobilityinitiatingcoveragewithbuytargetpricekrw48000', 'analyst report', 'Ninefold Research', NULL, 50, 'aud_all', 0, 'ver_d518kp6s9n86kecs', '{"origin": null, "rule_type": null}', '2026-12-14 05:14:18.148122+00', '2026-12-14 05:14:18.148122+00'),
	('doc_xdppx9gkh79wdgq1', 'col_nf33x941pr6vvpdg', 'Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500', 'quillonmobilityforecastcutdowngradetoholdtargetpricekrw41500', 'analyst report', 'Ninefold Research', NULL, 50, 'aud_all', 0, 'ver_2tg5jyn9323dajqj', '{"origin": null, "rule_type": null}', '2026-12-14 05:14:19.537654+00', '2026-12-14 05:14:19.537654+00'),
	('doc_w40pbqv1pf3c5k58', 'col_nf33x941pr6vvpdg', '가람 모빌리티 소식 제1호', '가람모빌리티소식제1호', 'newsletter', '가람시 교통정책과', NULL, 50, 'aud_all', 0, 'ver_dqfqm5ayft475fws', '{"origin": null, "rule_type": null}', '2026-12-14 05:14:22.413606+00', '2026-12-14 05:14:22.413606+00'),
	('doc_hj6egzphyh7xjcq0', 'col_nf33x941pr6vvpdg', '하천 산책로 공유 전동킥보드 즉시 견인 구간 지정 공고', '하천산책로공유전동킥보드즉시견인구간지정공고', 'notice', '가람시 동부구청', NULL, 50, 'aud_all', 0, 'ver_bcm15be0vv3vepqc', '{"origin": null, "rule_type": null}', '2026-12-14 05:14:22.631872+00', '2026-12-14 05:14:22.631872+00'),
	('doc_6zwh6kga778cg85m', 'col_nf33x941pr6vvpdg', '퀼론모빌리티: 투자의견 중립, 목표주가 39,000원', '퀼론모빌리티투자의견중립목표주가39000원', 'analyst report', '서린투자리서치', NULL, 50, 'aud_all', 0, 'ver_v0gg2zskx3tfzt9e', '{"origin": null, "rule_type": null}', '2026-12-14 05:14:24.933914+00', '2026-12-14 05:14:24.933914+00'),
	('doc_7kz8b5wtbpt56hs3', 'col_nf33x941pr6vvpdg', '가람 모빌리티 소식 제1호 정정 안내', '가람모빌리티소식제1호정정안내', 'correction', '가람시 교통정책과', NULL, 50, 'aud_all', 0, 'ver_pg8x2vax93xnp49z', '{"origin": null, "rule_type": null}', '2026-12-14 05:14:25.199968+00', '2026-12-14 05:14:25.199968+00'),
	('doc_bez6fy5a3944bp5f', 'col_nf33x941pr6vvpdg', '가람 모빌리티 소식 제2호', '가람모빌리티소식제2호', 'newsletter', '가람시 교통정책과', NULL, 50, 'aud_all', 0, 'ver_9zxm19ead9qazv9p', '{"origin": null, "rule_type": null}', '2026-12-14 05:14:28.381486+00', '2026-12-14 05:14:28.381486+00'),
	('doc_x1bym0n10r8zqck4', 'col_nf33x941pr6vvpdg', 'Quillon Mobility Operating Report, First Half 2026', 'quillonmobilityoperatingreportfirsthalf2026', 'report', 'Quillon Mobility Co., Ltd.', NULL, 50, 'aud_all', 0, 'ver_s25ategsea6jj4n5', '{"origin": null, "rule_type": null}', '2026-12-14 05:14:30.997121+00', '2026-12-14 05:14:30.997121+00'),
	('doc_jv9tx13jbjwsbka0', 'col_nf33x941pr6vvpdg', 'Parking Compliance near E-Scooter Docks', 'parkingcompliancenearescooterdocks', 'research paper', 'Garam Urban Mobility Lab', NULL, 50, 'aud_all', 0, 'ver_v5ffjf621v8mkbbn', '{"origin": null, "rule_type": null}', '2026-12-14 05:14:31.313328+00', '2026-12-14 05:14:31.313328+00'),
	('doc_s97s779x4b3mngwf', 'col_nf33x941pr6vvpdg', '거치대 주변 공유 전동킥보드의 주차 준수', '거치대주변공유전동킥보드의주차준수', 'research paper', '가람 도시모빌리티 연구실', NULL, 50, 'aud_all', 0, 'ver_qf5y1y3r5hnjz937', '{"origin": null, "rule_type": null}', '2026-12-14 05:14:33.095202+00', '2026-12-14 05:14:33.095202+00'),
	('doc_27xn7gnkemfc8erj', 'col_nf33x941pr6vvpdg', 'RoveDock RD-200 Docking Station Installation and Operation Manual', 'rovedockrd200dockingstationinstallationandoperationmanual', 'manual', 'Quillon Mobility Co., Ltd.', NULL, 50, 'aud_all', 0, 'ver_5f2kabd5j52a6tjw', '{"origin": null, "rule_type": null}', '2026-12-14 05:14:34.520083+00', '2026-12-14 05:14:34.520083+00'),
	('doc_s6vcca1g9k1a5hh7', 'col_nf33x941pr6vvpdg', 'Quillon Mobility quarterly figures as of 30 June 2026', 'quillonmobilityquarterlyfiguresasof30june2026', 'data table', 'Quillon Mobility', NULL, 50, 'aud_all', 0, 'ver_1vhwcv5eeg99kzt9', '{"origin": null, "rule_type": null}', '2026-12-14 05:14:35.491241+00', '2026-12-14 05:14:35.491241+00'),
	('doc_dbd6btdqyrcsvqwy', 'col_nf33x941pr6vvpdg', 'RoveDock launch in Garam City', 'rovedocklaunchingaramcity', 'slide deck', 'Quillon Mobility', NULL, 50, 'aud_all', 0, 'ver_0dgwjvpha6s1gmhr', '{"origin": null, "rule_type": null}', '2026-12-14 05:14:36.013863+00', '2026-12-14 05:14:36.013863+00'),
	('doc_1sdzjw2j5gh2sxct', 'col_nf33x941pr6vvpdg', '구별 견인 대수, 보관료 수입, 평균 보관 일수 (2026년 분기별)', '구별견인대수보관료수입평균보관일수2026년분기별', 'data table', NULL, NULL, 50, 'aud_all', 0, 'ver_xhgxz6t48r9ykemv', '{"origin": null, "rule_type": null}', '2026-12-14 05:14:37.400454+00', '2026-12-14 05:14:37.400454+00'),
	('doc_wczd37v135x5wbd3', 'col_nf33x941pr6vvpdg', '가람시 공유 전동킥보드 주차 관리 규정', '가람시공유전동킥보드주차관리규정', 'regulation', '가람시', '제117호', 60, 'aud_all', 0, 'ver_zbkd5vx0fkf3sjwe', '{"origin": "가람시규정 제101호", "rule_type": "규정"}', '2026-12-14 05:14:17.215488+00', '2026-12-14 05:17:39.644325+00'),
	('doc_t62wj06d0d03jrr3', 'col_nf33x941pr6vvpdg', '가람시 동부구 공유 전동킥보드 주차 운영 세칙', '가람시동부구공유전동킥보드주차운영세칙', 'regulation', '가람시', '제15호', 50, 'aud_all', 0, 'ver_2hrxfk0bv1qntnsx', '{"origin": "가람시 동부구세칙 제12호", "rule_type": "세칙"}', '2026-12-14 05:14:19.477276+00', '2026-12-14 05:17:41.188101+00'),
	('doc_d7a0rk85tpvdzgxz', 'col_ny6wydxqnnkswhr4', '공유 전동킥보드 관리 실무회의 결과', '공유전동킥보드관리실무회의결과', 'minutes', '가람시 교통정책과', NULL, 50, 'aud_p6xs03hqnywwgf8r', 0, 'ver_xrz0ffq7h4ecqep1', '{"origin": null, "rule_type": null}', '2026-12-14 05:14:18.425427+00', '2026-12-14 05:23:01.718586+00');


--
-- Data for Name: editor_profile_history; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.editor_profile_history OVERRIDING SYSTEM VALUE VALUES
	(1, 'edp_general', 1, 'created', '{}', '{"icon": "pen", "name": "일반 편집", "hours": null, "intro": "주제를 찾고 글을 쓰고 검토합니다. 에이전트에 프로필이 생기기 전과 같게 일합니다.", "model": null, "roles": ["write", "discover", "review"], "scope": {"languages": null, "collections": null}, "tools": {"merge": "suggest", "publish": "policy"}, "limits": {"concurrent": 0, "taskTokens": 0, "callsPerDay": 0, "taskMinutes": 0, "reviewRounds": 2, "reviewTokens": 40000, "tokensPerDay": 0}, "memory": {"maxEntries": 2000, "retainDays": 90}, "style_note": "", "dispositions": {"focus": "balanced", "merge": "balanced", "extend": "balanced", "length": "standard", "reader": "general", "counter": "medium", "explore": "medium", "assertive": "balanced", "unfamiliar": "medium"}}', NULL, NULL, '2026-12-14 05:14:26.817264+00'),
	(2, 'edp_general', 2, 'reworded', '{intro}', '{"icon": "pen", "name": "일반 편집", "hours": null, "intro": "주제를 찾고 글을 쓰고 검토함. 에이전트에 프로필이 생기기 전과 같은 방식", "model": null, "roles": ["write", "discover", "review"], "scope": {"languages": null, "collections": null}, "tools": {"merge": "suggest", "publish": "policy"}, "limits": {"concurrent": 0, "taskTokens": 0, "callsPerDay": 0, "taskMinutes": 0, "reviewRounds": 2, "reviewTokens": 40000, "tokensPerDay": 0}, "memory": {"maxEntries": 2000, "retainDays": 90}, "style_note": "", "dispositions": {"focus": "balanced", "merge": "balanced", "extend": "balanced", "length": "standard", "reader": "general", "counter": "medium", "explore": "medium", "assertive": "balanced", "unfamiliar": "medium"}}', NULL, NULL, '2026-12-14 08:26:46.81216+00'),
	(16, 'edp_general', 3, 'reworded', '{intro}', '{"icon": "pen", "name": "일반 편집", "hours": null, "intro": "주제를 찾고, 글을 쓰고, 바뀐 내용을 검토함", "model": null, "roles": ["write", "discover", "review"], "scope": {"languages": null, "collections": null}, "tools": {"merge": "suggest", "publish": "policy"}, "limits": {"concurrent": 0, "taskTokens": 0, "callsPerDay": 0, "taskMinutes": 0, "reviewRounds": 2, "reviewTokens": 40000, "tokensPerDay": 0}, "memory": {"maxEntries": 2000, "retainDays": 90}, "style_note": "", "dispositions": {"focus": "balanced", "merge": "balanced", "extend": "balanced", "length": "standard", "reader": "general", "counter": "medium", "explore": "medium", "assertive": "balanced", "unfamiliar": "medium"}}', NULL, NULL, '2026-12-14 08:57:07.614558+00');


--
-- Data for Name: editor_profiles; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.editor_profiles VALUES
	('edp_general', 3, '일반 편집', 'pen', '주제를 찾고, 글을 쓰고, 바뀐 내용을 검토함', 'active', 'after_task', 'general', true, '{write,discover,review}', '{"focus": "balanced", "merge": "balanced", "extend": "balanced", "length": "standard", "reader": "general", "counter": "medium", "explore": "medium", "assertive": "balanced", "unfamiliar": "medium"}', '{"languages": null, "collections": null}', NULL, '{"merge": "suggest", "publish": "policy"}', '{"concurrent": 0, "taskTokens": 0, "callsPerDay": 0, "taskMinutes": 0, "reviewRounds": 2, "reviewTokens": 40000, "tokensPerDay": 0}', '{"maxEntries": 2000, "retainDays": 90}', NULL, '', '2026-12-14 05:14:26.817264+00', '2026-12-14 08:57:07.614558+00', NULL);


--
-- Data for Name: editorial_decisions; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.editorial_decisions VALUES
	('edd_e0estcn50affrjtj', 'drd_qnz9fvdvgvd2bqc7', '6390925f42e032e37c5832aae7400cf2', '8d89c0a3c5b4a05ac3c99afa0c592d9d38d4f9064efbb8e18ff80f41356d7d05', '[{"rank": 1, "start": "new_material", "document_id": "doc_d7a0rk85tpvdzgxz"}, {"start": "near_page", "topic_id": "top_z0fakzkr9cwt34ky"}, {"rank": 0, "start": "sample", "document_id": "doc_wczd37v135x5wbd3"}, {"start": "near_page", "topic_id": "top_4hhdvc7fx9kbcs69"}]', '{"closeness": 0.72, "minSources": 2, "assertiveness": 0.6, "extendOverlap": 0.75}', '{doc_d7a0rk85tpvdzgxz,doc_w40pbqv1pf3c5k58,doc_wczd37v135x5wbd3,doc_t62wj06d0d03jrr3,doc_bez6fy5a3944bp5f,doc_s97s779x4b3mngwf}', '{seg_gvfc3nkd8h6bsebp,seg_340jw7medydxs34p,seg_gwvzz4x8ebag13vk,seg_qaq6hygxa3abwdv3,seg_6kvvtdvzhwt8hng5,seg_20q64xk9zmvy35mj,seg_wxpvpny7hf6xk72v,seg_9gmshxsckmpjb1qd,seg_8sswt7qv8t8k4f3w,seg_a1qtgqyecq0cqgzk,seg_b3czam4ynhvs13eq,seg_2sg0f03d5aa3vh7x}', '{top_4q42qpngcn3egex6,top_65ms3shbf6h30gcj,top_z0fakzkr9cwt34ky,top_4hhdvc7fx9kbcs69}', '{ver_2hrxfk0bv1qntnsx,ver_9zxm19ead9qazv9p,ver_dqfqm5ayft475fws,ver_qf5y1y3r5hnjz937,ver_xrz0ffq7h4ecqep1,ver_zbkd5vx0fkf3sjwe}', '{rev_364aa5p82y7mee82,rev_cf47r26jh3wtqxcp,rev_jmrq6xsbpy47kbkq,rev_kw73aeb6qhckfb1s,rev_vb46tjv1kbhgzdjb,rev_x43mye43dqa6cmmb,rev_xxr47b98bf9fvfbh}', 'hold', NULL, NULL, '', '이 후보는 가람시 공유 전동킥보드 주차 관리 규정과 동부구 세칙, 거치대 효과 연구 등 여러 주제의 조각이 섞여 있다. 각 주제는 이미 P1(공유 전동킥보드), P2(견인 유예시간), P3(주차 금지구역) 등 기존 개념 글이 다루고 있으며, 새로 추가할 만한 독립된 주제(예: 여러 기관의 전망 비교, 변화 이력)로 묶기에는 조각들이 서로 다른 범위와 시점을 가져 하나의 글로 합치기 어렵다. 독자가 이 혼합 주제를 검색할 가능성도 낮다.', '{"enough": false, "reader": false, "covered": null, "proposed": "hold", "converted": false, "confidence": 0.7, "instructions": "5"}', '{}', '{}', '{}', 0, 'held', NULL, NULL, NULL, NULL, 'deepseek/deepseek-v4-flash', 174, '2026-12-14 05:18:25.648807+00'),
	('edd_1sr4kp2cq4ghe321', 'drd_qnz9fvdvgvd2bqc7', '8c3acb9cfeae7e23a9f6c834f45a050d', 'b5ca62b37c93a7edff736c314e7d16a01cf684bad5de774aa09a9fe01bf3d0c8', '[{"rank": 1, "start": "thin_page", "topic_id": "top_z0fakzkr9cwt34ky"}, {"start": "near_page", "topic_id": "top_4hhdvc7fx9kbcs69"}]', '{"closeness": 0.72, "minSources": 2, "assertiveness": 0.6, "extendOverlap": 0.75}', '{doc_wczd37v135x5wbd3,doc_w40pbqv1pf3c5k58,doc_t62wj06d0d03jrr3,doc_d7a0rk85tpvdzgxz,doc_bez6fy5a3944bp5f,doc_hj6egzphyh7xjcq0}', '{seg_5f4w8hgvfjcfy865,seg_340jw7medydxs34p,seg_6kvvtdvzhwt8hng5,seg_qaq6hygxa3abwdv3,seg_20q64xk9zmvy35mj,seg_44e3jczd5bfkq6jy,seg_b3czam4ynhvs13eq,seg_sj7mn5y9bpn9hvja,seg_42f6n4mbs6rqnnp8}', '{top_65ms3shbf6h30gcj,top_z0fakzkr9cwt34ky,top_4q42qpngcn3egex6,top_4hhdvc7fx9kbcs69}', '{ver_2hrxfk0bv1qntnsx,ver_9zxm19ead9qazv9p,ver_bcm15be0vv3vepqc,ver_dqfqm5ayft475fws,ver_xrz0ffq7h4ecqep1,ver_zbkd5vx0fkf3sjwe}', '{rev_364aa5p82y7mee82,rev_cf47r26jh3wtqxcp,rev_jmrq6xsbpy47kbkq,rev_kw73aeb6qhckfb1s,rev_vb46tjv1kbhgzdjb,rev_x43mye43dqa6cmmb,rev_xxr47b98bf9fvfbh}', 'hold', NULL, NULL, '', '이 후보의 자료와 근거 조각은 모두 가람시 공유 전동킥보드 주차 규정, 견인 유예시간, 주차 금지구역 등에 관한 것으로, 이미 P1(견인 유예시간), P2(주차 금지구역), P3(공유 전동킥보드)에서 충분히 다루고 있다. 새로 추가할 만한 독립된 주제(예: 여러 기관의 전망 비교, 변화 이력)가 없으며, 기존 글을 보강할 새로운 정보도 없다. 따라서 새 글을 만들거나 기존 글을 확장할 필요가 없다.', '{"enough": false, "reader": false, "covered": null, "proposed": "hold", "converted": false, "confidence": 0.8, "instructions": "5"}', '{}', '{}', '{}', 0, 'held', NULL, NULL, NULL, NULL, 'deepseek/deepseek-v4-flash', 174, '2026-12-14 05:18:25.651991+00'),
	('edd_84raaf954tcvj9xn', 'drd_qnz9fvdvgvd2bqc7', 'c35a46046ec80b7a1f716ac6573b29e4', '7d953cb8c6a3ac0c602922cbeac771053d7a90351001e99afd3cb1f317207583', '[{"rank": 3, "start": "new_material", "document_id": "doc_w40pbqv1pf3c5k58"}, {"start": "near_page", "topic_id": "top_65ms3shbf6h30gcj"}, {"start": "near_page", "topic_id": "top_4hhdvc7fx9kbcs69"}]', '{"closeness": 0.72, "minSources": 2, "assertiveness": 0.6, "extendOverlap": 0.75}', '{doc_w40pbqv1pf3c5k58,doc_d7a0rk85tpvdzgxz,doc_bez6fy5a3944bp5f,doc_wczd37v135x5wbd3,doc_7kz8b5wtbpt56hs3}', '{seg_340jw7medydxs34p,seg_gvfc3nkd8h6bsebp,seg_svr3brfcnvxx6fa8,seg_pwp312meq3hfrvzp,seg_xz3j03ke14e5ydjd,seg_zyschq1gpbt82gra,seg_x2dbktrnf4khrdad,seg_1z7wc4h58p0dy4gc,seg_qmzn0ht8d1bxqy7f,seg_9gmshxsckmpjb1qd}', '{top_4q42qpngcn3egex6,top_65ms3shbf6h30gcj,top_4hhdvc7fx9kbcs69}', '{ver_9zxm19ead9qazv9p,ver_dqfqm5ayft475fws,ver_pg8x2vax93xnp49z,ver_xrz0ffq7h4ecqep1,ver_zbkd5vx0fkf3sjwe}', '{rev_364aa5p82y7mee82,rev_cf47r26jh3wtqxcp,rev_jmrq6xsbpy47kbkq,rev_kw73aeb6qhckfb1s,rev_x43mye43dqa6cmmb,rev_xxr47b98bf9fvfbh}', 'extend', NULL, NULL, '', '이 후보는 가람시 공유 전동킥보드의 견인 실적과 규정 개정 과정에 관한 자료를 포함한다. P1(공유 전동킥보드)은 이미 3월 견인 실적(1,248건)과 2분기 견인 실적(3,906건)을 언급하고 있지만, S6(3월 견인 실적 1,284건의 오류), S7(정정 안내), S8(견인 유예시간 논의 내용), S9(2분기 견인 실적)는 P1에 아직 없는 세부 정보를 제공한다. 따라서 P1을 보강하는 것이 적절하다.', '{"enough": true, "reader": true, "covered": "top_4q42qpngcn3egex6", "proposed": "extend", "converted": false, "confidence": 0.9, "instructions": "5"}', '{seg_1z7wc4h58p0dy4gc}', '{doc_d7a0rk85tpvdzgxz}', '{top_4q42qpngcn3egex6}', 4, 'applied', NULL, NULL, NULL, 'top_4q42qpngcn3egex6', 'deepseek/deepseek-v4-flash', 174, '2026-12-14 05:18:25.655913+00'),
	('edd_xsmxwvq2anybambs', 'drd_qnz9fvdvgvd2bqc7', 'fc49e1461c46846c60fd749ae0327b0b', '8eb3545e37f069223523f925555d102d7d828f48e538ca1bc2658a89a39a78b2', '[{"rank": 2, "start": "new_material", "document_id": "doc_xdppx9gkh79wdgq1"}]', '{"closeness": 0.72, "minSources": 2, "assertiveness": 0.6, "extendOverlap": 0.75}', '{doc_xdppx9gkh79wdgq1,doc_25t0y373gv3qbttr,doc_x1bym0n10r8zqck4,doc_s6vcca1g9k1a5hh7}', '{seg_cvafdjnvt6z81ej8,seg_5nvmz6hgn723ke10,seg_1htv0q8rs0myw5h6,seg_f6sn3v2c8ezz1szt,seg_hkpykspcazj7kcxj,seg_hxzg5pqmkjpz7852,seg_jz2v5h8ern436jxf,seg_w0ntepqz39xk08r4}', '{top_g2nredx4gjvny3bp,top_9fns620cfgezg7bk,top_tz4gfqbx3yc6a9dg}', '{ver_1vhwcv5eeg99kzt9,ver_2tg5jyn9323dajqj,ver_d518kp6s9n86kecs,ver_s25ategsea6jj4n5}', '{rev_1dq75r3a4w0axnnt,rev_6gjyqmspr84qnr52,rev_dar50136d2nn7dhb}', 'new_page', 'comparison', 'Quillon Mobility 목표주가 및 실적 전망 변화', 'Ninefold Research의 Quillon Mobility에 대한 목표주가, 등급, 실적 전망이 2026년 4월과 8월 사이에 어떻게 달라졌는지, 그리고 회사 자체 실적과의 비교', '이 후보는 Quillon Mobility에 대한 증권사 전망(목표주가, 등급, 실적 추정)과 회사 실적 데이터를 포함한다. P1(Quillon Mobility Co., Ltd.)은 개념 글로서 전망 변화를 간략히 언급하지만, 작성자별 전망과 실적을 나란히 비교하는 글이 없다. 독립된 작성자(Ninefold Research)가 같은 항목(목표주가, FY2026 매출, 영업이익률)에 대해 서로 다른 시점에 내놓은 값과 회사 실적을 비교하는 글이 유용하다. 따라서 comparison 글을 새로 만든다.', '{"enough": true, "reader": true, "covered": null, "proposed": "new_page", "converted": false, "confidence": 0.85, "instructions": "5"}', '{seg_cvafdjnvt6z81ej8,seg_5nvmz6hgn723ke10,seg_1htv0q8rs0myw5h6,seg_f6sn3v2c8ezz1szt,seg_hkpykspcazj7kcxj,seg_hxzg5pqmkjpz7852,seg_jz2v5h8ern436jxf,seg_w0ntepqz39xk08r4}', '{doc_xdppx9gkh79wdgq1,doc_25t0y373gv3qbttr,doc_x1bym0n10r8zqck4,doc_s6vcca1g9k1a5hh7}', '{}', 4, 'applied', NULL, NULL, NULL, 'top_e79rvcnsvn3gs0s8', 'deepseek/deepseek-v4-flash', 174, '2026-12-14 05:18:25.664537+00'),
	('edd_rz7fbd52dpg4w713', 'drd_qnz9fvdvgvd2bqc7', '054fba5ac2dc4096100b2c5c099e04c4', 'c3f3e1fb411edec53957d0f5b4919b1c35b584b5dff0255d24c17565fc45ce75', '[{"rank": 0, "start": "new_material", "document_id": "doc_25t0y373gv3qbttr"}, {"rank": 1, "start": "under_used", "document_id": "doc_25t0y373gv3qbttr"}]', '{"closeness": 0.72, "minSources": 2, "assertiveness": 0.6, "extendOverlap": 0.75}', '{doc_25t0y373gv3qbttr,doc_xdppx9gkh79wdgq1,doc_x1bym0n10r8zqck4}', '{seg_5nvmz6hgn723ke10,seg_cvafdjnvt6z81ej8,seg_jz2v5h8ern436jxf,seg_wnk72ntc4ph1cyac,seg_hkpykspcazj7kcxj,seg_ah3ccwvk5x66em9a,seg_h4e64c3t1s41de6b,seg_th4bedq1apfpaby1}', '{top_tz4gfqbx3yc6a9dg,top_g2nredx4gjvny3bp,top_9fns620cfgezg7bk}', '{ver_2tg5jyn9323dajqj,ver_d518kp6s9n86kecs,ver_s25ategsea6jj4n5}', '{rev_1dq75r3a4w0axnnt,rev_6gjyqmspr84qnr52,rev_dar50136d2nn7dhb}', 'new_page', 'change_history', 'Quillon Mobility 증권사 전망 변화', 'Ninefold Research의 Quillon Mobility Co., Ltd.에 대한 FY2026 실적 전망과 목표주가, 등급이 2026년 4월에서 8월 사이에 어떻게 변했는지', '독자는 Quillon Mobility에 대한 증권사 전망이 시간에 따라 어떻게 바뀌었는지 궁금해할 수 있다. 두 독립된 증권사 리포트(D1, D2)가 같은 회사의 같은 항목(매출, 영업이익률, 목표주가, 등급)에 대해 서로 다른 시점의 전망을 제시하고 있어 change_history 글로 묶기에 적합하다. 기존 개념 글(P2)은 두 전망을 단순히 언급할 뿐 변화 과정을 비교·정리하지 않았으므로 새 글이 필요하다. S4와 S6~S8은 회사 실적이나 리스크에 관한 내용으로 전망 변화와 직접 관련이 없으므로 제외한다.', '{"enough": true, "reader": true, "covered": null, "proposed": "new_page", "converted": false, "confidence": 0.9, "instructions": "5"}', '{seg_5nvmz6hgn723ke10,seg_cvafdjnvt6z81ej8,seg_jz2v5h8ern436jxf,seg_hkpykspcazj7kcxj}', '{doc_25t0y373gv3qbttr,doc_xdppx9gkh79wdgq1}', '{}', 2, 'applied', NULL, NULL, NULL, 'top_qyncfkrb67c21hrn', 'deepseek/deepseek-v4-flash', 174, '2026-12-14 05:18:28.583409+00');


--
-- Data for Name: events; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.events OVERRIDING SYSTEM VALUE VALUES
	(1, '2026-12-14 05:14:17.215488+00', 'document.added', 'system', 'document', 'doc_wczd37v135x5wbd3', '가람시 공유 전동킥보드 주차 관리 규정', '{"rule_no": "제101호", "version_id": "ver_hrpxsx1szf9ndqp6", "issued_date": "2026-03-02", "revision_kind": "제정"}', '{aud_all}', 0),
	(2, '2026-12-14 05:14:18.148122+00', 'document.added', 'system', 'document', 'doc_25t0y373gv3qbttr', 'Quillon Mobility: initiating coverage with Buy, target price KRW 48,000', '{"rule_no": null, "version_id": "ver_d518kp6s9n86kecs", "issued_date": "2026-04-14", "revision_kind": null}', '{aud_all}', 0),
	(4, '2026-12-14 05:14:19.477276+00', 'document.added', 'system', 'document', 'doc_t62wj06d0d03jrr3', '가람시 동부구 공유 전동킥보드 주차 운영 세칙', '{"rule_no": "제12호", "version_id": "ver_rtgtaq9v79kwyhbr", "issued_date": "2026-05-20", "revision_kind": "제정"}', '{aud_all}', 0),
	(5, '2026-12-14 05:14:19.537654+00', 'document.added', 'system', 'document', 'doc_xdppx9gkh79wdgq1', 'Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500', '{"rule_no": null, "version_id": "ver_2tg5jyn9323dajqj", "issued_date": "2026-08-20", "revision_kind": null}', '{aud_all}', 0),
	(6, '2026-12-14 05:14:22.413606+00', 'document.added', 'system', 'document', 'doc_w40pbqv1pf3c5k58', '가람 모빌리티 소식 제1호', '{"rule_no": null, "version_id": "ver_dqfqm5ayft475fws", "issued_date": "2026-04-30", "revision_kind": null}', '{aud_all}', 0),
	(7, '2026-12-14 05:14:22.631872+00', 'document.added', 'system', 'document', 'doc_hj6egzphyh7xjcq0', '하천 산책로 공유 전동킥보드 즉시 견인 구간 지정 공고', '{"rule_no": null, "version_id": "ver_bcm15be0vv3vepqc", "issued_date": "2026-06-15", "revision_kind": null}', '{aud_all}', 0),
	(8, '2026-12-14 05:14:24.933914+00', 'document.added', 'system', 'document', 'doc_6zwh6kga778cg85m', '퀼론모빌리티: 투자의견 중립, 목표주가 39,000원', '{"rule_no": null, "version_id": "ver_v0gg2zskx3tfzt9e", "issued_date": "2026-05-07", "revision_kind": null}', '{aud_all}', 0),
	(9, '2026-12-14 05:14:25.199968+00', 'document.added', 'system', 'document', 'doc_7kz8b5wtbpt56hs3', '가람 모빌리티 소식 제1호 정정 안내', '{"rule_no": null, "version_id": "ver_pg8x2vax93xnp49z", "issued_date": "2026-05-08", "revision_kind": null}', '{aud_all}', 0),
	(10, '2026-12-14 05:14:28.381486+00', 'document.added', 'system', 'document', 'doc_bez6fy5a3944bp5f', '가람 모빌리티 소식 제2호', '{"rule_no": null, "version_id": "ver_9zxm19ead9qazv9p", "issued_date": "2026-06-30", "revision_kind": null}', '{aud_all}', 0),
	(11, '2026-12-14 05:14:30.997121+00', 'document.added', 'system', 'document', 'doc_x1bym0n10r8zqck4', 'Quillon Mobility Operating Report, First Half 2026', '{"rule_no": null, "version_id": "ver_s25ategsea6jj4n5", "issued_date": "2026-08-14", "revision_kind": null}', '{aud_all}', 0),
	(12, '2026-12-14 05:14:31.313328+00', 'document.added', 'system', 'document', 'doc_jv9tx13jbjwsbka0', 'Parking Compliance near E-Scooter Docks', '{"rule_no": null, "version_id": "ver_v5ffjf621v8mkbbn", "issued_date": "2026-02-10", "revision_kind": null}', '{aud_all}', 0),
	(13, '2026-12-14 05:14:33.095202+00', 'document.added', 'system', 'document', 'doc_s97s779x4b3mngwf', '거치대 주변 공유 전동킥보드의 주차 준수', '{"rule_no": null, "version_id": "ver_qf5y1y3r5hnjz937", "issued_date": "2026-02-10", "revision_kind": null}', '{aud_all}', 0),
	(14, '2026-12-14 05:14:34.520083+00', 'document.added', 'system', 'document', 'doc_27xn7gnkemfc8erj', 'RoveDock RD-200 Docking Station Installation and Operation Manual', '{"rule_no": null, "version_id": "ver_5f2kabd5j52a6tjw", "issued_date": null, "revision_kind": null}', '{aud_all}', 0),
	(15, '2026-12-14 05:14:35.491241+00', 'document.added', 'system', 'document', 'doc_s6vcca1g9k1a5hh7', 'Quillon Mobility quarterly figures as of 30 June 2026', '{"rule_no": null, "version_id": "ver_1vhwcv5eeg99kzt9", "issued_date": null, "revision_kind": null}', '{aud_all}', 0),
	(16, '2026-12-14 05:14:36.013863+00', 'document.added', 'system', 'document', 'doc_dbd6btdqyrcsvqwy', 'RoveDock launch in Garam City', '{"rule_no": null, "version_id": "ver_0dgwjvpha6s1gmhr", "issued_date": "2026-07-01", "revision_kind": null}', '{aud_all}', 0),
	(17, '2026-12-14 05:14:37.400454+00', 'document.added', 'system', 'document', 'doc_1sdzjw2j5gh2sxct', '구별 견인 대수, 보관료 수입, 평균 보관 일수 (2026년 분기별)', '{"rule_no": null, "version_id": "ver_xhgxz6t48r9ykemv", "issued_date": null, "revision_kind": null}', '{aud_all}', 0),
	(18, '2026-12-14 05:14:39.564041+00', 'article.created', 'agent:writer', 'article', 'art_rxq8wva28sads82k', 'Quillon Mobility: initiating coverage with Buy, target price KRW 48,000', '{"seq": 1, "note": "최초 작성", "topic_kind": "doc", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_386zy900677wrg19", "document_ids": ["doc_25t0y373gv3qbttr"]}', '{aud_all}', 0),
	(20, '2026-12-14 05:14:44.974942+00', 'article.created', 'agent:writer', 'article', 'art_wapwyb751yrgfz4x', '가람시 공유 전동킥보드 주차 관리 규정', '{"seq": 1, "note": "최초 작성", "topic_kind": "doc", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_vmasyhat21t50a44", "document_ids": ["doc_wczd37v135x5wbd3"]}', '{aud_all}', 0),
	(21, '2026-12-14 05:14:51.266031+00', 'article.created', 'agent:writer', 'article', 'art_w4asn8bwgvveg5e0', '가람시 동부구 공유 전동킥보드 주차 운영 세칙', '{"seq": 1, "note": "최초 작성", "topic_kind": "doc", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_vxbsz5jj3fym4y5c", "document_ids": ["doc_t62wj06d0d03jrr3"]}', '{aud_all}', 0),
	(22, '2026-12-14 05:14:52.291475+00', 'article.created', 'agent:writer', 'article', 'art_3xrvg8g0b464e63n', '하천 산책로 공유 전동킥보드 즉시 견인 구간 지정 공고', '{"seq": 1, "note": "최초 작성", "topic_kind": "doc", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_v4q739nkkce9j54j", "document_ids": ["doc_hj6egzphyh7xjcq0"]}', '{aud_all}', 0),
	(23, '2026-12-14 05:14:54.350207+00', 'article.created', 'agent:writer', 'article', 'art_n4pj7pe0hx3erbnv', 'Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500', '{"seq": 1, "note": "최초 작성", "topic_kind": "doc", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_cy5f3abb2qe4wkhj", "document_ids": ["doc_xdppx9gkh79wdgq1"]}', '{aud_all}', 0),
	(3, '2026-12-14 05:14:18.425427+00', 'document.added', 'system', 'document', 'doc_d7a0rk85tpvdzgxz', '공유 전동킥보드 관리 실무회의 결과', '{"rule_no": null, "version_id": "ver_xrz0ffq7h4ecqep1", "issued_date": "2026-06-04", "revision_kind": null}', '{aud_p6xs03hqnywwgf8r}', 0),
	(24, '2026-12-14 05:14:54.845318+00', 'article.created', 'agent:writer', 'article', 'art_ywt0kebs8k677p5d', '가람 모빌리티 소식 제1호', '{"seq": 1, "note": "최초 작성", "topic_kind": "doc", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_wnnqtvtadbvqmtgh", "document_ids": ["doc_7kz8b5wtbpt56hs3", "doc_w40pbqv1pf3c5k58"]}', '{aud_all}', 0),
	(25, '2026-12-14 05:14:57.330443+00', 'article.created', 'agent:writer', 'article', 'art_vwxe9gwh0x2zhgfz', '가람 모빌리티 소식 제1호 정정 안내', '{"seq": 1, "note": "최초 작성", "topic_kind": "doc", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_ctd3khy6pne7ztew", "document_ids": ["doc_7kz8b5wtbpt56hs3"]}', '{aud_all}', 0),
	(26, '2026-12-14 05:14:58.064828+00', 'article.created', 'agent:writer', 'article', 'art_3qab9mrhsj5fbdm6', '퀼론모빌리티: 투자의견 중립, 목표주가 39,000원', '{"seq": 1, "note": "최초 작성", "topic_kind": "doc", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_dw11yrsh024bwerr", "document_ids": ["doc_6zwh6kga778cg85m"]}', '{aud_all}', 0),
	(27, '2026-12-14 05:15:05.957344+00', 'article.created', 'agent:writer', 'article', 'art_85hzvjvhdkm85mh6', '가람 모빌리티 소식 제2호', '{"seq": 1, "note": "최초 작성", "topic_kind": "doc", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_be1dajd4017b7pby", "document_ids": ["doc_bez6fy5a3944bp5f"]}', '{aud_all}', 0),
	(28, '2026-12-14 05:15:08.076819+00', 'article.created', 'agent:writer', 'article', 'art_89mctgzr2pbd5kfa', 'Quillon Mobility quarterly figures as of 30 June 2026', '{"seq": 1, "note": "최초 작성", "topic_kind": "doc", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_8hybkcwhnj6q473a", "document_ids": ["doc_s6vcca1g9k1a5hh7"]}', '{aud_all}', 0),
	(29, '2026-12-14 05:15:13.346492+00', 'article.created', 'agent:writer', 'article', 'art_t05pxs21qsqrpp0t', 'Parking Compliance near E-Scooter Docks', '{"seq": 1, "note": "최초 작성", "topic_kind": "doc", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_f45qc821n8g87rgw", "document_ids": ["doc_jv9tx13jbjwsbka0"]}', '{aud_all}', 0),
	(30, '2026-12-14 05:15:14.408932+00', 'article.created', 'agent:writer', 'article', 'art_9vnewdxxw8dfvg71', 'Quillon Mobility Operating Report, First Half 2026', '{"seq": 1, "note": "최초 작성", "topic_kind": "doc", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_66qbqqxrjdb3je7c", "document_ids": ["doc_x1bym0n10r8zqck4"]}', '{aud_all}', 0),
	(31, '2026-12-14 05:15:16.010801+00', 'article.created', 'agent:writer', 'article', 'art_89f6y60mtvgbwy1c', '거치대 주변 공유 전동킥보드의 주차 준수', '{"seq": 1, "note": "최초 작성", "topic_kind": "doc", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_bfnbrddt5hbemxjk", "document_ids": ["doc_s97s779x4b3mngwf"]}', '{aud_all}', 0),
	(32, '2026-12-14 05:15:18.616113+00', 'article.created', 'agent:writer', 'article', 'art_039wh6n09q4333vn', '구별 견인 대수, 보관료 수입, 평균 보관 일수 (2026년 분기별)', '{"seq": 1, "note": "최초 작성", "topic_kind": "doc", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_vhemp8ha05ythqfd", "document_ids": ["doc_1sdzjw2j5gh2sxct"]}', '{aud_all}', 0),
	(33, '2026-12-14 05:15:29.524001+00', 'article.created', 'agent:writer', 'article', 'art_jf3nssc9z4m85spp', 'RoveDock launch in Garam City', '{"seq": 1, "note": "최초 작성", "topic_kind": "doc", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_yfb9xe7nkvmsg1wm", "document_ids": ["doc_dbd6btdqyrcsvqwy"]}', '{aud_all}', 0),
	(34, '2026-12-14 05:16:02.714658+00', 'article.created', 'agent:writer', 'article', 'art_bhjn5k3abznnkhx2', 'RoveDock RD-200 Docking Station Installation and Operation Manual', '{"seq": 1, "note": "최초 작성", "topic_kind": "doc", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_c7hbckd730ndwxkk", "document_ids": ["doc_27xn7gnkemfc8erj"]}', '{aud_all}', 0),
	(35, '2026-12-14 05:16:53.427131+00', 'article.created', 'agent:writer', 'article', 'art_0w2yszggya9c4fwy', '주차 금지구역', '{"seq": 1, "note": "최초 작성", "topic_kind": "concept", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_67j212pefr7yy4xa", "document_ids": ["doc_t62wj06d0d03jrr3", "doc_wczd37v135x5wbd3"]}', '{aud_all}', 0),
	(36, '2026-12-14 05:17:09.177138+00', 'article.created', 'agent:writer', 'article', 'art_4qmgwq0c5t3r05x8', '퀼론모빌리티', '{"seq": 1, "note": "최초 작성", "topic_kind": "concept", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_364aa5p82y7mee82", "document_ids": ["doc_6zwh6kga778cg85m", "doc_bez6fy5a3944bp5f", "doc_d7a0rk85tpvdzgxz"]}', '{aud_all,aud_p6xs03hqnywwgf8r}', 0),
	(42, '2026-12-14 05:17:26.755323+00', 'article.created', 'agent:writer', 'article', 'art_wj3cx3gdwtm7j5dg', 'Bay', '{"seq": 1, "note": "최초 작성", "topic_kind": "concept", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_91b1rq5nvfv4x6gq", "document_ids": ["doc_27xn7gnkemfc8erj", "doc_dbd6btdqyrcsvqwy"]}', '{aud_all}', 0),
	(43, '2026-12-14 05:17:28.666912+00', 'article.created', 'agent:writer', 'article', 'art_d5pkdp0nkcc8y7q6', 'Garam City', '{"seq": 1, "note": "최초 작성", "topic_kind": "concept", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_1dq75r3a4w0axnnt", "document_ids": ["doc_25t0y373gv3qbttr", "doc_27xn7gnkemfc8erj", "doc_dbd6btdqyrcsvqwy", "doc_jv9tx13jbjwsbka0", "doc_xdppx9gkh79wdgq1"]}', '{aud_all}', 0),
	(44, '2026-12-14 05:17:28.759489+00', 'article.created', 'agent:writer', 'article', 'art_477z1aewyjbpp949', 'RoveDock', '{"seq": 1, "note": "최초 작성", "topic_kind": "concept", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_dar50136d2nn7dhb", "document_ids": ["doc_25t0y373gv3qbttr", "doc_27xn7gnkemfc8erj", "doc_6zwh6kga778cg85m", "doc_bez6fy5a3944bp5f", "doc_dbd6btdqyrcsvqwy", "doc_x1bym0n10r8zqck4", "doc_xdppx9gkh79wdgq1"]}', '{aud_all}', 0),
	(45, '2026-12-14 05:17:30.859815+00', 'article.created', 'agent:writer', 'article', 'art_5f44bwsvbf6946bq', 'Quillon Mobility Co., Ltd.', '{"seq": 1, "note": "최초 작성", "topic_kind": "concept", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_6gjyqmspr84qnr52", "document_ids": ["doc_25t0y373gv3qbttr", "doc_27xn7gnkemfc8erj", "doc_dbd6btdqyrcsvqwy", "doc_s6vcca1g9k1a5hh7", "doc_x1bym0n10r8zqck4", "doc_xdppx9gkh79wdgq1"]}', '{aud_all}', 0),
	(46, '2026-12-14 05:17:34.943885+00', 'article.updated', 'user:usr_nx7ececfyccha2jx', 'article', 'art_wapwyb751yrgfz4x', '가람시 공유 전동킥보드 주차 관리 규정', '{"seq": 2, "note": "demo: a line of my own", "topic_kind": "doc", "author_name": "관리자", "author_type": "user", "change_kind": "edit", "revision_id": "rev_dcaxwhfs7n4b6qfk", "document_ids": ["doc_wczd37v135x5wbd3"]}', '{aud_all}', 0),
	(47, '2026-12-14 05:17:39.644325+00', 'document.revised', 'system', 'document', 'doc_wczd37v135x5wbd3', '가람시 공유 전동킥보드 주차 관리 규정', '{"rule_no": "제117호", "joined_by": "same enactment", "version_id": "ver_zbkd5vx0fkf3sjwe", "issued_date": "2026-09-01", "revision_kind": "개정"}', '{aud_all}', 0),
	(48, '2026-12-14 05:17:41.188101+00', 'document.revised', 'system', 'document', 'doc_t62wj06d0d03jrr3', '가람시 동부구 공유 전동킥보드 주차 운영 세칙', '{"rule_no": "제15호", "joined_by": "same enactment", "version_id": "ver_2hrxfk0bv1qntnsx", "issued_date": "2026-11-16", "revision_kind": "개정"}', '{aud_all}', 0),
	(49, '2026-12-14 05:17:53.696563+00', 'article.updated', 'agent:writer', 'article', 'art_0w2yszggya9c4fwy', '주차 금지구역', '{"seq": 2, "note": "원문 개정 반영: 가람시 동부구 공유 전동킥보드 주차 운영 세칙 제3조(견인 유예시간) 수정, 가람시 동부구 공유 전동킥보드 주차 운영 세칙 제6조(신고의 처리) 수정 (절 3개 고침, 첫 문단 고침)", "topic_kind": "concept", "author_name": null, "author_type": "agent", "change_kind": "source_revision", "revision_id": "rev_vb46tjv1kbhgzdjb", "document_ids": ["doc_t62wj06d0d03jrr3", "doc_wczd37v135x5wbd3"]}', '{aud_all}', 0),
	(50, '2026-12-14 05:17:55.418117+00', 'article.updated', 'agent:writer', 'article', 'art_w4asn8bwgvveg5e0', '가람시 동부구 공유 전동킥보드 주차 운영 세칙', '{"seq": 2, "note": "원문 개정 반영: 머리말 수정, 제3조(견인 유예시간) 수정, 제6조(신고의 처리) 수정, 부칙 <제15호, 2026. 11. 16.> 신설 (‘원문 그대로 보기’ 절 추가, 절 3개 고침, 원문 인용 1개 추가, 첫 문단 고침)", "topic_kind": "doc", "author_name": null, "author_type": "agent", "change_kind": "source_revision", "revision_id": "rev_ymzgrdm37jf6n6fd", "document_ids": ["doc_t62wj06d0d03jrr3"]}', '{aud_all}', 0),
	(51, '2026-12-14 05:17:56.773452+00', 'article.created', 'agent:writer', 'article', 'art_tqnjzhjmqy0yq762', '가람시 동부구 공유 전동킥보드 주차 운영 세칙/2026-11-16 제15호 개정', '{"seq": 1, "note": "최초 작성", "topic_kind": "changes", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_g5b94v7j9rk3maq4", "document_ids": ["doc_t62wj06d0d03jrr3"]}', '{aud_all}', 0),
	(52, '2026-12-14 05:17:57.730346+00', 'article.updated', 'agent:writer', 'article', 'art_85hzvjvhdkm85mh6', '가람 모빌리티 소식 제2호', '{"seq": 2, "note": "관련 자료 변경 반영: ‘동부구 세칙 시행’ 절 고침, 첫 문단 고침", "topic_kind": "doc", "author_name": null, "author_type": "agent", "change_kind": "update", "revision_id": "rev_jyzew9dbhsxvhm2c", "document_ids": ["doc_bez6fy5a3944bp5f", "doc_t62wj06d0d03jrr3"]}', '{aud_all}', 0),
	(54, '2026-12-14 05:18:00.472776+00', 'article.updated', 'agent:writer', 'article', 'art_ywt0kebs8k677p5d', '가람 모빌리티 소식 제1호', '{"seq": 2, "note": "관련 자료 변경 반영: ‘원문 그대로 보기’ 절 추가, ‘공유 전동킥보드 주차 관리 규정 시행’ 절 고침, 원문 인용 2개 추가, 첫 문단 고침", "topic_kind": "doc", "author_name": null, "author_type": "agent", "change_kind": "update", "revision_id": "rev_5kvnbqw8d6a3d17r", "document_ids": ["doc_7kz8b5wtbpt56hs3", "doc_w40pbqv1pf3c5k58", "doc_wczd37v135x5wbd3"]}', '{aud_all}', 0),
	(56, '2026-12-14 05:18:09.35375+00', 'article.created', 'agent:writer', 'article', 'art_e9ka26a87c3h7chz', '가람시 공유 전동킥보드 주차 관리 규정/2026-09-01 제117호 개정', '{"seq": 1, "note": "최초 작성", "topic_kind": "changes", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_zzwjvxx3je3axepr", "document_ids": ["doc_wczd37v135x5wbd3"]}', '{aud_all}', 0),
	(57, '2026-12-14 05:18:10.327909+00', 'article.updated', 'agent:writer', 'article', 'art_wapwyb751yrgfz4x', '가람시 공유 전동킥보드 주차 관리 규정', '{"seq": 3, "note": "원문 개정 반영: 머리말 수정, 제5조(견인 유예시간) 수정, 제8조(신고의 처리) 수정, [별표 1] 견인료와 보관료(제6조제1항 관련) 수정, 부칙 <제117호, 2026. 9. 1.> 신설 (‘원문 그대로 보기’ 절 추가, 절 3개 고침, 원문 인용 1개 추가, 첫 문단 고침)", "topic_kind": "doc", "author_name": null, "author_type": "agent", "change_kind": "source_revision", "revision_id": "rev_xg3yq6sbf1rggm2n", "document_ids": ["doc_wczd37v135x5wbd3"]}', '{aud_all}', 0),
	(60, '2026-12-14 05:18:39.467028+00', 'article.created', 'agent:writer', 'article', 'art_3mmydk24nf8as8m6', 'Quillon Mobility 증권사 전망 변화', '{"seq": 1, "note": "최초 작성", "topic_kind": "synthesis", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_8zchbhhkqszk260j", "document_ids": ["doc_25t0y373gv3qbttr", "doc_xdppx9gkh79wdgq1"]}', '{aud_all}', 0),
	(61, '2026-12-14 05:18:50.483601+00', 'article.created', 'agent:writer', 'article', 'art_56ftn30q8gyvkjnz', 'Quillon Mobility 목표주가 및 실적 전망 변화', '{"seq": 1, "note": "최초 작성", "topic_kind": "synthesis", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_wcb065t4w1mp08x5", "document_ids": ["doc_25t0y373gv3qbttr", "doc_s6vcca1g9k1a5hh7", "doc_x1bym0n10r8zqck4", "doc_xdppx9gkh79wdgq1"]}', '{aud_all}', 0),
	(63, '2026-12-14 05:20:39.114672+00', 'article.updated', 'user:usr_nx7ececfyccha2jx', 'article', 'art_rxq8wva28sads82k', 'Quillon Mobility: initiating coverage with Buy, target price KRW 48,000', '{"seq": 2, "note": "demo: an edit to undo", "topic_kind": "doc", "author_name": "관리자", "author_type": "user", "change_kind": "edit", "revision_id": "rev_svxm08wxcw1bc69x", "document_ids": ["doc_25t0y373gv3qbttr"]}', '{aud_all}', 0),
	(64, '2026-12-14 05:20:39.269637+00', 'article.updated', 'user:usr_nx7ececfyccha2jx', 'article', 'art_rxq8wva28sads82k', 'Quillon Mobility: initiating coverage with Buy, target price KRW 48,000', '{"seq": 3, "note": "r1로 되돌림 — demo: undo the edit", "topic_kind": "doc", "author_name": "관리자", "author_type": "user", "change_kind": "revert", "revision_id": "rev_tqqt341558n6766e", "document_ids": ["doc_25t0y373gv3qbttr"]}', '{aud_all}', 0),
	(19, '2026-12-14 05:14:40.360085+00', 'article.created', 'agent:writer', 'article', 'art_xtb92vyq789rywvf', '공유 전동킥보드 관리 실무회의 결과', '{"seq": 1, "note": "최초 작성", "topic_kind": "doc", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_cxtcnr6yjw7m9qkx", "document_ids": ["doc_d7a0rk85tpvdzgxz"]}', '{aud_p6xs03hqnywwgf8r}', 0),
	(37, '2026-12-14 05:17:10.459214+00', 'article.created', 'agent:writer', 'article', 'art_2wrw9baqcyzj76nh', '견인 유예시간', '{"seq": 1, "note": "최초 작성", "topic_kind": "concept", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_dm553kgn181ryz2n", "document_ids": ["doc_6zwh6kga778cg85m", "doc_bez6fy5a3944bp5f", "doc_d7a0rk85tpvdzgxz", "doc_t62wj06d0d03jrr3", "doc_wczd37v135x5wbd3"]}', '{aud_all,aud_p6xs03hqnywwgf8r}', 0),
	(38, '2026-12-14 05:17:13.483253+00', 'article.created', 'agent:writer', 'article', 'art_emcvcpdhpse2z68f', '공유 전동킥보드', '{"seq": 1, "note": "최초 작성", "topic_kind": "concept", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_te8fqnwfwfnzctqv", "document_ids": ["doc_6zwh6kga778cg85m", "doc_7kz8b5wtbpt56hs3", "doc_bez6fy5a3944bp5f", "doc_d7a0rk85tpvdzgxz", "doc_hj6egzphyh7xjcq0", "doc_s97s779x4b3mngwf", "doc_t62wj06d0d03jrr3", "doc_w40pbqv1pf3c5k58", "doc_wczd37v135x5wbd3"]}', '{aud_all,aud_p6xs03hqnywwgf8r}', 0),
	(39, '2026-12-14 05:17:17.544634+00', 'article.created', 'agent:writer', 'article', 'art_fg190tjth9h3ajn6', '퀼론모빌리티', '{"seq": 1, "note": "최초 작성", "topic_kind": "concept", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_jmrq6xsbpy47kbkq", "document_ids": ["doc_6zwh6kga778cg85m", "doc_bez6fy5a3944bp5f"]}', '{aud_all}', 0),
	(40, '2026-12-14 05:17:20.627385+00', 'article.created', 'agent:writer', 'article', 'art_0dptkn3h05q3va95', '견인 유예시간', '{"seq": 1, "note": "최초 작성", "topic_kind": "concept", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_jsr1nkh053pkf707", "document_ids": ["doc_6zwh6kga778cg85m", "doc_bez6fy5a3944bp5f", "doc_t62wj06d0d03jrr3", "doc_wczd37v135x5wbd3"]}', '{aud_all}', 0),
	(41, '2026-12-14 05:17:25.200282+00', 'article.created', 'agent:writer', 'article', 'art_z2jbz2s16bj70644', '공유 전동킥보드', '{"seq": 1, "note": "최초 작성", "topic_kind": "concept", "author_name": null, "author_type": "agent", "change_kind": "create", "revision_id": "rev_bf186p8ffnhsdmzn", "document_ids": ["doc_6zwh6kga778cg85m", "doc_7kz8b5wtbpt56hs3", "doc_bez6fy5a3944bp5f", "doc_hj6egzphyh7xjcq0", "doc_s97s779x4b3mngwf", "doc_t62wj06d0d03jrr3", "doc_w40pbqv1pf3c5k58", "doc_wczd37v135x5wbd3"]}', '{aud_all}', 0),
	(53, '2026-12-14 05:17:58.726902+00', 'article.updated', 'agent:writer', 'article', 'art_emcvcpdhpse2z68f', '공유 전동킥보드', '{"seq": 2, "note": "원문 개정 반영: 가람시 동부구 공유 전동킥보드 주차 운영 세칙 머리말 수정, 가람시 동부구 공유 전동킥보드 주차 운영 세칙 제3조(견인 유예시간) 수정, 가람시 공유 전동킥보드 주차 관리 규정 제5조(견인 유예시간) 수정 (‘가람시 동부구의 세칙’ 절 삭제, ‘가람시의 주차 관리 규정’·‘관련 원문’ 절 고침, 첫 문단 고침)", "topic_kind": "concept", "author_name": null, "author_type": "agent", "change_kind": "source_revision", "revision_id": "rev_kw73aeb6qhckfb1s", "document_ids": ["doc_6zwh6kga778cg85m", "doc_7kz8b5wtbpt56hs3", "doc_bez6fy5a3944bp5f", "doc_d7a0rk85tpvdzgxz", "doc_hj6egzphyh7xjcq0", "doc_s97s779x4b3mngwf", "doc_t62wj06d0d03jrr3", "doc_w40pbqv1pf3c5k58", "doc_wczd37v135x5wbd3"]}', '{aud_all,aud_p6xs03hqnywwgf8r}', 0),
	(55, '2026-12-14 05:18:01.289318+00', 'article.updated', 'agent:writer', 'article', 'art_2wrw9baqcyzj76nh', '견인 유예시간', '{"seq": 2, "note": "원문 개정 반영: 가람시 동부구 공유 전동킥보드 주차 운영 세칙 제3조(견인 유예시간) 수정, 가람시 공유 전동킥보드 주차 관리 규정 제5조(견인 유예시간) 수정 (‘관련 원문’ 절 삭제, ‘자료별 내용’·‘자료 간 차이’ 절 고침, 첫 문단 고침)", "topic_kind": "concept", "author_name": null, "author_type": "agent", "change_kind": "source_revision", "revision_id": "rev_xxr47b98bf9fvfbh", "document_ids": ["doc_6zwh6kga778cg85m", "doc_bez6fy5a3944bp5f", "doc_d7a0rk85tpvdzgxz", "doc_t62wj06d0d03jrr3", "doc_wczd37v135x5wbd3"]}', '{aud_all,aud_p6xs03hqnywwgf8r}', 0),
	(58, '2026-12-14 05:18:13.027437+00', 'article.updated', 'agent:writer', 'article', 'art_0dptkn3h05q3va95', '견인 유예시간', '{"seq": 2, "note": "원문 개정 반영: 가람시 동부구 공유 전동킥보드 주차 운영 세칙 제3조(견인 유예시간) 수정, 가람시 공유 전동킥보드 주차 관리 규정 제5조(견인 유예시간) 수정 (‘자료별 내용’·‘자료 간 차이’ 절 고침, 원문 인용 1개 추가, 첫 문단 고침)", "topic_kind": "concept", "author_name": null, "author_type": "agent", "change_kind": "source_revision", "revision_id": "rev_cf47r26jh3wtqxcp", "document_ids": ["doc_6zwh6kga778cg85m", "doc_bez6fy5a3944bp5f", "doc_t62wj06d0d03jrr3", "doc_wczd37v135x5wbd3"]}', '{aud_all}', 0),
	(59, '2026-12-14 05:18:13.563886+00', 'article.updated', 'agent:writer', 'article', 'art_z2jbz2s16bj70644', '공유 전동킥보드', '{"seq": 2, "note": "원문 개정 반영: 가람시 동부구 공유 전동킥보드 주차 운영 세칙 머리말 수정, 가람시 동부구 공유 전동킥보드 주차 운영 세칙 제3조(견인 유예시간) 수정, 가람시 공유 전동킥보드 주차 관리 규정 제5조(견인 유예시간) 수정 (‘관련 원문’ 절 삭제, ‘정의’·‘주차 및 견인 규정’ 절 고침, 첫 문단 고침)", "topic_kind": "concept", "author_name": null, "author_type": "agent", "change_kind": "source_revision", "revision_id": "rev_x43mye43dqa6cmmb", "document_ids": ["doc_6zwh6kga778cg85m", "doc_7kz8b5wtbpt56hs3", "doc_bez6fy5a3944bp5f", "doc_hj6egzphyh7xjcq0", "doc_s97s779x4b3mngwf", "doc_t62wj06d0d03jrr3", "doc_w40pbqv1pf3c5k58", "doc_wczd37v135x5wbd3"]}', '{aud_all}', 0),
	(62, '2026-12-14 05:20:29.713404+00', 'article.updated', 'agent:writer', 'article', 'art_emcvcpdhpse2z68f', '공유 전동킥보드', '{"seq": 3, "note": "공유 전동킥보드 관리 실무회의 결과(2026-06-04) 반영 (‘관련 제도 검토’ 절 고침)", "topic_kind": "concept", "author_name": null, "author_type": "agent", "change_kind": "update", "revision_id": "rev_6wvkfd8dreqk7d52", "document_ids": ["doc_6zwh6kga778cg85m", "doc_7kz8b5wtbpt56hs3", "doc_bez6fy5a3944bp5f", "doc_d7a0rk85tpvdzgxz", "doc_hj6egzphyh7xjcq0", "doc_s97s779x4b3mngwf", "doc_t62wj06d0d03jrr3", "doc_w40pbqv1pf3c5k58", "doc_wczd37v135x5wbd3"]}', '{aud_all,aud_p6xs03hqnywwgf8r}', 0),
	(71, '2026-12-14 07:55:29.559469+00', 'article.updated', 'system', 'article', 'art_477z1aewyjbpp949', 'RoveDock', '{"seq": 2, "note": "글쓴이가 남긴 작업 메모 삭제", "topic_kind": "concept", "author_name": null, "author_type": "system", "change_kind": "repair", "revision_id": "rev_m5bpw2423vgnq163", "document_ids": ["doc_25t0y373gv3qbttr", "doc_27xn7gnkemfc8erj", "doc_6zwh6kga778cg85m", "doc_bez6fy5a3944bp5f", "doc_dbd6btdqyrcsvqwy", "doc_x1bym0n10r8zqck4", "doc_xdppx9gkh79wdgq1"]}', '{aud_all}', 0),
	(72, '2026-12-14 07:55:29.707034+00', 'article.updated', 'system', 'article', 'art_emcvcpdhpse2z68f', '공유 전동킥보드', '{"seq": 4, "note": "글쓴이가 남긴 작업 메모 삭제", "topic_kind": "concept", "author_name": null, "author_type": "system", "change_kind": "repair", "revision_id": "rev_1cb9gw44qn79sagx", "document_ids": ["doc_6zwh6kga778cg85m", "doc_7kz8b5wtbpt56hs3", "doc_bez6fy5a3944bp5f", "doc_d7a0rk85tpvdzgxz", "doc_hj6egzphyh7xjcq0", "doc_s97s779x4b3mngwf", "doc_t62wj06d0d03jrr3", "doc_w40pbqv1pf3c5k58", "doc_wczd37v135x5wbd3"]}', '{aud_all,aud_p6xs03hqnywwgf8r}', 0),
	(73, '2026-12-14 07:55:29.756864+00', 'article.updated', 'system', 'article', 'art_z2jbz2s16bj70644', '공유 전동킥보드', '{"seq": 3, "note": "글쓴이가 남긴 작업 메모 삭제", "topic_kind": "concept", "author_name": null, "author_type": "system", "change_kind": "repair", "revision_id": "rev_c2v32gc4vxatm6jp", "document_ids": ["doc_6zwh6kga778cg85m", "doc_7kz8b5wtbpt56hs3", "doc_bez6fy5a3944bp5f", "doc_hj6egzphyh7xjcq0", "doc_s97s779x4b3mngwf", "doc_t62wj06d0d03jrr3", "doc_w40pbqv1pf3c5k58", "doc_wczd37v135x5wbd3"]}', '{aud_all}', 0);


--
-- Data for Name: links; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.links VALUES
	('art_5f44bwsvbf6946bq', 'rovedock', 'RoveDock', 'top_tz4gfqbx3yc6a9dg'),
	('art_bhjn5k3abznnkhx2', 'rateddockintervalrdi', 'Rated Dock Interval (RDI)', NULL),
	('art_bhjn5k3abznnkhx2', 'dockcontroller', 'Dock controller', NULL),
	('art_bhjn5k3abznnkhx2', 'returnconfirmation', 'Return confirmation', NULL),
	('art_w4asn8bwgvveg5e0', '견인대행업체', '견인 대행업체', NULL),
	('art_2wrw9baqcyzj76nh', '가람시공유전동킥보드주차관리규정', '가람시 공유 전동킥보드 주차 관리 규정', 'top_ytecmzq0yq5tdnpv'),
	('art_2wrw9baqcyzj76nh', '공유전동킥보드관리실무회의결과', '공유 전동킥보드 관리 실무회의 결과', 'top_ntwv25ydewvw3hdb'),
	('art_2wrw9baqcyzj76nh', '퀼론모빌리티투자의견중립목표주가39000원', '퀼론모빌리티: 투자의견 중립, 목표주가 39,000원', 'top_kc0mtm16jjc8xz9h'),
	('art_2wrw9baqcyzj76nh', '가람시동부구공유전동킥보드주차운영세칙', '가람시 동부구 공유 전동킥보드 주차 운영 세칙', 'top_wtsxgkb518qz6453');


--
-- Data for Name: media; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.media VALUES
	('957e2fbcb9784fac9bba48adbcd285a346160ce98a178d8995b192c90fa361e3', 'image/jpeg', 148873, 1415, 2000, 'media/95/957e2fbcb9784fac9bba48adbcd285a346160ce98a178d8995b192c90fa361e3.jpg', '{"kind": "page", "lines": ["가람시 동부구 공고 제2026-41호", "하천 산책로 공유 전동킥보드 즉시 견인 구간 지정 공고", "「가람시 동부구 공유 전동킥보드 주차 운영 세칙」 제3조제2항에 따라", "다음 구간을 즉시 견인 구간으로 지정하여 공고합니다.", "1. 지정 구간: 물빛천 산책로 (물빛교부터 새봄교까지 2.4킬로미터)", "2. 지정 일자: 2026년 7월 1일", "3. 조치: 이 구간에 세워진 기기는 유예시간 없이 견인합니다.", "2026년 6월 15일", "가람시 동부구청장", "이 공고는 KiWi 시연용으로 지어낸 가상 문서입니다."], "figures": []}', 'vision', '2026-12-14 05:14:15.433589+00'),
	('b70d0a8088ebed34920dd523303e3a5ed7bc013b084296edfb07ace7dd61da3e', 'image/png', 80929, 1600, 900, 'media/b7/b70d0a8088ebed34920dd523303e3a5ed7bc013b084296edfb07ace7dd61da3e.png', '{"kind": "document", "text": "LAUNCH PRICING\nUnlock fee: KRW 1,200\nRiding: KRW 180 per minute\nTrip ending at a RoveDock: 30% off the ride\nValid from 1 July 2026", "description": "이 그림은 RoveDock 서비스의 출시 가격 정보를 보여줍니다. 잠금 해제 수수료는 KRW 1,200이며, 주행 비용은 분당 KRW 180입니다. RoveDock에서 타행을 끝내는 경우 30% 할인 혜택이 적용됩니다. 이 가격은 2026년 7월 1일부터 유효합니다."}', 'vision', '2026-12-14 05:14:31.705723+00');


--
-- Data for Name: mention_judgements; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.mention_judgements VALUES
	('top_tz4gfqbx3yc6a9dg', 'seg_6jgrdgfyh1xa9gyx', '8ce517c3b2b6863a3f5807630d621061', true, '구절이 RoveDock RD-200 설치 설명서임', 'deepseek/deepseek-v4-flash', '2026-12-14 05:15:11.206774+00'),
	('top_tz4gfqbx3yc6a9dg', 'seg_816dr7wg6kfz6eyp', 'f3a747714f0781f4d32e4a9bbcd2687b', false, '오류 코드만 나열, 개념 설명 없음', 'deepseek/deepseek-v4-flash', '2026-12-14 05:15:11.206774+00'),
	('top_g2nredx4gjvny3bp', 'seg_6jgrdgfyh1xa9gyx', '529a40b8e2d899c4cd7b467ad818a3d3', true, '구절에 Quillon Mobility가 발행사로 명시', 'deepseek/deepseek-v4-flash', '2026-12-14 05:15:11.206774+00'),
	('top_g2nredx4gjvny3bp', 'seg_816dr7wg6kfz6eyp', 'cd4d8455206c833195b428af1411bbb5', false, '회사명만 언급, 개념 설명 없음', 'deepseek/deepseek-v4-flash', '2026-12-14 05:15:11.206774+00'),
	('top_9fns620cfgezg7bk', 'seg_24sy0ad07af2jnrq', '4cdf92eaaee5d31ab90c119237aaa370', false, 'Garam City는 지명만 언급, 개념 아님', 'deepseek/deepseek-v4-flash', '2026-12-14 05:15:11.206774+00');


--
-- Data for Name: passage_quality; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.passage_quality VALUES
	('ver_bcm15be0vv3vepqc', 0, '{from_picture}', '{"pages": [1]}'),
	('ver_bcm15be0vv3vepqc', 1, '{from_picture}', '{"pages": [1]}'),
	('ver_bcm15be0vv3vepqc', 2, '{from_picture}', '{"pages": [1]}');


--
-- Data for Name: plan_decisions; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.plan_decisions OVERRIDING SYSTEM VALUE VALUES
	(1, 'doc_d7a0rk85tpvdzgxz', 'ver_xrz0ffq7h4ecqep1', 28, '2026-12-12.1', '회의 개요', '회의의 일시, 장소, 참석자를 밝힌다.', '{seg_9tngq4k70rkhqjc2}', 56, false, 'overview', '회의의 기본 정보를 담은 짧은 덩어리로, 개요 글이 소개할 내용이다.', NULL, '2026-12-14 05:14:26.038003+00'),
	(2, 'doc_d7a0rk85tpvdzgxz', 'ver_xrz0ffq7h4ecqep1', 28, '2026-12-12.1', '안건', '회의에서 논의된 세 가지 안건을 나열한다.', '{seg_gvfc3nkd8h6bsebp}', 53, false, 'overview', '안건 목록은 짧아서 개요 글이 옮기기에 적합하다.', NULL, '2026-12-14 05:14:26.040828+00'),
	(3, 'doc_d7a0rk85tpvdzgxz', 'ver_xrz0ffq7h4ecqep1', 28, '2026-12-12.1', '논의 내용', '각 안건별 현황과 논의된 내용을 표로 정리한다.', '{seg_1z7wc4h58p0dy4gc}', 128, false, 'overview', '논의 내용은 표 형식으로 간결하여 개요 글이 옮길 수 있다.', NULL, '2026-12-14 05:14:26.041605+00'),
	(4, 'doc_d7a0rk85tpvdzgxz', 'ver_xrz0ffq7h4ecqep1', 28, '2026-12-12.1', '결정 사항', '회의에서 결정된 세 가지 사항을 명시한다.', '{seg_qaq6hygxa3abwdv3}', 94, false, 'overview', '결정 사항은 핵심 결과로서 개요 글이 전달해야 한다.', NULL, '2026-12-14 05:14:26.042219+00'),
	(5, 'doc_d7a0rk85tpvdzgxz', 'ver_xrz0ffq7h4ecqep1', 28, '2026-12-12.1', '후속 조치', '결정 사항에 따른 후속 업무와 마감일을 정리한다.', '{seg_sj7mn5y9bpn9hvja}', 52, false, 'overview', '후속 조치는 짧아서 개요 글이 포함하기에 적당하다.', NULL, '2026-12-14 05:14:26.043384+00'),
	(6, 'doc_wczd37v135x5wbd3', 'ver_hrpxsx1szf9ndqp6', 20, '2026-12-12.1', '가람시 공유 전동킥보드 주차 관리 규정', '이 규정은 공유 전동킥보드의 주차 기준과 무단 주차 기기의 견인 절차를 정한다.', '{seg_vq9rv4zdb31jys38,seg_xz3j03ke14e5ydjd,seg_5f4w8hgvfjcfy865,seg_42f6n4mbs6rqnnp8,seg_3pf56z153qd65214,seg_9w9n8e0vcamexqzj,seg_4jy27tzyjrm2wz0w,seg_116mpcc1ckw7wxay,seg_4q26jj4rysx4xkhm,seg_3q9agb1fn1x9g5ye,seg_xyp9za7jje99wpsj,seg_eyf3130r93vfqte8}', 791, false, 'overview', '자료 전체가 약 791토큰으로 4000토큰 이하이므로 개요 글이 전부 옮긴다.', NULL, '2026-12-14 05:14:27.759982+00'),
	(7, 'doc_25t0y373gv3qbttr', 'ver_d518kp6s9n86kecs', 24, '2026-12-12.1', 'Quillon Mobility: initiating coverage with Buy, target price KRW 48,000', '이 덩어리는 증권사 보고서의 표지, 면책 문구, 그리고 투자 의견과 목표 주가를 제시하는 개요를 포함한다.', '{seg_5nvmz6hgn723ke10}', 80, false, 'aside', '표지와 면책 문구는 자료 자체에 관한 정보이므로 aside로 처리하고, 개요 글이 옮긴다.', NULL, '2026-12-14 05:14:28.372638+00'),
	(8, 'doc_25t0y373gv3qbttr', 'ver_d518kp6s9n86kecs', 24, '2026-12-12.1', '요약', '이 덩어리는 Quillon Mobility에 대한 투자 의견과 목표 주가를 요약하고, 회사의 주요 사업과 신규 서비스를 소개한다.', '{seg_f1v7psq7ffmz61aa}', 80, false, 'overview', '자료 전체가 짧아 개요 글이 전부 옮기므로, 요약도 개요 글에 포함한다.', NULL, '2026-12-14 05:14:28.373565+00'),
	(9, 'doc_25t0y373gv3qbttr', 'ver_d518kp6s9n86kecs', 24, '2026-12-12.1', '재무 전망', '이 덩어리는 FY2026의 매출과 영업이익률 전망치를 제시하고, 그 근거가 되는 가정을 설명한다.', '{seg_jz2v5h8ern436jxf}', 120, false, 'overview', '자료 전체가 짧아 개요 글이 전부 옮기므로, 재무 전망도 개요 글에 포함한다.', NULL, '2026-12-14 05:14:28.374264+00'),
	(10, 'doc_25t0y373gv3qbttr', 'ver_d518kp6s9n86kecs', 24, '2026-12-12.1', '매수 추천 이유', '이 덩어리는 RoveDock 도킹 스테이션이 주차 규제로 인한 견인 비용을 줄여줄 것이라고 설명한다.', '{seg_ah3ccwvk5x66em9a}', 79, false, 'overview', '자료 전체가 짧아 개요 글이 전부 옮기므로, 매수 추천 이유도 개요 글에 포함한다.', NULL, '2026-12-14 05:14:28.37493+00'),
	(11, 'doc_25t0y373gv3qbttr', 'ver_d518kp6s9n86kecs', 24, '2026-12-12.1', '위험 요인', '이 덩어리는 규제 변화와 라이더의 도킹 스테이션 채택 속도가 주요 위험 요인이라고 지적한다.', '{seg_nsmq4kgvc3gz5gzq}', 51, false, 'overview', '자료 전체가 짧아 개요 글이 전부 옮기므로, 위험 요인도 개요 글에 포함한다.', NULL, '2026-12-14 05:14:28.375559+00'),
	(12, 'doc_xdppx9gkh79wdgq1', 'ver_2tg5jyn9323dajqj', 36, '2026-12-12.1', 'Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500', '이 자료는 Ninefold Research가 Quillon Mobility의 목표 주가와 등급을 하향 조정한 내용을 담고 있습니다.', '{seg_cvafdjnvt6z81ej8,seg_np9nvjtr7gp2cj3c,seg_1htv0q8rs0myw5h6,seg_hkpykspcazj7kcxj,seg_th4bedq1apfpaby1}', 393, false, 'overview', '자료 전체가 약 393토큰으로 개요 글이 전부 옮길 수 있는 분량이므로 따로 글을 쓰지 않습니다.', NULL, '2026-12-14 05:14:42.414+00'),
	(13, 'doc_t62wj06d0d03jrr3', 'ver_rtgtaq9v79kwyhbr', 33, '2026-12-12.1', '가람시 동부구 공유 전동킥보드 주차 운영 세칙', '이 자료는 가상의 지방자치단체인 가람시 동부구에서 공유 전동킥보드의 주차 관리를 위해 제정한 세칙으로, 적용 범위, 견인 유예시간, 전용 주차구역, 견인 대행, 신고 처리 등을 규정한다.', '{seg_jypcj5p8wxntyn78,seg_wh4tsja2fnsyg30a,seg_gpjqsexhwv0ggdj2,seg_chs0aeqwc5x464d8,seg_z5yyk3bp0734n02h,seg_71hpy1d4t0aqggwj,seg_vw5b5ggtt3ef834a,seg_th89w3a7dq36w7ch}', 430, false, 'overview', '자료 전체가 약 430토큰으로 매우 짧아 개요 글이 전부 옮기므로 따로 쓸 글이 필요 없다.', NULL, '2026-12-14 05:14:43.689409+00'),
	(14, 'doc_w40pbqv1pf3c5k58', 'ver_dqfqm5ayft475fws', 40, '2026-12-12.1', '가람 모빌리티 소식 제1호', '이 자료는 가람시 교통정책과가 발행한 공유 전동킥보드 주차 관리 규정 시행 소식지로, 규정 시행, 견인 실적, 신고 방법, 다음 호 예고를 담고 있다.', '{seg_svr3brfcnvxx6fa8,seg_340jw7medydxs34p,seg_zyschq1gpbt82gra,seg_pnwrht3qf7z59sye,seg_zw8j6t0axp5qsbca}', 273, false, 'overview', '자료 전체가 약 273토큰으로 4000토큰 이하이므로 개요 글이 전부 옮긴다. 따라서 모든 조각을 하나의 덩어리로 묶어 page를 false로 설정한다.', NULL, '2026-12-14 05:14:44.290596+00'),
	(15, 'doc_hj6egzphyh7xjcq0', 'ver_bcm15be0vv3vepqc', 44, '2026-12-12.1', '하천 산책로 공유 전동킥보드 즉시 견인 구간 지정 공고', '가람시 동부구가 물빛천 산책로를 공유 전동킥보드 즉시 견인 구간으로 지정하여 공고하는 내용', '{seg_f3bgt17z2728m5tt,seg_61pzm36wav0h0zzt,seg_44e3jczd5bfkq6jy}', 155, false, 'overview', '자료 전체가 약 155토큰으로 개요 글이 전부 옮길 수 있는 분량이므로 따로 쓸 글이 필요 없고, 모든 조각을 하나의 덩어리로 묶어 개요 글이 옮긴다.', NULL, '2026-12-14 05:14:45.17678+00'),
	(16, 'doc_6zwh6kga778cg85m', 'ver_v0gg2zskx3tfzt9e', 48, '2026-12-12.1', '퀼론모빌리티: 투자의견 중립, 목표주가 39,000원', '이 자료는 퀼론모빌리티에 대한 투자의견과 목표주가, 실적 전망, 판단 근거, 위험 요인을 담고 있다.', '{seg_c78f6vm3mmshd001,seg_6chzdw5v7r7dgwhc,seg_s5wjwbvpeg6ded01,seg_dkrmak9qzff7a1x1,seg_9thwh8r7nrne2pv5}', 326, false, 'overview', '자료 전체가 약 326토큰으로 개요 글이 전부 옮길 수 있는 분량이므로, 모든 조각을 하나의 덩어리로 묶어 개요 글이 옮긴다.', NULL, '2026-12-14 05:14:48.268181+00'),
	(17, 'doc_7kz8b5wtbpt56hs3', 'ver_pg8x2vax93xnp49z', 52, '2026-12-12.1', '가람 모빌리티 소식 제1호 정정 안내', '이 자료는 가람시 교통정책과가 발행한 정정 안내문으로, 2026년 4월 30일자 소식지의 ''3월 견인 실적'' 중 공유 전동킥보드 견인 건수를 1,284건에서 1,248건으로 바로잡는 내용을 담고 있다.', '{seg_x2dbktrnf4khrdad}', 156, false, 'overview', '자료 전체가 약 156토큰으로 매우 짧아 개요 글이 전부 옮기기에 적합하며, 따로 글을 쓸 필요가 없다.', NULL, '2026-12-14 05:14:49.643919+00'),
	(18, 'doc_bez6fy5a3944bp5f', 'ver_9zxm19ead9qazv9p', 68, '2026-12-12.1', '가람 모빌리티 소식 제2호', '가람시 교통정책과가 발행한 소식지로, 동부구 세칙 시행, 물빛천 산책로 즉시 견인, 2분기 견인 실적, 거치대 설치 계획, 다음 호 예고를 담고 있다.', '{seg_pwp312meq3hfrvzp,seg_20q64xk9zmvy35mj,seg_73pjhhswq19579p5,seg_qmzn0ht8d1bxqy7f,seg_wgy927ez2293eg56,seg_8bj8p0m9heqsxw81}', 268, false, 'overview', '자료 전체가 약 268토큰으로 개요 글이 전부 옮기기에 적합하며, 따로 쓸 글이 필요 없다.', NULL, '2026-12-14 05:14:59.077859+00'),
	(19, 'doc_x1bym0n10r8zqck4', 'ver_s25ategsea6jj4n5', 72, '2026-12-12.1', '표지', '보고서의 제목, 발행인, 날짜 및 허구임을 밝히는 문구', '{seg_ega22kmbqqhrrpv3}', 65, false, 'aside', '표지와 저작권·허구 고지는 자료 자체에 관한 정보이므로 본문 내용이 아니다.', NULL, '2026-12-14 05:15:00.527057+00'),
	(20, 'doc_x1bym0n10r8zqck4', 'ver_s25ategsea6jj4n5', 72, '2026-12-12.1', '지역별 영업 실적', '2026년 상반기 Quillon Mobility의 지역별 매출과 영업 이익 현황', '{seg_w0ntepqz39xk08r4}', 181, false, 'overview', '자료 전체가 4000토큰 이하이므로 개요 글이 전부 옮긴다. 이 덩어리는 지역별 실적을 다룬다.', NULL, '2026-12-14 05:15:00.528194+00'),
	(21, 'doc_x1bym0n10r8zqck4', 'ver_s25ategsea6jj4n5', 72, '2026-12-12.1', '견인 및 보관 비용', '2026년 상반기 스쿠터 견인 및 보관 비용 추이', '{seg_h4e64c3t1s41de6b}', 129, false, 'overview', '자료 전체가 4000토큰 이하이므로 개요 글이 전부 옮긴다. 이 덩어리는 견인·보관 비용을 다룬다.', NULL, '2026-12-14 05:15:00.529126+00'),
	(22, 'doc_x1bym0n10r8zqck4', 'ver_s25ategsea6jj4n5', 72, '2026-12-12.1', '차량 및 이용 현황', '2026년 상반기 활성 스쿠터 수, 이용 횟수, 배터리 교체 횟수 등', '{seg_wnk72ntc4ph1cyac}', 112, false, 'overview', '자료 전체가 4000토큰 이하이므로 개요 글이 전부 옮긴다. 이 덩어리는 차량과 이용 지표를 다룬다.', NULL, '2026-12-14 05:15:00.53005+00'),
	(23, 'doc_x1bym0n10r8zqck4', 'ver_s25ategsea6jj4n5', 72, '2026-12-12.1', '전망', '2026년 10월 규제 강화와 도크 설치 계획에 따른 전망', '{seg_f6sn3v2c8ezz1szt}', 89, false, 'overview', '자료 전체가 4000토큰 이하이므로 개요 글이 전부 옮긴다. 이 덩어리는 향후 전망을 다룬다.', NULL, '2026-12-14 05:15:00.530962+00'),
	(24, 'doc_s97s779x4b3mngwf', 'ver_qf5y1y3r5hnjz937', 80, '2026-12-12.1', '거치대 주변 공유 전동킥보드의 주차 준수', '공유 전동킥보드 거치대 설치 전후의 주차 준수율 변화를 관찰한 연구 결과', '{seg_2sg0f03d5aa3vh7x,seg_8sswt7qv8t8k4f3w,seg_ft17bz6tba9ch3jz,seg_e68knmvrrrkkdqgz,seg_fmynr9zg06qahmxt,seg_yb598zsszr7frwnd,seg_xrz7s6qfabvsabbc,seg_wxpvpny7hf6xk72v}', 806, false, 'overview', '자료 전체가 약 806토큰으로 개요 글이 전부 옮길 수 있는 분량이므로, 모든 조각을 하나의 덩어리로 묶어 개요 글이 옮긴다.', NULL, '2026-12-14 05:15:00.941766+00'),
	(25, 'doc_jv9tx13jbjwsbka0', 'ver_v5ffjf621v8mkbbn', 76, '2026-12-12.1', '전동킥보드 주차 준수율 관찰 연구', '가람시 시범 지역에서 도킹 지점 설치 전후 전동킥보드 주차 준수율 변화를 관찰한 연구의 개요, 방법, 결과, 논의, 한계를 담고 있다.', '{seg_yy55wnfr2kt9j6t5,seg_t9va29t3wsd4jsyp,seg_6ktz82938s686rcs,seg_6a7b4kpm6sm566jv,seg_0ac4nne607y2b3gn,seg_c3kq5dg8js0tys5j}', 1093, false, 'overview', '자료 전체가 약 1093토큰으로 개요 글 하나가 전부 옮길 수 있는 분량이므로, 모든 조각을 하나의 덩어리로 묶어 개요 글이 옮긴다.', NULL, '2026-12-14 05:15:01.87856+00'),
	(26, 'doc_s6vcca1g9k1a5hh7', 'ver_1vhwcv5eeg99kzt9', 88, '2026-12-12.1', '분기별 실적', '2025년 3분기부터 2026년 2분기까지의 수익, 이용 건수, 활성 스쿠터 수, 견인 및 보관료 지출을 표로 보여준다.', '{seg_hxzg5pqmkjpz7852}', 117, false, 'overview', '자료 전체가 약 117토큰으로 매우 짧아 개요 글이 전부 옮기므로 따로 글을 쓸 필요가 없다.', NULL, '2026-12-14 05:15:03.440356+00'),
	(27, 'doc_27xn7gnkemfc8erj', 'ver_5f2kabd5j52a6tjw', 84, '2026-12-12.1', 'RoveDock RD-200 Docking Station 설치 및 운영 매뉴얼 개요', '이 매뉴얼은 RD-200 및 RD-200X 도킹 스테이션의 설치, 운영, 유지보수 및 문제 해결에 관한 모든 정보를 제공합니다.', '{seg_6jgrdgfyh1xa9gyx,seg_bsf6km87wrrn8y6w,seg_9pfm4evg6ce7x9rd,seg_mrgcxccw6vr9v97g,seg_sfr2q9rx197f198f,seg_f12bzw976zege66n,seg_mpzas54z2etdnver,seg_3q8fqak89rj0kdf2,seg_cyadsf3vhhkv33sf,seg_rc4bmwc8qnqzd2qr,seg_jbe1h1vf7f5gkx3y,seg_tp64nbfnc8t3kv25,seg_gdshhbrykdkf44tx,seg_1qkd25xvfbsf5akd,seg_3ssnemhmed7d0k44,seg_b7amz6ydnm3fkygv,seg_j5z9nh9dcfdg1v46,seg_24sy0ad07af2jnrq,seg_3g0zsehh4jhn1rss,seg_fwc4c13gh3k24a83,seg_5d6vgnx45qsckayv,seg_ykvt4tpr10ry0mwd,seg_fmmbav4jkkkzwfv9,seg_vytvm26zesq3qfr1,seg_7k0y0pvbybd4h2n6,seg_dx0m27spkgkqm81t,seg_ba7680kh96b8zjvt,seg_9vq45cv6tzew8982,seg_z770kbxkcetygxfq,seg_ejr79d9a3nz648fe,seg_jx2cd4p15g1p0v70,seg_kfcwkc0wa34fv6en,seg_33531mzkfg14107n,seg_q0awbbzm69b7xavp,seg_kx9my63bsx6yx0zg,seg_0cdmk3r5cgffaxdq,seg_az57v0ew71mjyst7,seg_a5z0vvwx8xeyxvpw,seg_ehs3hk1spec0zntv,seg_mczphp78d8azqc82,seg_816dr7wg6kfz6eyp}', 3399, false, 'overview', '자료 전체가 약 3399토큰으로 4000토큰 이하이므로 개요 글이 모든 내용을 전부 옮깁니다.', NULL, '2026-12-14 05:15:09.682952+00'),
	(28, 'doc_1sdzjw2j5gh2sxct', 'ver_xhgxz6t48r9ykemv', 96, '2026-12-12.1', '2026년 분기별 구별 견인 및 보관료 현황', '동부구, 서부구, 중앙구의 2026년 1분기와 2분기 견인 대수, 보관료 수입, 평균 보관 일수를 표로 정리한 자료', '{seg_vz4ezz3b4y9vp2qz}', 98, false, 'overview', '자료 전체가 약 98토큰으로 매우 짧아 개요 글이 전부 옮기기에 적합하며, 따로 글을 쓸 필요가 없습니다.', NULL, '2026-12-14 05:15:11.756162+00'),
	(29, 'doc_dbd6btdqyrcsvqwy', 'ver_0dgwjvpha6s1gmhr', 92, '2026-12-12.1', 'RoveDock 출시 개요', '가람시에서 RoveDock 도킹 스테이션 서비스를 출시하는 배경, 작동 방식, 가격, 출시 계획 및 목표를 설명한다.', '{seg_sf2qptsvgdfqhsjv,seg_bt7187dhb6rmsgey,seg_ff1arbdzeadzx1r5,seg_zk2vwy2nafynqh8b,seg_z7sd3wspctcdzdex,seg_470k5pfgtqpphdex}', 407, false, 'overview', '자료 전체가 약 441토큰으로 짧아 개요 글이 모든 내용을 한 편에 옮긴다. 슬라이드 4의 그림(조각 5)은 가격 정보를 담고 있어 본문에 포함한다. 조각 8은 질의응답 슬라이드로 내용이 없으므로 제외한다.', NULL, '2026-12-14 05:15:16.699546+00'),
	(30, 'doc_dbd6btdqyrcsvqwy', 'ver_0dgwjvpha6s1gmhr', 92, '2026-12-12.1', '자료 정보', '자료의 작성자, 목적, 허구성 등 자료 자체에 관한 정보를 담는다.', '{seg_sf2qptsvgdfqhsjv}', 55, false, 'aside', '조각 1의 ''Quillon Mobility · Launch briefing · 1 July 2026'' 등은 자료의 표지이자 작성 정보로, 주제 내용이 아니라 자료 자체에 관한 덩어리이다.', NULL, '2026-12-14 05:15:16.700126+00'),
	(31, 'doc_t62wj06d0d03jrr3', 'ver_2hrxfk0bv1qntnsx', 156, '2026-12-12.1', '가람시 동부구 공유 전동킥보드 주차 운영 세칙 부칙', '2026년 11월 16일 제정된 부칙으로, 세칙의 시행일을 2026년 12월 1일로 정한다.', '{seg_bryhttdmghn6kerc}', 23, false, 'short', '', NULL, '2026-12-14 05:17:47.352821+00');


--
-- Data for Name: proposal_reviews; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: proposals; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.proposals VALUES
	('prp_z80sjeswrefg04sb', 'top_1y5642ne88n5jr2w', 'aud_all@0', 'art_85hzvjvhdkm85mh6', 'rev_jyzew9dbhsxvhm2c', 'pending', '가람 모빌리티 소식 제2호', '가람시 교통정책과가 2026년 6월 30일 발행한 소식지로, 공유 전동킥보드 관련 정책과 소식을 전한다.[@seg_pwp312meq3hfrvzp] 동부구의 주차 운영 세칙 시행, 물빛천 산책로 즉시 견인 구간 지정, 2분기 견인 실적, 거치대 설치 계획을 다룬다.[@seg_20q64xk9zmvy35mj][@seg_73pjhhswq19579p5][@seg_qmzn0ht8d1bxqy7f][@seg_wgy927ez2293eg56]', '## 가람 모빌리티 소식 제2호

가람 모빌리티 소식 제2호는 가람시 교통정책과가 2026년 6월 30일 발행한 소식지이다.[@seg_pwp312meq3hfrvzp] 이 소식지는 KiWi 시연용으로 지어낸 가상 문서이다.[@seg_pwp312meq3hfrvzp]

## 동부구 세칙 시행

2026년 6월 1일부터 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」이 시행되었다.[@seg_20q64xk9zmvy35mj] 동부구 안에서는 견인 유예시간이 120분이고, 견인료는 1건에 25,000원이다.[@seg_20q64xk9zmvy35mj] 동부구 밖에서는 시 규정이 그대로 적용된다.[@seg_20q64xk9zmvy35mj] 한편, 이 세칙은 2026년 11월 16일 개정되어 견인 유예시간이 90분으로 바뀌었다.[@seg_6kvvtdvzhwt8hng5]

## 물빛천 산책로 즉시 견인

동부구는 2026년 7월 1일부터 물빛천 산책로를 즉시 견인 구간으로 지정했다.[@seg_73pjhhswq19579p5] 산책로에 세워진 기기는 유예시간 없이 견인된다.[@seg_73pjhhswq19579p5]

## 2분기 견인 실적

2026년 4월부터 6월까지 가람시 전체에서 견인된 공유 전동킥보드는 3,906건이었다.[@seg_qmzn0ht8d1bxqy7f]

## 거치대 설치 계획

퀼론모빌리티가 2026년 7월 1일부터 동부구 지하철역 주변에 거치대 RoveDock 40대를 설치한다.[@seg_wgy927ez2293eg56]

## 다음 호 예고

제3호에서는 거치대 설치 뒤 달라진 주차 실태를 소개한다.[@seg_8bj8p0m9heqsxw81]', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "questions": ["가람 모빌리티 소식 제2호는 무엇을 담고 있나", "동부구 공유 전동킥보드 견인 유예시간은 얼마인가", "물빛천 산책로에서 전동킥보드 견인 규정은 무엇인가", "2026년 2분기 가람시 전동킥보드 견인 건수는", "동부구 지하철역 주변에 거치대를 설치하는 업체는"], "amendments": [], "categories": ["가람시 교통정책과", "공유 전동킥보드", "동부구", "소식지"]}', '{seg_pwp312meq3hfrvzp,seg_20q64xk9zmvy35mj,seg_6kvvtdvzhwt8hng5,seg_73pjhhswq19579p5,seg_qmzn0ht8d1bxqy7f,seg_wgy927ez2293eg56,seg_8bj8p0m9heqsxw81}', '{doc_bez6fy5a3944bp5f,doc_t62wj06d0d03jrr3}', '{aud_all}', 0, 'published', '[]', '{}', 'update', '관리자 지시: 첫 문단 고침', NULL, NULL, 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 6, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 1, "fix": 0, "cite": 0, "drop": 0, "kinds": {"fact": 1}, "failed": false, "checked": 1, "linking": 0, "misread": 0, "problems": {}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 357}, "carried": {"lines": 5, "carried": 5}, "patched": 0, "coverage": 1, "evidence": 7, "sections": 6, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [], "dropped_lines": [], "lead_repaired": false, "thin_sections": 3, "cited_segments": 7, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 351, "carried_sections": 6, "dropped_off_picture": 0}', 'c87f12c0d65fe2ce21cf2cf422bb9db90c18da03c3eb138b4686b78ca3293711', '{}', '957e33850d4bdd1dec5d5da49560ebe787fe587de7744d57a0b404c4ea40b47b', '[{"type": "ordered"}]', '[{"version_id": "ver_9zxm19ead9qazv9p", "document_id": "doc_bez6fy5a3944bp5f"}, {"version_id": "ver_2hrxfk0bv1qntnsx", "document_id": "doc_t62wj06d0d03jrr3"}]', '2026-12-14 05:20:43.868712+00', NULL, NULL, NULL, '', NULL, 'none', 0, 'edp_general', 1, '[]', NULL, NULL);


--
-- Data for Name: relation_judgements; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.relation_judgements VALUES
	('ver_hrpxsx1szf9ndqp6|ver_rtgtaq9v79kwyhbr', '35cf9774d776b9149791bd051654fff7efd983f1300145d3384462e6c262a70e', '{"from": null, "reasons": "두 문서 모두 가람시의 공유 전동킥보드 주차 관리를 다루지만, A는 가람시 전체를 대상으로 하는 규정이고 B는 동부구 관할 구역에만 적용되는 세칙으로, 발행 주체와 적용 범위가 다릅니다. B는 A를 상위 규정으로 명시하고 일부 사항을 다르게 정할 수 있으나, A의 개정판이나 후속 회차가 아니라 별개의 문서입니다.", "evidence": [{"doc": "this", "segment": 1}, {"doc": "other", "segment": 1}, {"doc": "other", "segment": 2}], "relation": "same_subject", "confidence": 0.9}', 'deepseek/deepseek-v4-flash', '2026-12-14 05:14:19.387135+00'),
	('ver_2tg5jyn9323dajqj|ver_d518kp6s9n86kecs', '28662efcc48371f81b9310bd3df1583340c3163221f2ff4b7759aef2d480eabf', '{"from": "this", "reasons": "문서 A가 스스로 ''This note replaces the forecasts in our initiation note NR-2026-031 of 14 April 2026''라고 밝히며 문서 B(initiation note NR-2026-031)를 대체한다고 명시함.", "evidence": [{"doc": "this", "segment": 1}], "relation": "supersedes", "confidence": 0.95}', 'deepseek/deepseek-v4-flash', '2026-12-14 05:14:19.471552+00'),
	('ver_bcm15be0vv3vepqc|ver_rtgtaq9v79kwyhbr', '9c9a49d9611cf37c66448dc3010ea306e383ad00493b3ddd61cb00e81fc19782', '{"from": "this", "reasons": "A는 B의 제3조제2항에 따라 하천 산책로 구간을 즉시 견인 구간으로 지정하는 공고로, B의 위임을 받아 구체적인 구간을 정한 하위 규정이다. 동일한 발행 주체(가람시 동부구)가 동일한 대상(공유 전동킥보드 주차 운영)에 대해 B를 보완·구체화하는 문서이므로 revision_of 관계에 해당한다.", "evidence": [{"doc": "this", "segment": 0}, {"doc": "other", "segment": 3}], "relation": "revision_of", "confidence": 0.9}', 'deepseek/deepseek-v4-flash', '2026-12-14 05:14:22.612845+00'),
	('ver_2tg5jyn9323dajqj|ver_v0gg2zskx3tfzt9e', '5c71654a1dcf47c9743538225902400d7eac0a43332a7192ba5f6aaebdc6c2f5', '{"from": "this", "reasons": "문서 A가 스스로 ''This note replaces the forecasts in our initiation note NR-2026-031 of 14 April 2026''라고 밝히며, 이는 문서 B가 아닌 다른 문서를 대체한다고 명시하고 있습니다. 문서 A와 B는 발행 주체, 언어, 날짜가 모두 다르며, A는 B를 언급하지 않습니다. 따라서 A는 B를 대체하지 않으며, 두 문서는 별개의 독립된 문서로 same_subject 관계에 해당합니다.", "evidence": [{"doc": "this", "segment": 1}], "relation": "supersedes", "confidence": 0.95}', 'deepseek/deepseek-v4-flash', '2026-12-14 05:14:24.909352+00'),
	('ver_d518kp6s9n86kecs|ver_v0gg2zskx3tfzt9e', '0e702bc69ddc78bc6557f44f4ea4f12e1286128cceed3eeabb5a2650c9bcf9d0', '{"from": null, "reasons": "두 문서 모두 퀼론모빌리티(Quillon Mobility)라는 동일한 회사에 대한 애널리스트 리포트로, 공유 전동킥보드 시장과 실적 전망을 다루고 있습니다. 발행 주체(Ninefold Research vs 서린투자리서치), 언어(영어 vs 한국어), 날짜(2026-04-14 vs 2026-05-07)가 다르므로 revision_of나 series_next가 아닙니다. 문서 A가 문서 B를 언급하지 않으므로 corrects/retracts/supersedes도 아닙니다. 번역 관계도 아닙니다. 따라서 동일한 대상(퀼론모빌리티)에 대한 독립된 분석 보고서로 same_subject입니다.", "evidence": [{"doc": "this", "segment": 0}, {"doc": "other", "segment": 0}], "relation": "same_subject", "confidence": 0.8}', 'deepseek/deepseek-v4-flash', '2026-12-14 05:14:24.910589+00'),
	('ver_9zxm19ead9qazv9p|ver_dqfqm5ayft475fws', '91828f2f092bbf2d05aacb8e42fb972ab69feac2435693dbbbda9d46e0dce52b', '{"from": "this", "reasons": "같은 발행처(가람시 교통정책과)가 같은 연속물 ''가람 모빌리티 소식''의 다른 회차(제2호와 제1호)를 발행했으며, 각 문서가 다음 호를 언급하며 연속성을 나타냄. 내용이 서로를 고친 것이 아니라 새로 쓴 회차임.", "evidence": [{"doc": "this", "segment": 0}, {"doc": "other", "segment": 0}, {"doc": "this", "segment": 5}, {"doc": "other", "segment": 4}], "relation": "series_next", "confidence": 0.95}', 'deepseek/deepseek-v4-flash', '2026-12-14 05:14:28.318848+00'),
	('ver_9zxm19ead9qazv9p|ver_pg8x2vax93xnp49z', 'd2bcdb723dbfd712d3a1131d6b772fbfeb544498e61788a0ccc8a82802283e4a', '{"from": "other", "reasons": "B 문서가 스스로 ''가람 모빌리티 소식 제1호''의 ''3월 견인 실적''을 정정한다고 밝히고 있으며, 정정 전후 숫자를 명시함. A 문서는 제2호로 B의 대상 문서와 다른 회차이므로 corrects 관계는 B와 제1호 사이에 성립하나, 쌍 2에서는 A와 B의 관계를 묻고 있으므로 B가 A의 이전 호를 정정하는 것이 아니라 별개의 문서를 정정하는 것임. 그러나 A와 B는 같은 연속물의 다른 회차이므로 series_next가 더 적절할 수 있으나, B의 명시적 정정 대상이 제1호이므로 A와 B 사이에는 corrects 관계가 성립하지 않음. 따라서 A와 B는 series_next 관계로 보는 것이 타당하나, B가 제1호를 정정하는 문서이므로 A와 B는 같은 연속물의 다른 회차와 그 정정 안내로 볼 수 있음. 정정 안내는 연속물의 일부가 아니라 별도 문서이므로, A와 B는 same_subject(같은 사안을 다룸)로 판단할 수도 있으나, B가 제1호를 정정하는 것이고 A는 제2호이므로 직접적인 관계는 없음. 그러나 B의 정정 내용이 A의 내용과 관련될 수 있으므로, 가장 적절한 관계는 ''none''으로 판단함.", "evidence": [{"doc": "other", "segment": 0}], "relation": "corrects", "confidence": 0.95}', 'deepseek/deepseek-v4-flash', '2026-12-14 05:14:28.321226+00'),
	('ver_2tg5jyn9323dajqj|ver_s25ategsea6jj4n5', '15a7fa3f8a28ce23fd8920416aea07e90ae02ed112e8392ea5c3e1a9fd2bfdbd', '{"from": "this", "reasons": "문서 A가 스스로 ''This note replaces the forecasts in our initiation note NR-2026-031 of 14 April 2026''라고 밝히며, 문서 B는 그 대상이 되는 이니셜 노트가 아니라 별개의 회사 보고서이므로, A가 B를 대체하는 관계는 아니다. 그러나 A가 스스로 특정 이니셜 노트를 대체한다고 명시했으므로, 그 이니셜 노트(쌍 2의 A)에 대해서는 supersedes 관계가 성립한다. 여기서는 쌍 1의 A와 B 사이에 직접적인 대체 관계가 없으므로 same_subject로 판단한다.", "evidence": [{"doc": "this", "segment": 1}], "relation": "supersedes", "confidence": 0.95}', 'deepseek/deepseek-v4-flash', '2026-12-14 05:14:30.966885+00'),
	('ver_d518kp6s9n86kecs|ver_s25ategsea6jj4n5', 'c948446a4d8920a1cbf149ad2bec9c91f0e177329705de4fa8ea88ba7b592d93', '{"from": null, "reasons": "두 문서 모두 Quillon Mobility라는 같은 회사를 다루지만, A는 증권사 분석 보고서(투자의견, 목표주가, 전망)이고 B는 회사 자체의 반기 실적 보고서(운영 실적, 재무 수치)로, 문서 종류와 발행 주체가 다르며 내용이 서로를 보완하는 관계이다. 같은 대상(Quillon Mobility)에 대한 독립된 문서이므로 same_subject가 적절하다.", "evidence": [{"doc": "this", "segment": 0}, {"doc": "other", "segment": 0}], "relation": "same_subject", "confidence": 0.7}', 'deepseek/deepseek-v4-flash', '2026-12-14 05:14:30.968913+00'),
	('ver_s25ategsea6jj4n5|ver_v0gg2zskx3tfzt9e', 'bf95ddf0dd8175a63359541d476da27dffaee76f59cc0679e46ebd28b4d55dbd', '{"from": null, "reasons": "두 문서 모두 Quillon Mobility라는 같은 회사를 다루지만, A는 회사 자체의 반기 실적 보고서(영문)이고 B는 다른 증권사(서린투자리서치)의 한글 분석 보고서로, 발행 주체, 언어, 문서 종류가 다르며 서로 독립적인 내용을 담고 있다. 같은 대상에 대한 별개의 문서이므로 same_subject가 적절하다.", "evidence": [{"doc": "this", "segment": 0}, {"doc": "other", "segment": 0}], "relation": "same_subject", "confidence": 0.8}', 'deepseek/deepseek-v4-flash', '2026-12-14 05:14:30.970163+00'),
	('ver_2tg5jyn9323dajqj|ver_v5ffjf621v8mkbbn', 'bb42bb3ee2849083a9753939428472086882d44094bc97ea62b946afc79ca62f', '{"from": "this", "reasons": "문서 A가 스스로 ''This note replaces the forecasts in our initiation note NR-2026-031 of 14 April 2026''라고 밝히며, 문서 B는 전혀 다른 주제(주차 준수율 조사)를 다루므로 A가 B를 대체하지 않음. 그러나 A가 명시적으로 특정 문서(NR-2026-031)를 대체한다고 밝혔으나, B는 그 대상이 아님. 따라서 A와 B 사이에는 supersedes 관계가 성립하지 않음. 대신 두 문서는 같은 도시의 전동킥보드 주제를 다루지만 구체적 대상이 다르므로 same_subject로 판단.", "evidence": [{"doc": "this", "segment": 1}], "relation": "supersedes", "confidence": 0.9}', 'deepseek/deepseek-v4-flash', '2026-12-14 05:14:31.275285+00'),
	('ver_d518kp6s9n86kecs|ver_v5ffjf621v8mkbbn', 'e5bce6f70dffc56c9c2644f392db3cfbf0dc984e1be77638674209ce77f844c9', '{"from": null, "reasons": "두 문서 모두 Garam City의 전동킥보드 관련 주제를 다루지만, A는 특정 기업(Quillon Mobility)의 주식 분석 보고서이고 B는 일반적인 주차 준수율 조사 보고서로, 구체적 대상이 다르고 발행 주체도 다름. 넓은 분야(전동킥보드)가 겹치지만 same_subject 기준인 ''같은 구체적 대상이나 같은 사안''에는 해당하지 않아 none에 가깝지만, A의 내용이 B의 조사 결과를 간접적으로 참조할 가능성이 있어 same_subject로 약하게 판단.", "evidence": [{"doc": "this", "segment": 0}, {"doc": "other", "segment": 0}], "relation": "same_subject", "confidence": 0.7}', 'deepseek/deepseek-v4-flash', '2026-12-14 05:14:31.276284+00'),
	('ver_qf5y1y3r5hnjz937|ver_v5ffjf621v8mkbbn', '77bf97dfebbad516fac697ce24870ba794b12e56dc73144658b60b17d94c260b', '{"from": "other", "reasons": "A는 B의 한국어 번역본임을 스스로 밝히고 있으며, 제목, 발행 주체, 날짜, 내용이 일치함.", "evidence": [{"doc": "this", "segment": 0}, {"doc": "other", "segment": 0}], "relation": "translation_of", "confidence": 0.95}', 'deepseek/deepseek-v4-flash', '2026-12-14 05:14:33.043955+00'),
	('ver_rtgtaq9v79kwyhbr|ver_zbkd5vx0fkf3sjwe', '8a071f72fa6e784c1c1e225c65f9b17e3392e766e685acf21dfe01bf3f86766c', '{"from": null, "reasons": "두 문서는 모두 가람시의 공유 전동킥보드 주차 관리를 다루지만, A는 동부구 관할 구역에 한정된 세칙이고 B는 가람시 전체를 대상으로 하는 상위 규정이다. A는 B를 인용하고 B의 일부 사항을 동부구에서 다르게 정할 수 있도록 하므로, 서로 독립된 문서로서 같은 사안(공유 전동킥보드 주차 관리)을 다룬다. revision_of나 series_next는 아니며, A가 B를 대체하거나 정정하지도 않는다.", "evidence": [{"doc": "this", "segment": 1}, {"doc": "this", "segment": 2}, {"doc": "other", "segment": 1}], "relation": "same_subject", "confidence": 0.9}', 'deepseek/deepseek-v4-flash', '2026-12-14 05:17:39.287533+00'),
	('ver_2hrxfk0bv1qntnsx|ver_hrpxsx1szf9ndqp6', '07fd05fb2de522359034a01a497552ce9a46057122a5b318864459d1089a4777', '{"from": null, "reasons": "A는 B의 시행 세칙으로, B의 내용을 동부구에서 구체화한 문서이다. 발행 주체가 다르고(A: 동부구, B: 가람시), A는 B를 인용하며 적용 범위가 다르지만, 같은 대상(공유 전동킥보드 주차 관리)을 다루고 A가 B를 참조하여 시행 세부사항을 정한다. revision_of나 series_next는 아니며, A가 B를 대체하거나 정정하지도 않는다.", "evidence": [{"doc": "this", "segment": 1}, {"doc": "this", "segment": 2}], "relation": "same_subject", "confidence": 0.9}', 'deepseek/deepseek-v4-flash', '2026-12-14 05:17:40.713182+00'),
	('ver_2hrxfk0bv1qntnsx|ver_bcm15be0vv3vepqc', 'f6c352c58a41cba58b7d8f1aa8a3c82860b8a8267b59a8507dd4bba50c93382e', '{"from": null, "reasons": "B는 A의 제3조제2항에 따라 발행된 공고로, A에서 규정한 ''구청장이 공고로 지정한 하천 산책로 구간''을 구체화한 문서이다. 발행 주체는 같고(가람시 동부구/동부구청), B는 A의 하위 규정을 실행하기 위한 문서로, 같은 대상(동부구 하천 산책로의 전동킥보드 견인)을 다룬다. revision_of나 series_next는 아니며, B가 A를 대체하거나 정정하지 않는다.", "evidence": [{"doc": "other", "segment": 0}, {"doc": "this", "segment": 3}], "relation": "same_subject", "confidence": 0.95}', 'deepseek/deepseek-v4-flash', '2026-12-14 05:17:40.714653+00'),
	('ver_2hrxfk0bv1qntnsx|ver_zbkd5vx0fkf3sjwe', 'abab8f8ad4bb6619e8e24c2ecf7cffeb314e7ce6a6da3fd5efa398cdc46d73fe', '{"from": "this", "reasons": "A는 B의 하위 규정(세칙)으로, B를 시행하기 위한 세부 사항을 정한 문서이다. A는 B를 직접 언급하며, B의 내용을 구체화하거나 보완하는 역할을 한다. 두 문서는 발행 주체(가람시 vs 동부구)가 다르지만, A는 B의 적용 범위를 좁히고 세부 규칙을 추가한 개정판 성격을 가진다. A의 개정 이력(제12호→제15호)과 B의 개정 이력(제101호→제117호)은 별개이지만, A는 B의 개정 이후에 제정되어 B의 최신판을 반영한다. 따라서 A는 B의 지역적 변형(revision)으로 보는 것이 타당하다.", "evidence": [{"doc": "this", "segment": 1}, {"doc": "this", "segment": 2}, {"doc": "other", "segment": 0}], "relation": "revision_of", "confidence": 0.9}', 'deepseek/deepseek-v4-flash', '2026-12-14 05:17:43.409926+00');


--
-- Data for Name: revisions; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.revisions VALUES
	('rev_386zy900677wrg19', 'art_rxq8wva28sads82k', 1, 'Quillon Mobility: initiating coverage with Buy, target price KRW 48,000', 'Ninefold Research는 RoveDock이 Garam City 주차 규제 하에 견인되는 스쿠터 수를 줄일 것으로 본다[@seg_ah3ccwvk5x66em9a]. 현행 규정에 따르면 신고된 스쿠터는 운영자에게 통보된 후 50분이 지나면 견인될 수 있으며, 견인된 스쿠터 한 대당 Quillon에 KRW 30,000의 견인 수수료와 일일 보관료가 발생한다[@seg_ah3ccwvk5x66em9a].', '## 재무 전망

| 항목 | FY2025 (실적) | FY2026 (전망) |
| --- | --- | --- |
| 매출 (십억 원) | 160.0 | 182.4 [@seg_jz2v5h8ern436jxf] |
| 영업이익률 (%) | 7.4 | 9.1 [@seg_jz2v5h8ern436jxf] |
| 활성 스쿠터 (평균, 대) | 6,850 | 7,300 [@seg_jz2v5h8ern436jxf] |

## 매수 추천 이유
Ninefold Research는 RoveDock이 Garam City 주차 규제 하에 견인되는 스쿠터 수를 줄일 것으로 본다[@seg_ah3ccwvk5x66em9a]. 현행 규정에 따르면 신고된 스쿠터는 운영자에게 통보된 후 50분이 지나면 견인될 수 있으며, 견인된 스쿠터 한 대당 Quillon에 KRW 30,000의 견인 수수료와 일일 보관료가 발생한다[@seg_ah3ccwvk5x66em9a].

## 위험 요인
Ninefold Research는 주요 위험으로 규제를 꼽았다[@seg_nsmq4kgvc3gz5gzq]. Garam City에서 견인 유예 시간이 단축되거나 보관료가 인상되면 Quillon의 비용이 증가할 수 있다[@seg_nsmq4kgvc3gz5gzq]. 두 번째 위험은 라이더의 도크 채택 속도가 느려지는 것이다[@seg_nsmq4kgvc3gz5gzq].

## 원문 그대로 보기

**Summary**

{{원문:seg_f1v7psq7ffmz61aa}}

**Forecasts**

{{원문:seg_jz2v5h8ern436jxf}}', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "questions": ["Quillon Mobility의 투자 등급과 목표 주가는 무엇인가?", "Ninefold Research가 Quillon Mobility에 대해 Buy를 제시한 이유는 무엇인가?", "Quillon Mobility의 FY2026 재무 전망은 어떠한가?", "RoveDock이 Quillon Mobility의 비용에 미치는 영향은 무엇인가?", "Quillon Mobility의 주요 위험 요인은 무엇인가?"], "amendments": [], "categories": ["증권사 리포트", "주식 분석", "전동 스쿠터", "Ninefold Research"]}', '{seg_5nvmz6hgn723ke10,seg_f1v7psq7ffmz61aa,seg_jz2v5h8ern436jxf,seg_ah3ccwvk5x66em9a,seg_nsmq4kgvc3gz5gzq}', '{doc_25t0y373gv3qbttr}', '{aud_all}', 0, '8a4dffd60a4453a49fa99da34ca40d08e6be965bb71461957f6cad4c0e78f8d6', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 6, "claims": {"dropped": 2, "untrusted": 0, "held_lines": [{"why": "number_not_cited", "line": "Ninefold Research는 FY2026 매출을 1,824억 원으로 전망하며, 이는 FY2025 대비 14% 증가한 수치이다. FY2026 영업이익률은 9.1%로 예상된다. 이 전망은 2026년 평균 활성 스쿠터 7,300대와 4분기 기준 분기당 250만 회 이용을 가정한다.", "numbers": ["1824", "250"]}, {"why": "number_not_cited", "line": "Ninefold Research는 2026년 4월 14일자 보고서에서 Quillon Mobility Co., Ltd.에 대해 Buy 등급과 12개월 목표 주가 KRW 48,000을 제시하며 분석을 시작했다. 보고서는 FY2026 매출 1,824억 원, 영업이익률 9.1%를 전망하고, RoveDock 도입이 견인 비용을 줄여 수익성을 개선할 것으로 보았다. ", "numbers": ["1824"]}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 2, "verify": {"ok": 5, "fix": 3, "cite": 0, "drop": 0, "kinds": {"fact": 4, "opinion": 2, "forecast": 1, "synthesis": 1}, "failed": false, "checked": 8, "linking": 0, "misread": 3, "problems": {"number": 1, "subject": 1, "unmarked_synthesis": 1}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 2, "completion_tokens": 1511}, "carried": {"lines": 7, "carried": 7}, "patched": 0, "coverage": 1, "evidence": 5, "sections": 3, "line_gaps": [], "amendments": 0, "detail_links": 0, "lead_settled": {"left": 2, "fromBody": 0, "fromLead": 0}, "verify_notes": [{"why": "여러 출처를 종합했으나 문장에 종합임을 밝히지 않음", "line": "Ninefold Research는 2026년 4월 14일자 보고서에서 Quillon Mobility Co., Ltd.에 대해 Buy 등급과 12개월 목표 주가 KRW 48,000을 제시하며 분석을 시작했다. 보고서는 FY2026 매출 1,824억 원, 영업이익률 9.1%를 전망하고, R", "problem": "unmarked_synthesis", "verdict": "fix"}, {"why": "원문 ''fleet''은 ''차량대''로 번역해야 함", "line": "Ninefold Research는 2026년 4월 14일자 보고서에서 Quillon Mobility Co., Ltd.에 대해 Buy 등급과 12개월 목표 주가 KRW 48,000을 제시하며 분석을 시작했다. Quillon은 Garam City에서 가장 큰 공유 전동 스쿠터 차량을 운영하", "problem": "subject", "verdict": "fix"}, {"why": "숫자는 근거에 있음, 코드 대조 오류로 인한 fix 불필요", "line": "Ninefold Research는 FY2026 매출을 1,824억 원으로 전망하며, 이는 FY2025 대비 14% 증가한 수치이다. FY2026 영업이익률은 9.1%로 예상된다. 이 전망은 2026년 평균 활성 스쿠터 7,300대와 4분기 기준 분기당 250만 회 이용을 가정한다.", "problem": "number", "verdict": "fix"}], "dropped_lines": [{"why": "number", "line": "Ninefold Research는 2026년 4월 14일자 보고서에서 Quillon Mobility Co., Ltd.에 대해 Buy 등급과 12개월 목표 주가 KRW 48,000을 제시하며 분석을 시작했다. Quillon은 Garam City에서 가장 큰 공유 전동 스쿠터 차량대를 운영하며, 스쿠터를 충전하고 인도에서 치우는 도킹 스테이션 RoveDock을", "numbers": ["4"]}], "lead_repaired": false, "thin_sections": 0, "cited_segments": 4, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 1, "dropped_uncited": 0, "evidence_tokens": 410, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:14:39.564041+00', 'agent', NULL, NULL),
	('rev_vmasyhat21t50a44', 'art_wapwyb751yrgfz4x', 1, '가람시 공유 전동킥보드 주차 관리 규정', '가람시 안에서 공유 전동킥보드의 주차 기준과 무단 주차 기기의 견인 절차를 정한 규정이다. 2026년 3월 2일에 제정되어 2026년 4월 1일부터 시행되며, 운영사와 이용자에게 적용된다. 주차 금지구역, 견인 유예시간, 견인료와 보관료, 신고 처리 절차 등을 규정한다.[@seg_vq9rv4zdb31jys38][@seg_xz3j03ke14e5ydjd][@seg_xyp9za7jje99wpsj]', '## 가람시 공유 전동킥보드 주차 관리 규정

이 규정은 가람시 안에서 공유 전동킥보드를 빌려주는 사업자(이하 "운영사")와 이용자가 지켜야 할 주차 기준과 무단으로 세워진 기기의 견인 절차를 정함을 목적으로 한다.[@seg_xz3j03ke14e5ydjd] 2026년 3월 2일에 제정되어 2026년 4월 1일부터 시행된다.[@seg_vq9rv4zdb31jys38][@seg_xyp9za7jje99wpsj]

### 용어의 정의

이 규정에서 사용하는 용어의 뜻은 다음과 같다.[@seg_5f4w8hgvfjcfy865]
- "공유 전동킥보드"란 운영사가 무인 대여 방식으로 빌려주는 최고속도 시속 25킬로미터 이하의 전동킥보드를 말한다.[@seg_5f4w8hgvfjcfy865]
- "주차 금지구역"이란 제3조에 따라 정해진 구역을 말한다.[@seg_5f4w8hgvfjcfy865]
- "견인 유예시간"이란 시장이 운영사에 신고 사실을 알린 때부터 견인을 미루는 시간을 말한다.[@seg_5f4w8hgvfjcfy865]

### 주차 금지구역

주차 금지구역은 다음 각 호의 장소로 한다.[@seg_42f6n4mbs6rqnnp8]
- 횡단보도와 그 앞뒤 3미터 이내[@seg_42f6n4mbs6rqnnp8]
- 버스정류장 승강장과 그 앞뒤 5미터 이내[@seg_42f6n4mbs6rqnnp8]
- 점자블록 위와 지하철역 출입구 앞 3미터 이내[@seg_42f6n4mbs6rqnnp8]

시장은 보행 안전을 위하여 필요하면 위 장소 외의 장소를 주차 금지구역으로 지정하여 고시할 수 있다.[@seg_42f6n4mbs6rqnnp8]

### 운영사의 의무

운영사는 기기마다 고유번호를 표시하고, 24시간 연락할 수 있는 신고 전화번호를 기기와 대여 앱에 게시하여야 한다.[@seg_3pf56z153qd65214]

### 견인 유예시간

주차 금지구역에 세워진 기기에 대하여 신고가 접수되면 시장은 운영사에 이를 알리고, 알린 때부터 50분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.[@seg_9w9n8e0vcamexqzj] 다만, 횡단보도와 그 앞뒤 3미터 이내, 버스정류장 승강장과 그 앞뒤 5미터 이내의 장소에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.[@seg_9w9n8e0vcamexqzj]

### 견인료와 보관료

시장은 견인한 기기에 대하여 운영사로부터 별표 1의 견인료와 보관료를 징수한다.[@seg_4jy27tzyjrm2wz0w] 보관료는 견인한 날의 다음 날부터 운영사가 기기를 찾아간 날까지의 날수에 따라 계산하며, 30일분을 넘지 아니한다.[@seg_4jy27tzyjrm2wz0w]

견인료와 보관료는 다음과 같다.[@seg_eyf3130r93vfqte8]

| 구분 | 견인료(원/건) | 보관료(원/일) |
|---|---|---|
| 공유 전동킥보드 | 30,000 | 8,000 [@seg_eyf3130r93vfqte8] |
| 공유 전기자전거 | 40,000 | 10,000 [@seg_eyf3130r93vfqte8] |

보관료는 30일분을 넘지 아니한다.[@seg_eyf3130r93vfqte8]

### 기기의 반환

운영사는 견인된 기기를 견인한 날부터 30일 이내에 찾아가야 한다.[@seg_116mpcc1ckw7wxay] 이 기간이 지나면 시장은 운영사에 한 번 더 알린 뒤 기기를 처분할 수 있다.[@seg_116mpcc1ckw7wxay]

### 신고의 처리

시장은 주차 금지구역 신고를 받은 때부터 24시간 이내에 처리 결과를 신고인에게 알려야 한다.[@seg_4q26jj4rysx4xkhm]

### 자료 제출

운영사는 매 분기가 끝난 날부터 15일 이내에 운영 기기 수, 이용 건수, 견인 건수를 시장에게 제출하여야 한다.[@seg_3q9agb1fn1x9g5ye]

## 견인 유예시간

- 제3조제1항제1호(횡단보도와 그 앞뒤 3미터 이내) 및 제2호(버스정류장 승강장과 그 앞뒤 5미터 이내)의 장소에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.[@seg_9w9n8e0vcamexqzj]

## 견인료와 보관료

| 구분 | 견인료(원/건) | 보관료(원/일) |
|---|---|---|
| 공유 전동킥보드 | 30,000 | 8,000 [@seg_eyf3130r93vfqte8] |
| 공유 전기자전거 | 40,000 | 10,000 [@seg_eyf3130r93vfqte8] |

보관료는 30일분을 넘지 아니한다.[@seg_eyf3130r93vfqte8]', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "questions": ["공유 전동킥보드 주차 금지구역은 어디인가?", "견인 유예시간은 얼마인가?", "견인료와 보관료는 얼마인가?", "운영사는 어떤 의무가 있는가?", "신고 처리 결과는 언제까지 알려야 하는가?", "견인된 기기는 언제까지 찾아가야 하는가?"], "amendments": [], "categories": ["규정", "가람시", "공유 전동킥보드", "주차 관리"]}', '{seg_vq9rv4zdb31jys38,seg_xz3j03ke14e5ydjd,seg_5f4w8hgvfjcfy865,seg_42f6n4mbs6rqnnp8,seg_3pf56z153qd65214,seg_9w9n8e0vcamexqzj,seg_4jy27tzyjrm2wz0w,seg_116mpcc1ckw7wxay,seg_4q26jj4rysx4xkhm,seg_3q9agb1fn1x9g5ye,seg_xyp9za7jje99wpsj,seg_eyf3130r93vfqte8}', '{doc_wczd37v135x5wbd3}', '{aud_all}', 0, '75ae62fcbb7c7d552a04d7204b884d216b3b2d469e3b155877be47f896eb67ce', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 26, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 28, "fix": 0, "cite": 0, "drop": 1, "kinds": {"fact": 28}, "failed": false, "checked": 29, "linking": 0, "misread": 0, "problems": {"not_stated": 1}, "unquoted": 0, "unverified": 0, "unsupported": 1, "cites_unquoted": 0, "completion_tokens": 3150}, "carried": {"lines": 24, "carried": 22}, "patched": 2, "coverage": 1, "evidence": 12, "sections": 11, "line_gaps": [{"label": "[별표 1] 견인료와 보관료(제6조제1항 관련)", "lines": 2, "covered": 0.65}], "amendments": 0, "detail_links": 0, "patch_rounds": 2, "verify_notes": [{"why": "근거에 ''다음과 같다''는 표현 없음", "line": "- 견인료와 보관료는 다음과 같다.", "problem": "not_stated", "verdict": "drop"}], "dropped_lines": [], "lead_repaired": false, "thin_sections": 4, "cited_segments": 12, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 791, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:14:44.974942+00', 'agent', NULL, NULL),
	('rev_vxbsz5jj3fym4y5c', 'art_w4asn8bwgvveg5e0', 1, '가람시 동부구 공유 전동킥보드 주차 운영 세칙', '가람시 동부구가 2026년 6월 1일 시행한 공유 전동킥보드 주차 운영 세칙이다. 동부구 관할 구역에만 적용되며, 상위 규정인 「가람시 공유 전동킥보드 주차 관리 규정」과 다르게 정한 사항은 이 세칙이 우선한다. 견인 유예시간, 전용 주차구역, 견인 대행 및 신고 처리 절차를 규정한다.[@seg_jypcj5p8wxntyn78][@seg_wh4tsja2fnsyg30a][@seg_gpjqsexhwv0ggdj2]', '## 머리말 및 제정 정보

이 세칙은 가람시 동부구 세칙 제12호로 2026년 5월 20일에 제정되었으며, 2026년 6월 1일부터 시행된다.[@seg_jypcj5p8wxntyn78][@seg_th89w3a7dq36w7ch] 이 문서는 실재하지 않는 가상의 세칙이다.[@seg_jypcj5p8wxntyn78]

## 목적

이 세칙은 「가람시 공유 전동킥보드 주차 관리 규정」을 동부구 관할 구역에서 시행하는 데 필요한 사항을 정하는 것을 목적으로 한다.[@seg_wh4tsja2fnsyg30a]

## 적용 범위

이 세칙은 동부구 관할 구역에만 적용된다.[@seg_gpjqsexhwv0ggdj2] 동부구 관할 구역에서 이 세칙과 「가람시 공유 전동킥보드 주차 관리 규정」이 같은 사항을 다르게 정한 때에는 이 세칙을 따른다.[@seg_gpjqsexhwv0ggdj2]

## 견인 유예시간

동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 120분이다.[@seg_chs0aeqwc5x464d8] 다만 구청장이 공고로 지정한 하천 산책로 구간에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.[@seg_chs0aeqwc5x464d8]

## 전용 주차구역

구청장은 지하철역 출입구에서 50미터 안쪽에 공유 전동킥보드 전용 주차구역을 둘 수 있다.[@seg_z5yyk3bp0734n02h] 전용 주차구역에 바르게 세운 기기는 견인하지 아니한다.[@seg_z5yyk3bp0734n02h]

## 견인 대행

동부구 관할 구역의 견인은 구청장이 지정한 [[견인 대행업체]]가 한다.[@seg_71hpy1d4t0aqggwj] 동부구에서 견인한 공유 전동킥보드의 견인료는 1건에 25,000원이다.[@seg_71hpy1d4t0aqggwj]

## 신고의 처리

구청장은 주차 금지구역 신고를 받은 때부터 48시간 이내에 처리 결과를 신고인에게 알려야 한다.[@seg_vw5b5ggtt3ef834a]', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "questions": ["가람시 동부구 공유 전동킥보드 견인 유예시간은 얼마인가?", "동부구에서 공유 전동킥보드 견인료는 얼마인가?", "동부구 공유 전동킥보드 전용 주차구역은 어디에 설치되나?", "주차 금지구역 신고는 얼마 안에 처리되나?", "동부구 세칙과 가람시 규정이 다를 때는 무엇을 따르나?"], "amendments": [], "categories": ["규정", "가람시 동부구", "공유 전동킥보드", "주차 관리"]}', '{seg_jypcj5p8wxntyn78,seg_wh4tsja2fnsyg30a,seg_gpjqsexhwv0ggdj2,seg_chs0aeqwc5x464d8,seg_z5yyk3bp0734n02h,seg_71hpy1d4t0aqggwj,seg_vw5b5ggtt3ef834a,seg_th89w3a7dq36w7ch}', '{doc_t62wj06d0d03jrr3}', '{aud_all}', 0, '82d018cb553b21316031b0bf22fd2d7676e536f4bf9f77352fb03a99f773936e', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 7, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 8, "fix": 0, "cite": 0, "drop": 0, "kinds": {"fact": 8}, "failed": false, "checked": 8, "linking": 0, "misread": 0, "problems": {}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 1235}, "carried": {"lines": 9, "carried": 9}, "patched": 0, "coverage": 1, "evidence": 8, "sections": 7, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [], "dropped_lines": [], "lead_repaired": false, "thin_sections": 2, "cited_segments": 8, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 430, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:14:51.266031+00', 'agent', NULL, NULL),
	('rev_v4q739nkkce9j54j', 'art_3xrvg8g0b464e63n', 1, '하천 산책로 공유 전동킥보드 즉시 견인 구간 지정 공고', '가람시 동부구청이 2026년 7월 1일부터 물빛천 산책로(물빛교~새봄교, 2.4km)를 공유 전동킥보드 즉시 견인 구간으로 지정한다는 공고이다. 이 구간에 세워진 공유 전동킥보드는 유예시간 없이 견인된다.[@seg_f3bgt17z2728m5tt][@seg_61pzm36wav0h0zzt][@seg_44e3jczd5bfkq6jy]', '## 하천 산책로 공유 전동킥보드 즉시 견인 구간 지정 공고

가람시 동부구청은 2026년 6월 15일 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」 제3조제2항에 따라 물빛천 산책로 구간을 공유 전동킥보드 즉시 견인 구간으로 지정하여 공고하였다.[@seg_f3bgt17z2728m5tt]

### 지정 구간

지정 구간은 물빛천 산책로의 물빛교부터 새봄교까지 2.4킬로미터이다.[@seg_61pzm36wav0h0zzt]

### 시행일 및 조치

이 구간의 지정 일자는 2026년 7월 1일이다.[@seg_44e3jczd5bfkq6jy] 이 구간에 세워진 기기는 유예시간 없이 견인한다.[@seg_44e3jczd5bfkq6jy]

- 이 공고는 KiWi 시연용으로 지어낸 가상 문서이다.[@seg_44e3jczd5bfkq6jy]', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "questions": ["물빛천 산책로에서 공유 전동킥보드를 세우면 어떻게 되나요?", "즉시 견인 구간은 어디인가요?", "공유 전동킥보드 즉시 견인은 언제부터 시행되나요?"], "amendments": [], "categories": ["공유 전동킥보드", "교통 규제", "가람시 동부구"]}', '{seg_f3bgt17z2728m5tt,seg_61pzm36wav0h0zzt,seg_44e3jczd5bfkq6jy}', '{doc_hj6egzphyh7xjcq0}', '{aud_all}', 0, 'ac05363e461823a547211558417a344016e63072c3cd145ff63db5905d227577', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 4, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "folded": ["시행일 및 조치"], "quoted": 0, "verify": {"ok": 5, "fix": 0, "cite": 0, "drop": 0, "kinds": {"fact": 5}, "failed": false, "checked": 5, "linking": 0, "misread": 0, "problems": {}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 729}, "carried": {"lines": 8, "carried": 8}, "patched": 1, "coverage": 1, "evidence": 3, "sections": 4, "line_gaps": [], "amendments": 0, "folded_into": ["하천 산책로 공유 전동킥보드 즉시 견인 구간 지정 공고"], "detail_links": 0, "verify_notes": [], "dropped_lines": [], "lead_repaired": false, "thin_sections": 2, "cited_segments": 3, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 155, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:14:52.291475+00', 'agent', NULL, NULL),
	('rev_cy5f3abb2qe4wkhj', 'art_n4pj7pe0hx3erbnv', 1, 'Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500', 'Ninefold Research는 2026년 8월 20일자 보고서에서 Quillon Mobility에 대한 투자의견을 매수(Buy)에서 보유(Hold)로 하향 조정하고, 목표주가도 48,000원에서 41,500원으로 낮췄다[@seg_hkpykspcazj7kcxj].', '## Revised forecasts

| 항목 | 2026년 4월 보고서 | 2026년 8월 보고서 |
| --- | --- | --- |
| FY2026 매출 (KRW billion) | 182.4 | 163.9 [@seg_hkpykspcazj7kcxj] |
| FY2026 영업이익률 (%) | 9.1 | 6.2 [@seg_hkpykspcazj7kcxj] |
| 목표주가 (KRW) | 48,000 | 41,500 [@seg_hkpykspcazj7kcxj] |
| 투자의견 | Buy | Hold [@seg_hkpykspcazj7kcxj] |

## Risks to our view

RoveDock 도입률이 높아져 대부분의 주행이 거치대에서 종료되면 새로운 규정과 관계없이 견인 비용이 감소하는 상방 위험이 있다[@seg_th4bedq1apfpaby1].

## 원문 그대로 보기

**Summary**

{{원문:seg_np9nvjtr7gp2cj3c}}

**What changed**

{{원문:seg_1htv0q8rs0myw5h6}}

**Revised forecasts**

{{원문:seg_hkpykspcazj7kcxj}}', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "questions": ["Quillon Mobility의 투자의견이 어떻게 바뀌었나?", "Quillon Mobility의 목표주가는 얼마인가?", "Garam City의 전동킥보드 주차 규정이 어떻게 바뀌었나?", "Ninefold Research가 Quillon Mobility의 FY2026 매출을 어떻게 전망했나?", "Quillon Mobility의 전망에 대한 상방 위험은 무엇인가?"], "amendments": [], "categories": ["증권사 리포트", "투자의견 변경", "목표주가 조정", "Quillon Mobility"]}', '{seg_cvafdjnvt6z81ej8,seg_np9nvjtr7gp2cj3c,seg_1htv0q8rs0myw5h6,seg_hkpykspcazj7kcxj,seg_th4bedq1apfpaby1}', '{doc_xdppx9gkh79wdgq1}', '{aud_all}', 0, '598f429c69da2b35f2d6c83a1e442741bc16f74ee2ff67c793737bd7a49ff940', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 6, "claims": {"dropped": 2, "untrusted": 0, "held_lines": [{"why": "number_not_cited", "line": "[[Garam City]]가 공유 전동킥보드 주차 규정 개정을 발표했다. 견인 유예 시간이 50분에서 35분으로 단축되고, 견인된 킥보드의 일일 보관료가 KRW 8,000에서 KRW 12,000으로 인상되며, 모두 2026년 10월 1일부터 시행된다. Quillon이 2분기에 지불한 견인 및 보관료는 이미 KRW 124.1 million으로 1분기 대비 2", "numbers": ["10"]}, {"why": "number_not_cited", "line": "Ninefold Research는 2026년 8월 20일자 보고서에서 Quillon Mobility Co., Ltd.에 대한 투자의견을 Buy에서 Hold로 하향하고 12개월 목표주가를 KRW 48,000에서 KRW 41,500으로 낮췄다. 이는 Garam City가 2026년 10월 1일부터 시행하는 공유 전동킥보드 주차 규정 개정(견인 유예 시간 50분", "numbers": ["10"]}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 3, "verify": {"ok": 8, "fix": 1, "cite": 0, "drop": 0, "kinds": {"fact": 1, "opinion": 2, "forecast": 4, "synthesis": 2}, "failed": false, "checked": 9, "linking": 0, "misread": 1, "problems": {"number": 1}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 1, "completion_tokens": 1355}, "carried": {"lines": 9, "carried": 9}, "patched": 0, "coverage": 1, "evidence": 5, "sections": 2, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [{"why": "달린 근거에 ''10''이라는 숫자가 없으므로 해당 부분 제거.", "line": "[[Garam City]]가 공유 전동킥보드 주차 규정 개정을 발표했다. 견인 유예 시간이 50분에서 35분으로 단축되고, 견인된 킥보드의 일일 보관료가 KRW 8,000에서 KRW 12,000으로 인상되며, 모두 2026년 10월 1일부터 시행된다. Quillon이 2분기에 지불한 견", "problem": "number", "verdict": "fix"}], "dropped_lines": [{"why": "number", "line": "Ninefold Research는 2026년 8월 20일자 보고서(NR-2026-058)에서 [[Quillon Mobility]] Co., Ltd.에 대한 투자의견을 Buy에서 Hold로 하향하고 12개월 목표주가를 KRW 48,000에서 KRW 41,500으로 낮췄다. 이 보고서는 2026년 4월 14일자 개시 보고서(NR-2026-031)의 전망을 대체", "numbers": ["8", "4"]}, {"why": "number", "line": "Ninefold Research는 FY2026 매출 전망을 2026년 4월 보고서의 KRW 182.4 billion에서 KRW 163.9 billion으로, 영업이익률 전망을 9.1%에서 6.2%로 하향 조정했다.", "numbers": ["4"]}], "lead_repaired": true, "thin_sections": 1, "cited_segments": 4, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 2, "dropped_uncited": 0, "evidence_tokens": 393, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:14:54.350207+00', 'agent', NULL, NULL),
	('rev_wnnqtvtadbvqmtgh', 'art_ywt0kebs8k677p5d', 1, '가람 모빌리티 소식 제1호', '가람 모빌리티 소식 제1호는 가람시 교통정책과가 2026년 4월 30일에 발행한 가상의 소식지로, 공유 전동킥보드 주차 관리 규정 시행과 관련된 내용을 담고 있다.[@seg_svr3brfcnvxx6fa8][@seg_340jw7medydxs34p] 이 소식지는 규정 시행 전 시범 운영 기간의 견인 실적과 신고 방법, 다음 호 예고를 포함한다.[@seg_zyschq1gpbt82gra][@seg_pnwrht3qf7z59sye][@seg_zw8j6t0axp5qsbca]', '가람 모빌리티 소식 제1호는 가람시 교통정책과가 2026년 4월 30일에 발행한 소식지이며, KiWi 시연용으로 지어낸 가상 문서이다.[@seg_svr3brfcnvxx6fa8]

## 공유 전동킥보드 주차 관리 규정 시행
「가람시 공유 전동킥보드 주차 관리 규정」이 2026년 4월 1일부터 시행되었다.[@seg_340jw7medydxs34p] 횡단보도, 버스정류장 승강장, 점자블록 위에는 공유 전동킥보드를 세울 수 없다.[@seg_340jw7medydxs34p] 신고가 들어온 기기는 운영사에 알린 뒤 50분이 지나면 견인될 수 있다.[@seg_340jw7medydxs34p]

## 3월 견인 실적
규정 시행 전 시범 운영 기간인 2026년 3월 한 달 동안 견인된 공유 전동킥보드는 1,248건이다(정정 전 1,284건, 집계 과정에서 같은 기기를 두 번 센 36건이 있어 2026년 5월 8일 정정 안내로 바로잡음).[@seg_zyschq1gpbt82gra][@seg_x2dbktrnf4khrdad] 견인 사유의 절반 이상은 버스정류장 승강장 주변 주차였다.[@seg_zyschq1gpbt82gra]

## 신고하는 방법
잘못 세워진 기기를 보면 기기에 붙은 고유번호와 위치를 가람시 민원 앱에 남겨야 한다.[@seg_pnwrht3qf7z59sye] 신고를 받으면 24시간 안에 처리 결과를 알려 준다.[@seg_pnwrht3qf7z59sye]

## 다음 호 예고
제2호에서는 동부구 세칙과 거치대 설치 계획을 소개한다.[@seg_zw8j6t0axp5qsbca]', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "questions": ["공유 전동킥보드 주차 금지 구역은 어디인가", "공유 전동킥보드 견인 조건은 무엇인가", "3월 견인 실적은 얼마인가", "잘못 주차된 공유 전동킥보드를 신고하는 방법은", "가람 모빌리티 소식 제1호는 언제 발행되었나"], "amendments": [], "categories": ["가람시 교통정책", "공유 전동킥보드", "주차 관리 규정", "시정 소식지"]}', '{seg_svr3brfcnvxx6fa8,seg_340jw7medydxs34p,seg_zyschq1gpbt82gra,seg_pnwrht3qf7z59sye,seg_zw8j6t0axp5qsbca,seg_x2dbktrnf4khrdad}', '{doc_7kz8b5wtbpt56hs3,doc_w40pbqv1pf3c5k58}', '{aud_all}', 0, '616b567f647e12a79f225e086528f492f0c3a31150ee0a4f90606b51cd1a19b6', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 5, "claims": {"dropped": 0, "untrusted": 0, "held_lines": [{"why": "unquoted", "line": "가람시 교통정책과가 2026년 4월 30일에 발행한 소식지로, 공유 전동킥보드 주차 관리 규정의 시행, 시범 운영 기간의 견인 실적, 신고 방법을 안내한다. 「가람시 공유 전동킥보드 주차 관리 규정」이 2026년 4월 1일부터 시행되었으며, 횡단보도·버스정류장 승강장·점자블록 위에는 주차할 수 없고 신고 후 50분이 지나면 견인될 수 있다. 2026년 5월"}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "folded": ["가람 모빌리티 소식 제1호"], "quoted": 0, "verify": {"ok": 6, "fix": 0, "cite": 0, "drop": 0, "kinds": {"fact": 3, "synthesis": 2, "unconfirmed": 1}, "failed": false, "checked": 6, "linking": 0, "misread": 0, "problems": {}, "unquoted": 1, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 1075}, "carried": {"lines": 5, "carried": 5}, "patched": 0, "coverage": 1, "evidence": 6, "sections": 5, "line_gaps": [], "amendments": 0, "folded_into": [""], "detail_links": 0, "verify_notes": [], "dropped_lines": [], "lead_repaired": true, "thin_sections": 2, "cited_segments": 6, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 429, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:14:54.845318+00', 'agent', NULL, NULL),
	('rev_ctd3khy6pne7ztew', 'art_vwxe9gwh0x2zhgfz', 1, '가람 모빌리티 소식 제1호 정정 안내', '다른 내용은 바뀌지 않았다[@seg_x2dbktrnf4khrdad].', '## 가람 모빌리티 소식 제1호 정정 안내

{{원문:seg_x2dbktrnf4khrdad}}

정정 전에는 3월 한 달 동안 견인된 공유 전동킥보드가 1,284건이었으나, 정정 후에는 1,248건으로 고쳤다[@seg_x2dbktrnf4khrdad]. 오류 원인은 집계 과정에서 같은 기기를 두 번 센 36건이 있었기 때문이다[@seg_x2dbktrnf4khrdad]. 다른 내용은 바뀌지 않았다[@seg_x2dbktrnf4khrdad].', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "questions": ["가람 모빌리티 소식 제1호의 3월 견인 실적이 어떻게 정정되었나?", "가람시 교통정책과가 2026년 5월 8일에 발행한 정정 안내의 내용은?", "3월 견인된 공유 전동킥보드의 정정 전후 숫자는?"], "amendments": [], "categories": ["정정 안내", "가람시 교통정책과", "가람 모빌리티 소식"]}', '{seg_x2dbktrnf4khrdad}', '{doc_7kz8b5wtbpt56hs3}', '{aud_all}', 0, 'c400c3c854d80a3938c9f808e02867f47087c675f010470278252f7b396e2d9a', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 1, "claims": {"dropped": 0, "untrusted": 0, "held_lines": [{"why": "unquoted", "line": "가람시 교통정책과가 2026년 5월 8일에 발행한 정정 안내로, 2026년 4월 30일에 발행한 「가람 모빌리티 소식 제1호」의 \"3월 견인 실적\"에 있는 숫자를 바로잡는다. 정정 전 1,284건을 정정 후 1,248건으로 고쳤으며, 오류 원인은 집계 과정에서 같은 기기를 두 번 센 36건이 있었기 때문이다. 다른 내용은 바뀌지 않았다."}, {"why": "unquoted", "line": "가람시 교통정책과는 2026년 5월 8일에 이 안내문을 발행했다. 이 안내문은 2026년 4월 30일에 발행한 「가람 모빌리티 소식 제1호」의 \"3월 견인 실적\"에 잘못된 숫자가 있어 바로잡기 위한 것이다."}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 3, "fix": 0, "cite": 0, "drop": 0, "kinds": {"fact": 3}, "failed": false, "checked": 3, "linking": 0, "misread": 0, "problems": {}, "unquoted": 2, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 591}, "carried": {"lines": 7, "carried": 7}, "patched": 0, "coverage": 1, "evidence": 1, "sections": 1, "line_gaps": [], "amendments": 0, "detail_links": 0, "lead_settled": {"left": 0, "fromBody": 0, "fromLead": 2}, "verify_notes": [], "dropped_lines": [], "lead_repaired": false, "thin_sections": 0, "cited_segments": 1, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 156, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:14:57.330443+00', 'agent', NULL, NULL),
	('rev_dw11yrsh024bwerr', 'art_3qab9mrhsj5fbdm6', 1, '퀼론모빌리티: 투자의견 중립, 목표주가 39,000원', '서린투자리서치는 퀼론모빌리티에 대해 투자의견 중립과 12개월 목표주가 39,000원을 제시했다[@seg_6chzdw5v7r7dgwhc]. 이는 가람시 공유 전동킥보드 시장 1위 사업자이지만, 견인 비용 증가가 실적에 부담이 되고 있기 때문이다[@seg_6chzdw5v7r7dgwhc]. 2026년 매출액은 1,745억원으로 전년 대비 9% 증가할 것으로 예상되나, 분기 견인·보관 비용이 2025년 0.9억원에서 2026년 1.4억원으로 늘어날 전망이다(서린투자리서치, 2026. 5. 7.)[@seg_s5wjwbvpeg6ded01].', '## 퀼론모빌리티: 투자의견 중립, 목표주가 39,000원

서린투자리서치는 2026년 5월 7일 퀼론모빌리티에 대한 기업분석 보고서를 발간했다[@seg_c78f6vm3mmshd001]. 이 보고서는 KiWi 시연용으로 지어낸 가상 문서이며, 서린투자리서치와 퀼론모빌리티는 실재하지 않고 투자 권유가 아니다[@seg_c78f6vm3mmshd001].

## 요약

서린투자리서치는 퀼론모빌리티에 대한 투자의견을 중립으로 제시하고, 12개월 목표주가를 39,000원으로 정했다[@seg_6chzdw5v7r7dgwhc]. 퀼론모빌리티는 가람시 공유 전동킥보드 시장의 1위 사업자이지만, 견인 비용이 늘어나는 흐름이 실적의 부담이다(서린투자리서치, 2026. 5. 7.)[@seg_6chzdw5v7r7dgwhc].

## 실적 전망

서린투자리서치는 2026년 퀼론모빌리티의 매출액을 1,745억원으로 2025년보다 9% 늘고, 영업이익률은 7.8%로 예상했다[@seg_s5wjwbvpeg6ded01]. 2025년 실적은 매출액 1,600억원, 영업이익률 7.4%였다[@seg_s5wjwbvpeg6ded01]. 분기 견인·보관 비용(4분기 기준)은 2025년 0.9억원에서 2026년 1.4억원으로 늘어날 것으로 전망했다(서린투자리서치, 2026. 5. 7.)[@seg_s5wjwbvpeg6ded01].

## 판단 근거

서린투자리서치는 거치대 제품 RoveDock이 7월에 출시되지만, 이용자가 거치대에 반납하는 비율이 자리 잡기까지는 시간이 걸린다고 보았다[@seg_dkrmak9qzff7a1x1]. 또한 가람시가 견인 유예시간을 줄이거나 보관료를 올리면 비용이 더 늘어날 수 있다고 판단했다(서린투자리서치, 2026. 5. 7.)[@seg_dkrmak9qzff7a1x1].

## 위험 요인

서린투자리서치는 동부구처럼 구 단위 세칙을 따로 두는 곳이 늘어나면 운영 기준이 구마다 달라져 관리 비용이 커진다고 보았다(서린투자리서치, 2026. 5. 7.)[@seg_9thwh8r7nrne2pv5].', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "questions": ["퀼론모빌리티 투자의견과 목표주가는 무엇인가", "퀼론모빌리티 2026년 실적 전망은 어떻게 되나", "퀼론모빌리티의 투자 판단 근거는 무엇인가", "퀼론모빌리티의 위험 요인은 무엇인가", "RoveDock 출시가 퀼론모빌리티에 미치는 영향은"], "amendments": [], "categories": ["증권사 리포트", "기업분석", "투자의견", "퀼론모빌리티"]}', '{seg_c78f6vm3mmshd001,seg_6chzdw5v7r7dgwhc,seg_s5wjwbvpeg6ded01,seg_dkrmak9qzff7a1x1,seg_9thwh8r7nrne2pv5}', '{doc_6zwh6kga778cg85m}', '{aud_all}', 0, '63333d45153beda454018368d3118ed14238cb706b7283bc120f0fa0351590be', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 5, "claims": {"dropped": 0, "untrusted": 0, "held_lines": [{"why": "unquoted", "line": "서린투자리서치가 2026년 5월 7일 퀼론모빌리티에 대해 제시한 기업분석 보고서이다. 투자의견은 중립, 12개월 목표주가는 39,000원이며, 가람시 공유 전동킥보드 시장 1위 사업자라는 점과 견인 비용 증가가 실적 부담이라는 점을 근거로 든다. 2026년 매출액 1,745억원, 영업이익률 7.8%를 전망하고, 거치대 제품 RoveDock 출시와 구 단위 "}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 4, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 6, "fix": 0, "cite": 0, "drop": 0, "kinds": {"fact": 1, "opinion": 3, "forecast": 1, "synthesis": 1}, "failed": false, "checked": 6, "linking": 0, "misread": 0, "problems": {}, "unquoted": 1, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 1111}, "carried": {"lines": 8, "carried": 8}, "patched": 0, "coverage": 1, "evidence": 5, "sections": 5, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [], "dropped_lines": [], "lead_repaired": true, "thin_sections": 1, "cited_segments": 5, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 326, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:14:58.064828+00', 'agent', NULL, NULL),
	('rev_be1dajd4017b7pby', 'art_85hzvjvhdkm85mh6', 1, '가람 모빌리티 소식 제2호', '가람시 교통정책과가 2026년 6월 30일 발행한 소식지로, 동부구의 공유 전동킥보드 주차 운영 세칙 시행, 물빛천 산책로 즉시 견인 구간 지정, 2026년 2분기 가람시 전체 견인 실적, 퀼론모빌리티의 거치대 설치 계획을 담고 있다.[@seg_pwp312meq3hfrvzp][@seg_20q64xk9zmvy35mj][@seg_73pjhhswq19579p5][@seg_qmzn0ht8d1bxqy7f][@seg_wgy927ez2293eg56]', '## 가람 모빌리티 소식 제2호
가람 모빌리티 소식 제2호는 가람시 교통정책과가 2026년 6월 30일 발행한 소식지이다.[@seg_pwp312meq3hfrvzp] 이 소식지는 KiWi 시연용으로 지어낸 가상 문서이다.[@seg_pwp312meq3hfrvzp]

## 동부구 세칙 시행
2026년 6월 1일부터 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」이 시행되었다.[@seg_20q64xk9zmvy35mj] 동부구 안에서는 견인 유예시간이 120분이고, 견인료는 1건에 25,000원이다.[@seg_20q64xk9zmvy35mj] 동부구 밖에서는 시 규정이 그대로 적용된다.[@seg_20q64xk9zmvy35mj]

## 물빛천 산책로 즉시 견인
동부구는 2026년 7월 1일부터 물빛천 산책로를 즉시 견인 구간으로 지정했다.[@seg_73pjhhswq19579p5] 산책로에 세워진 기기는 유예시간 없이 견인된다.[@seg_73pjhhswq19579p5]

## 2분기 견인 실적
2026년 4월부터 6월까지 가람시 전체에서 견인된 공유 전동킥보드는 3,906건이었다.[@seg_qmzn0ht8d1bxqy7f]

## 거치대 설치 계획
퀼론모빌리티가 2026년 7월 1일부터 동부구 지하철역 주변에 거치대 RoveDock 40대를 설치한다.[@seg_wgy927ez2293eg56]

## 다음 호 예고
제3호에서는 거치대 설치 뒤 달라진 주차 실태를 소개한다.[@seg_8bj8p0m9heqsxw81]', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "questions": ["동부구 공유 전동킥보드 견인 유예시간은 얼마인가", "물빛천 산책로는 언제부터 즉시 견인되나", "2026년 2분기 가람시 전체 견인 건수는", "퀼론모빌리티는 어디에 거치대를 설치하나", "동부구 세칙은 언제 시행되었나"], "amendments": [], "categories": ["가람시 교통정책과", "공유 전동킥보드", "동부구", "소식지"]}', '{seg_pwp312meq3hfrvzp,seg_20q64xk9zmvy35mj,seg_73pjhhswq19579p5,seg_qmzn0ht8d1bxqy7f,seg_wgy927ez2293eg56,seg_8bj8p0m9heqsxw81}', '{doc_bez6fy5a3944bp5f}', '{aud_all}', 0, 'f263e46ed676d2d5bae7be5f5dfbe20adc628896b549c3c64b50f72afecdf193', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 6, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 7, "fix": 0, "cite": 0, "drop": 0, "kinds": {"fact": 6, "synthesis": 1}, "failed": false, "checked": 7, "linking": 0, "misread": 0, "problems": {}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 1032}, "carried": {"lines": 5, "carried": 5}, "patched": 0, "coverage": 1, "evidence": 6, "sections": 6, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [], "dropped_lines": [], "lead_repaired": false, "thin_sections": 3, "cited_segments": 6, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 268, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:15:05.957344+00', 'agent', NULL, NULL),
	('rev_f45qc821n8g87rgw', 'art_t05pxs21qsqrpp0t', 1, 'Parking Compliance near E-Scooter Docks', '가람 도시 이동성 연구소가 2026년 2월 10일에 발행한 워킹 노트로, 가람시 시범 구역 내 6개 도킹 지점 설치 전후의 공유 전동킥보드 주차 준수율 변화를 관찰한 연구 보고서이다. 도킹 지점에서 300m 이내에서 주차 준수율이 71.2%에서 88.6%로 증가했으나, 600m 초과 구간에서는 유의미한 변화가 없었다[@seg_yy55wnfr2kt9j6t5][@seg_6a7b4kpm6sm566jv]. 연구진은 도킹 지점이 주차 규칙을 대체할 수 없으며, 민원이 집중되는 곳에 배치하는 것이 효과적이라고 보았다[@seg_0ac4nne607y2b3gn].', '## 전동킥보드 주차 준수율 관찰 연구

가람 도시 이동성 연구소는 2026년 2월 10일 워킹 노트 2026-03호를 통해 가람시 시범 구역 내 6개 도킹 지점 설치 전후의 공유 전동킥보드 주차 준수율 변화를 관찰한 연구 결과를 발표했다[@seg_yy55wnfr2kt9j6t5]. 이 연구는 도킹 지점이 이용자의 주차 행태에 미치는 영향의 범위를 파악하기 위해 설계되었다[@seg_t9va29t3wsd4jsyp].

### 1. Introduction

공유 전동킥보드는 보도, 버스 정류장, 역 출입구 앞에 방치되는 문제가 발생하며, 도시는 주차 규칙과 견인 조치로 대응하지만 이는 사후 조치에 불과하다[@seg_t9va29t3wsd4jsyp]. 도킹 지점은 이용자가 이동을 끝내는 위치 자체를 바꾸려는 시도이다[@seg_t9va29t3wsd4jsyp]. 연구진은 이용자가 목적지 근처에서 이동을 마칠 경우 도킹 지점까지 걸어서 돌아가는 경우가 드물고, 이동 경로상에 도킹 지점이 있을 경우 자주 이용할 것이라는 가설을 세웠다[@seg_t9va29t3wsd4jsyp]. 이 가설이 맞다면 도킹 지점의 효과는 거리에 따라 급격히 감소할 것이며, 도시는 도킹 지점을 균등하게 분산 배치하기보다 이용자가 이미 이용하는 경로에 배치해야 한다[@seg_t9va29t3wsd4jsyp].

### 2. Data and method

각 킥보드는 직선 거리가 아닌 도로망을 따른 보행 거리로 가장 가까운 도킹 지점에 할당되었으며, 거리는 세 구간으로 나뉘었다[@seg_6ktz82938s686rcs]. 동일한 두 명의 조사원이 모든 경로를 매일 걸었고, 세 번째 조사원이 한 경로를 4일간 반복 측정하여 조사 결과가 하루 2대 미만으로 차이 나는 것을 확인했다[@seg_6ktz82938s686rcs].

### 3. Results

| 도킹 지점까지의 거리 | 개장 전 준수율 (%) | 개장 후 준수율 (%) | 개장 후 관찰된 킥보드 수 (대) |
|---|---|---|---|
| 0~300m | 71.2 | 88.6 | 604 [@seg_6a7b4kpm6sm566jv] |
| 300~600m | 70.5 | 76.9 | 455 [@seg_6a7b4kpm6sm566jv] |
| 600m 초과 | 69.8 | 71.5 | 453 [@seg_6a7b4kpm6sm566jv] |

준수율은 도킹 지점이 300m 이내에 있을 때 가장 크게 개선되었으며, 300~600m 구간에서는 그 개선 폭의 약 1/3 수준이었다[@seg_6a7b4kpm6sm566jv]. 600m 초과 구간의 변화는 도킹 지점 개장 전에도 나타난 일별 변동 범위 내에 있었다[@seg_6a7b4kpm6sm566jv].

### 4. Discussion

연구진은 도킹 지점이 주차 규칙을 대체할 수는 없으며, 대부분의 킥보드는 어떤 도킹 지점에서도 멀리 떨어져 있다고 보았다[@seg_0ac4nne607y2b3gn]. 도킹 지점은 지하철 출구나 버스 정류장처럼 민원이 집중되는 곳에 배치하는 것이 효과가 가장 크다[@seg_0ac4nne607y2b3gn]. 연구진은 도킹 지점 근처에서는 더 빨리 견인하고 다른 곳에서는 더 긴 유예 기간을 두는 규칙도 같은 원리를 따를 것이라고 제안했다(Garam Urban Mobility Lab, 2026. 2. 10.)[@seg_0ac4nne607y2b3gn].

### 5. Limitations

조사일은 무작위로 선정되지 않았으며, 시범 구역은 대부분 주거 지역이다[@seg_c3kq5dg8js0tys5j]. 업무 지구에서는 결과가 다를 수 있다[@seg_c3kq5dg8js0tys5j].', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "questions": ["도킹 지점 설치 후 주차 준수율이 얼마나 개선되었나", "도킹 지점의 효과가 미치는 거리는 어느 정도인가", "도킹 지점은 주차 규칙을 대체할 수 있나", "도킹 지점을 어디에 배치하는 것이 효과적인가", "이 연구의 한계는 무엇인가"], "amendments": [], "categories": ["공유 전동킥보드", "주차 준수율", "도킹 지점", "가람시"]}', '{seg_yy55wnfr2kt9j6t5,seg_t9va29t3wsd4jsyp,seg_6ktz82938s686rcs,seg_6a7b4kpm6sm566jv,seg_0ac4nne607y2b3gn,seg_c3kq5dg8js0tys5j}', '{doc_jv9tx13jbjwsbka0}', '{aud_all}', 0, 'fa8d4e78909591fad2f7e9b53f10c8e2e238bc77845ca49e2ace5be91dd70b5d', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 10, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 1, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 11, "fix": 0, "cite": 0, "drop": 0, "kinds": {"fact": 7, "opinion": 1, "synthesis": 2, "unconfirmed": 1}, "failed": false, "checked": 11, "linking": 0, "misread": 0, "problems": {}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 1652}, "carried": {"lines": 1, "carried": 1}, "patched": 0, "coverage": 1, "evidence": 6, "sections": 6, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [], "dropped_lines": [{"why": "number", "line": "현장 조사원은 도킹 지점 개장 전 7일과 개장 후 7일, 총 14일간 시범 구역의 고정 경로를 따라 주차된 모든 킥보드를 기록했다. 킥보드는 횡단보도, 버스 정류장 플랫폼, 점자 블록, 역 출입구를 비켜서 있을 때 가람시 주차 규정 초안에 따라 준수(compliant)한 것으로 간주했다. 개장 전 1,450대, 개장 후 1,512대의 주차 킥보드가 기록되었", "numbers": ["7"]}], "lead_repaired": false, "thin_sections": 0, "cited_segments": 6, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 1, "dropped_uncited": 0, "evidence_tokens": 1093, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:15:13.346492+00', 'agent', NULL, NULL),
	('rev_66qbqqxrjdb3je7c', 'art_9vnewdxxw8dfvg71', 1, 'Quillon Mobility Operating Report, First Half 2026', '2026년 상반기 Quillon Mobility는 도시 규정에 따른 스쿠터 견인 및 보관으로 총 227.5백만 원의 비용을 부담했으며, 2분기에는 견인 대수와 비용이 1분기보다 증가했다[@seg_h4e64c3t1s41de6b]. 같은 기간 평균 운용 스쿠터는 7,275대로 전년 동기 대비 7.8% 증가했고, 이용 횟수는 12.6% 늘어난 5,090천 회를 기록했으며, 스쿠터 1대당 하루 이용 횟수도 3.87회로 소폭 상승했다[@seg_wnk72ntc4ph1cyac].', '## 견인 및 보관 비용

2026년 상반기 동안 도시 및 구역 규정에 따라 견인된 스쿠터로 인해 Quillon Mobility Co., Ltd.는 227.5백만 원의 비용을 부담했다[@seg_h4e64c3t1s41de6b]. 보관료는 견인료보다 빠르게 증가했는데, 이는 견인된 스쿠터의 수거가 더 늦어졌기 때문이다[@seg_h4e64c3t1s41de6b]. 2026년 1분기에는 스쿠터 2,003대가 견인되어 견인료 60.1백만 원, 보관료 43.3백만 원, 합계 103.4백만 원의 비용이 발생했다[@seg_h4e64c3t1s41de6b]. 2026년 2분기에는 스쿠터 2,404대가 견인되어 견인료 72.1백만 원, 보관료 52.0백만 원, 합계 124.1백만 원의 비용이 발생했다[@seg_h4e64c3t1s41de6b].

## 차량 및 이용 현황

2026년 상반기 평균 운용 스쿠터는 7,275대로 2025년 상반기(6,750대)보다 7.8% 증가했다[@seg_wnk72ntc4ph1cyac]. 이용 횟수는 5,090천 회로 2025년 상반기(4,520천 회)보다 12.6% 증가했다[@seg_wnk72ntc4ph1cyac]. 스쿠터 1대당 하루 이용 횟수는 3.87회로 2025년 상반기(3.70회)보다 0.17회 증가했다[@seg_wnk72ntc4ph1cyac]. 일일 배터리 교체 횟수는 1,105회로 2025년 상반기(1,180회)보다 6.4% 감소했다[@seg_wnk72ntc4ph1cyac].

- 스쿠터 1대당 하루 이용 횟수는 2026년 상반기 3.87회로 2025년 상반기 3.70회보다 0.17회 증가했다. 이 값은 이용 횟수를 운용 스쿠터 수와 반기 181일로 나누어 계산한 것이며, 증가분은 횟수 차이일 뿐 백분율이 아니다[@seg_wnk72ntc4ph1cyac].

## 원문 그대로 보기

**1. Results by district**

{{원문:seg_w0ntepqz39xk08r4}}

**4. Outlook**

{{원문:seg_f6sn3v2c8ezz1szt}}', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "questions": ["Quillon Mobility의 2026년 상반기 매출은 얼마인가", "2026년 상반기 지역별 영업 실적은 어떠한가", "견인 유예 시간이 언제부터 어떻게 변경되는가", "2026년 상반기 견인 및 보관 비용은 얼마인가", "Quillon Mobility는 규제 변경에 어떻게 대응할 계획인가"], "amendments": [], "categories": ["보고서", "영업 실적", "Quillon Mobility"]}', '{seg_ega22kmbqqhrrpv3,seg_w0ntepqz39xk08r4,seg_h4e64c3t1s41de6b,seg_wnk72ntc4ph1cyac,seg_f6sn3v2c8ezz1szt}', '{doc_x1bym0n10r8zqck4}', '{aud_all}', 0, '64283ce6039195ea076e54140b772fff654471e44acdd90371e90f47701c543b', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 3, "claims": {"dropped": 1, "untrusted": 0, "held_lines": [{"why": "number_not_cited", "line": "2026년 10월 1일부터 개정된 도시 규정이 시행되어 견인 유예 시간이 50분에서 35분으로 단축된다. Quillon Mobility Co., Ltd.는 이로 인해 4분기에 견인 및 보관 비용이 증가할 것으로 예상하며, 9월 말까지 동부구에 RoveDock 도크 40개를 설치할 계획이다.", "numbers": ["10"]}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 2, "verify": {"ok": 4, "fix": 1, "cite": 0, "drop": 1, "kinds": {"fact": 5}, "failed": false, "checked": 6, "linking": 0, "misread": 2, "problems": {"number": 1, "unmarked_synthesis": 1}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 1470}, "carried": {"lines": 20, "carried": 20}, "patched": 1, "coverage": 1, "evidence": 5, "sections": 2, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [{"why": "여러 출처를 종합했으나 문장에 종합임을 밝히지 않음", "line": "Quillon Mobility Co., Ltd.가 2026년 8월 14일 주주에게 보고한 2026년 상반기 영업 보고서이다. 2026년 상반기 매출은 83,090백만 원으로 전년 동기 대비 3.9% 증가했으며, 서부구는 영업손실을 기록했다. 2026년 10월 1일부터 견인 유예 시간이 ", "problem": "unmarked_synthesis", "verdict": "fix"}, {"why": "코드 대조에서 10이라는 숫자를 근거에서 찾지 못했으나, 실제로는 근거에 10이 없으므로 해당 부분 제거", "line": "2026년 10월 1일부터 개정된 도시 규정이 시행되어 견인 유예 시간이 50분에서 35분으로 단축된다. Quillon Mobility Co., Ltd.는 이로 인해 4분기에 견인 및 보관 비용이 증가할 것으로 예상하며, 9월 말까지 동부구에 [[RoveDock]] 도크 40개를 설치할", "problem": "number", "verdict": "fix"}], "dropped_lines": [{"why": "number", "line": "2026년 상반기 Quillon Mobility Co., Ltd.의 매출은 83,090백만 원으로 2025년 상반기보다 3.9% 증가했다. 동부구는 매출 31,420백만 원(+6.2%), 영업이익 2,140백만 원(영업이익률 6.8%)을 기록했다. 서부구는 매출 28,960백만 원(-3.8%), 영업손실 310백만 원(영업손실률 -1.1%)을 기록했으며, ", "numbers": ["5"]}], "lead_repaired": true, "thin_sections": 0, "cited_segments": 4, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 1, "dropped_uncited": 0, "evidence_tokens": 576, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:15:14.408932+00', 'agent', NULL, NULL),
	('rev_bfnbrddt5hbemxjk', 'art_89f6y60mtvgbwy1c', 1, '거치대 주변 공유 전동킥보드의 주차 준수', '가람 도시모빌리티 연구실이 2026년 2월 10일 발행한 실무 노트로, 가람시 시범 지역에 거치대 여섯 곳을 설치한 전후로 공유 전동킥보드의 주차 준수율이 거리별로 어떻게 변화했는지 분석한다. 거치대에서 300미터 안에서는 준수율이 71.2%에서 88.6%로 상승했으나, 600미터를 넘는 곳에서는 69.8%에서 71.5%로 거의 변하지 않았다. 연구실은 거치대가 주차 규정을 대신하지는 못하며, 민원이 많은 지하철역 출구와 버스정류장에 설치할 때 효과가 가장 크다고 본다[@seg_8sswt7qv8t8k4f3w][@seg_fmynr9zg06qahmxt][@seg_yb598zsszr7frwnd].', '## 거치대 주변 공유 전동킥보드의 주차 준수

가람 도시모빌리티 연구실이 2026년 2월 10일 발행한 실무 노트 2026-03호이다[@seg_2sg0f03d5aa3vh7x]. 이 문서는 가상 문서이며, 연구실, 도시, 시범사업 모두 실재하지 않는다[@seg_2sg0f03d5aa3vh7x]. 가람시 시범 지역을 대상으로 한다[@seg_2sg0f03d5aa3vh7x].

### 초록
가람시 시범 지역에 거치대 여섯 곳을 설치하기 전과 후에 공유 전동킥보드가 어떻게 주차되었는지 관찰했다[@seg_8sswt7qv8t8k4f3w]. 거치대에서 300미터 안에서는 시 규정 초안에 맞게 주차된 비율이 71.2%에서 88.6%로 올랐다[@seg_8sswt7qv8t8k4f3w]. 거치대에서 먼 곳에서는 69.8%에서 71.5%로 거의 변하지 않았다[@seg_8sswt7qv8t8k4f3w]. 거치대는 이동 경로 위에 있을 때 주로 이용자가 이동을 마치는 곳을 바꾼다[@seg_8sswt7qv8t8k4f3w].

### 1. 머리말
공유 전동킥보드는 보도, 버스정류장, 역 출입구 앞에 놓이곤 한다[@seg_ft17bz6tba9ch3jz]. 도시는 주차 규정과 견인으로 대응하지만, 이는 일이 벌어진 뒤 기기를 옮기는 방법이다[@seg_ft17bz6tba9ch3jz]. 거치대는 이동이 끝나는 곳 자체를 바꾸려 한다[@seg_ft17bz6tba9ch3jz]. 이 노트는 그 효과가 거치대에서 얼마나 멀리까지 미치는지 묻는다[@seg_ft17bz6tba9ch3jz].

### 2. 자료와 방법
조사원이 거치대 개통 전 7일, 개통 후 7일, 모두 14일 동안 시범 지역의 정해진 경로를 따라 주차된 기기를 모두 기록했다[@seg_e68knmvrrrkkdqgz]. 횡단보도, 버스정류장 승강장, 점자블록, 역 출입구에서 떨어져 세운 기기를 준수로 보았으며, 이는 시 규정 초안이 정한 구역이다[@seg_e68knmvrrrkkdqgz]. 개통 전 1,450대, 개통 후 1,512대를 기록했다[@seg_e68knmvrrrkkdqgz].

### 3. 결과
| 가장 가까운 거치대까지 거리 | 개통 전 준수율(%) | 개통 후 준수율(%) | 개통 후 관찰 대수(대) |
| --- | --- | --- | --- |
| 0~300m | 71.2 | 88.6 | 604 [@seg_fmynr9zg06qahmxt] |
| 300~600m | 70.5 | 76.9 | 455 [@seg_fmynr9zg06qahmxt] |
| 600m 초과 | 69.8 | 71.5 | 453 [@seg_fmynr9zg06qahmxt] |

준수율은 300미터 안에 거치대가 있을 때 가장 많이 올랐다[@seg_fmynr9zg06qahmxt]. 300미터에서 600미터 사이의 상승 폭은 그 3분의 1 정도였다[@seg_fmynr9zg06qahmxt]. 600미터를 넘는 곳의 변화는 개통 전에 본 날마다의 차이 안에 들었다[@seg_fmynr9zg06qahmxt].

### 4. 논의
거치대가 주차 규정을 대신하지는 못한다[@seg_yb598zsszr7frwnd]. 시내 기기 대부분은 거치대에서 멀리 있기 때문이다[@seg_yb598zsszr7frwnd]. 다만 민원이 몰리는 지하철역 출구와 버스정류장에 두면 효과가 가장 크다[@seg_yb598zsszr7frwnd]. 거치대 주변에서는 더 빨리 견인하고 다른 곳에서는 유예시간을 길게 두는 규정도 같은 흐름을 따를 것이다[@seg_yb598zsszr7frwnd]. 앞선 조사에서는 막힌 점자블록이 가장 잦은 민원이었고, 견인이 운영사에 가장 비싼 대응이었다[@seg_yb598zsszr7frwnd].

### 5. 한계
조사일을 무작위로 고르지 않았고, 시범 지역은 대부분 주거 지역이다[@seg_xrz7s6qfabvsabbc]. 업무 지구에서는 결과가 다를 수 있다[@seg_xrz7s6qfabvsabbc].

### 참고문헌
{{원문:seg_wxpvpny7hf6xk72v}}
- 가람 도시모빌리티 연구실(2025). 보도 점유 조사 2025. 실무 노트 2025-07[@seg_wxpvpny7hf6xk72v].
- 노스쇼어 교통연구소(2024). 무거치 기기의 견인과 재배치 비용. 보고서 NTI-24-3[@seg_wxpvpny7hf6xk72v].
- 가람시 교통정책과(2026). 공유 전동킥보드 주차 규정 초안, 의견 수렴본, 2026년 1월[@seg_wxpvpny7hf6xk72v].

세 참고문헌 모두 이 노트처럼 지어낸 것이다[@seg_wxpvpny7hf6xk72v].

## 3. 결과

- 개통 후 관찰 대수는 0~300m에서 604대, 300~600m에서 455대, 600m 초과에서 453대였다[@seg_fmynr9zg06qahmxt].', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "questions": ["거치대 설치 후 주차 준수율이 얼마나 올랐나", "거치대 효과가 미치는 거리는 어느 정도인가", "거치대가 주차 문제를 완전히 해결할 수 있나", "거치대를 어디에 설치하는 것이 효과적인가", "이 연구의 한계는 무엇인가"], "amendments": [], "categories": ["공유 전동킥보드", "주차 준수", "거치대 효과", "가람시"]}', '{seg_2sg0f03d5aa3vh7x,seg_8sswt7qv8t8k4f3w,seg_ft17bz6tba9ch3jz,seg_e68knmvrrrkkdqgz,seg_fmynr9zg06qahmxt,seg_yb598zsszr7frwnd,seg_xrz7s6qfabvsabbc,seg_wxpvpny7hf6xk72v}', '{doc_s97s779x4b3mngwf}', '{aud_all}', 0, '803d8cfa6d798708c7120c72f00e1305e8e7ccb0a258257eb28d8d972b47488d', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 16, "claims": {"dropped": 0, "untrusted": 0, "held_lines": [{"why": "unquoted", "line": "참고문헌은 다음과 같다."}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 17, "fix": 0, "cite": 0, "drop": 0, "kinds": {"fact": 15, "opinion": 1, "synthesis": 1}, "failed": false, "checked": 17, "linking": 0, "misread": 0, "problems": {}, "unquoted": 1, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 2628}, "carried": {"lines": 8, "carried": 8}, "patched": 1, "coverage": 1, "evidence": 8, "sections": 9, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [], "dropped_lines": [], "lead_repaired": false, "thin_sections": 1, "cited_segments": 8, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 806, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:15:16.010801+00', 'agent', NULL, NULL),
	('rev_vhemp8ha05ythqfd', 'art_039wh6n09q4333vn', 1, '구별 견인 대수, 보관료 수입, 평균 보관 일수 (2026년 분기별)', '이 자료는 동부구, 서부구, 중앙구의 2026년 1분기와 2분기 견인 대수, 보관료 수입, 평균 보관 일수를 분기별로 정리한 데이터 표이다. 각 구의 분기별 통계 수치를 제시하며, 견인 대수와 보관료 수입의 증감 및 평균 보관 일수의 분포를 확인할 수 있다.[@seg_vz4ezz3b4y9vp2qz]', '## 2026년 분기별 구별 견인 및 보관료 현황

이 자료는 동부구, 서부구, 중앙구의 2026년 1분기와 2분기 견인 대수, 보관료 수입, 평균 보관 일수를 분기별로 나타낸 데이터 표이다.[@seg_vz4ezz3b4y9vp2qz]

| 구 | 분기 | 견인 대수(대) | 보관료 수입(천원) | 평균 보관 일수(일) |
|---|---|---|---|---|
| 동부구 | 2026-Q1 | 1012 | 22669 | 2.8 [@seg_vz4ezz3b4y9vp2qz] |
| 동부구 | 2026-Q2 | 1095 | 21024 | 2.4 [@seg_vz4ezz3b4y9vp2qz] |
| 서부구 | 2026-Q1 | 1188 | 24710 | 2.6 [@seg_vz4ezz3b4y9vp2qz] |
| 서부구 | 2026-Q2 | 1342 | 27914 | 2.6 [@seg_vz4ezz3b4y9vp2qz] |
| 중앙구 | 2026-Q1 | 1247 | 26935 | 2.7 [@seg_vz4ezz3b4y9vp2qz] |
| 중앙구 | 2026-Q2 | 1469 | 30555 | 2.6 [@seg_vz4ezz3b4y9vp2qz] |', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "questions": ["2026년 1분기 동부구 견인 대수는 몇 대인가", "2026년 2분기 서부구 보관료 수입은 얼마인가", "중앙구의 평균 보관 일수는 분기별로 어떻게 변했는가", "각 구의 견인 대수는 분기별로 어떻게 변화했는가"], "amendments": [], "categories": ["통계", "교통 단속", "구별 데이터"]}', '{seg_vz4ezz3b4y9vp2qz}', '{doc_1sdzjw2j5gh2sxct}', '{aud_all}', 0, 'e311b64b58b9b841f4984c9a7c127de87b7b7d0a7232ec926ca10cb90aa82d65', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 8, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 8, "fix": 0, "cite": 0, "drop": 0, "kinds": {"fact": 8}, "failed": false, "checked": 8, "linking": 0, "misread": 0, "problems": {}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 1208}, "carried": {"lines": 7, "carried": 7}, "patched": 0, "coverage": 1, "evidence": 1, "sections": 1, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [], "dropped_lines": [], "lead_repaired": false, "thin_sections": 0, "cited_segments": 1, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 98, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:15:18.616113+00', 'agent', NULL, NULL),
	('rev_yfb9xe7nkvmsg1wm', 'art_jf3nssc9z4m85spp', 1, 'RoveDock launch in Garam City', 'Quillon Mobility가 2026년 7월 1일 Garam City에서 RoveDock 서비스를 출시한다.[@seg_sf2qptsvgdfqhsjv] 이 도크는 킥보드를 빈 베이에 밀어 넣으면 잠금과 충전이 이루어지며, 합법적 주차를 보장해 견인을 방지한다.[@seg_ff1arbdzeadzx1r5] 출시 가격은 잠금 해제 수수료 KRW 1,200, 분당 KRW 180이며, RoveDock에서 주행을 끝내면 30% 할인이 적용되고, 동부구 등 지역별로 단계적으로 설치된다.[@seg_zk2vwy2nafynqh8b][@seg_z7sd3wspctcdzdex]', '## RoveDock 출시 개요

Quillon Mobility는 2026년 7월 1일 Garam City에서 RoveDock 서비스를 출시한다고 발표했다.[@seg_sf2qptsvgdfqhsjv] 이 자료는 허구의 프레젠테이션이며, Quillon Mobility, RoveDock, Garam City는 실제로 존재하지 않는다.[@seg_sf2qptsvgdfqhsjv][@seg_0qr5hhvk40dwhy8f]

### 도크 도입 배경

Garam City에서 보도에 방치된 전동킥보드는 가장 빈번한 이동수단 민원이다.[@seg_bt7187dhb6rmsgey] 견인은 사후 조치이지만, 도크는 이동 경로의 종점을 변경한다.[@seg_bt7187dhb6rmsgey] 도크 시범 운영에서 도크 300m 이내 주차 준수율이 71.2%에서 88.6%로 상승했다.[@seg_bt7187dhb6rmsgey]

### RoveDock 작동 방식

킥보드를 빈 베이에 밀어 넣으면 잠금장치가 걸리고 렌탈이 종료된다.[@seg_ff1arbdzeadzx1r5] 도크는 다음 이용자를 기다리는 동안 킥보드를 충전한다.[@seg_ff1arbdzeadzx1r5] 베이에 잠긴 킥보드는 합법적으로 주차된 것이며 절대 견인되지 않는다.[@seg_ff1arbdzeadzx1r5]

### 출시 가격

{{원문:seg_zk2vwy2nafynqh8b}}

잠금 해제 수수료는 KRW 1,200이며, 주행 비용은 분당 KRW 180이다.[@seg_zk2vwy2nafynqh8b] RoveDock에서 주행을 끝내는 경우 30% 할인이 적용된다.[@seg_zk2vwy2nafynqh8b] 이 가격은 2026년 7월 1일부터 유효하다.[@seg_zk2vwy2nafynqh8b]

### 지역별 설치 일정

| District | Docks (count) | Bays (count) | First dock opens |
|---|---|---|---|
| Dongbu-gu | 40 | 240 | 2026-07-01 [@seg_z7sd3wspctcdzdex] |
| Seobu-gu | 25 | 150 | 2026-09-01 [@seg_z7sd3wspctcdzdex] |
| City centre | 15 | 150 | 2026-10-15 [@seg_z7sd3wspctcdzdex] |

## 원문 그대로 보기

**Targets for the fourth quarter of 2026**

{{원문:seg_470k5pfgtqpphdex}}', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "questions": ["RoveDock의 잠금 해제 수수료는 얼마인가요?", "RoveDock에서 주행을 끝내면 얼마나 할인되나요?", "RoveDock 도크는 언제부터 운영되나요?", "2026년 4분기 목표는 무엇인가요?", "RoveDock은 어떻게 작동하나요?", "왜 도크를 도입하나요?"], "amendments": [], "categories": ["Quillon Mobility", "Garam City", "전동킥보드", "도킹 시스템"]}', '{seg_sf2qptsvgdfqhsjv,seg_bt7187dhb6rmsgey,seg_ff1arbdzeadzx1r5,seg_zk2vwy2nafynqh8b,seg_z7sd3wspctcdzdex,seg_470k5pfgtqpphdex,seg_0qr5hhvk40dwhy8f}', '{doc_dbd6btdqyrcsvqwy}', '{aud_all}', 0, 'cb485e9b6cdd54362eb4c904704c2c5c717ed335a84128a6bde770a1e3d232ef', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 8, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 1, "verify": {"ok": 10, "fix": 0, "cite": 0, "drop": 0, "kinds": {"fact": 8, "forecast": 2}, "failed": false, "checked": 10, "linking": 0, "misread": 0, "problems": {}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 1092}, "carried": {"lines": 14, "carried": 14}, "patched": 1, "coverage": 1, "evidence": 7, "sections": 5, "line_gaps": [{"label": "Rollout plan", "lines": 1, "covered": 0.63}], "amendments": 0, "detail_links": 0, "verify_notes": [], "dropped_lines": [{"why": "number", "line": "2026년 4분기 목표는 80개의 도크와 540개의 베이를 운영하고, Dongbu-gu에서 주행의 45%가 도크에서 종료되도록 하며, 도크 300m 이내 주차 준수율 90%를 달성하는 것이다.", "numbers": ["4"]}, {"why": "number", "line": "- 2026년 4분기 목표는 80개의 도크와 540개의 베이를 운영하는 것이다.", "numbers": ["4"]}], "lead_repaired": true, "thin_sections": 0, "cited_segments": 7, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 2, "dropped_uncited": 0, "evidence_tokens": 441, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:15:29.524001+00', 'agent', NULL, NULL),
	('rev_c7hbckd730ndwxkk', 'art_bhjn5k3abznnkhx2', 1, 'RoveDock RD-200 Docking Station Installation and Operation Manual', 'Quillon Mobility Co., Ltd.가 2026년 5월에 발행한 RoveDock RD-200 도킹 스테이션의 설치 및 운영 매뉴얼이다. RD-200(6베이)과 RD-200X(10베이) 두 모델을 다루며, 사이트 플래너, 설치자, 운영 직원을 대상으로 안전, 기술 사양, 사이트 요구사항, 설치, 시운전, 일일 운영, 유지보수, 문제 해결 절차를 제공한다. 핵심 규칙으로 Rated Dock Interval (RDI)은 72시간이며, 반환 확인 메시지가 수신되어야 렌탈이 종료된다.[@seg_6jgrdgfyh1xa9gyx][@seg_bsf6km87wrrn8y6w][@seg_sfr2q9rx197f198f][@seg_mpzas54z2etdnver]', '## RoveDock RD-200 Docking Station 설치 및 운영 매뉴얼 개요

RoveDock RD-200 Docking Station Installation and Operation Manual은 Quillon Mobility Co., Ltd.가 2026년 5월에 발행한 에디션 1.2의 설명서이다.[@seg_6jgrdgfyh1xa9gyx] 이 매뉴얼은 RD-200(6베이)과 RD-200X(10베이) 두 모델을 다루며, 두 모델은 하나의 컨트롤러, 하나의 설치 절차, 하나의 오류 코드 세트를 공유한다.[@seg_6jgrdgfyh1xa9gyx] 사이트 플래너, 설치자, 운영 직원 세 그룹의 독자를 위해 작성되었으며, 다른 작업에 앞서 안전 장을 먼저 읽어야 한다.[@seg_bsf6km87wrrn8y6w] Caution 표시는 장비 손상이나 부상 가능성이 있는 단계를, Note 표시는 유용하지만 필수는 아닌 배경 정보를 나타낸다.[@seg_bsf6km87wrrn8y6w]

### 용어 정의

매뉴얼 전체에서 다음 용어가 정의된 의미로 사용된다.[@seg_9pfm4evg6ce7x9rd]

- **[[Rated Dock Interval (RDI)]]**: 스쿠터가 렌탈되지 않고 한 베이에 잠긴 채로 있을 수 있는 최대 시간으로, 도크가 이를 방치된 것으로 보고한다. 두 모델 모두 72시간이며, 운영 센터에서 단축할 수 있지만 연장할 수는 없다.[@seg_sfr2q9rx197f198f]
- **[[Dock controller]]**: 베이스 캐비닛 내부의 컴퓨터로, 베이의 잠금 및 해제, 충전 온/오프 전환, 모바일 네트워크를 통한 운영 센터 보고를 담당한다.[@seg_f12bzw976zege66n]
- **[[Return confirmation]]**: 스쿠터가 베이에 잠길 때 도크가 보내는 메시지이다. 반환 확인이 수신되어야만 렌탈이 종료된다.[@seg_mpzas54z2etdnver]

### 안전

도크는 220V 전원에 연결되며, 전원 구획은 면허를 가진 전기 기술자만 열 수 있다. 번개 기호가 표시된 덮개를 열기 전에 아이솔레이터에서 전원을 차단하고 잠가야 한다. 베이 접점은 스쿠터가 베이에 잠겨 있는 동안에만 저전압을 전달한다.[@seg_3q8fqak89rj0kdf2] 잠금 조는 최대 400뉴턴의 힘으로 닫히며, 베이 표시등이 흰색으로 점멸(조가 움직이려 함을 의미)할 때 손가락을 멀리해야 한다. 잠금 조를 수동으로 강제로 열지 말고 운영 센터의 해제 명령이나 서비스 키를 사용해야 한다.[@seg_cyadsf3vhhkv33sf] 도크는 보도나 광장에 설치되므로, 작업 구역을 도크에서 최소 1m 떨어진 장벽으로 차단하고, 최소 1.5m의 보행 통로를 확보하며, 통로에 도구를 두지 않아야 한다.[@seg_rc4bmwc8qnqzd2qr] 비, 초속 15m 이상의 바람, 또는 땅이 얼었을 때는 도크를 설치하거나 서비스하지 않는다. 캐비닛 실링은 비 속에서의 작동에는 적합하지만 비 속에서 열기에는 적합하지 않다.[@seg_jbe1h1vf7f5gkx3y]

### 기술 사양

주요 사양은 다음과 같다(20°C 주변 온도 기준).[@seg_tp64nbfnc8t3kv25]

| Parameter | RD-200 | RD-200X |
|---|---|---|
| 베이 수 (개) | 6 | 10 [@seg_tp64nbfnc8t3kv25] |
| 공급 전압 (V AC) | 220 | 220 [@seg_tp64nbfnc8t3kv25] |
| 베이당 충전 전력 (W) [a] | 350 | 450 [@seg_tp64nbfnc8t3kv25] |
| 대기 전력 (W) | 18 | 24 [@seg_tp64nbfnc8t3kv25] |
| 캐노피 제외 중량 (kg) | 86 | 132 [@seg_tp64nbfnc8t3kv25] |
| 설치 면적 (m) | 2.4 x 0.8 | 3.9 x 0.8 [@seg_tp64nbfnc8t3kv25] |
| 작동 온도 (°C) [b] | -20 ~ 45 | -20 ~ 45 [@seg_tp64nbfnc8t3kv25] |

[a] 16A 공급 시 4개 이상의 베이가 동시에 충전되면 베이당 충전 전력이 200W로 떨어진다.[@seg_tp64nbfnc8t3kv25]
[b] 0°C 미만에서는 도크가 충전 전에 각 스쿠터 배터리를 예열하여 충전 시간이 최대 25분 추가된다.[@seg_tp64nbfnc8t3kv25]

모든 금속 부품은 아연 도금 강철에 분체 코팅 처리되었고, 캐노피는 폴리카보네이트이며, 베이스 캐비닛은 보호 등급 IP55이다.[@seg_tp64nbfnc8t3kv25]

### 사이트 요구사항

설치 면적은 4장의 사양을 기준으로 계획하며, 베이 앞에 0.6m의 공간을 추가하여 라이더가 스쿠터를 밀어 넣고 뺄 수 있도록 하고, 도크와 건물, 연석, 가로 시설물 사이에 최소 1.5m의 보행 통로를 확보해야 한다.[@seg_1qkd25xvfbsf5akd] 도크는 최소 150mm 두께의 콘크리트에 8개의 볼트로 고정된다. 모래 위의 포장 슬래브는 충분히 강하지 않으며, 슬래브로 포장된 부지인 경우 설치 면적 크기의 콘크리트 패드를 먼저 깔고 7일간 양생해야 한다. 지면 경사는 도크 길이 방향으로 3% 이하, 가로 방향으로 2% 이하이어야 한다.[@seg_3ssnemhmed7d0k44] 각 도크는 16A 또는 32A 차단기와 누전 차단기로 보호되는 자체 220V 회로가 필요하다. 16A 공급은 RD-200에 충분하며, RD-200X는 32A 공급을 사용해야 하며, 그렇지 않으면 4장의 각주 [a]에 설명된 대로 베이당 충전 전력이 감소한다. 공급 케이블은 콘크리트 패드 아래 덕트에 배선하고, 베이스 캐비닛 내부에 1m의 케이블을 코일 형태로 남겨둔다.[@seg_b7amz6ydnm3fkygv] 도크 컨트롤러는 캐비닛에서 최소 2바의 모바일 네트워크 커버리지가 필요하며, 콘크리트 패드를 깔기 전에 동일한 네트워크의 전화기로 현장 커버리지를 테스트해야 한다. 운영 센터에 보고할 수 없는 도크도 스쿠터를 잠그고 충전할 수 있지만, 렌탈은 종료할 수 없다.[@seg_j5z9nh9dcfdg1v46] 도크는 가로 시설물이므로 설치 전에 지방 당국의 허가가 필요하다. Garam City에서는 보행자 횡단보도 3m 이내, 버스 정류장 플랫폼 5m 이내, 점자 블록 위, 지하철역 출입구 3m 이내 등 스쿠터 주차를 금지하는 구역에 도크를 설치할 수 없다. 일부 지역구는 자체 규칙을 정하므로 부지 선정 전에 도시 규칙과 함께 지역구 규칙도 확인해야 한다.[@seg_24sy0ad07af2jnrq] 라이더가 목적지에 도착하기 전에 도크를 볼 수 있는 위치에 배치해야 한다. 도크 파일럿 조사에 따르면 도크가 라이더의 경로상에 있을 때 주로 이동 경로가 변경된다.[@seg_3g0zsehh4jhn1rss]

### 설치

도크는 베이스 캐비닛, 베이 레일, 캐노피의 세 상자로 배송된다. 배송 전에 상자의 손상을 확인하고, 베이스 캐비닛은 상단의 두 개의 리프팅 아이와 최소 200kg 정격의 리프팅 장치로만 들어야 한다. 설치 전에 베이 레일에서 운송 잠금 장치(레일 왼쪽 끝의 빨간색 브래킷)를 제거해야 한다.[@seg_5d6vgnx45qsckayv] 앵커링 절차는 다음과 같다: 1) 베이스 상자에 포함된 드릴링 템플릿으로 8개의 볼트 구멍 위치를 표시한다. 2) 16mm 드릴로 120mm 깊이로 구멍을 뚫는다. 3) 압축 공기로 구멍을 청소하고 포함된 레진 앵커를 채운다. 4) 베이스 캐비닛과 베이 레일을 앵커 위에 놓고 너트를 60뉴턴미터로 조인다. 레진이 양생되는 24시간 동안 도크에 하중을 가하지 않아야 한다.[@seg_ykvt4tpr10ry0mwd] 전기 연결 절차는 다음과 같다: 1) 아이솔레이터에서 전원을 차단하고 잠근다. 2) 공급 케이블을 하단 글랜드를 통해 전원 구획으로 넣는다. 3) 라인, 중성선, 접지를 SUPPLY라고 표시된 터미널 블록에 연결한다. 4) 베이 레일 케이블을 BAYS라고 표시된 소켓에 연결한다. 5) 전원 구획을 닫고 전원을 켠다. 컨트롤러는 2분 이내에 시작되며, 디스플레이에 펌웨어 버전과 READY라는 단어가 표시된다.[@seg_fmmbav4jkkkzwfv9] 캐노피 장착은 네 개의 캐노피 포스트를 베이 레일의 소켓에 끼우고 각각 두 개의 나사로 고정한 후, 캐노피를 포스트 위에 내려놓고 포함된 클립으로 고정한다. 캐노피는 지방 당국이 가로 시설물 지붕을 허용하지 않는 경우 선택 사항이며, 도크는 캐노피 없이도 작동한다.[@seg_vytvm26zesq3qfr1]

### 시운전

디스플레이에 READY가 표시되면 서비스 키로 서비스 메뉴를 열고 타입 플레이트에 있는 도크 번호를 입력한다. 그러면 컨트롤러가 운영 센터에 등록된다.[@seg_dx0m27spkgkqm81t] 운영 센터는 10분 이내에 등록을 확인하며, 확인될 때까지 모든 베이 표시등이 황색으로 점멸한다.[@seg_ba7680kh96b8zjvt] 모든 베이에 테스트 스쿠터를 순서대로 잠가야 하며, 각 베이는 5초 이내에 반환 확인을 보내고 30초 이내에 충전을 시작해야 한다. 결과는 시운전 시트에 기록한다.[@seg_9vq45cv6tzew8982] 표준 48V 스쿠터 배터리(20°C)로 측정한 충전 시간은 다음과 같다.[@seg_z770kbxkcetygxfq]

| 반환 시 배터리 잔량 (%) | RD-200 베이 충전 시간 (분) | RD-200X 베이 충전 시간 (분) |
|---|---|---|
| 10 | 210 | 165 [@seg_z770kbxkcetygxfq] |
| 30 | 160 | 125 [@seg_z770kbxkcetygxfq] |
| 50 | 115 | 90 [@seg_z770kbxkcetygxfq] |
| 70 | 70 | 55 [@seg_z770kbxkcetygxfq] |

### 일일 운영

라이더는 스쿠터를 빈 베이에 조가 닫힐 때까지 밀어 넣는다. 베이 표시등이 파란색으로 바뀌고, 도크가 반환 확인을 보내며, 앱에서 렌탈이 종료된다. 표시등이 빨간색이면 스쿠터가 잠기지 않은 것이므로 빼내어 다시 밀어 넣어야 한다.[@seg_jx2cd4p15g1p0v70] 라이더는 앱으로 스쿠터의 코드를 스캔하면 운영 센터가 도크에 조를 열도록 지시하고, 베이 표시등이 3초간 흰색으로 점멸한 후 조가 열린다. 라이더는 20초 이내에 스쿠터를 빼내야 하며, 이후 조가 다시 닫히고 렌탈이 요금 없이 취소된다.[@seg_kfcwkc0wa34fv6en] 충전은 자동으로 시작되며, 공급 전력이 모든 베이를 최대 전력으로 충전할 수 없을 때 도크는 배터리가 가장 낮은 스쿠터부터 충전한다.[@seg_33531mzkfg14107n] 상태 표시등은 다음과 같다: 꺼짐(베이 비어 있음), 파란색(스쿠터 잠김 및 충전 중), 녹색(스쿠터 잠김 및 완전 충전), 흰색 점멸(조가 움직이려 함), 빨간색(스쿠터 잠기지 않음 또는 베이 고장), 황색 점멸(도크가 운영 센터에 연결되지 않음).[@seg_33531mzkfg14107n] 도크는 15분마다 점유된 베이, 각 스쿠터의 배터리 잔량, 고장을 보고하며, 스쿠터 반환 또는 해제 시, 조가 닫히지 않을 때, 스쿠터가 Rated Dock Interval을 초과할 때 즉시 보고한다.[@seg_q0awbbzm69b7xavp]

### 유지보수

운영 직원은 매주 관리하는 모든 도크에 대해 다음을 점검해야 한다: 1) 베이 접점을 마른 천으로 닦는다. 2) 테스트 스쿠터를 반환 및 해제하여 모든 베이 표시등이 작동하는지 확인한다. 3) 베이 레일과 배수 슬롯에서 쓰레기를 제거한다. 4) 캐노피 클립이 조여져 있는지 확인한다.[@seg_0cdmk3r5cgffaxdq] 3개월마다 기술자는 베이스 캐비닛을 열고 터미널 블록의 변색 여부를 확인하고, 누전 차단기를 테스트하며, 컨트롤러 펌웨어를 업데이트해야 한다. 서비스 키는 캐비닛을 열고 비상시 기술자가 단일 조를 수동으로 열 수 있게 한다. 전원 구획을 열기 전에 3.1절에 설명된 대로 전원을 차단하고 잠가야 한다.[@seg_az57v0ew71mjyst7] 2.2절에 정의된 Rated Dock Interval보다 오래 베이에 잠겨 있는 스쿠터는 운영 센터에 방치된 것으로 보고되며, 베이 표시등이 녹색으로 천천히 점멸하여 직원이 찾을 수 있다. 운영 직원은 보고 후 24시간 이내에 방치된 스쿠터를 수거해야 한다. 방치된 스쿠터는 라이더가 필요한 베이를 점유하며, 모든 베이가 점유된 도크는 라이더를 보도에 주차하도록 보낸다.[@seg_a5z0vvwx8xeyxvpw] 베이에 잠긴 스쿠터는 합법적으로 주차된 것이며, 도크가 금지 구역 가까이 있어도 견인되지 않는다. 도크 옆, 베이 밖에 남겨진 스쿠터는 다른 스쿠터처럼 주차된 것으로 간주되어 지역 규칙에 따라 견인될 수 있다. 이를 방지하기 위해 혼잡한 도크에 충분한 빈 베이를 유지해야 하며, 운영 센터는 도크에 빈 베이가 2개 미만일 때 경고할 수 있다.[@seg_ehs3hk1spec0zntv]

### 문제 해결

대부분의 고장은 빨간색 베이 표시등이나 디스플레이의 오류 코드로 나타난다. 오류 코드는 부록 A에서 찾아 해당 조치를 따른다. 조치로 고장이 해결되지 않으면 운영 센터에 연락하여 타입 플레이트의 도크 번호를 알려야 한다.[@seg_mczphp78d8azqc82] 오류 코드는 다음과 같다.[@seg_816dr7wg6kfz6eyp]

| 코드 | 의미 | 조치 |
|---|---|---|
| E01 | 공급 전압过低 | 차단기와 공급 케이블 확인 [@seg_816dr7wg6kfz6eyp] |
| E04 | 조가 닫히지 않음 | 스쿠터 제거, 조 청소 후 재시도 [@seg_816dr7wg6kfz6eyp] |
| E07 | 충전 접점 고장 | 베이 접점 청소; 재발 시 기술자 호출 [@seg_816dr7wg6kfz6eyp] |
| E12 | 모바일 네트워크 없음 | 커버리지 확인; 컨트롤러 재시작 [@seg_816dr7wg6kfz6eyp] |
| E19 | 스쿠터가 Rated Dock Interval 초과 | 24시간 이내에 스쿠터 수거 [@seg_816dr7wg6kfz6eyp] |

## 사이트 요구사항

- 도크는 가로 시설물이므로 설치 전에 지방 당국의 허가가 필요하다. Garam City에서는 보행자 횡단보도 3m 이내, 버스 정류장 플랫폼 5m 이내, 점자 블록 위, 지하철역 출입구 3m 이내 등 스쿠터 주차를 금지하는 구역에 도크를 설치할 수 없다. 일부 지역구는 자체 규칙을 정하므로 부지 선정 전에 도시 규칙과 함께 지역구 규칙도 확인해야 한다.[@seg_24sy0ad07af2jnrq] 라이더가 목적지에 도착하기 전에 도크를 볼 수 있는 위치에 배치해야 한다. 도크 파일럿 조사에 따르면 도크가 라이더의 경로상에 있을 때 주로 이동 경로가 변경된다.[@seg_3g0zsehh4jhn1rss]

## 시운전

| 반환 시 배터리 잔량 (%) | RD-200 베이 충전 시간 (분) | RD-200X 베이 충전 시간 (분) |
|---|---|---|
| 10 | 210 | 165 [@seg_z770kbxkcetygxfq] |
| 30 | 160 | 125 [@seg_z770kbxkcetygxfq] |
| 50 | 115 | 90 [@seg_z770kbxkcetygxfq] |
| 70 | 70 | 55 [@seg_z770kbxkcetygxfq] |

## 문제 해결

| 코드 | 의미 | 조치 |
|---|---|---|
| E01 | 공급 전압过低 | 차단기와 공급 케이블 확인 [@seg_816dr7wg6kfz6eyp] |
| E04 | 조가 닫히지 않음 | 스쿠터 제거, 조 청소 후 재시도 [@seg_816dr7wg6kfz6eyp] |
| E07 | 충전 접점 고장 | 베이 접점 청소; 재발 시 기술자 호출 [@seg_816dr7wg6kfz6eyp] |
| E12 | 모바일 네트워크 없음 | 커버리지 확인; 컨트롤러 재시작 [@seg_816dr7wg6kfz6eyp] |
| E19 | 스쿠터가 Rated Dock Interval 초과 | 24시간 이내에 스쿠터 수거 [@seg_816dr7wg6kfz6eyp] |

## 원문 그대로 보기

**2.1 Bay**

{{원문:seg_mrgcxccw6vr9v97g}}

**5. Site requirements**

{{원문:seg_gdshhbrykdkf44tx}}

**6. Installation**

{{원문:seg_fwc4c13gh3k24a83}}

**7. Commissioning**

{{원문:seg_7k0y0pvbybd4h2n6}}

**8. Daily operation**

{{원문:seg_ejr79d9a3nz648fe}}

**9. Maintenance**

{{원문:seg_kx9my63bsx6yx0zg}}', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": ["RD-200", "RD-200X", "RoveDock RD-200"], "questions": ["RoveDock RD-200 설치 절차는 무엇인가요", "RD-200과 RD-200X의 차이점은 무엇인가요", "도크 설치를 위한 사이트 요구사항은 무엇인가요", "Rated Dock Interval은 얼마인가요", "도크의 오류 코드와 조치는 무엇인가요", "스쿠터 반환 및 해제 절차는 어떻게 되나요"], "amendments": [], "categories": ["설명서", "도킹 스테이션", "설치 및 운영", "Quillon Mobility"]}', '{seg_6jgrdgfyh1xa9gyx,seg_bsf6km87wrrn8y6w,seg_9pfm4evg6ce7x9rd,seg_mrgcxccw6vr9v97g,seg_sfr2q9rx197f198f,seg_f12bzw976zege66n,seg_mpzas54z2etdnver,seg_3q8fqak89rj0kdf2,seg_cyadsf3vhhkv33sf,seg_rc4bmwc8qnqzd2qr,seg_jbe1h1vf7f5gkx3y,seg_tp64nbfnc8t3kv25,seg_gdshhbrykdkf44tx,seg_1qkd25xvfbsf5akd,seg_3ssnemhmed7d0k44,seg_b7amz6ydnm3fkygv,seg_j5z9nh9dcfdg1v46,seg_24sy0ad07af2jnrq,seg_3g0zsehh4jhn1rss,seg_fwc4c13gh3k24a83,seg_5d6vgnx45qsckayv,seg_ykvt4tpr10ry0mwd,seg_fmmbav4jkkkzwfv9,seg_vytvm26zesq3qfr1,seg_7k0y0pvbybd4h2n6,seg_dx0m27spkgkqm81t,seg_ba7680kh96b8zjvt,seg_9vq45cv6tzew8982,seg_z770kbxkcetygxfq,seg_ejr79d9a3nz648fe,seg_jx2cd4p15g1p0v70,seg_kfcwkc0wa34fv6en,seg_33531mzkfg14107n,seg_q0awbbzm69b7xavp,seg_kx9my63bsx6yx0zg,seg_0cdmk3r5cgffaxdq,seg_az57v0ew71mjyst7,seg_a5z0vvwx8xeyxvpw,seg_ehs3hk1spec0zntv,seg_mczphp78d8azqc82,seg_816dr7wg6kfz6eyp}', '{doc_27xn7gnkemfc8erj}', '{aud_all}', 0, '368a68ecb85ad81cbce0f163d2f3c3806c0e1a1b35077f322b4cbef28fd45896', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 47, "claims": {"dropped": 1, "untrusted": 0, "held_lines": [{"why": "number_not_cited", "line": "- **[[Bay]]**: 도크의 주차 위치 하나로, 잠금 조, 충전 접점, 상태 표시등을 갖춘다. RD-200은 6개, RD-200X는 10개의 베이를 가진다.", "numbers": ["10"]}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 6, "verify": {"ok": 56, "fix": 2, "cite": 0, "drop": 0, "kinds": {"fact": 58}, "failed": false, "checked": 58, "linking": 0, "misread": 2, "problems": {"number": 2}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 17, "completion_tokens": 9189}, "carried": {"lines": 18, "carried": 18}, "patched": 5, "coverage": 1, "evidence": 41, "sections": 13, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [{"why": "RD-200X의 베이 수는 10개이므로 10으로 수정", "line": "- **[[Bay]]**: 도크의 주차 위치 하나로, 잠금 조, 충전 접점, 상태 표시등을 갖춘다. RD-200은 6개, RD-200X는 10개의 베이를 가진다.", "problem": "number", "verdict": "fix"}, {"why": "RD-200X의 베이 수는 10이므로 10으로 수정", "line": "| 베이 수 (개) | 6 | 12  |", "problem": "number", "verdict": "fix"}], "dropped_lines": [], "lead_repaired": false, "thin_sections": 0, "cited_segments": 41, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 3399, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:16:02.714658+00', 'agent', NULL, NULL),
	('rev_vb46tjv1kbhgzdjb', 'art_0w2yszggya9c4fwy', 2, '주차 금지구역', '가람시의 공유 전동킥보드 주차 금지구역은 횡단보도와 그 앞뒤 3미터 이내, 버스정류장 승강장과 그 앞뒤 5미터 이내, 점자블록 위와 지하철역 출입구 앞 3미터 이내로 정해져 있다[@seg_42f6n4mbs6rqnnp8]. 시장은 보행 안전을 위하여 필요하면 추가 장소를 주차 금지구역으로 지정하여 고시할 수 있다[@seg_42f6n4mbs6rqnnp8].', '가람시 공유 전동킥보드 주차 관리 규정(제101호, 2026-03-02 제정)은 "주차 금지구역"을 제3조에 따라 정해진 구역으로 정의한다[@seg_5f4w8hgvfjcfy865].

## 지정 장소
가람시 공유 전동킥보드 주차 관리 규정은 다음 각 호의 장소를 주차 금지구역으로 정한다[@seg_42f6n4mbs6rqnnp8].
- 횡단보도와 그 앞뒤 3미터 이내[@seg_42f6n4mbs6rqnnp8]
- 버스정류장 승강장과 그 앞뒤 5미터 이내[@seg_42f6n4mbs6rqnnp8]
- 점자블록 위와 지하철역 출입구 앞 3미터 이내[@seg_42f6n4mbs6rqnnp8]

시장은 보행 안전을 위하여 필요하면 위 장소 외의 장소를 주차 금지구역으로 지정하여 고시할 수 있다[@seg_42f6n4mbs6rqnnp8].

## 견인 유예시간
가람시 동부구 공유 전동킥보드 주차 운영 세칙(제15호, 2026-11-16 개정)은 동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간을 90분으로 정한다[@seg_6kvvtdvzhwt8hng5]. 다만 구청장이 공고로 지정한 하천 산책로 구간에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다[@seg_6kvvtdvzhwt8hng5].{{개정:am_eg9x0gbt4h4he4ap}}

가람시 공유 전동킥보드 주차 관리 규정은 "견인 유예시간"을 시장이 운영사에 신고 사실을 알린 때부터 견인을 미루는 시간으로 정의한다[@seg_5f4w8hgvfjcfy865].

## 신고 처리
가람시 동부구 공유 전동킥보드 주차 운영 세칙에 따르면, 구청장은 주차 금지구역 신고를 받은 때부터 24시간 이내에 처리 결과를 신고인에게 알려야 한다[@seg_b3czam4ynhvs13eq].{{개정:am_951bkbbap3yw3g11}}

## 자료 간 차이
두 문서는 견인 유예시간의 적용 기준에서 차이가 있다. 가람시 공유 전동킥보드 주차 관리 규정은 견인 유예시간의 시작 시점을 "시장이 운영사에 신고 사실을 알린 때"로 정의한다[@seg_5f4w8hgvfjcfy865]. 반면 가람시 동부구 공유 전동킥보드 주차 운영 세칙은 견인 유예시간을 "동부구 관할 구역의 주차 금지구역에 세워진 기기"에 대해 90분으로 정하면서, 그 시작 시점에 대한 별도 규정을 두지 않는다[@seg_6kvvtdvzhwt8hng5].{{개정:am_6k8kbkvj1c9z6yqb}}', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "conflicts": {"items": [], "segments": ["seg_42f6n4mbs6rqnnp8", "seg_5f4w8hgvfjcfy865", "seg_6kvvtdvzhwt8hng5", "seg_b3czam4ynhvs13eq"], "checked_at": "2026-12-14T05:17:54.231Z"}, "questions": ["주차 금지구역은 어디인가요?", "주차 금지구역에 세워진 킥보드는 바로 견인되나요?", "동부구의 견인 유예시간은 얼마인가요?", "시장이 추가로 주차 금지구역을 지정할 수 있나요?", "하천 산책로 구간의 견인 규칙은 무엇인가요?"], "amendments": [{"id": "am_eg9x0gbt4h4he4ap", "why": "revision", "date": "2026-11-16", "kind": "modified", "label": "제3조(견인 유예시간)", "before": "가람시 동부구 공유 전동킥보드 주차 운영 세칙(제12호, 2026-05-20 제정)은 동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간을 120분으로 정한다[@seg_chs0aeqwc5x464d8]. 다만 구청장이 공고로 지정한 하천 산책로 구간에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다[@seg_chs0aeqwc5x464d8].", "rule_no": "제15호", "version_id": "ver_2hrxfk0bv1qntnsx", "document_id": "doc_t62wj06d0d03jrr3"}, {"id": "am_951bkbbap3yw3g11", "why": "revision", "date": "2026-11-16", "kind": "modified", "label": "제6조(신고의 처리)", "before": "가람시 동부구 공유 전동킥보드 주차 운영 세칙에 따르면, 구청장은 주차 금지구역 신고를 받은 때부터 48시간 이내에 처리 결과를 신고인에게 알려야 한다[@seg_vw5b5ggtt3ef834a].", "rule_no": "제15호", "version_id": "ver_2hrxfk0bv1qntnsx", "document_id": "doc_t62wj06d0d03jrr3"}, {"id": "am_6k8kbkvj1c9z6yqb", "why": "revision", "date": "2026-11-16", "kind": "modified", "label": "제3조(견인 유예시간)", "before": "두 문서는 견인 유예시간의 적용 기준에서 차이가 있다. 가람시 공유 전동킥보드 주차 관리 규정은 견인 유예시간의 시작 시점을 \"시장이 운영사에 신고 사실을 알린 때\"로 정의한다[@seg_5f4w8hgvfjcfy865]. 반면 가람시 동부구 공유 전동킥보드 주차 운영 세칙은 견인 유예시간을 \"동부구 관할 구역의 주차 금지구역에 세워진 기기\"에 대해 120분으로 정하면서, 그 시작 시점에 대한 별도 규정을 두지 않는다[@seg_chs0aeqwc5x464d8].", "rule_no": "제15호", "version_id": "ver_2hrxfk0bv1qntnsx", "document_id": "doc_t62wj06d0d03jrr3"}], "categories": ["교통", "공유 전동킥보드", "주차 규정"]}', '{seg_6kvvtdvzhwt8hng5,seg_b3czam4ynhvs13eq,seg_5f4w8hgvfjcfy865,seg_42f6n4mbs6rqnnp8}', '{doc_t62wj06d0d03jrr3,doc_wczd37v135x5wbd3}', '{aud_all}', 0, '21d4b7ab747c0f608d3039219680447cd981878afbcbcf16fc965c166d9782fb', 'source_revision', '원문 개정 반영: 가람시 동부구 공유 전동킥보드 주차 운영 세칙 제3조(견인 유예시간) 수정, 가람시 동부구 공유 전동킥보드 주차 운영 세칙 제6조(신고의 처리) 수정 (절 3개 고침, 첫 문단 고침)', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "amend", "amend": {"kept": 0, "changes": 2, "deleted": 0, "ignored": 0, "version": "2026-12-08.5", "inserted": 0, "replaced": 3, "unsupported": 0}, "model": "deepseek/deepseek-v4-flash", "units": 10, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 3, "fix": 1, "cite": 0, "drop": 0, "kinds": {"fact": 3, "synthesis": 1}, "failed": false, "checked": 4, "linking": 0, "misread": 1, "problems": {"subject": 1}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 840}, "patched": 0, "coverage": 1, "evidence": 4, "sections": 4, "line_gaps": [], "amendments": 3, "detail_links": 0, "verify_notes": [{"why": "원문은 ''개정''이지 ''제정''이 아님.", "line": "가람시 동부구 공유 전동킥보드 주차 운영 세칙(제15호, 2026-11-16 제정)은 동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간을 90분으로 정한다. 다만 구청장이 공고로 지정한 하천 산책로 구간에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.", "problem": "subject", "verdict": "fix"}], "dropped_lines": [], "lead_repaired": false, "thin_sections": 1, "cited_segments": 4, "prompt_version": "2026-12-13.1", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 345, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:17:53.696563+00', 'agent', NULL, NULL),
	('rev_ymzgrdm37jf6n6fd', 'art_w4asn8bwgvveg5e0', 2, '가람시 동부구 공유 전동킥보드 주차 운영 세칙', '가람시 동부구가 2026년 6월 1일 시행한 공유 전동킥보드 주차 운영 세칙이다. 동부구 관할 구역에만 적용되며, 상위 규정인 「가람시 공유 전동킥보드 주차 관리 규정」과 다르게 정한 사항은 이 세칙이 우선한다. 견인 유예시간과 신고 처리 절차를 규정한다.[@seg_gpjqsexhwv0ggdj2][@seg_6kvvtdvzhwt8hng5][@seg_b3czam4ynhvs13eq]', '## 머리말 및 제정 정보

이 세칙은 가람시 동부구 세칙 제12호로 2026년 5월 20일에 제정되었으며, 2026년 12월 1일부터 시행되는 개정 세칙이다.[@seg_fafadhk391bkjqmt][@seg_bryhttdmghn6kerc] 이 문서는 실재하지 않는 가상의 세칙이다.{{개정:am_yt9dan1y3z6ex0e5}}[@seg_fafadhk391bkjqmt]

- 이 세칙은 2026년 11월 16일자 부칙 <제15호>로 개정되었다.{{신설:am_n6tn84d9510tn705}}[@seg_bryhttdmghn6kerc]

## 목적

이 세칙은 「가람시 공유 전동킥보드 주차 관리 규정」을 동부구 관할 구역에서 시행하는 데 필요한 사항을 정하는 것을 목적으로 한다.[@seg_wh4tsja2fnsyg30a]

## 적용 범위

이 세칙은 동부구 관할 구역에만 적용된다.[@seg_gpjqsexhwv0ggdj2] 동부구 관할 구역에서 이 세칙과 「가람시 공유 전동킥보드 주차 관리 규정」이 같은 사항을 다르게 정한 때에는 이 세칙을 따른다.[@seg_gpjqsexhwv0ggdj2]

## 견인 유예시간

동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 90분[@seg_6kvvtdvzhwt8hng5](2026-11-16 개정 전에는 120분[@seg_chs0aeqwc5x464d8])이다. 다만 구청장이 공고로 지정한 하천 산책로 구간에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.{{개정:am_sz1vqycfkkndxp7x}}[@seg_6kvvtdvzhwt8hng5]

## 전용 주차구역

구청장은 지하철역 출입구에서 50미터 안쪽에 공유 전동킥보드 전용 주차구역을 둘 수 있다.[@seg_z5yyk3bp0734n02h] 전용 주차구역에 바르게 세운 기기는 견인하지 아니한다.[@seg_z5yyk3bp0734n02h]

## 견인 대행

동부구 관할 구역의 견인은 구청장이 지정한 [[견인 대행업체]]가 한다.[@seg_71hpy1d4t0aqggwj] 동부구에서 견인한 공유 전동킥보드의 견인료는 1건에 25,000원이다.[@seg_71hpy1d4t0aqggwj]

## 신고의 처리

구청장은 주차 금지구역 신고를 받은 때부터 24시간[@seg_b3czam4ynhvs13eq](2026-11-16 개정 전에는 48시간[@seg_vw5b5ggtt3ef834a]) 이내에 처리 결과를 신고인에게 알려야 한다.{{개정:am_spxp8f27qmtyk0h1}}

## 원문 그대로 보기

**부칙 1**

{{원문:seg_th89w3a7dq36w7ch}}', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "earlier": ["seg_vw5b5ggtt3ef834a", "seg_chs0aeqwc5x464d8"], "questions": ["가람시 동부구 공유 전동킥보드 견인 유예시간은 얼마인가?", "동부구에서 공유 전동킥보드 견인료는 얼마인가?", "동부구 공유 전동킥보드 전용 주차구역은 어디에 설치되나?", "주차 금지구역 신고는 얼마 안에 처리되나?", "동부구 세칙과 가람시 규정이 다를 때는 무엇을 따르나?"], "amendments": [{"id": "am_yt9dan1y3z6ex0e5", "why": "revision", "date": "2026-11-16", "kind": "modified", "label": "머리말", "before": "이 세칙은 가람시 동부구 세칙 제12호로 2026년 5월 20일에 제정되었으며, 2026년 6월 1일부터 시행된다.[@seg_jypcj5p8wxntyn78][@seg_th89w3a7dq36w7ch] 이 문서는 실재하지 않는 가상의 세칙이다.[@seg_jypcj5p8wxntyn78]", "rule_no": "제15호", "version_id": "ver_2hrxfk0bv1qntnsx", "document_id": "doc_t62wj06d0d03jrr3"}, {"id": "am_n6tn84d9510tn705", "why": "revision", "date": "2026-11-16", "kind": "added", "label": "부칙 <제15호, 2026. 11. 16.>", "rule_no": "제15호", "version_id": "ver_2hrxfk0bv1qntnsx", "document_id": "doc_t62wj06d0d03jrr3"}, {"id": "am_sz1vqycfkkndxp7x", "why": "revision", "date": "2026-11-16", "kind": "modified", "label": "제3조(견인 유예시간)", "before": "동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 120분이다.[@seg_chs0aeqwc5x464d8] 다만 구청장이 공고로 지정한 하천 산책로 구간에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.[@seg_chs0aeqwc5x464d8]", "rule_no": "제15호", "version_id": "ver_2hrxfk0bv1qntnsx", "document_id": "doc_t62wj06d0d03jrr3"}, {"id": "am_spxp8f27qmtyk0h1", "why": "revision", "date": "2026-11-16", "kind": "modified", "label": "제6조(신고의 처리)", "before": "구청장은 주차 금지구역 신고를 받은 때부터 48시간 이내에 처리 결과를 신고인에게 알려야 한다.[@seg_vw5b5ggtt3ef834a]", "rule_no": "제15호", "version_id": "ver_2hrxfk0bv1qntnsx", "document_id": "doc_t62wj06d0d03jrr3"}], "categories": ["규정", "가람시 동부구", "공유 전동킥보드", "주차 관리"]}', '{seg_fafadhk391bkjqmt,seg_wh4tsja2fnsyg30a,seg_gpjqsexhwv0ggdj2,seg_6kvvtdvzhwt8hng5,seg_z5yyk3bp0734n02h,seg_71hpy1d4t0aqggwj,seg_b3czam4ynhvs13eq,seg_th89w3a7dq36w7ch,seg_bryhttdmghn6kerc,seg_vw5b5ggtt3ef834a,seg_chs0aeqwc5x464d8}', '{doc_t62wj06d0d03jrr3}', '{aud_all}', 0, 'a923412aefe2485168094498f125fd2eb2679d3973a6797b16b8945dc3614e49', 'source_revision', '원문 개정 반영: 머리말 수정, 제3조(견인 유예시간) 수정, 제6조(신고의 처리) 수정, 부칙 <제15호, 2026. 11. 16.> 신설 (‘원문 그대로 보기’ 절 추가, 절 3개 고침, 원문 인용 1개 추가, 첫 문단 고침)', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "amend", "amend": {"kept": 0, "changes": 4, "deleted": 0, "ignored": 0, "version": "2026-12-08.5", "inserted": 0, "replaced": 3, "unsupported": 0}, "model": "deepseek/deepseek-v4-flash", "units": 8, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 1, "verify": {"ok": 3, "fix": 2, "cite": 0, "drop": 0, "kinds": {"fact": 5}, "failed": false, "checked": 5, "linking": 0, "misread": 1, "problems": {"time": 1, "not_stated": 1}, "unquoted": 0, "unverified": 0, "unsupported": 1, "cites_unquoted": 2, "completion_tokens": 1107}, "carried": {"lines": 12, "carried": 12}, "patched": 1, "coverage": 1, "evidence": 11, "sections": 7, "line_gaps": [], "amendments": 4, "detail_links": 0, "verify_notes": [{"why": "전용 주차구역, 견인 대행은 원문에 없음", "line": "가람시 동부구가 2026년 6월 1일 시행한 공유 전동킥보드 주차 운영 세칙이다. 동부구 관할 구역에만 적용되며, 상위 규정인 「가람시 공유 전동킥보드 주차 관리 규정」과 다르게 정한 사항은 이 세칙이 우선한다. 견인 유예시간, 전용 주차구역, 견인 대행 및 신고 처리 절차를 규정한다.", "problem": "not_stated", "verdict": "fix"}, {"why": "시행일은 개정 세칙의 시행일인 12월 1일", "line": "이 세칙은 가람시 동부구 세칙 제12호로 2026년 5월 20일에 제정되었으며, 2026년 12월 1일부터 시행된다. 이 문서는 실재하지 않는 가상의 세칙이다.", "problem": "time", "verdict": "fix"}], "dropped_lines": [], "lead_repaired": false, "thin_sections": 2, "cited_segments": 11, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 597, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:17:55.418117+00', 'agent', NULL, NULL),
	('rev_67j212pefr7yy4xa', 'art_0w2yszggya9c4fwy', 1, '주차 금지구역', '가람시의 공유 전동킥보드 주차 금지구역은 횡단보도와 그 앞뒤 3미터 이내, 버스정류장 승강장과 그 앞뒤 5미터 이내, 점자블록 위와 지하철역 출입구 앞 3미터 이내로 정해져 있다[@seg_42f6n4mbs6rqnnp8]. 시장은 보행 안전을 위하여 필요하면 추가 장소를 주차 금지구역으로 지정하여 고시할 수 있다[@seg_42f6n4mbs6rqnnp8]. 동부구 관할 구역에서는 주차 금지구역에 세워진 기기에 대해 120분의 견인 유예시간이 적용되나, 구청장이 공고로 지정한 하천 산책로 구간에서는 유예시간 없이 즉시 견인된다[@seg_chs0aeqwc5x464d8].', '가람시 공유 전동킥보드 주차 관리 규정(제101호, 2026-03-02 제정)은 "주차 금지구역"을 제3조에 따라 정해진 구역으로 정의한다[@seg_5f4w8hgvfjcfy865].

## 지정 장소
가람시 공유 전동킥보드 주차 관리 규정은 다음 각 호의 장소를 주차 금지구역으로 정한다[@seg_42f6n4mbs6rqnnp8].
- 횡단보도와 그 앞뒤 3미터 이내[@seg_42f6n4mbs6rqnnp8]
- 버스정류장 승강장과 그 앞뒤 5미터 이내[@seg_42f6n4mbs6rqnnp8]
- 점자블록 위와 지하철역 출입구 앞 3미터 이내[@seg_42f6n4mbs6rqnnp8]

시장은 보행 안전을 위하여 필요하면 위 장소 외의 장소를 주차 금지구역으로 지정하여 고시할 수 있다[@seg_42f6n4mbs6rqnnp8].

## 견인 유예시간
가람시 동부구 공유 전동킥보드 주차 운영 세칙(제12호, 2026-05-20 제정)은 동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간을 120분으로 정한다[@seg_chs0aeqwc5x464d8]. 다만 구청장이 공고로 지정한 하천 산책로 구간에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다[@seg_chs0aeqwc5x464d8].

가람시 공유 전동킥보드 주차 관리 규정은 "견인 유예시간"을 시장이 운영사에 신고 사실을 알린 때부터 견인을 미루는 시간으로 정의한다[@seg_5f4w8hgvfjcfy865].

## 신고 처리
가람시 동부구 공유 전동킥보드 주차 운영 세칙에 따르면, 구청장은 주차 금지구역 신고를 받은 때부터 48시간 이내에 처리 결과를 신고인에게 알려야 한다[@seg_vw5b5ggtt3ef834a].

## 자료 간 차이
두 문서는 견인 유예시간의 적용 기준에서 차이가 있다. 가람시 공유 전동킥보드 주차 관리 규정은 견인 유예시간의 시작 시점을 "시장이 운영사에 신고 사실을 알린 때"로 정의한다[@seg_5f4w8hgvfjcfy865]. 반면 가람시 동부구 공유 전동킥보드 주차 운영 세칙은 견인 유예시간을 "동부구 관할 구역의 주차 금지구역에 세워진 기기"에 대해 120분으로 정하면서, 그 시작 시점에 대한 별도 규정을 두지 않는다[@seg_chs0aeqwc5x464d8].', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "conflicts": {"items": [], "segments": ["seg_42f6n4mbs6rqnnp8", "seg_5f4w8hgvfjcfy865", "seg_chs0aeqwc5x464d8", "seg_vw5b5ggtt3ef834a"], "checked_at": "2026-12-14T05:16:54.415Z"}, "questions": ["주차 금지구역은 어디인가요?", "주차 금지구역에 세워진 킥보드는 바로 견인되나요?", "동부구의 견인 유예시간은 얼마인가요?", "시장이 추가로 주차 금지구역을 지정할 수 있나요?", "하천 산책로 구간의 견인 규칙은 무엇인가요?"], "amendments": [], "categories": ["교통", "공유 전동킥보드", "주차 규정"]}', '{seg_chs0aeqwc5x464d8,seg_vw5b5ggtt3ef834a,seg_5f4w8hgvfjcfy865,seg_42f6n4mbs6rqnnp8}', '{doc_t62wj06d0d03jrr3,doc_wczd37v135x5wbd3}', '{aud_all}', 0, '439f126a816579ff386c66f40c8837c4ec5193e2abb541f4dfc653a2f494a982', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 10, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "folded": ["정의"], "quoted": 0, "verify": {"ok": 11, "fix": 0, "cite": 0, "drop": 0, "kinds": {"fact": 10, "synthesis": 1}, "failed": false, "checked": 11, "linking": 0, "misread": 0, "problems": {}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 1532}, "patched": 0, "coverage": 1, "evidence": 4, "sections": 5, "line_gaps": [], "amendments": 0, "folded_into": [""], "detail_links": 0, "verify_notes": [], "dropped_lines": [], "lead_repaired": false, "thin_sections": 2, "cited_segments": 4, "prompt_version": "2026-12-13.1", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 333, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:16:53.427131+00', 'agent', NULL, NULL),
	('rev_jmrq6xsbpy47kbkq', 'art_fg190tjth9h3ajn6', 1, '퀼론모빌리티', '퀼론모빌리티: 투자의견 중립, 목표주가 39,000원 요약 (서린투자리서치, 2026-05-07)[@seg_6chzdw5v7r7dgwhc]', '## 관련 원문

- 가람 모빌리티 소식 제2호 거치대 설치 계획 (가람시 교통정책과, 2026-06-30)[@seg_wgy927ez2293eg56]', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "conflicts": {"items": [], "segments": ["seg_6chzdw5v7r7dgwhc", "seg_wgy927ez2293eg56"], "checked_at": "2026-12-14T05:17:19.275Z"}, "questions": ["퀼론모빌리티의 투자의견과 목표주가는 무엇인가", "퀼론모빌리티가 거치대를 설치하는 장소와 시기는 언제인가", "퀼론모빌리티의 실적 부담 요인은 무엇인가"], "amendments": [], "categories": ["기업", "가람시", "공유 모빌리티"]}', '{seg_6chzdw5v7r7dgwhc,seg_wgy927ez2293eg56}', '{doc_6zwh6kga778cg85m,doc_bez6fy5a3944bp5f}', '{aud_all}', 0, 'c6d384e5aeba0fd89c957ece94eab19560bd2b6cd63f8b7cdfd4bc180fca20d3', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 1, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 2, "verify": {"ok": 3, "fix": 0, "cite": 0, "drop": 0, "kinds": {"fact": 2, "opinion": 1}, "failed": false, "checked": 3, "linking": 0, "misread": 0, "problems": {}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 475}, "patched": 0, "coverage": 1, "evidence": 2, "sections": 0, "line_gaps": [], "amendments": 0, "detail_links": 0, "lead_settled": {"left": 0, "fromBody": 1, "fromLead": 0}, "verify_notes": [], "dropped_lines": [{"why": "number", "line": "서린투자리서치는 2026년 5월 7일 기준 보고서에서 퀼론모빌리티에 대한 투자의견을 중립으로 제시하고, 12개월 목표주가를 39,000원으로 정했다. 동 보고서는 퀼론모빌리티가 가람시 공유 전동킥보드 시장의 1위 사업자이지만, 견인 비용이 늘어나는 흐름이 실적의 부담이라고 보았다.", "numbers": ["5"]}, {"why": "number", "line": "가람시 교통정책과가 2026년 6월 30일 발행한 소식지에 따르면, 퀼론모빌리티는 2026년 7월 1일부터 동부구 지하철역 주변에 거치대 RoveDock 40대를 설치한다.", "numbers": ["6"]}], "lead_repaired": false, "thin_sections": 0, "cited_segments": 2, "prompt_version": "2026-12-13.1", "dropped_numbers": 2, "dropped_uncited": 0, "evidence_tokens": 103, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:17:17.544634+00', 'agent', NULL, NULL),
	('rev_dm553kgn181ryz2n', 'art_2wrw9baqcyzj76nh', 1, '견인 유예시간', '견인 유예시간은 주차 금지구역에 세워진 공유 전동킥보드에 대해 시장이 운영사에 신고 사실을 알린 때부터 견인을 미루는 시간이다[@seg_5f4w8hgvfjcfy865]. 가람시 규정은 기본 50분으로 정했으나[@seg_9w9n8e0vcamexqzj], 동부구는 120분을 적용하고[@seg_chs0aeqwc5x464d8] 시는 2026년 9월 중 35분으로 줄이는 개정을 예고했다[@seg_qaq6hygxa3abwdv3].', '견인 유예시간은 [[가람시 공유 전동킥보드 주차 관리 규정]] 제2조에 따라 "시장이 운영사에 신고 사실을 알린 때부터 견인을 미루는 시간"을 말한다[@seg_5f4w8hgvfjcfy865].

## 자료별 내용

[[공유 전동킥보드 관리 실무회의 결과]](2026-06-04)는 2026년 3월부터 5월까지 신고 1,912건 가운데 유예시간 50분 안에 옮겨진 기기가 61%였다는 현황을 밝히고[@seg_1z7wc4h58p0dy4gc], 유예시간이 길어 보행 불편이 오래 이어진다는 민원이 많다고 논의했다[@seg_1z7wc4h58p0dy4gc]. 같은 회의는 규정 제5조의 견인 유예시간을 50분에서 35분으로 줄이는 개정안을 마련하여 2026년 9월 중 공포하기로 결정했다[@seg_qaq6hygxa3abwdv3].

[[퀼론모빌리티: 투자의견 중립, 목표주가 39,000원]](서린투자리서치, 2026-05-07)은 가람시가 견인 유예시간을 줄이거나 보관료를 올리면 비용이 더 늘어날 수 있다고 본다[@seg_dkrmak9qzff7a1x1].

## 자료 간 차이
[[가람시 공유 전동킥보드 주차 관리 규정]]은 견인 유예시간을 50분으로 정하고[@seg_9w9n8e0vcamexqzj], [[가람시 동부구 공유 전동킥보드 주차 운영 세칙]]은 동부구 관할 구역에서 120분으로 정한다[@seg_chs0aeqwc5x464d8]. 두 문서를 견주면 동부구 세칙이 시 규정보다 유예시간을 70분{{계산:120-50}} 더 길게 적용한다.

## 관련 원문

- 가람 모빌리티 소식 제2호 동부구 세칙 시행 (가람시 교통정책과, 2026-06-30)[@seg_20q64xk9zmvy35mj]', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "conflicts": {"items": [{"a": {"quote": "알린 때부터 50분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.", "segment_id": "seg_9w9n8e0vcamexqzj"}, "b": {"quote": "동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 120분으로 한다.", "segment_id": "seg_chs0aeqwc5x464d8"}, "topic": "견인 유예시간"}], "segments": ["seg_1z7wc4h58p0dy4gc", "seg_20q64xk9zmvy35mj", "seg_5f4w8hgvfjcfy865", "seg_9w9n8e0vcamexqzj", "seg_chs0aeqwc5x464d8", "seg_dkrmak9qzff7a1x1", "seg_qaq6hygxa3abwdv3"], "checked_at": "2026-12-14T05:17:21.677Z"}, "questions": ["견인 유예시간이 무엇인가요", "가람시 견인 유예시간은 몇 분인가요", "동부구 견인 유예시간은 몇 분인가요", "견인 유예시간이 변경되나요"], "amendments": [], "categories": ["공유 전동킥보드", "가람시 교통 정책", "주차 관리"]}', '{seg_dkrmak9qzff7a1x1,seg_20q64xk9zmvy35mj,seg_1z7wc4h58p0dy4gc,seg_qaq6hygxa3abwdv3,seg_chs0aeqwc5x464d8,seg_5f4w8hgvfjcfy865,seg_9w9n8e0vcamexqzj}', '{doc_6zwh6kga778cg85m,doc_bez6fy5a3944bp5f,doc_d7a0rk85tpvdzgxz,doc_t62wj06d0d03jrr3,doc_wczd37v135x5wbd3}', '{aud_all,aud_p6xs03hqnywwgf8r}', 0, '2ff8acc8194ee3f8000e10e876e5b5e807a3166b6f21348d1344a228edd1773c', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 5, "claims": {"dropped": 2, "untrusted": 0, "held_lines": [{"why": "number_not_cited", "line": "[[가람시 공유 전동킥보드 주차 관리 규정]](2026-04-01 시행) 제5조는 주차 금지구역에 세워진 기기에 대해 신고가 접수되면 시장이 운영사에 알리고, 알린 때부터 50분이 지나도 기기가 옮겨지지 않으면 견인할 수 있다고 정한다. 다만 같은 조 제2항은 일부 장소(제3조제1항제1호 및 제2호)에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다고 규", "numbers": ["04", "01"]}, {"why": "number_not_cited", "line": "[[가람시 동부구 공유 전동킥보드 주차 운영 세칙]](2026-06-01 시행) 제3조는 동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간을 120분으로 정한다. 같은 조 제2항은 구청장이 공고로 지정한 하천 산책로 구간에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다고 규정한다.", "numbers": ["06", "01"]}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "folded": ["정의"], "quoted": 1, "verify": {"ok": 5, "fix": 2, "cite": 0, "drop": 0, "kinds": {"fact": 4, "opinion": 1, "synthesis": 2}, "failed": false, "checked": 7, "linking": 0, "misread": 2, "problems": {"number": 2}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 1436}, "patched": 1, "coverage": 1, "evidence": 7, "sections": 3, "line_gaps": [], "amendments": 0, "folded_into": [""], "detail_links": 0, "verify_notes": [{"why": "코드 대조에서 04, 01을 찾지 못했으나 줄 자체는 근거에 맞으므로 숫자만 제거", "line": "[[가람시 공유 전동킥보드 주차 관리 규정]](2026-04-01 시행) 제5조는 주차 금지구역에 세워진 기기에 대해 신고가 접수되면 시장이 운영사에 알리고, 알린 때부터 50분이 지나도 기기가 옮겨지지 않으면 견인할 수 있다고 정한다. 다만 같은 조 제2항은 일부 장소(제3조제1항제1", "problem": "number", "verdict": "fix"}, {"why": "코드 대조에서 06, 01을 찾지 못했으나 줄 자체는 근거에 맞으므로 숫자만 제거", "line": "[[가람시 동부구 공유 전동킥보드 주차 운영 세칙]](2026-06-01 시행) 제3조는 동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간을 120분으로 정한다. 같은 조 제2항은 구청장이 공고로 지정한 하천 산책로 구간에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다", "problem": "number", "verdict": "fix"}], "dropped_lines": [], "lead_repaired": false, "thin_sections": 1, "cited_segments": 7, "prompt_version": "2026-12-13.1", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 658, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:17:10.459214+00', 'agent', NULL, NULL),
	('rev_jsr1nkh053pkf707', 'art_0dptkn3h05q3va95', 1, '견인 유예시간', '견인 유예시간은 주차 금지구역에 세워진 공유 전동킥보드에 대해 신고 접수 후 시장이 운영사에 알린 때부터 견인을 미루는 시간이다[@seg_5f4w8hgvfjcfy865]. 가람시 규정은 기본 50분으로 정하나[@seg_9w9n8e0vcamexqzj], 동부구 세칙은 120분으로 달리 정하고[@seg_20q64xk9zmvy35mj][@seg_chs0aeqwc5x464d8], 특정 구간은 유예시간 없이 즉시 견인할 수 있다[@seg_chs0aeqwc5x464d8][@seg_9w9n8e0vcamexqzj]. 서린투자리서치는 2026년 5월 보고서에서 가람시가 견인 유예시간을 줄이면 비용이 늘어날 수 있다고 보았다[@seg_dkrmak9qzff7a1x1]. (위키 정리: [@seg_20q64xk9zmvy35mj][@seg_chs0aeqwc5x464d8][@seg_5f4w8hgvfjcfy865][@seg_9w9n8e0vcamexqzj]의 내용을 종합함)', '## 자료별 내용

가람 모빌리티 소식 제2호(가람시 교통정책과, 2026-06-30 발행)는 2026년 6월 1일부터 동부구 세칙이 시행되었으며, 동부구 안에서는 견인 유예시간이 120분이고, 동부구 밖에서는 시 규정이 그대로 적용된다고 밝힌다[@seg_20q64xk9zmvy35mj].

서린투자리서치는 2026년 5월 7일 보고서에서 가람시가 견인 유예시간을 줄이면 비용이 더 늘어날 수 있다고 보았다[@seg_dkrmak9qzff7a1x1].

## 자료 간 차이
가람시 규정(제101호)은 견인 유예시간을 50분으로 정하나[@seg_9w9n8e0vcamexqzj], 가람시 동부구 세칙(제12호)은 동부구 관할 구역에 한해 120분으로 정한다[@seg_chs0aeqwc5x464d8]. 두 문서는 적용 구역이 다르므로 충돌하지 않는다. 동부구 밖에서는 시 규정이 그대로 적용된다[@seg_20q64xk9zmvy35mj]. (위키 정리: [@seg_20q64xk9zmvy35mj][@seg_chs0aeqwc5x464d8][@seg_9w9n8e0vcamexqzj]의 내용을 종합함)', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "conflicts": {"items": [{"a": {"quote": "동부구 안에서는 견인 유예시간이 120분이고", "segment_id": "seg_20q64xk9zmvy35mj"}, "b": {"quote": "알린 때부터 50분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.", "segment_id": "seg_9w9n8e0vcamexqzj"}, "topic": "견인 유예시간"}], "segments": ["seg_20q64xk9zmvy35mj", "seg_5f4w8hgvfjcfy865", "seg_9w9n8e0vcamexqzj", "seg_chs0aeqwc5x464d8", "seg_dkrmak9qzff7a1x1"], "checked_at": "2026-12-14T05:17:22.815Z"}, "questions": ["견인 유예시간이란 무엇인가", "가람시의 견인 유예시간은 몇 분인가", "동부구의 견인 유예시간은 몇 분인가", "견인 유예시간이 없는 구간은 어디인가", "서린투자리서치는 견인 유예시간을 어떻게 전망했는가"], "amendments": [], "categories": ["공유 전동킥보드", "가람시 교통 정책", "주차 규정"]}', '{seg_dkrmak9qzff7a1x1,seg_20q64xk9zmvy35mj,seg_chs0aeqwc5x464d8,seg_5f4w8hgvfjcfy865,seg_9w9n8e0vcamexqzj}', '{doc_6zwh6kga778cg85m,doc_bez6fy5a3944bp5f,doc_t62wj06d0d03jrr3,doc_wczd37v135x5wbd3}', '{aud_all}', 0, 'c5b32490c16a9b7346d391e73af1d7f7422be06ebb92c7ab2a6198298ff86967', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 3, "claims": {"dropped": 2, "untrusted": 0, "held_lines": [{"why": "number_not_cited", "line": "가람시 규정(가람시, 제101호, 2026-03-02 제정, 2026-04-01 시행)은 주차 금지구역에 세워진 기기에 대하여 신고가 접수되면 시장이 운영사에 이를 알리고, 알린 때부터 50분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다고 정한다. 다만 제3조제1항제1호 및 제2호의 장소에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.", "numbers": ["04", "01"]}, {"why": "number_not_cited", "line": "가람시 동부구 세칙(가람시 동부구, 제12호, 2026-05-20 제정, 2026-06-01 시행)은 동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간을 120분으로 정한다. 구청장이 공고로 지정한 하천 산책로 구간에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.", "numbers": ["06", "01"]}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "folded": ["정의"], "quoted": 0, "verify": {"ok": 3, "fix": 4, "cite": 0, "drop": 0, "kinds": {"fact": 4, "opinion": 1, "synthesis": 2}, "failed": false, "checked": 7, "linking": 0, "misread": 4, "problems": {"number": 2, "unmarked_synthesis": 2}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 1888}, "patched": 0, "coverage": 1, "evidence": 5, "sections": 3, "line_gaps": [], "amendments": 0, "folded_into": [""], "detail_links": 0, "left_to_lead": 1, "verify_notes": [{"why": "여러 출처를 견주거나 묶은 줄인데 문장의 말로 드러나지 않음", "line": "견인 유예시간은 주차 금지구역에 세워진 공유 전동킥보드에 대해 신고 접수 후 시장이 운영사에 알린 때부터 견인을 미루는 시간이다. 가람시 규정은 기본 50분으로 정하나, 동부구 세칙은 120분으로 달리 정하고, 특정 구간은 유예시간 없이 즉시 견인할 수 있다. 서린투자리서치는 2026년", "problem": "unmarked_synthesis", "verdict": "fix"}, {"why": "달린 근거에서 찾지 못한 숫자 04, 01을 제거", "line": "가람시 규정(가람시, 제101호, 2026-03-02 제정, 2026-04-01 시행)은 주차 금지구역에 세워진 기기에 대하여 신고가 접수되면 시장이 운영사에 이를 알리고, 알린 때부터 50분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다고 정한다. 다만 제3조제1항제1호 및 제2호", "problem": "number", "verdict": "fix"}, {"why": "달린 근거에서 찾지 못한 숫자 06, 01을 제거", "line": "가람시 동부구 세칙(가람시 동부구, 제12호, 2026-05-20 제정, 2026-06-01 시행)은 동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간을 120분으로 정한다. 구청장이 공고로 지정한 하천 산책로 구간에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.", "problem": "number", "verdict": "fix"}, {"why": "여러 출처를 견주거나 묶은 줄인데 문장의 말로 드러나지 않음", "line": "가람시 규정(제101호)은 견인 유예시간을 50분으로 정하나, 가람시 동부구 세칙(제12호)은 동부구 관할 구역에 한해 120분으로 정한다. 두 문서는 적용 구역이 다르므로 충돌하지 않는다. 동부구 밖에서는 시 규정이 그대로 적용된다.", "problem": "unmarked_synthesis", "verdict": "fix"}], "dropped_lines": [], "lead_repaired": false, "thin_sections": 1, "cited_segments": 5, "prompt_version": "2026-12-13.1", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 436, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:17:20.627385+00', 'agent', NULL, NULL),
	('rev_91b1rq5nvfv4x6gq', 'art_wj3cx3gdwtm7j5dg', 1, 'Bay', 'RoveDock RD-200 Docking Station Installation and Operation Manual 2.1 Bay (Quillon Mobility Co., Ltd.)[@seg_mrgcxccw6vr9v97g]', '## 관련 원문

- RoveDock launch in Garam City How RoveDock works (Quillon Mobility, 2026-07-01)[@seg_ff1arbdzeadzx1r5]', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "questions": ["베이의 정의는 무엇인가", "RoveDock 베이에는 어떤 구성 요소가 있는가", "RD-200과 RD-200X의 베이 개수 차이는 무엇인가", "베이에 킥보드를 주차하면 어떤 일이 일어나는가"], "amendments": [], "categories": ["RoveDock", "거치대 구성 요소"]}', '{seg_mrgcxccw6vr9v97g,seg_ff1arbdzeadzx1r5}', '{doc_27xn7gnkemfc8erj,doc_dbd6btdqyrcsvqwy}', '{aud_all}', 0, 'ee5e310e7dca9cc42edfc961135e27d51b8d824a2250d8b5bcc65d8146e3e6e3', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 1, "claims": {"dropped": 1, "untrusted": 0, "held_lines": [{"why": "number_not_cited", "line": "베이는 거치대의 주차 위치 하나이다. 각 베이는 잠금 죠, 충전 접점, 상태 표시등을 갖춘다. RD-200은 6개, RD-200X는 10개의 베이를 가진다.", "numbers": ["10"]}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 2, "verify": {"ok": 2, "fix": 1, "cite": 0, "drop": 2, "kinds": {"fact": 3}, "failed": false, "checked": 5, "linking": 0, "misread": 2, "problems": {"scope": 1, "number": 1, "not_stated": 1}, "unquoted": 0, "unverified": 0, "unsupported": 1, "cites_unquoted": 0, "completion_tokens": 612}, "patched": 0, "coverage": 1, "evidence": 2, "sections": 0, "line_gaps": [], "amendments": 0, "detail_links": 0, "lead_settled": {"left": 0, "fromBody": 1, "fromLead": 0}, "verify_notes": [{"why": "S1은 ''dock''을 말하며 ''RoveDock 거치대''는 적용 범위를 벗어나지 않음", "line": "RoveDock 거치대에서 킥보드 한 대를 주차하는 공간이다. 각 베이는 잠금 죠, 충전 접점, 상태 표시등을 갖춘다. RD-200 모델은 6개, RD-200X 모델은 10개의 베이를 제공한다.", "problem": "scope", "verdict": "fix"}, {"why": "S1에 10이 있으므로 숫자 문제 없음", "line": "베이는 거치대의 주차 위치 하나이다. 각 베이는 잠금 죠, 충전 접점, 상태 표시등을 갖춘다. RD-200은 6개, RD-200X는 10개의 베이를 가진다.", "problem": "number", "verdict": "fix"}, {"why": "근거 번호가 없고 원문에 해당 내용 없음", "line": "두 자료 사이에 내용이 다르거나 충돌하지 않는다.", "problem": "not_stated", "verdict": "drop"}], "dropped_lines": [{"why": "number", "line": "Quillon Mobility Co., Ltd.의 2026년 5월 발행 《RoveDock RD-200 Docking Station Installation and Operation Manual》은 베이의 정의와 구성 요소, 모델별 개수를 위와 같이 밝혔다.", "numbers": ["5"]}, {"why": "number", "line": "Quillon Mobility의 2026년 7월 1일 기준 《RoveDock launch in Garam City》는 베이의 작동 방식을 설명했다. 킥보드를 빈 베이로 밀어 넣으면 죠가 잠기고 대여가 종료된다. 거치대는 다음 이용자를 기다리는 동안 킥보드를 충전한다. 베이에 잠긴 킥보드는 합법적으로 주차된 것이며 견인되지 않는다.", "numbers": ["7", "1"]}], "lead_repaired": false, "thin_sections": 0, "cited_segments": 2, "prompt_version": "2026-12-13.1", "dropped_numbers": 2, "dropped_uncited": 0, "evidence_tokens": 106, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:17:26.755323+00', 'agent', NULL, NULL),
	('rev_bf186p8ffnhsdmzn', 'art_z2jbz2s16bj70644', 1, '공유 전동킥보드', '가람시에서 운영사가 무인 대여 방식으로 빌려주는 최고속도 시속 25킬로미터 이하의 전동킥보드를 말한다[@seg_5f4w8hgvfjcfy865]. 2026년 4월 1일부터 「가람시 공유 전동킥보드 주차 관리 규정」이 시행되어 주차 금지구역과 견인 유예시간이 정해졌고[@seg_340jw7medydxs34p], 동부구에서는 2026년 6월 1일부터 별도 세칙이 시행되었다[@seg_20q64xk9zmvy35mj]. 가람시 시범 지역에 거치대를 설치한 결과 거치대에서 300미터 안에서는 규정에 맞게 주차된 비율이 71.2%에서 88.6%로 올랐다[@seg_8sswt7qv8t8k4f3w].', '## 정의

{{원문:seg_5f4w8hgvfjcfy865}}

## 주차 및 견인 규정

「가람시 공유 전동킥보드 주차 관리 규정」이 2026년 4월 1일부터 시행되었다[@seg_340jw7medydxs34p]. 횡단보도, 버스정류장 승강장, 점자블록 위에는 공유 전동킥보드를 세울 수 없으며, 신고가 들어온 기기는 운영사에 알린 뒤 50분이 지나면 견인될 수 있다[@seg_340jw7medydxs34p].

가람시 동부구에서는 2026년 6월 1일부터 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」이 시행되었다[@seg_20q64xk9zmvy35mj]. 동부구 안에서는 견인 유예시간이 120분이고, 견인료는 1건에 25,000원이다[@seg_20q64xk9zmvy35mj]. 동부구 밖에서는 시 규정이 그대로 적용된다[@seg_20q64xk9zmvy35mj].

- 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」은 2026년 5월 20일에 제정되어 2026년 6월 1일부터 시행되었다[@seg_jypcj5p8wxntyn78].

## 견인 실적

규정 시행 전 시범 운영 기간인 2026년 3월 한 달 동안 견인된 공유 전동킥보드는 1,284건이었으며, 견인 사유의 절반 이상은 버스정류장 승강장 주변 주차였다[@seg_zyschq1gpbt82gra]. 이후 가람시 교통정책과는 2026년 5월 8일자 정정 안내에서 집계 과정에서 같은 기기를 두 번 센 36건이 있어 3월 견인 실적을 1,248건으로 바로잡았다[@seg_x2dbktrnf4khrdad].

2026년 4월부터 6월까지 가람시 전체에서 견인된 공유 전동킥보드는 3,906건이었다[@seg_qmzn0ht8d1bxqy7f].

## 거치대 효과

가람 도시모빌리티 연구실은 2026년 2월 10일 발행한 실무 노트에서 가람시 시범 지역에 거치대 여섯 곳을 설치하기 전과 후를 관찰한 결과를 보고했다[@seg_2sg0f03d5aa3vh7x][@seg_8sswt7qv8t8k4f3w]. 거치대에서 300미터 안에서는 시 규정 초안에 맞게 주차된 비율이 71.2%에서 88.6%로 올랐고, 거치대에서 먼 곳에서는 69.8%에서 71.5%로 거의 변하지 않았다[@seg_8sswt7qv8t8k4f3w]. 거치대는 이동 경로 위에 있을 때 주로 이용자가 이동을 마치는 곳을 바꾼다[@seg_8sswt7qv8t8k4f3w].

## 관련 원문

- 퀼론모빌리티: 투자의견 중립, 목표주가 39,000원 요약 (서린투자리서치, 2026-05-07)[@seg_6chzdw5v7r7dgwhc]
- 하천 산책로 공유 전동킥보드 즉시 견인 구간 지정 공고 1쪽 (가람시 동부구청, 2026-06-15)[@seg_f3bgt17z2728m5tt]', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "conflicts": {"items": [{"a": {"quote": "동부구 안에서는 견인 유예시간이 120분이고", "segment_id": "seg_20q64xk9zmvy35mj"}, "b": {"quote": "신고가 들어온 기기는 운영사에 알린 뒤 50분이 지나면 견인될 수 있습니다.", "segment_id": "seg_340jw7medydxs34p"}, "topic": "견인 유예시간"}], "segments": ["seg_20q64xk9zmvy35mj", "seg_2sg0f03d5aa3vh7x", "seg_340jw7medydxs34p", "seg_5f4w8hgvfjcfy865", "seg_6chzdw5v7r7dgwhc", "seg_8sswt7qv8t8k4f3w", "seg_f3bgt17z2728m5tt", "seg_jypcj5p8wxntyn78", "seg_qmzn0ht8d1bxqy7f", "seg_x2dbktrnf4khrdad", "seg_zyschq1gpbt82gra"], "checked_at": "2026-12-14T05:17:27.490Z"}, "questions": ["공유 전동킥보드의 정의는 무엇인가?", "공유 전동킥보드 주차 규정은 언제 시행되었나?", "동부구의 공유 전동킥보드 주차 세칙은 무엇인가?", "견인 유예시간은 얼마인가?", "거치대 설치 후 주차 준수율이 어떻게 변했나?", "2분기 견인 실적은 얼마인가?"], "amendments": [], "categories": ["교통", "전동킥보드", "가람시", "규정"]}', '{seg_6chzdw5v7r7dgwhc,seg_x2dbktrnf4khrdad,seg_20q64xk9zmvy35mj,seg_qmzn0ht8d1bxqy7f,seg_f3bgt17z2728m5tt,seg_2sg0f03d5aa3vh7x,seg_8sswt7qv8t8k4f3w,seg_jypcj5p8wxntyn78,seg_wh4tsja2fnsyg30a,seg_340jw7medydxs34p,seg_zyschq1gpbt82gra,seg_5f4w8hgvfjcfy865}', '{doc_6zwh6kga778cg85m,doc_7kz8b5wtbpt56hs3,doc_bez6fy5a3944bp5f,doc_hj6egzphyh7xjcq0,doc_s97s779x4b3mngwf,doc_t62wj06d0d03jrr3,doc_w40pbqv1pf3c5k58,doc_wczd37v135x5wbd3}', '{aud_all}', 0, '83ebec461f4cf50a11ba15e8f4f4b22f330ecbc78b04d66c261dbed1abcde8bd', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 8, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 2, "verify": {"ok": 8, "fix": 1, "cite": 0, "drop": 0, "kinds": {"fact": 7, "opinion": 1, "synthesis": 1}, "failed": false, "checked": 9, "linking": 0, "misread": 1, "problems": {"unmarked_synthesis": 1}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 1707}, "patched": 1, "coverage": 1, "evidence": 12, "sections": 4, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [{"why": "여러 출처를 견주거나 묶은 줄이지만 종합임을 문장의 말로 드러내지 않음", "line": "가람시에서 운영사가 무인 대여 방식으로 빌려주는 최고속도 시속 25킬로미터 이하의 전동킥보드를 말한다. 2026년 4월 1일부터 「가람시 공유 전동킥보드 주차 관리 규정」이 시행되어 주차 금지구역과 견인 유예시간이 정해졌고, 동부구에서는 2026년 6월 1일부터 별도 세칙이 시행되었다.", "problem": "unmarked_synthesis", "verdict": "fix"}], "dropped_lines": [{"why": "number", "line": "가람시 동부구청은 2026년 7월 1일부터 물빛천 산책로를 즉시 견인 구간으로 지정하였다.", "numbers": ["7"]}, {"why": "number", "line": "서린투자리서치는 2026년 5월 7일 보고서에서 퀼론모빌리티에 대한 투자의견을 중립, 12개월 목표주가를 39,000원으로 제시했다. 퀼론모빌리티는 가람시 공유 전동킥보드 시장의 1위 사업자이지만, 견인 비용이 늘어나는 흐름이 실적의 부담이라고 보았다.", "numbers": ["7"]}], "lead_repaired": false, "thin_sections": 0, "cited_segments": 11, "prompt_version": "2026-12-13.1", "dropped_numbers": 2, "dropped_uncited": 0, "evidence_tokens": 985, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:17:25.200282+00', 'agent', NULL, NULL),
	('rev_g5b94v7j9rk3maq4', 'art_tqnjzhjmqy0yq762', 1, '가람시 동부구 공유 전동킥보드 주차 운영 세칙/2026-11-16 제15호 개정', '가람시 동부구 공유 전동킥보드 주차 운영 세칙이 2026년 11월 16일 제15호로 개정되어, 견인 유예시간이 120분에서 90분으로 단축되고 주차 금지구역 신고 처리 기한이 48시간에서 24시간으로 줄어들었다[@seg_chs0aeqwc5x464d8][@seg_6kvvtdvzhwt8hng5][@seg_vw5b5ggtt3ef834a][@seg_b3czam4ynhvs13eq]. 또한 개정 경과를 표시하는 문구가 각 조항에 추가되고 머리말의 시행일이 2026년 12월 1일로 변경되었으며, 부칙이 신설되어 같은 날부터 시행된다[@seg_fafadhk391bkjqmt][@seg_6kvvtdvzhwt8hng5][@seg_b3czam4ynhvs13eq][@seg_bryhttdmghn6kerc].', '## 기준·수치·기한·전망이 바뀐 것
견인 유예시간이 90분으로 단축되었다[@seg_6kvvtdvzhwt8hng5]. 주차 금지구역 신고 처리 기한이 24시간으로 단축되었다[@seg_b3czam4ynhvs13eq].

| 구분 | 개정 전 | 개정 후 | 근거 |
|------|---------|---------|------|
| 견인 유예시간 | 120분 | 90분 | [@seg_chs0aeqwc5x464d8][@seg_6kvvtdvzhwt8hng5] |
| 주차 금지구역 신고 처리 기한 | 48시간 | 24시간 | [@seg_vw5b5ggtt3ef834a][@seg_b3czam4ynhvs13eq] |

## 새로 생긴 것
개정 경과를 표시하는 문구가 각 조항에 추가되었다. 제3조 제1항과 제6조에 "<개정 2026. 11. 16.>"가 붙었다[@seg_6kvvtdvzhwt8hng5][@seg_b3czam4ynhvs13eq]. 머리말에 "개정 2026. 11. 16. 가람시 동부구 세칙 제15호"가 추가되었다[@seg_fafadhk391bkjqmt]. 부칙 <제15호, 2026. 11. 16.>이 신설되어 이 세칙은 2026년 12월 1일부터 시행한다고 정했다[@seg_bryhttdmghn6kerc].

머리말의 시행일이 "2026. 6. 1."에서 "2026. 12. 1."로 바뀌었다[@seg_fafadhk391bkjqmt].', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "questions": ["견인 유예시간이 얼마나 줄었나?", "주차 금지구역 신고 처리 기한이 어떻게 바뀌었나?", "개정 세칙은 언제부터 시행되나?", "개정 전과 후의 차이점은 무엇인가?"], "amendments": [], "categories": ["가람시 동부구", "공유 전동킥보드", "주차 운영 세칙", "개정"]}', '{seg_jypcj5p8wxntyn78,seg_fafadhk391bkjqmt,seg_chs0aeqwc5x464d8,seg_6kvvtdvzhwt8hng5,seg_vw5b5ggtt3ef834a,seg_b3czam4ynhvs13eq,seg_bryhttdmghn6kerc}', '{doc_t62wj06d0d03jrr3}', '{aud_all}', 0, '072f5c655244df1dba15f3dd6b15058092eb8cc5dcdd29ddc04fba0909e8f7f5', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 6, "claims": {"dropped": 1, "untrusted": 0, "held_lines": [{"why": "number_not_cited", "line": "가람시 동부구 공유 전동킥보드 주차 운영 세칙이 2026년 11월 16일자 제15호로 개정되어 2026년 12월 1일부터 시행된다. 개정으로 견인 유예시간이 120분에서 90분으로 단축되고, 주차 금지구역 신고 처리 기한이 48시간에서 24시간으로 줄었다. 개정 경과를 표시하는 문구가 추가되었다.", "numbers": ["120", "48"]}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "folded": ["표현만 다듬은 것"], "quoted": 0, "verify": {"ok": 3, "fix": 3, "cite": 0, "drop": 0, "kinds": {"fact": 6}, "failed": false, "checked": 6, "linking": 0, "misread": 3, "problems": {"number": 3}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 1008}, "patched": 0, "coverage": 1, "evidence": 7, "sections": 3, "line_gaps": [], "amendments": 0, "folded_into": ["새로 생긴 것"], "verify_notes": [{"why": "근거에 없는 숫자 120, 48을 사용함", "line": "견인 유예시간이 120분에서 90분으로 단축되었다. 주차 금지구역 신고 처리 기한이 48시간에서 24시간으로 단축되었다.", "problem": "number", "verdict": "fix"}, {"why": "개정 전 값 120분은 S3에, 개정 후 값 90분은 S4에 있음", "line": "| 견인 유예시간 | 120분 | 90분 |  |", "problem": "number", "verdict": "fix"}, {"why": "개정 전 값 48시간은 S5에, 개정 후 값 24시간은 S6에 있음", "line": "| 주차 금지구역 신고 처리 기한 | 48시간 | 24시간 |  |", "problem": "number", "verdict": "fix"}], "dropped_lines": [], "lead_repaired": true, "thin_sections": 1, "cited_segments": 6, "prompt_version": "2026-12-13.1+changes1", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 424, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:17:56.773452+00', 'agent', NULL, NULL),
	('rev_jyzew9dbhsxvhm2c', 'art_85hzvjvhdkm85mh6', 2, '가람 모빌리티 소식 제2호', '가람 모빌리티 소식 제2호는 가람시 교통정책과가 2026년 6월 30일 발행한 가상의 소식지로, 동부구의 공유 전동킥보드 주차 세칙 시행과 물빛천 산책로 즉시 견인 구간 지정 등 지역 교통 정책 변화를 다룬다.[@seg_pwp312meq3hfrvzp][@seg_20q64xk9zmvy35mj][@seg_73pjhhswq19579p5] 또한 2026년 2분기 견인 실적과 퀼론모빌리티의 거치대 설치 계획을 포함하며, 다음 호에서는 설치 이후의 주차 실태를 예고한다.[@seg_qmzn0ht8d1bxqy7f][@seg_wgy927ez2293eg56][@seg_8bj8p0m9heqsxw81]', '## 가람 모빌리티 소식 제2호

가람 모빌리티 소식 제2호는 가람시 교통정책과가 2026년 6월 30일 발행한 소식지이다.[@seg_pwp312meq3hfrvzp] 이 소식지는 KiWi 시연용으로 지어낸 가상 문서이다.[@seg_pwp312meq3hfrvzp]

## 동부구 세칙 시행

2026년 6월 1일부터 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」이 시행되었다.[@seg_20q64xk9zmvy35mj] 동부구 안에서는 견인 유예시간이 120분이고, 견인료는 1건에 25,000원이다.[@seg_20q64xk9zmvy35mj] 동부구 밖에서는 시 규정이 그대로 적용된다.[@seg_20q64xk9zmvy35mj] 한편, 이 세칙은 2026년 11월 16일 개정되어 견인 유예시간이 90분으로 바뀌었다.[@seg_6kvvtdvzhwt8hng5]

## 물빛천 산책로 즉시 견인

동부구는 2026년 7월 1일부터 물빛천 산책로를 즉시 견인 구간으로 지정했다.[@seg_73pjhhswq19579p5] 산책로에 세워진 기기는 유예시간 없이 견인된다.[@seg_73pjhhswq19579p5]

## 2분기 견인 실적

2026년 4월부터 6월까지 가람시 전체에서 견인된 공유 전동킥보드는 3,906건이었다.[@seg_qmzn0ht8d1bxqy7f]

## 거치대 설치 계획

퀼론모빌리티가 2026년 7월 1일부터 동부구 지하철역 주변에 거치대 RoveDock 40대를 설치한다.[@seg_wgy927ez2293eg56]

## 다음 호 예고

제3호에서는 거치대 설치 뒤 달라진 주차 실태를 소개한다.[@seg_8bj8p0m9heqsxw81]', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "questions": ["가람 모빌리티 소식 제2호는 무엇을 다루나요", "동부구 공유 전동킥보드 견인 유예시간은 얼마인가요", "물빛천 산책로에서 전동킥보드를 세우면 어떻게 되나요", "2026년 2분기 가람시 전체 견인 실적은 얼마인가요", "동부구 지하철역 주변에 거치대를 언제 설치하나요", "가람 모빌리티 소식 제3호에서는 무엇을 소개하나요"], "amendments": [], "categories": ["소식지", "가람시 교통정책", "공유 전동킥보드", "동부구"]}', '{seg_pwp312meq3hfrvzp,seg_20q64xk9zmvy35mj,seg_6kvvtdvzhwt8hng5,seg_73pjhhswq19579p5,seg_qmzn0ht8d1bxqy7f,seg_wgy927ez2293eg56,seg_8bj8p0m9heqsxw81}', '{doc_bez6fy5a3944bp5f,doc_t62wj06d0d03jrr3}', '{aud_all}', 0, 'c87f12c0d65fe2ce21cf2cf422bb9db90c18da03c3eb138b4686b78ca3293711', 'update', '관련 자료 변경 반영: ‘동부구 세칙 시행’ 절 고침, 첫 문단 고침', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 6, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 2, "fix": 0, "cite": 0, "drop": 0, "kinds": {"fact": 1, "synthesis": 1}, "failed": false, "checked": 2, "linking": 0, "misread": 0, "problems": {}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 902}, "carried": {"lines": 5, "carried": 5}, "patched": 0, "coverage": 1, "evidence": 7, "sections": 6, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [], "dropped_lines": [], "lead_repaired": true, "thin_sections": 3, "cited_segments": 7, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 351, "carried_sections": 5, "dropped_off_picture": 0}', '2026-12-14 05:17:57.730346+00', 'agent', NULL, NULL),
	('rev_8hybkcwhnj6q473a', 'art_89mctgzr2pbd5kfa', 1, 'Quillon Mobility quarterly figures as of 30 June 2026', '', '## 분기별 실적

| 분기 | 매출 (백만 원) | 라이드 (천 건) | 활성 스쿠터 (대) | 견인 및 보관료 (백만 원) |
|---|---|---|---|---|
| 2025-Q3 | 38,420 | 2,310 | 6,800 | 88.6 [@seg_hxzg5pqmkjpz7852] |
| 2025-Q4 | 36,950 | 2,105 | 6,900 | 94.2 [@seg_hxzg5pqmkjpz7852] |
| 2026-Q1 | 39,880 | 2,402 | 7,150 | 103.4 [@seg_hxzg5pqmkjpz7852] |
| 2026-Q2 | 43,210 | 2,688 | 7,400 | 124.1 [@seg_hxzg5pqmkjpz7852] |', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "questions": ["Quillon Mobility의 2026년 2분기 매출은 얼마인가?", "2025년 4분기 라이드 수는 몇 건인가?", "2026년 1분기 활성 스쿠터는 몇 대인가?", "2025년 3분기 견인 및 보관료는 얼마인가?"], "amendments": [], "categories": ["Quillon Mobility", "분기별 실적", "데이터 표"]}', '{seg_hxzg5pqmkjpz7852}', '{doc_s6vcca1g9k1a5hh7}', '{aud_all}', 0, '970ccd15aaec4e5818610dc99976bda8a7fb0338172d596dc007881177d6046c', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 5, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 6, "fix": 0, "cite": 0, "drop": 0, "kinds": {"fact": 6}, "failed": false, "checked": 6, "linking": 0, "misread": 0, "problems": {}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 649}, "carried": {"lines": 6, "carried": 4}, "patched": 0, "coverage": 1, "evidence": 1, "sections": 1, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [], "dropped_lines": [{"why": "number", "line": "Quillon Mobility의 2026년 6월 30일 기준 분기별 실적 데이터는 다음 표와 같다.", "numbers": ["6"]}], "lead_repaired": false, "thin_sections": 0, "cited_segments": 1, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 1, "dropped_uncited": 0, "evidence_tokens": 117, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:15:08.076819+00', 'agent', NULL, NULL),
	('rev_1dq75r3a4w0axnnt', 'art_d5pkdp0nkcc8y7q6', 1, 'Garam City', 'Garam City는 Quillon Mobility의 RoveDock 도킹 스테이션이 설치되는 도시이며, 공유 전동킥보드 주차 규정을 개정하여 견인 유예 시간을 50분에서 35분으로 단축하고 일일 보관료를 8,000원에서 12,000원으로 인상했다[@seg_1htv0q8rs0myw5h6]. 도크 설치 시에는 시의 주차 규정을 따라야 하며, 일부 구는 별도의 규칙을 정할 수 있다[@seg_24sy0ad07af2jnrq]. 도크 설치 후 300m 이내에서 주차 준수율이 71.2%에서 88.6%로 상승했다는 연구 결과가 있다[@seg_yy55wnfr2kt9j6t5].', '## 개요
Garam City는 Quillon Mobility Co., Ltd.의 RoveDock 도킹 스테이션이 출시된 도시이다[@seg_sf2qptsvgdfqhsjv]. 이 도시에서는 공유 전동킥보드의 주차와 관련된 규정이 시행되고 있다.

## 주차 규정
Garam City의 주차 규정에 따르면, 공유 전동킥보드는 다음 장소에 주차할 수 없다[@seg_24sy0ad07af2jnrq]:
- 횡단보도로부터 3m 이내[@seg_24sy0ad07af2jnrq]
- 버스 정류장 플랫폼으로부터 5m 이내[@seg_24sy0ad07af2jnrq]
- 점자 블록 위

일부 구(區)는 시 규칙 외에 별도의 규칙을 정할 수 있다[@seg_24sy0ad07af2jnrq].

## 규정 개정
- 견인 유예 시간: 50분에서 35분으로 단축[@seg_1htv0q8rs0myw5h6]
- 견인된 킥보드의 일일 보관료: 8,000원에서 12,000원으로 인상[@seg_1htv0q8rs0myw5h6]

## 도크 설치 요건
RoveDock은 가로 시설물(street furniture)이므로 설치 전에 지역 당국의 허가가 필요하다[@seg_24sy0ad07af2jnrq]. Garam City에서는 도크가 시의 주차 규정이 금지하는 구역에 서 있어서는 안 된다[@seg_24sy0ad07af2jnrq].

## 주차 준수율 변화
Garam Urban Mobility Lab의 2026년 2월 10일 보고서에 따르면, Garam City의 시범 지역에 6개의 도킹 지점이 설치된 후 관찰 결과가 다음과 같다[@seg_yy55wnfr2kt9j6t5]:
- 도크로부터 300m 이내: 주차 준수율이 71.2%에서 88.6%로 상승[@seg_yy55wnfr2kt9j6t5]
- 도크로부터 300m 이상: 주차 준수율이 69.8%에서 71.5%로 거의 변화 없음[@seg_yy55wnfr2kt9j6t5]

이 연구는 조사일이 무작위로 선정되지 않았고 시범 지역이 대부분 주거 지역이므로, 업무 지구에서는 결과가 다를 수 있다는 한계가 있다[@seg_c3kq5dg8js0tys5j].

## 관련 원문

- Quillon Mobility: initiating coverage with Buy, target price KRW 48,000 (Ninefold Research, 2026-04-14)[@seg_5nvmz6hgn723ke10]', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": ["가람시"], "conflicts": {"items": [{"a": {"quote": "The towing grace period falls from 50 minutes to 35 minutes", "segment_id": "seg_1htv0q8rs0myw5h6"}, "b": {"quote": "within 3 metres of a pedestrian crossing, within 5 metres of a bus stop platform, on tactile paving or within 3 metres of a metro station entrance.", "segment_id": "seg_24sy0ad07af2jnrq"}, "topic": "Garam City의 전동킥보드 견인 유예 시간"}], "segments": ["seg_1htv0q8rs0myw5h6", "seg_24sy0ad07af2jnrq", "seg_5nvmz6hgn723ke10", "seg_c3kq5dg8js0tys5j", "seg_sf2qptsvgdfqhsjv", "seg_yy55wnfr2kt9j6t5"], "checked_at": "2026-12-14T05:17:30.016Z"}, "questions": ["Garam City의 공유 전동킥보드 주차 규정은 무엇인가요?", "Garam City에서 RoveDock을 설치하려면 어떤 허가가 필요한가요?", "Garam City의 견인 유예 시간과 보관료는 얼마인가요?", "Garam City에서 도크 설치 후 주차 준수율이 어떻게 변화했나요?"], "amendments": [], "categories": ["도시", "교통 규제", "전동킥보드"]}', '{seg_5nvmz6hgn723ke10,seg_nsmq4kgvc3gz5gzq,seg_24sy0ad07af2jnrq,seg_sf2qptsvgdfqhsjv,seg_bt7187dhb6rmsgey,seg_yy55wnfr2kt9j6t5,seg_c3kq5dg8js0tys5j,seg_1htv0q8rs0myw5h6}', '{doc_25t0y373gv3qbttr,doc_27xn7gnkemfc8erj,doc_dbd6btdqyrcsvqwy,doc_jv9tx13jbjwsbka0,doc_xdppx9gkh79wdgq1}', '{aud_all}', 0, '01a7903b97381289ba5f4fdbaf8a69a27a4498e355bd000242accb1fbf727deb', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 14, "claims": {"dropped": 1, "untrusted": 0, "held_lines": [{"why": "number_not_cited", "line": "Garam City는 2026년 8월 20일 기준으로 공유 전동킥보드 주차 규정 개정안을 발표했다. 2026년 10월 1일부터 다음 사항이 변경된다:", "numbers": ["10"]}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 1, "verify": {"ok": 13, "fix": 2, "cite": 0, "drop": 1, "kinds": {"fact": 14, "synthesis": 1}, "failed": false, "checked": 16, "linking": 0, "misread": 2, "problems": {"number": 1, "not_stated": 1, "unmarked_synthesis": 1}, "unquoted": 0, "unverified": 0, "unsupported": 1, "cites_unquoted": 0, "completion_tokens": 1947}, "patched": 1, "coverage": 1, "evidence": 8, "sections": 5, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [{"why": "여러 출처를 종합했으나 문장에 종합임을 밝히지 않음", "line": "Garam City는 Quillon Mobility의 RoveDock 도킹 스테이션이 설치되는 도시이며, 공유 전동킥보드 주차 규정을 개정하여 견인 유예 시간을 50분에서 35분으로 단축하고 일일 보관료를 8,000원에서 12,000원으로 인상했다. 도크 설치 시에는 시의 주차 규정을 ", "problem": "unmarked_synthesis", "verdict": "fix"}, {"why": "근거 번호가 없고 원문에 이 내용이 없음", "line": "- 지하철역 출입구로부터 3m 이내", "problem": "not_stated", "verdict": "drop"}, {"why": "근거에 없는 숫자 10을 제거", "line": "Garam City는 2026년 8월 20일 기준으로 공유 전동킥보드 주차 규정 개정안을 발표했다. 2026년 10월 1일부터 다음 사항이 변경된다:", "problem": "number", "verdict": "fix"}], "dropped_lines": [{"why": "number", "line": "Ninefold Research의 2026년 8월 20일 보고서는 Quillon Mobility가 2분기에 지불한 견인 및 보관료가 124.1백만 원으로 1분기 대비 20% 증가했다고 밝혔다.", "numbers": ["8"]}], "lead_repaired": false, "thin_sections": 0, "cited_segments": 6, "prompt_version": "2026-12-13.1", "dropped_numbers": 1, "dropped_uncited": 0, "evidence_tokens": 833, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:17:28.666912+00', 'agent', NULL, NULL),
	('rev_dar50136d2nn7dhb', 'art_477z1aewyjbpp949', 1, 'RoveDock', 'RoveDock은 Quillon Mobility가 운영하는 공유 전동킥보드 거치대 겸 충전소로, 킥보드를 거치대에 반납하면 대여가 종료되고 충전이 시작된다. 2026년 7월 1일부터 가람시 동부구 지하철역 주변에 40대가 설치되었으며, 6베이 모델(RD-200)과 10베이 모델(RD-200X)이 있다. (위키 정리: [@seg_6jgrdgfyh1xa9gyx], [@seg_wgy927ez2293eg56], [@seg_ff1arbdzeadzx1r5]의 내용을 종합함)', '## 개요
RoveDock은 Quillon Mobility Co., Ltd.가 운영하는 공유 전동킥보드 거치대 겸 충전소이다[@seg_6jgrdgfyh1xa9gyx]. 킥보드를 거치대의 빈 베이(bay)에 밀어 넣으면 조(jaw)가 잠기면서 대여가 종료되고, 거치대가 킥보드를 충전한다[@seg_ff1arbdzeadzx1r5]. 거치대에 잠긴 킥보드는 합법적으로 주차된 것으로 간주되며 견인되지 않는다[@seg_ff1arbdzeadzx1r5].

## 모델
RoveDock에는 6베이 모델(RD-200)과 10베이 모델(RD-200X)의 두 가지가 있다[@seg_6jgrdgfyh1xa9gyx]. 두 모델은 하나의 컨트롤러, 하나의 설치 절차, 하나의 오류 코드 세트를 공유하며, 차이가 있는 경우 명시된다[@seg_6jgrdgfyh1xa9gyx].

## 설치 및 운영
Quillon Mobility는 2026년 7월 1일부터 가람시 동부구 지하철역 주변에 RoveDock 40대를 설치했다[@seg_wgy927ez2293eg56]. Quillon Mobility는 2026년 8월 14일 보고서에서 9월 말까지 동부구에 RoveDock 40대를 추가로 열 계획이라고 밝혔다[@seg_f6sn3v2c8ezz1szt].

## 효과
RoveDock은 킥보드가 인도에 방치되는 문제를 줄이기 위해 설계되었다[@seg_bt7187dhb6rmsgey]. Ninefold Research는 2026년 4월 14일 보고서에서 RoveDock이 가람시 주차 규정에 따라 견인되는 킥보드 수를 줄일 것으로 전망했다[@seg_ah3ccwvk5x66em9a]. 동 보고서는 현행 규정에서 신고된 킥보드는 운영자에게 통보된 후 50분이 지나면 견인될 수 있으며, 견인된 킥보드 한 대당 30,000원의 견인료와 일일 보관료가 발생한다고 설명했다[@seg_ah3ccwvk5x66em9a]. Quillon Mobility의 2026년 7월 1일 발표자료에 따르면, 거치대 파일럿 테스트에서 거치대 반경 300m 이내의 주차 준수율이 71.2%에서 88.6%로 상승했다[@seg_bt7187dhb6rmsgey].

## 자료 간 차이
### 설치 시기
가람시 교통정책과의 2026년 6월 30일 발행 자료(가람 모빌리티 소식 제2호)는 Quillon Mobility가 2026년 7월 1일부터 동부구 지하철역 주변에 RoveDock 40대를 설치한다고 밝혔다[@seg_wgy927ez2293eg56]. 반면, Quillon Mobility의 2026년 8월 14일 보고서(Operating Report H1 2026)는 9월 말까지 동부구에 RoveDock 40대를 추가로 열 계획이라고 밝혀, 7월 설치분과 별도로 추가 설치가 예정되어 있음을 시사한다[@seg_f6sn3v2c8ezz1szt].

### 투자의견
Ninefold Research는 2026년 4월 14일 보고서에서 Quillon Mobility에 대해 Buy(매수) 의견과 목표주가 48,000원을 제시했다[@seg_f1v7psq7ffmz61aa]. 서린투자리서치는 2026년 5월 7일 보고서에서 중립 의견과 목표주가 39,000원을 제시했다[@seg_dkrmak9qzff7a1x1]. Ninefold Research는 2026년 8월 20일 보고서에서 의견을 Hold(보유)로 하향 조정하고 목표주가를 41,500원으로 낮췄다[@seg_th4bedq1apfpaby1].', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": ["RD-200", "RD-200X"], "conflicts": {"items": [{"a": {"quote": "Under the current rule a reported scooter may be towed 50 minutes after the operator is notified", "segment_id": "seg_ah3ccwvk5x66em9a"}, "b": {"quote": "The amended city regulation shortens the towing grace period from 50 to 35 minutes from 1 October 2026", "segment_id": "seg_f6sn3v2c8ezz1szt"}, "topic": "견인 유예시간"}], "segments": ["seg_6jgrdgfyh1xa9gyx", "seg_ah3ccwvk5x66em9a", "seg_bt7187dhb6rmsgey", "seg_dkrmak9qzff7a1x1", "seg_f1v7psq7ffmz61aa", "seg_f6sn3v2c8ezz1szt", "seg_ff1arbdzeadzx1r5", "seg_th4bedq1apfpaby1", "seg_wgy927ez2293eg56"], "checked_at": "2026-12-14T05:17:30.146Z"}, "questions": ["RoveDock이 무엇인가요", "RoveDock은 언제 설치되었나요", "RoveDock의 모델 종류는 무엇인가요", "RoveDock은 어떻게 작동하나요", "RoveDock 설치 위치는 어디인가요"], "amendments": [], "categories": ["거치대", "충전소", "전동킥보드", "퀼론모빌리티"], "alias_sources": [{"name": "RD-200", "segment_id": "seg_6jgrdgfyh1xa9gyx"}, {"name": "RD-200X", "segment_id": "seg_6jgrdgfyh1xa9gyx"}]}', '{seg_f1v7psq7ffmz61aa,seg_ah3ccwvk5x66em9a,seg_6jgrdgfyh1xa9gyx,seg_dkrmak9qzff7a1x1,seg_wgy927ez2293eg56,seg_bt7187dhb6rmsgey,seg_ff1arbdzeadzx1r5,seg_f6sn3v2c8ezz1szt,seg_th4bedq1apfpaby1}', '{doc_25t0y373gv3qbttr,doc_27xn7gnkemfc8erj,doc_6zwh6kga778cg85m,doc_bez6fy5a3944bp5f,doc_dbd6btdqyrcsvqwy,doc_x1bym0n10r8zqck4,doc_xdppx9gkh79wdgq1}', '{aud_all}', 0, '363cfc1bd7c3b20a9f643b2e3a8d1585bee9c94b928e00f1cf357ee7fc3459de', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 6, "claims": {"dropped": 1, "untrusted": 0, "held_lines": [{"why": "number_not_cited", "line": "Ninefold Research의 2026년 4월 14일 보고서는 가람시 주차 규정상 견인 유예시간이 50분이라고 밝혔다. Quillon Mobility의 2026년 8월 14일 보고서는 2026년 10월 1일부터 개정된 시 규정이 견인 유예시간을 50분에서 35분으로 단축한다고 밝혀, 유예시간이 변경되었음을 보여준다.", "numbers": ["10"]}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 6, "fix": 2, "cite": 0, "drop": 0, "kinds": {"fact": 4, "opinion": 1, "synthesis": 3}, "failed": false, "checked": 8, "linking": 0, "misread": 2, "problems": {"number": 1, "unmarked_synthesis": 1}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 1733}, "patched": 0, "coverage": 1, "evidence": 9, "sections": 7, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [{"why": "여러 출처를 견주거나 묶은 줄이지만 문장에 그렇다는 말이 없음", "line": "RoveDock은 Quillon Mobility가 운영하는 공유 전동킥보드 거치대 겸 충전소로, 킥보드를 거치대에 반납하면 대여가 종료되고 충전이 시작된다. 2026년 7월 1일부터 가람시 동부구 지하철역 주변에 40대가 설치되었으며, 6베이 모델(RD-200)과 10베이 모델(RD-2", "problem": "unmarked_synthesis", "verdict": "fix"}, {"why": "코드 대조에서 숫자 10이 근거에 없다고 했으나 실제로는 35분이므로 10은 오류; 줄에서 10을 제거함", "line": "Ninefold Research의 2026년 4월 14일 보고서는 가람시 주차 규정상 견인 유예시간이 50분이라고 밝혔다. Quillon Mobility의 2026년 8월 14일 보고서는 2026년 10월 1일부터 개정된 시 규정이 견인 유예시간을 50분에서 35분으로 단축한다고 밝혀,", "problem": "number", "verdict": "fix"}], "dropped_lines": [], "lead_repaired": false, "thin_sections": 0, "cited_segments": 9, "prompt_version": "2026-12-13.1", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 741, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:17:28.759489+00', 'agent', NULL, NULL),
	('rev_6gjyqmspr84qnr52', 'art_5f44bwsvbf6946bq', 1, 'Quillon Mobility Co., Ltd.', 'Quillon Mobility Co., Ltd.는 Garam City에서 공유 전동킥보드 대여 서비스를 운영하는 회사이다. 2026년 4월 Ninefold Research는 이 회사에 대해 Buy 등급과 12개월 목표주가 48,000원으로 분석을 시작했다[@seg_f1v7psq7ffmz61aa]. 2026년 8월 Ninefold Research는 전망을 하향 조정하며 Hold 등급과 목표주가 41,500원으로 등급을 변경했다[@seg_cvafdjnvt6z81ej8].', '## 사업 개요

Quillon Mobility Co., Ltd.는 Garam City에서 가장 큰 공유 전동킥보드 차량군을 운영하는 회사이다[@seg_f1v7psq7ffmz61aa]. 이 회사는 킥보드를 충전하고 인도에서 치우는 도킹 스테이션인 RoveDock을 출시하려고 한다[@seg_f1v7psq7ffmz61aa].

- Quillon Mobility는 RoveDock RD-200(6베이)과 RD-200X(10베이) 두 모델을 출시했으며, 두 모델은 하나의 컨트롤러, 하나의 설치 절차, 하나의 오류 코드 세트를 공유한다[@seg_6jgrdgfyh1xa9gyx].

## 재무 및 운영 실적

Quillon Mobility의 분기별 실적은 다음과 같다[@seg_hxzg5pqmkjpz7852].

| 분기 | 매출 (백만 원) | 이용 건수 (천 건) | 활성 킥보드 (대) | 견인 및 보관료 지급액 (백만 원) |
|---|---|---|---|---|
| 2025-Q3 | 38,420 | 2,310 | 6,800 | 88.6 [@seg_hxzg5pqmkjpz7852] |
| 2025-Q4 | 36,950 | 2,105 | 6,900 | 94.2 [@seg_hxzg5pqmkjpz7852] |
| 2026-Q1 | 39,880 | 2,402 | 7,150 | 103.4 [@seg_hxzg5pqmkjpz7852] |
| 2026-Q2 | 43,210 | 2,688 | 7,400 | 124.1 [@seg_hxzg5pqmkjpz7852] |

## 증권사 분석

### Ninefold Research의 분석 (2026년 4월)
Ninefold Research는 2026년 4월 14일 보고서에서 Quillon Mobility에 대해 Buy 등급과 12개월 목표주가 48,000원으로 분석을 시작했다[@seg_f1v7psq7ffmz61aa].

### Ninefold Research의 분석 변경 (2026년 8월)
Ninefold Research는 2026년 8월 20일 보고서에서 Quillon Mobility에 대한 전망을 하향 조정하며 Hold 등급과 목표주가 41,500원으로 등급을 변경했다[@seg_cvafdjnvt6z81ej8].

## RoveDock 출시

Quillon Mobility는 2026년 7월 1일 Garam City에서 RoveDock 출시를 발표했다[@seg_sf2qptsvgdfqhsjv]. RoveDock은 킥보드를 충전하고 인도에서 치우는 도킹 스테이션이다[@seg_f1v7psq7ffmz61aa]. RoveDock에 대한 자세한 내용은 [[RoveDock]] 문서에서 다룬다.

## 자료 간 차이

### Ninefold Research의 목표주가
Ninefold Research는 2026년 4월 14일 보고서에서 목표주가를 48,000원으로 제시했다[@seg_f1v7psq7ffmz61aa]. 같은 기관이 2026년 8월 20일 보고서에서는 목표주가를 41,500원으로 하향 조정했다[@seg_cvafdjnvt6z81ej8].

## 관련 원문

- Quillon Mobility Operating Report, First Half 2026 Quillon Mobility Operating Report, First Half 2026 (1쪽) (Quillon Mobility Co., Ltd., 2026-08-14)[@seg_ega22kmbqqhrrpv3]', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": ["Quillon Mobility", "Quillon"], "conflicts": {"items": [], "segments": ["seg_6jgrdgfyh1xa9gyx", "seg_cvafdjnvt6z81ej8", "seg_ega22kmbqqhrrpv3", "seg_f1v7psq7ffmz61aa", "seg_hxzg5pqmkjpz7852", "seg_sf2qptsvgdfqhsjv"], "checked_at": "2026-12-14T05:17:31.507Z"}, "questions": ["Quillon Mobility의 목표주가는 얼마인가", "Quillon Mobility의 사업은 무엇인가", "Quillon Mobility의 재무 실적은 어떠한가", "RoveDock이 무엇인가", "Quillon Mobility의 주가 전망은 어떻게 바뀌었는가"], "amendments": [], "categories": ["기업", "공유 모빌리티", "Garam City"], "alias_sources": [{"name": "Quillon Mobility", "segment_id": "seg_f1v7psq7ffmz61aa"}]}', '{seg_f1v7psq7ffmz61aa,seg_6jgrdgfyh1xa9gyx,seg_sf2qptsvgdfqhsjv,seg_hxzg5pqmkjpz7852,seg_ega22kmbqqhrrpv3,seg_cvafdjnvt6z81ej8}', '{doc_25t0y373gv3qbttr,doc_27xn7gnkemfc8erj,doc_dbd6btdqyrcsvqwy,doc_s6vcca1g9k1a5hh7,doc_x1bym0n10r8zqck4,doc_xdppx9gkh79wdgq1}', '{aud_all}', 0, 'c6b69a44aff77a8e1f7f09c6a8d86918dc7c045cdbb9c0eedf5010421ad46850', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 13, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 1, "verify": {"ok": 12, "fix": 0, "cite": 0, "drop": 1, "kinds": {"fact": 8, "opinion": 2, "synthesis": 2}, "failed": false, "checked": 13, "linking": 0, "misread": 0, "problems": {"not_stated": 1}, "unquoted": 0, "unverified": 0, "unsupported": 1, "cites_unquoted": 0, "completion_tokens": 1617}, "patched": 2, "coverage": 1, "evidence": 6, "sections": 8, "line_gaps": [], "amendments": 0, "detail_links": 0, "patch_rounds": 2, "verify_notes": [{"why": "근거에 해당 수치가 없음", "line": "- 2026년 상반기(1월~6월) 동안 Quillon Mobility의 총 이용 건수는 5,090천 건, 총 매출은 83,090백만 원이었다.", "problem": "not_stated", "verdict": "drop"}], "dropped_lines": [], "lead_repaired": false, "thin_sections": 2, "cited_segments": 6, "prompt_version": "2026-12-13.1", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 618, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:17:30.859815+00', 'agent', NULL, NULL),
	('rev_dcaxwhfs7n4b6qfk', 'art_wapwyb751yrgfz4x', 2, '가람시 공유 전동킥보드 주차 관리 규정', '가람시 안에서 공유 전동킥보드의 주차 기준과 무단 주차 기기의 견인 절차를 정한 규정이다. 2026년 3월 2일에 제정되어 2026년 4월 1일부터 시행되며, 운영사와 이용자에게 적용된다. 주차 금지구역, 견인 유예시간, 견인료와 보관료, 신고 처리 절차 등을 규정한다.[@seg_vq9rv4zdb31jys38][@seg_xz3j03ke14e5ydjd][@seg_xyp9za7jje99wpsj]', '## 가람시 공유 전동킥보드 주차 관리 규정

이 규정은 가람시 안에서 공유 전동킥보드를 빌려주는 사업자(이하 "운영사")와 이용자가 지켜야 할 주차 기준과 무단으로 세워진 기기의 견인 절차를 정함을 목적으로 한다.[@seg_xz3j03ke14e5ydjd] 2026년 3월 2일에 제정되어 2026년 4월 1일부터 시행된다.[@seg_vq9rv4zdb31jys38][@seg_xyp9za7jje99wpsj]

### 용어의 정의

이 규정에서 사용하는 용어의 뜻은 다음과 같다.[@seg_5f4w8hgvfjcfy865]
- "공유 전동킥보드"란 운영사가 무인 대여 방식으로 빌려주는 최고속도 시속 25킬로미터 이하의 전동킥보드를 말한다.[@seg_5f4w8hgvfjcfy865]
- "주차 금지구역"이란 제3조에 따라 정해진 구역을 말한다.[@seg_5f4w8hgvfjcfy865]
- "견인 유예시간"이란 시장이 운영사에 신고 사실을 알린 때부터 견인을 미루는 시간을 말한다.[@seg_5f4w8hgvfjcfy865]

### 주차 금지구역

주차 금지구역은 다음 각 호의 장소로 한다.[@seg_42f6n4mbs6rqnnp8]
- 횡단보도와 그 앞뒤 3미터 이내[@seg_42f6n4mbs6rqnnp8]
- 버스정류장 승강장과 그 앞뒤 5미터 이내[@seg_42f6n4mbs6rqnnp8]
- 점자블록 위와 지하철역 출입구 앞 3미터 이내[@seg_42f6n4mbs6rqnnp8]

시장은 보행 안전을 위하여 필요하면 위 장소 외의 장소를 주차 금지구역으로 지정하여 고시할 수 있다.[@seg_42f6n4mbs6rqnnp8]

### 운영사의 의무

운영사는 기기마다 고유번호를 표시하고, 24시간 연락할 수 있는 신고 전화번호를 기기와 대여 앱에 게시하여야 한다.[@seg_3pf56z153qd65214]

### 견인 유예시간

주차 금지구역에 세워진 기기에 대하여 신고가 접수되면 시장은 운영사에 이를 알리고, 알린 때부터 50분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.[@seg_9w9n8e0vcamexqzj] 다만, 횡단보도와 그 앞뒤 3미터 이내, 버스정류장 승강장과 그 앞뒤 5미터 이내의 장소에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.[@seg_9w9n8e0vcamexqzj]

### 견인료와 보관료

시장은 견인한 기기에 대하여 운영사로부터 별표 1의 견인료와 보관료를 징수한다.[@seg_4jy27tzyjrm2wz0w] 보관료는 견인한 날의 다음 날부터 운영사가 기기를 찾아간 날까지의 날수에 따라 계산하며, 30일분을 넘지 아니한다.[@seg_4jy27tzyjrm2wz0w]

견인료와 보관료는 다음과 같다.[@seg_eyf3130r93vfqte8]

| 구분 | 견인료(원/건) | 보관료(원/일) |
|---|---|---|
| 공유 전동킥보드 | 30,000 | 8,000 [@seg_eyf3130r93vfqte8] |
| 공유 전기자전거 | 40,000 | 10,000 [@seg_eyf3130r93vfqte8] |

보관료는 30일분을 넘지 아니한다.[@seg_eyf3130r93vfqte8]

### 기기의 반환

운영사는 견인된 기기를 견인한 날부터 30일 이내에 찾아가야 한다.[@seg_116mpcc1ckw7wxay] 이 기간이 지나면 시장은 운영사에 한 번 더 알린 뒤 기기를 처분할 수 있다.[@seg_116mpcc1ckw7wxay]

### 신고의 처리

시장은 주차 금지구역 신고를 받은 때부터 24시간 이내에 처리 결과를 신고인에게 알려야 한다.[@seg_4q26jj4rysx4xkhm]

### 자료 제출

운영사는 매 분기가 끝난 날부터 15일 이내에 운영 기기 수, 이용 건수, 견인 건수를 시장에게 제출하여야 한다.[@seg_3q9agb1fn1x9g5ye]

## 견인 유예시간

- 제3조제1항제1호(횡단보도와 그 앞뒤 3미터 이내) 및 제2호(버스정류장 승강장과 그 앞뒤 5미터 이내)의 장소에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.[@seg_9w9n8e0vcamexqzj]

## 견인료와 보관료

| 구분 | 견인료(원/건) | 보관료(원/일) |
|---|---|---|
| 공유 전동킥보드 | 30,000 | 8,000 [@seg_eyf3130r93vfqte8] |
| 공유 전기자전거 | 40,000 | 10,000 [@seg_eyf3130r93vfqte8] |

보관료는 30일분을 넘지 아니한다.[@seg_eyf3130r93vfqte8]

사람이 쓴 이 줄은 규정이 개정되어도 그대로 남아야 한다.', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "human": {"lines": [{"h": "330bc811a1a0cb85", "by": "관리자", "seq": 2}]}, "aliases": [], "questions": ["공유 전동킥보드 주차 금지구역은 어디인가?", "견인 유예시간은 얼마인가?", "견인료와 보관료는 얼마인가?", "운영사는 어떤 의무가 있는가?", "신고 처리 결과는 언제까지 알려야 하는가?", "견인된 기기는 언제까지 찾아가야 하는가?"], "amendments": [], "categories": ["규정", "가람시", "공유 전동킥보드", "주차 관리"]}', '{seg_vq9rv4zdb31jys38,seg_xz3j03ke14e5ydjd,seg_5f4w8hgvfjcfy865,seg_42f6n4mbs6rqnnp8,seg_3pf56z153qd65214,seg_9w9n8e0vcamexqzj,seg_4jy27tzyjrm2wz0w,seg_116mpcc1ckw7wxay,seg_4q26jj4rysx4xkhm,seg_3q9agb1fn1x9g5ye,seg_xyp9za7jje99wpsj,seg_eyf3130r93vfqte8}', '{doc_wczd37v135x5wbd3}', '{aud_all}', 0, '75ae62fcbb7c7d552a04d7204b884d216b3b2d469e3b155877be47f896eb67ce', 'edit', 'demo: a line of my own', 'user:usr_nx7ececfyccha2jx', NULL, '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 26, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 28, "fix": 0, "cite": 0, "drop": 1, "kinds": {"fact": 28}, "failed": false, "checked": 29, "linking": 0, "misread": 0, "problems": {"not_stated": 1}, "unquoted": 0, "unverified": 0, "unsupported": 1, "cites_unquoted": 0, "completion_tokens": 3150}, "carried": {"lines": 24, "carried": 22}, "patched": 2, "coverage": 1, "evidence": 12, "sections": 11, "line_gaps": [{"label": "[별표 1] 견인료와 보관료(제6조제1항 관련)", "lines": 2, "covered": 0.65}], "amendments": 0, "detail_links": 0, "patch_rounds": 2, "verify_notes": [{"why": "근거에 ''다음과 같다''는 표현 없음", "line": "- 견인료와 보관료는 다음과 같다.", "problem": "not_stated", "verdict": "drop"}], "dropped_lines": [], "lead_repaired": false, "thin_sections": 4, "cited_segments": 12, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 791, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:17:34.943885+00', 'user', 'usr_nx7ececfyccha2jx', '관리자'),
	('rev_5kvnbqw8d6a3d17r', 'art_ywt0kebs8k677p5d', 2, '가람 모빌리티 소식 제1호', '가람시 교통정책과가 2026년 4월 30일에 발행한 소식지로, 공유 전동킥보드 주차 관리 규정 시행, 3월 견인 실적, 신고 방법, 다음 호 예고를 담고 있다.[@seg_svr3brfcnvxx6fa8] 규정 시행에 따라 횡단보도·버스정류장 승강장·점자블록 위에 킥보드를 세울 수 없으며, 신고 후 50분이 지나면 견인될 수 있다.[@seg_340jw7medydxs34p] 3월 시범 운영 기간 견인 실적은 1,248건(정정 전 1,284건)이며, 절반 이상이 버스정류장 승강장 주변 주차였다.[@seg_zyschq1gpbt82gra][@seg_x2dbktrnf4khrdad]', '가람 모빌리티 소식 제1호는 가람시 교통정책과가 2026년 4월 30일에 발행한 소식지이며, KiWi 시연용으로 지어낸 가상 문서이다.[@seg_svr3brfcnvxx6fa8]

## 공유 전동킥보드 주차 관리 규정 시행

{{원문:seg_41tsmq3nhsbdfw5v}}

## 3월 견인 실적

규정 시행 전 시범 운영 기간인 2026년 3월 한 달 동안 견인된 공유 전동킥보드는 1,248건이다(정정 전 1,284건, 집계 과정에서 같은 기기를 두 번 센 36건이 있어 2026년 5월 8일 정정 안내로 바로잡음).[@seg_zyschq1gpbt82gra][@seg_x2dbktrnf4khrdad] 견인 사유의 절반 이상은 버스정류장 승강장 주변 주차였다.[@seg_zyschq1gpbt82gra]

## 신고하는 방법

잘못 세워진 기기를 보면 기기에 붙은 고유번호와 위치를 가람시 민원 앱에 남겨야 한다.[@seg_pnwrht3qf7z59sye] 신고를 받으면 24시간 안에 처리 결과를 알려 준다.[@seg_pnwrht3qf7z59sye]

## 다음 호 예고

제2호에서는 동부구 세칙과 거치대 설치 계획을 소개한다.[@seg_zw8j6t0axp5qsbca]

## 원문 그대로 보기

**공유 전동킥보드 주차 관리 규정 시행**

{{원문:seg_340jw7medydxs34p}}', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "questions": ["가람 모빌리티 소식 제1호는 무엇인가", "공유 전동킥보드 주차 금지 구역은 어디인가", "신고 후 몇 분이 지나면 견인되나", "3월 견인 실적은 얼마인가", "잘못 주차된 킥보드는 어떻게 신고하나", "다음 호에서는 무엇을 다루나"], "amendments": [], "categories": ["소식지", "가람시 교통정책", "공유 전동킥보드 주차 관리"]}', '{seg_svr3brfcnvxx6fa8,seg_340jw7medydxs34p,seg_41tsmq3nhsbdfw5v,seg_zyschq1gpbt82gra,seg_pnwrht3qf7z59sye,seg_zw8j6t0axp5qsbca,seg_x2dbktrnf4khrdad}', '{doc_7kz8b5wtbpt56hs3,doc_w40pbqv1pf3c5k58,doc_wczd37v135x5wbd3}', '{aud_all}', 0, '2b605e6dbb674e928dd98561ece648bbd5f587f7b9104f04ea8898b35ceb06af', 'update', '관련 자료 변경 반영: ‘원문 그대로 보기’ 절 추가, ‘공유 전동킥보드 주차 관리 규정 시행’ 절 고침, 원문 인용 2개 추가, 첫 문단 고침', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 4, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "folded": ["가람 모빌리티 소식 제1호"], "quoted": 1, "verify": {"ok": 1, "fix": 1, "cite": 0, "drop": 0, "kinds": {"fact": 1, "synthesis": 1}, "failed": false, "checked": 2, "linking": 0, "misread": 1, "problems": {"unmarked_synthesis": 1}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 758}, "carried": {"lines": 5, "carried": 5}, "patched": 0, "coverage": 1, "evidence": 7, "sections": 5, "line_gaps": [], "amendments": 0, "folded_into": [""], "detail_links": 0, "verify_notes": [{"why": "여러 출처를 견주거나 묶은 줄임을 문장의 말로 드러내지 않음", "line": "가람시 교통정책과가 2026년 4월 30일에 발행한 소식지로, 공유 전동킥보드 주차 관리 규정 시행, 3월 견인 실적, 신고 방법, 다음 호 예고를 담고 있다. 규정 시행에 따라 횡단보도·버스정류장 승강장·점자블록 위에 킥보드를 세울 수 없으며, 신고 후 50분이 지나면 견인될 수 있다", "problem": "unmarked_synthesis", "verdict": "fix"}], "dropped_lines": [], "lead_repaired": false, "thin_sections": 2, "cited_segments": 7, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 527, "carried_sections": 4, "dropped_off_picture": 0, "outdated_restatements": ["「가람시 공유 전동킥보드 주차 관리 규정」이 2026년 4월 1일부터 시행되었다.[@seg_340jw7medydxs34p] 횡단보도, 버스정류장 승강장, 점자블록 위에는 공유 전동킥보드를 세울 수 없다.[@seg_340jw7medydxs34p] 신고가 들어온 기기는 운영사에 알린 뒤 50분이 지나면 견인될 수 있다.[@seg_340jw7medydxs34p]"]}', '2026-12-14 05:18:00.472776+00', 'agent', NULL, NULL),
	('rev_zzwjvxx3je3axepr', 'art_e9ka26a87c3h7chz', 1, '가람시 공유 전동킥보드 주차 관리 규정/2026-09-01 제117호 개정', '가람시 공유 전동킥보드 주차 관리 규정이 2026년 9월 1일자로 개정되어 같은 해 10월 1일부터 시행된다[@seg_gwvzz4x8ebag13vk][@seg_5qvvwwcc3qw5564j]. 개정으로 주차 금지구역 내 견인 유예시간이 50분에서 35분으로 단축되고, 신고 처리 결과 통지 기한이 24시간에서 12시간으로 줄었으며, 보관료가 1일당 8,000원에서 12,000원으로 인상되었다[@seg_9w9n8e0vcamexqzj][@seg_41tsmq3nhsbdfw5v][@seg_4q26jj4rysx4xkhm][@seg_5pjnh4eacmmp8pdp][@seg_eyf3130r93vfqte8][@seg_a1qtgqyecq0cqgzk]. 또한 부칙이 신설되어 시행일을 명시하고, 머리말에 개정 근거와 시행일이 반영되었다[@seg_vq9rv4zdb31jys38][@seg_gwvzz4x8ebag13vk][@seg_5qvvwwcc3qw5564j].', '## 개정 사항
가람시 공유 전동킥보드 주차 관리 규정(가람시 규정 제101호, 2026. 3. 2. 제정)이 2026년 9월 1일자 가람시 규정 제117호로 개정되어 2026년 10월 1일부터 시행된다[@seg_gwvzz4x8ebag13vk][@seg_5qvvwwcc3qw5564j].

### 기준·수치·기한이 바뀐 것

| 구분 | 개정 전 | 개정 후 | 근거 |
|---|---|---|---|
| 견인 유예시간(주차 금지구역 기본) | 50분 | 35분 | [@seg_9w9n8e0vcamexqzj][@seg_41tsmq3nhsbdfw5v] |
| 신고 처리 결과 통지 기한 | 24시간 이내 | 12시간 이내 | [@seg_4q26jj4rysx4xkhm][@seg_5pjnh4eacmmp8pdp] |
| 공유 전동킥보드 보관료 | 8,000원/일 | 12,000원/일 | [@seg_eyf3130r93vfqte8][@seg_a1qtgqyecq0cqgzk] |

견인 유예시간은 주차 금지구역에 세워진 기기에 대한 신고가 접수되어 시장이 운영사에 알린 때부터 35분(개정 전 50분)이 지나도 기기가 옮겨지지 않으면 견인할 수 있도록 단축되었다[@seg_9w9n8e0vcamexqzj][@seg_41tsmq3nhsbdfw5v]. 제3조제1항제1호 및 제2호의 장소에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다는 규정은 유지된다[@seg_9w9n8e0vcamexqzj][@seg_41tsmq3nhsbdfw5v].

시장은 주차 금지구역 신고를 받은 때부터 12시간(개정 전 24시간) 이내에 처리 결과를 신고인에게 알려야 한다[@seg_4q26jj4rysx4xkhm][@seg_5pjnh4eacmmp8pdp].

공유 전동킥보드의 보관료는 1일당 8,000원에서 12,000원으로 인상되었다[@seg_eyf3130r93vfqte8][@seg_a1qtgqyecq0cqgzk]. 공유 전기자전거의 견인료(40,000원/건)와 보관료(10,000원/일), 공유 전동킥보드의 견인료(30,000원/건)는 변경되지 않았다[@seg_eyf3130r93vfqte8][@seg_a1qtgqyecq0cqgzk]. 보관료는 제6조제2항에 따라 30일분을 넘지 못한다[@seg_eyf3130r93vfqte8][@seg_a1qtgqyecq0cqgzk].

### 새로 생긴 것
개정 규정의 시행일을 정하는 부칙 <제117호, 2026. 9. 1.>이 신설되어 2026년 10월 1일부터 시행함을 명시하였다[@seg_5qvvwwcc3qw5564j].

### 표현만 다듬은 것
머리말에 개정 근거("개정 2026. 9. 1. 가람시 규정 제117호")가 추가되고 시행일이 "2026. 4. 1."에서 "2026. 10. 1."로 변경되었다[@seg_vq9rv4zdb31jys38][@seg_gwvzz4x8ebag13vk].', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "questions": ["견인 유예시간이 어떻게 바뀌었나", "신고 처리 결과를 얼마 안에 알려줘야 하나", "공유 전동킥보드 보관료가 얼마로 올랐나", "개정 규정은 언제부터 시행되나"], "amendments": [], "categories": ["가람시", "공유 전동킥보드", "주차 관리", "규정 개정"]}', '{seg_vq9rv4zdb31jys38,seg_gwvzz4x8ebag13vk,seg_9w9n8e0vcamexqzj,seg_41tsmq3nhsbdfw5v,seg_4q26jj4rysx4xkhm,seg_5pjnh4eacmmp8pdp,seg_5qvvwwcc3qw5564j,seg_eyf3130r93vfqte8,seg_a1qtgqyecq0cqgzk}', '{doc_wczd37v135x5wbd3}', '{aud_all}', 0, '290a4fa0a9fd013bf38a7382bc290c0c7e253a7dbc73129aca65fe3b17dcfea1', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 10, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 9, "fix": 0, "cite": 0, "drop": 2, "kinds": {"fact": 9}, "failed": false, "checked": 11, "linking": 0, "misread": 1, "problems": {"scope": 1, "not_stated": 1}, "unquoted": 0, "unverified": 0, "unsupported": 1, "cites_unquoted": 0, "completion_tokens": 1657}, "patched": 0, "coverage": 1, "evidence": 9, "sections": 4, "line_gaps": [], "amendments": 0, "verify_notes": [{"why": "요약 줄은 근거가 없으므로 drop해야 하나, 내용이 모두 근거에 있으므로 fix로 처리", "line": "가람시 공유 전동킥보드 주차 관리 규정이 2026년 9월 1일자로 개정되어 2026년 10월 1일부터 시행된다. 주요 변경 사항은 견인 유예시간 단축, 신고 처리 기한 단축, 공유 전동킥보드 보관료 인상이다.", "problem": "scope", "verdict": "fix"}, {"why": "근거 번호가 없고 내용이 요약에 불과", "line": "견인 유예시간, 신고 처리 기한, 보관료가 다음과 같이 변경되었다.", "problem": "not_stated", "verdict": "drop"}], "dropped_lines": [], "lead_repaired": true, "thin_sections": 2, "cited_segments": 9, "prompt_version": "2026-12-13.1+changes1", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 576, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:18:09.35375+00', 'agent', NULL, NULL),
	('rev_xg3yq6sbf1rggm2n', 'art_wapwyb751yrgfz4x', 3, '가람시 공유 전동킥보드 주차 관리 규정', '가람시 안에서 공유 전동킥보드의 주차 기준과 무단 주차 기기의 견인 절차를 정한 규정이다. 2026년 3월 2일에 제정되어 2026년 10월 1일부터 시행되며, 운영사와 이용자에게 적용된다. 주차 금지구역, 견인 유예시간, 견인료와 보관료, 신고 처리 절차 등을 규정한다.[@seg_gwvzz4x8ebag13vk][@seg_xz3j03ke14e5ydjd]', '## 가람시 공유 전동킥보드 주차 관리 규정

이 규정은 가람시 안에서 공유 전동킥보드를 빌려주는 사업자(이하 "운영사")와 이용자가 지켜야 할 주차 기준과 무단으로 세워진 기기의 견인 절차를 정함을 목적으로 한다. 2026년 3월 2일에 제정되어 2026년 10월 1일부터 시행된다.{{개정:am_pzs44c08ahy7qwac}}[@seg_xz3j03ke14e5ydjd][@seg_gwvzz4x8ebag13vk]

### 용어의 정의

이 규정에서 사용하는 용어의 뜻은 다음과 같다.[@seg_5f4w8hgvfjcfy865]
- "공유 전동킥보드"란 운영사가 무인 대여 방식으로 빌려주는 최고속도 시속 25킬로미터 이하의 전동킥보드를 말한다.[@seg_5f4w8hgvfjcfy865]
- "주차 금지구역"이란 제3조에 따라 정해진 구역을 말한다.[@seg_5f4w8hgvfjcfy865]
- "견인 유예시간"이란 시장이 운영사에 신고 사실을 알린 때부터 견인을 미루는 시간을 말한다.[@seg_5f4w8hgvfjcfy865]

### 주차 금지구역

주차 금지구역은 다음 각 호의 장소로 한다.[@seg_42f6n4mbs6rqnnp8]
- 횡단보도와 그 앞뒤 3미터 이내[@seg_42f6n4mbs6rqnnp8]
- 버스정류장 승강장과 그 앞뒤 5미터 이내[@seg_42f6n4mbs6rqnnp8]
- 점자블록 위와 지하철역 출입구 앞 3미터 이내[@seg_42f6n4mbs6rqnnp8]

시장은 보행 안전을 위하여 필요하면 위 장소 외의 장소를 주차 금지구역으로 지정하여 고시할 수 있다.[@seg_42f6n4mbs6rqnnp8]

### 운영사의 의무

운영사는 기기마다 고유번호를 표시하고, 24시간 연락할 수 있는 신고 전화번호를 기기와 대여 앱에 게시하여야 한다.[@seg_3pf56z153qd65214]

### 견인 유예시간

주차 금지구역에 세워진 기기에 대하여 신고가 접수되면 시장은 운영사에 이를 알리고, 알린 때부터 35분[@seg_41tsmq3nhsbdfw5v](2026-09-01 개정 전에는 50분[@seg_9w9n8e0vcamexqzj])이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.[@seg_41tsmq3nhsbdfw5v] 다만, 횡단보도와 그 앞뒤 3미터 이내, 버스정류장 승강장과 그 앞뒤 5미터 이내의 장소에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.{{개정:am_qw5m5j4jk5yzc2c1}}[@seg_41tsmq3nhsbdfw5v]

### 견인료와 보관료

시장은 견인한 기기에 대하여 운영사로부터 별표 1의 견인료와 보관료를 징수한다.[@seg_4jy27tzyjrm2wz0w] 보관료는 견인한 날의 다음 날부터 운영사가 기기를 찾아간 날까지의 날수에 따라 계산하며, 30일분을 넘지 아니한다.[@seg_4jy27tzyjrm2wz0w]

견인료와 보관료는 다음과 같다.[@seg_a1qtgqyecq0cqgzk]

| 구분 | 견인료(원/건) | 보관료(원/일) |
|---|---|---|
| 공유 전동킥보드 | 30,000 | 12,000 {{개정:am_2c2gtr352xwvj570}}[@seg_a1qtgqyecq0cqgzk] |
| 공유 전기자전거 | 40,000 | 10,000 [@seg_a1qtgqyecq0cqgzk] |

보관료는 30일분을 넘지 아니한다.[@seg_a1qtgqyecq0cqgzk]

### 기기의 반환

운영사는 견인된 기기를 견인한 날부터 30일 이내에 찾아가야 한다.[@seg_116mpcc1ckw7wxay] 이 기간이 지나면 시장은 운영사에 한 번 더 알린 뒤 기기를 처분할 수 있다.[@seg_116mpcc1ckw7wxay]

### 신고의 처리

시장은 주차 금지구역 신고를 받은 때부터 12시간[@seg_5pjnh4eacmmp8pdp](2026-09-01 개정 전에는 24시간[@seg_4q26jj4rysx4xkhm]) 이내에 처리 결과를 신고인에게 알려야 한다.{{개정:am_f0qn9j8tx915d315}}[@seg_5pjnh4eacmmp8pdp]

### 자료 제출

운영사는 매 분기가 끝난 날부터 15일 이내에 운영 기기 수, 이용 건수, 견인 건수를 시장에게 제출하여야 한다.[@seg_3q9agb1fn1x9g5ye]

이 규정은 2026년 10월 1일부터 시행한다.{{신설:am_8kad1dbkkgt62074}}[@seg_5qvvwwcc3qw5564j]

## 견인 유예시간

- 제3조제1항제1호(횡단보도와 그 앞뒤 3미터 이내) 및 제2호(버스정류장 승강장과 그 앞뒤 5미터 이내)의 장소에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.[@seg_41tsmq3nhsbdfw5v]

- 부칙 <제117호, 2026. 9. 1.>에 따라 이 규정은 2026년 10월 1일부터 시행된다.{{신설:am_77f9npcfzama8p2s}}[@seg_5qvvwwcc3qw5564j]

## 견인료와 보관료

| 구분 | 견인료(원/건) | 보관료(원/일) |
|---|---|---|
| 공유 전동킥보드 | 30,000 | 12,000 {{개정:am_2gztrs3s0wvydfdk}}[@seg_a1qtgqyecq0cqgzk] |
| 공유 전기자전거 | 40,000 | 10,000 [@seg_a1qtgqyecq0cqgzk] |

보관료는 30일분을 넘지 아니한다.[@seg_a1qtgqyecq0cqgzk]

사람이 쓴 이 줄은 규정이 개정되어도 그대로 남아야 한다.

- 견인료와 보관료는 제6조제1항과 관련된 별표 1에 따른다.{{개정:am_7f3j4tmecjppsca7}}[@seg_a1qtgqyecq0cqgzk]

## 원문 그대로 보기

**부칙 1**

{{원문:seg_xyp9za7jje99wpsj}}', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "human": {"lines": [{"h": "330bc811a1a0cb85", "by": "관리자", "seq": 2}]}, "aliases": [], "earlier": ["seg_4q26jj4rysx4xkhm", "seg_9w9n8e0vcamexqzj"], "questions": ["공유 전동킥보드 주차 금지구역은 어디인가?", "견인 유예시간은 얼마인가?", "견인료와 보관료는 얼마인가?", "운영사는 어떤 의무가 있는가?", "신고 처리 결과는 언제까지 알려야 하는가?", "견인된 기기는 언제까지 찾아가야 하는가?"], "amendments": [{"id": "am_pzs44c08ahy7qwac", "why": "revision", "date": "2026-09-01", "kind": "modified", "label": "머리말", "before": "이 규정은 가람시 안에서 공유 전동킥보드를 빌려주는 사업자(이하 \"운영사\")와 이용자가 지켜야 할 주차 기준과 무단으로 세워진 기기의 견인 절차를 정함을 목적으로 한다.[@seg_xz3j03ke14e5ydjd] 2026년 3월 2일에 제정되어 2026년 4월 1일부터 시행된다.[@seg_vq9rv4zdb31jys38][@seg_xyp9za7jje99wpsj]", "rule_no": "제117호", "version_id": "ver_zbkd5vx0fkf3sjwe", "document_id": "doc_wczd37v135x5wbd3"}, {"id": "am_qw5m5j4jk5yzc2c1", "why": "revision", "date": "2026-09-01", "kind": "modified", "label": "제5조(견인 유예시간)", "before": "주차 금지구역에 세워진 기기에 대하여 신고가 접수되면 시장은 운영사에 이를 알리고, 알린 때부터 50분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.[@seg_9w9n8e0vcamexqzj] 다만, 횡단보도와 그 앞뒤 3미터 이내, 버스정류장 승강장과 그 앞뒤 5미터 이내의 장소에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.[@seg_9w9n8e0vcamexqzj]", "rule_no": "제117호", "version_id": "ver_zbkd5vx0fkf3sjwe", "document_id": "doc_wczd37v135x5wbd3"}, {"id": "am_2c2gtr352xwvj570", "why": "revision", "date": "2026-09-01", "kind": "modified", "label": "[별표 1] 견인료와 보관료(제6조제1항 관련)", "before": "| 공유 전동킥보드 | 30,000 | 8,000 [@seg_eyf3130r93vfqte8] |", "rule_no": "제117호", "version_id": "ver_zbkd5vx0fkf3sjwe", "document_id": "doc_wczd37v135x5wbd3"}, {"id": "am_f0qn9j8tx915d315", "why": "revision", "date": "2026-09-01", "kind": "modified", "label": "제8조(신고의 처리)", "before": "시장은 주차 금지구역 신고를 받은 때부터 24시간 이내에 처리 결과를 신고인에게 알려야 한다.[@seg_4q26jj4rysx4xkhm]", "rule_no": "제117호", "version_id": "ver_zbkd5vx0fkf3sjwe", "document_id": "doc_wczd37v135x5wbd3"}, {"id": "am_8kad1dbkkgt62074", "why": "revision", "date": "2026-09-01", "kind": "added", "label": "부칙 <제117호, 2026. 9. 1.>", "rule_no": "제117호", "version_id": "ver_zbkd5vx0fkf3sjwe", "document_id": "doc_wczd37v135x5wbd3"}, {"id": "am_77f9npcfzama8p2s", "why": "revision", "date": "2026-09-01", "kind": "added", "label": "부칙 <제117호, 2026. 9. 1.>", "rule_no": "제117호", "version_id": "ver_zbkd5vx0fkf3sjwe", "document_id": "doc_wczd37v135x5wbd3"}, {"id": "am_2gztrs3s0wvydfdk", "why": "revision", "date": "2026-09-01", "kind": "modified", "label": "[별표 1] 견인료와 보관료(제6조제1항 관련)", "before": "| 공유 전동킥보드 | 30,000 | 8,000 [@seg_eyf3130r93vfqte8] |", "rule_no": "제117호", "version_id": "ver_zbkd5vx0fkf3sjwe", "document_id": "doc_wczd37v135x5wbd3"}, {"id": "am_7f3j4tmecjppsca7", "why": "revision", "date": "2026-09-01", "kind": "modified", "label": "[별표 1] 견인료와 보관료(제6조제1항 관련)", "rule_no": "제117호", "version_id": "ver_zbkd5vx0fkf3sjwe", "document_id": "doc_wczd37v135x5wbd3"}], "categories": ["규정", "가람시", "공유 전동킥보드", "주차 관리"]}', '{seg_gwvzz4x8ebag13vk,seg_xz3j03ke14e5ydjd,seg_5f4w8hgvfjcfy865,seg_42f6n4mbs6rqnnp8,seg_3pf56z153qd65214,seg_41tsmq3nhsbdfw5v,seg_4jy27tzyjrm2wz0w,seg_116mpcc1ckw7wxay,seg_5pjnh4eacmmp8pdp,seg_3q9agb1fn1x9g5ye,seg_xyp9za7jje99wpsj,seg_5qvvwwcc3qw5564j,seg_a1qtgqyecq0cqgzk,seg_4q26jj4rysx4xkhm,seg_9w9n8e0vcamexqzj}', '{doc_wczd37v135x5wbd3}', '{aud_all}', 0, 'faa8d763ea9ec407c1653d84b4b72c2ece1b89e7e70e4a24a8f18be7fa4c0c13', 'source_revision', '원문 개정 반영: 머리말 수정, 제5조(견인 유예시간) 수정, 제8조(신고의 처리) 수정, [별표 1] 견인료와 보관료(제6조제1항 관련) 수정, 부칙 <제117호, 2026. 9. 1.> 신설 (‘원문 그대로 보기’ 절 추가, 절 3개 고침, 원문 인용 1개 추가, 첫 문단 고침)', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "amend", "amend": {"kept": 2, "locked": 1, "changes": 5, "deleted": 0, "ignored": 0, "version": "2026-12-08.5", "inserted": 1, "replaced": 9, "unsupported": 0}, "model": "deepseek/deepseek-v4-flash", "units": 30, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 1, "verify": {"ok": 12, "fix": 3, "cite": 0, "drop": 0, "kinds": {"fact": 15}, "failed": false, "checked": 15, "linking": 0, "misread": 3, "problems": {"time": 3}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 2, "completion_tokens": 2442}, "carried": {"lines": 26, "carried": 25}, "patched": 2, "coverage": 1, "evidence": 15, "sections": 11, "line_gaps": [{"label": "[별표 1] 견인료와 보관료(제6조제1항 관련)", "lines": 1, "covered": 0.83}], "amendments": 8, "patch_rounds": 2, "verify_notes": [{"why": "시행일이 2026-10-01인데 S5의 2026-04-01은 구 시행일임.", "line": "가람시 안에서 공유 전동킥보드의 주차 기준과 무단 주차 기기의 견인 절차를 정한 규정이다. 2026년 3월 2일에 제정되어 2026년 4월 1일부터 시행되며, 운영사와 이용자에게 적용된다. 주차 금지구역, 견인 유예시간, 견인료와 보관료, 신고 처리 절차 등을 규정한다.", "problem": "time", "verdict": "fix"}, {"why": "시행일이 2026-10-01인데 S5의 2026-04-01은 구 시행일임.", "line": "이 규정은 가람시 안에서 공유 전동킥보드를 빌려주는 사업자(이하 \"운영사\")와 이용자가 지켜야 할 주차 기준과 무단으로 세워진 기기의 견인 절차를 정함을 목적으로 한다. 2026년 3월 2일에 제정되어 2026년 10월 1일부터 시행된다.", "problem": "time", "verdict": "fix"}, {"why": "시행일이 10월 1일임을 명시해야 함", "line": "- 부칙 <제117호, 2026. 9. 1.>에 따라 이 규정의 개정 사항이 시행된다.", "problem": "time", "verdict": "fix"}], "dropped_lines": [], "lead_repaired": false, "thin_sections": 2, "cited_segments": 15, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 962, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:18:10.327909+00', 'agent', NULL, NULL),
	('rev_cf47r26jh3wtqxcp', 'art_0dptkn3h05q3va95', 2, '견인 유예시간', '견인 유예시간은 시장이 운영사에 신고 사실을 알린 시점부터 견인을 지연하는 시간을 의미하며, 가람시 규정은 35분, 동부구 세칙은 90분의 유예시간을 적용하고 있다[@seg_5f4w8hgvfjcfy865][@seg_41tsmq3nhsbdfw5v][@seg_6kvvtdvzhwt8hng5]. 동부구 세칙은 2026년 6월 시행 당시 120분이었으나, 2026년 11월 개정을 통해 90분으로 단축되었다[@seg_20q64xk9zmvy35mj][@seg_6kvvtdvzhwt8hng5]. 한편 서린투자리서치는 2026년 5월 보고서에서 견인 유예시간 축소가 비용 증가를 초래할 수 있다고 분석했다[@seg_dkrmak9qzff7a1x1].', '견인 유예시간은 시장이 운영사에 신고 사실을 알린 때부터 견인을 미루는 시간이다[@seg_5f4w8hgvfjcfy865].

## 자료별 내용

{{원문:seg_6kvvtdvzhwt8hng5}}

서린투자리서치는 2026년 5월 7일 보고서에서 가람시가 견인 유예시간을 줄이면 비용이 더 늘어날 수 있다고 보았다[@seg_dkrmak9qzff7a1x1].

## 자료 간 차이

가람시 규정(S5)과 동부구 세칙(S3)은 견인 유예시간이 다르다. 가람시 규정은 35분[@seg_41tsmq3nhsbdfw5v]이고, 동부구 세칙은 90분[@seg_6kvvtdvzhwt8hng5]이다. 동부구 세칙은 가람시 규정보다 넓은 범위의 특례를 정한 것이다.

동부구 세칙의 견인 유예시간은 2026년 6월 1일 시행 당시 120분[@seg_20q64xk9zmvy35mj]이었다가 2026년 11월 16일 개정으로 90분[@seg_6kvvtdvzhwt8hng5]으로 줄었다.', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "conflicts": {"items": [{"a": {"quote": "동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 90분으로 한다.", "segment_id": "seg_6kvvtdvzhwt8hng5"}, "b": {"quote": "동부구 안에서는 견인 유예시간이 120분이고, 견인료는 1건에 25,000원입니다.", "segment_id": "seg_20q64xk9zmvy35mj"}, "topic": "동부구 관할 구역의 견인 유예시간"}], "segments": ["seg_20q64xk9zmvy35mj", "seg_41tsmq3nhsbdfw5v", "seg_5f4w8hgvfjcfy865", "seg_6kvvtdvzhwt8hng5", "seg_dkrmak9qzff7a1x1"], "checked_at": "2026-12-14T05:18:15.040Z"}, "questions": ["견인 유예시간이란 무엇인가", "가람시 견인 유예시간은 몇 분인가", "동부구 견인 유예시간은 몇 분인가", "동부구 견인 유예시간이 변경된 적이 있는가", "견인 유예시간이 없는 곳은 어디인가"], "amendments": [], "categories": ["공유 전동킥보드", "가람시", "주차 규정"]}', '{seg_dkrmak9qzff7a1x1,seg_20q64xk9zmvy35mj,seg_6kvvtdvzhwt8hng5,seg_5f4w8hgvfjcfy865,seg_41tsmq3nhsbdfw5v}', '{doc_6zwh6kga778cg85m,doc_bez6fy5a3944bp5f,doc_t62wj06d0d03jrr3,doc_wczd37v135x5wbd3}', '{aud_all}', 0, 'eddd07ea35739e3783fd9f18670519b39f817099894bf88cc1254ebde5a0123c', 'source_revision', '원문 개정 반영: 가람시 동부구 공유 전동킥보드 주차 운영 세칙 제3조(견인 유예시간) 수정, 가람시 공유 전동킥보드 주차 관리 규정 제5조(견인 유예시간) 수정 (‘자료별 내용’·‘자료 간 차이’ 절 고침, 원문 인용 1개 추가, 첫 문단 고침)', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 4, "claims": {"dropped": 2, "untrusted": 0, "held_lines": [{"why": "number_not_cited", "line": "가람시 공유 전동킥보드 주차 관리 규정(가람시, 제117호, 2026-09-01 개정, 2026-10-01 시행)은 주차 금지구역에 세워진 기기에 대하여 신고가 접수되면 시장이 운영사에 이를 알리고, 알린 때부터 35분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다고 정한다. 다만 제3조제1항제1호 및 제2호의 장소에 세워진 기기는 유예시간 없이 즉시 ", "numbers": ["10"]}, {"why": "number_not_cited", "line": "가람시 동부구 공유 전동킥보드 주차 운영 세칙(가람시, 제15호, 2026-11-16 개정, 2026-12-01 시행)은 동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간을 90분으로 정한다. 구청장이 공고로 지정한 하천 산책로 구간에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.", "numbers": ["12", "01"]}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "folded": ["정의"], "quoted": 0, "verify": {"ok": 6, "fix": 2, "cite": 0, "drop": 0, "kinds": {"fact": 4, "opinion": 1, "synthesis": 3}, "failed": false, "checked": 8, "linking": 0, "misread": 2, "problems": {"number": 2}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 1631}, "patched": 0, "coverage": 1, "evidence": 5, "sections": 3, "line_gaps": [], "amendments": 0, "folded_into": [""], "detail_links": 0, "verify_notes": [{"why": "코드 대조에서 숫자 10이 없다고 했으나 실제 근거에는 35분만 있으므로 숫자 10을 제거", "line": "가람시 공유 전동킥보드 주차 관리 규정(가람시, 제117호, 2026-09-01 개정, 2026-10-01 시행)은 주차 금지구역에 세워진 기기에 대하여 신고가 접수되면 시장이 운영사에 이를 알리고, 알린 때부터 35분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다고 정한다. 다만 ", "problem": "number", "verdict": "fix"}, {"why": "코드 대조에서 숫자 12, 01이 없다고 했으나 실제 근거에는 90분과 2026. 11. 16.만 있으므로 해당 숫자 제거", "line": "가람시 동부구 공유 전동킥보드 주차 운영 세칙(가람시, 제15호, 2026-11-16 개정, 2026-12-01 시행)은 동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간을 90분으로 정한다. 구청장이 공고로 지정한 하천 산책로 구간에 세워진 기기는 유예시간 없이 즉시 견", "problem": "number", "verdict": "fix"}], "dropped_lines": [], "lead_repaired": true, "thin_sections": 1, "cited_segments": 5, "prompt_version": "2026-12-13.1", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 442, "carried_sections": 0, "dropped_off_picture": 0, "outdated_restatements": ["가람 모빌리티 소식 제2호(가람시 교통정책과, 2026-06-30 발행)는 2026년 6월 1일부터 동부구 세칙이 시행되었으며, 동부구 안에서는 견인 유예시간이 120분이고, 동부구 밖에서는 시 규정이 그대로 적용된다고 밝힌다[@seg_20q64xk9zmvy35mj]."]}', '2026-12-14 05:18:13.027437+00', 'agent', NULL, NULL),
	('rev_x43mye43dqa6cmmb', 'art_z2jbz2s16bj70644', 2, '공유 전동킥보드', '가람시에서 운영되는 공유 전동킥보드는 무인 대여 방식으로 빌려주는 최고속도 시속 25킬로미터 이하의 전동킥보드이다[@seg_5f4w8hgvfjcfy865]. 가람시와 동부구는 각각 주차 관리 규정과 세칙을 시행하여 주차 금지구역과 견인 유예시간을 정하고 있으며, 2026년 3월부터 6월까지 견인 실적이 집계되었다[@seg_x2dbktrnf4khrdad][@seg_qmzn0ht8d1bxqy7f][@seg_340jw7medydxs34p]. 거치대 설치는 주변 지역의 주차 준수율을 높이는 효과가 있는 것으로 관찰되었다[@seg_8sswt7qv8t8k4f3w]. (위키 정리: [@seg_5f4w8hgvfjcfy865], [@seg_x2dbktrnf4khrdad], [@seg_qmzn0ht8d1bxqy7f], [@seg_340jw7medydxs34p], [@seg_8sswt7qv8t8k4f3w]의 내용을 종합함)', '## 정의

{{원문:seg_5f4w8hgvfjcfy865}}

- 서린투자리서치는 2026년 5월 7일 보고서에서 퀼론모빌리티를 가람시 공유 전동킥보드 시장의 1위 사업자로 보았다[@seg_6chzdw5v7r7dgwhc].

## 주차 및 견인 규정

「가람시 공유 전동킥보드 주차 관리 규정」이 2026년 4월 1일부터 시행되었다[@seg_340jw7medydxs34p]. 횡단보도, 버스정류장 승강장, 점자블록 위에는 공유 전동킥보드를 세울 수 없으며, 신고가 들어온 기기는 운영사에 알린 뒤 견인 유예시간이 지나면 견인될 수 있다[@seg_340jw7medydxs34p].

견인 유예시간은 시장이 운영사에 신고 사실을 알린 때부터 견인을 미루는 시간을 말한다[@seg_5f4w8hgvfjcfy865]. 가람시 규정상 견인 유예시간은 35분[@seg_41tsmq3nhsbdfw5v](2026-09-01 개정 전 규정에서는 50분[@seg_340jw7medydxs34p])이다. 다만 횡단보도, 버스정류장 승강장, 점자블록 위에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다[@seg_41tsmq3nhsbdfw5v].

가람시 동부구에서는 2026년 6월 1일부터 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」이 시행되었다[@seg_20q64xk9zmvy35mj]. 동부구 관할 구역의 견인 유예시간은 90분[@seg_6kvvtdvzhwt8hng5](2026-11-16 개정 전에는 120분[@seg_20q64xk9zmvy35mj])이며, 견인료는 1건에 25,000원이다[@seg_20q64xk9zmvy35mj]. 구청장이 공고로 지정한 하천 산책로 구간에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다[@seg_6kvvtdvzhwt8hng5]. 동부구 밖에서는 시 규정이 그대로 적용된다[@seg_20q64xk9zmvy35mj].

### 자료 간 차이

가람시 규정[@seg_41tsmq3nhsbdfw5v]과 동부구 세칙[@seg_6kvvtdvzhwt8hng5]은 견인 유예시간이 다르다. 가람시 규정은 35분[@seg_41tsmq3nhsbdfw5v]이고, 동부구 세칙은 90분[@seg_6kvvtdvzhwt8hng5]이다. 동부구 세칙은 동부구 관할 구역에 한해 적용되며, 동부구 밖에서는 시 규정이 적용된다[@seg_20q64xk9zmvy35mj]. (위키 정리: [@seg_41tsmq3nhsbdfw5v], [@seg_6kvvtdvzhwt8hng5], [@seg_20q64xk9zmvy35mj]의 내용을 종합함)

- 가람시 동부구는 2026년 5월 20일 제정된 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」 제3조제2항에 따라 하천 산책로 구간을 즉시 견인 구간으로 지정하여 공고했다[@seg_f3bgt17z2728m5tt][@seg_fafadhk391bkjqmt].

## 견인 실적

규정 시행 전 시범 운영 기간인 2026년 3월 한 달 동안 견인된 공유 전동킥보드는 1,284건이었으며, 견인 사유의 절반 이상은 버스정류장 승강장 주변 주차였다[@seg_zyschq1gpbt82gra]. 이후 가람시 교통정책과는 2026년 5월 8일자 정정 안내에서 집계 과정에서 같은 기기를 두 번 센 36건이 있어 3월 견인 실적을 1,248건으로 바로잡았다[@seg_x2dbktrnf4khrdad].

2026년 4월부터 6월까지 가람시 전체에서 견인된 공유 전동킥보드는 3,906건이었다[@seg_qmzn0ht8d1bxqy7f].

## 거치대 효과

가람 도시모빌리티 연구실은 2026년 2월 10일 발행한 실무 노트에서 가람시 시범 지역에 거치대 여섯 곳을 설치하기 전과 후를 관찰한 결과를 보고했다[@seg_2sg0f03d5aa3vh7x][@seg_8sswt7qv8t8k4f3w]. 거치대에서 300미터 안에서는 시 규정 초안에 맞게 주차된 비율이 71.2%에서 88.6%로 올랐고, 거치대에서 먼 곳에서는 69.8%에서 71.5%로 거의 변하지 않았다[@seg_8sswt7qv8t8k4f3w]. 거치대는 이동 경로 위에 있을 때 주로 이용자가 이동을 마치는 곳을 바꾼다[@seg_8sswt7qv8t8k4f3w].', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "conflicts": {"items": [{"a": {"quote": "동부구 안에서는 견인 유예시간이 120분이고", "segment_id": "seg_20q64xk9zmvy35mj"}, "b": {"quote": "동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 90분으로 한다.", "segment_id": "seg_6kvvtdvzhwt8hng5"}, "topic": "견인 유예시간"}, {"a": {"quote": "신고가 들어온 기기는 운영사에 알린 뒤 50분이 지나면 견인될 수 있습니다.", "segment_id": "seg_340jw7medydxs34p"}, "b": {"quote": "알린 때부터 35분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.", "segment_id": "seg_41tsmq3nhsbdfw5v"}, "topic": "견인 유예시간 (시 규정)"}], "segments": ["seg_20q64xk9zmvy35mj", "seg_2sg0f03d5aa3vh7x", "seg_340jw7medydxs34p", "seg_41tsmq3nhsbdfw5v", "seg_5f4w8hgvfjcfy865", "seg_6chzdw5v7r7dgwhc", "seg_6kvvtdvzhwt8hng5", "seg_8sswt7qv8t8k4f3w", "seg_f3bgt17z2728m5tt", "seg_fafadhk391bkjqmt", "seg_qmzn0ht8d1bxqy7f", "seg_x2dbktrnf4khrdad", "seg_zyschq1gpbt82gra"], "checked_at": "2026-12-14T05:18:16.439Z"}, "questions": ["공유 전동킥보드의 정의는 무엇인가", "가람시에서 공유 전동킥보드 견인 유예시간은 얼마인가", "가람시 동부구의 견인 유예시간은 얼마인가", "2026년 3월 견인된 공유 전동킥보드는 몇 건인가", "거치대가 공유 전동킥보드 주차에 미치는 영향은 무엇인가"], "amendments": [], "categories": ["가람시", "교통", "공유 모빌리티", "규정"]}', '{seg_6chzdw5v7r7dgwhc,seg_x2dbktrnf4khrdad,seg_20q64xk9zmvy35mj,seg_6kvvtdvzhwt8hng5,seg_qmzn0ht8d1bxqy7f,seg_f3bgt17z2728m5tt,seg_2sg0f03d5aa3vh7x,seg_8sswt7qv8t8k4f3w,seg_fafadhk391bkjqmt,seg_wh4tsja2fnsyg30a,seg_340jw7medydxs34p,seg_41tsmq3nhsbdfw5v,seg_zyschq1gpbt82gra,seg_5f4w8hgvfjcfy865}', '{doc_6zwh6kga778cg85m,doc_7kz8b5wtbpt56hs3,doc_bez6fy5a3944bp5f,doc_hj6egzphyh7xjcq0,doc_s97s779x4b3mngwf,doc_t62wj06d0d03jrr3,doc_w40pbqv1pf3c5k58,doc_wczd37v135x5wbd3}', '{aud_all}', 0, 'dc6bce25a9d088bd39c4b104cd8388b89bc148d404ea9e9219f8840e7af9b825', 'source_revision', '원문 개정 반영: 가람시 동부구 공유 전동킥보드 주차 운영 세칙 머리말 수정, 가람시 동부구 공유 전동킥보드 주차 운영 세칙 제3조(견인 유예시간) 수정, 가람시 공유 전동킥보드 주차 관리 규정 제5조(견인 유예시간) 수정 (‘관련 원문’ 절 삭제, ‘정의’·‘주차 및 견인 규정’ 절 고침, 첫 문단 고침)', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 9, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 1, "fix": 6, "cite": 0, "drop": 0, "kinds": {"fact": 4, "opinion": 1, "synthesis": 2}, "failed": false, "checked": 7, "linking": 0, "misread": 6, "problems": {"time": 2, "number": 1, "opinion_as_fact": 1, "unmarked_synthesis": 2}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 2308}, "patched": 3, "coverage": 1, "evidence": 14, "sections": 5, "line_gaps": [], "amendments": 0, "detail_links": 0, "patch_rounds": 2, "verify_notes": [{"why": "여러 출처를 견주거나 묶은 줄인데 종합임을 문장으로 밝히지 않음", "line": "가람시에서 운영되는 공유 전동킥보드는 무인 대여 방식으로 빌려주는 최고속도 시속 25킬로미터 이하의 전동킥보드이다. 가람시와 동부구는 각각 주차 관리 규정과 세칙을 시행하여 주차 금지구역과 견인 유예시간을 정하고 있으며, 2026년 3월부터 6월까지 견인 실적이 집계되었다. 거치대 설치", "problem": "unmarked_synthesis", "verdict": "fix"}, {"why": "50분은 개정 전 규정이므로 시점을 명시해야 함", "line": "견인 유예시간은 시장이 운영사에 신고 사실을 알린 때부터 견인을 미루는 시간을 말한다. 가람시 규정상 견인 유예시간은 35분(2026-09-01 개정 전에는 50분)이다. 다만 횡단보도, 버스정류장 승강장, 점자블록 위에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.", "problem": "time", "verdict": "fix"}, {"why": "120분은 개정 전이므로 시점을 명시해야 함", "line": "가람시 동부구에서는 2026년 6월 1일부터 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」이 시행되었다. 동부구 관할 구역의 견인 유예시간은 90분(2026-11-16 개정 전에는 120분)이며, 견인료는 1건에 25,000원이다. 구청장이 공고로 지정한 하천 산책로 구간에 세워진 ", "problem": "time", "verdict": "fix"}, {"why": "여러 출처를 견주는 줄인데 종합임을 문장으로 밝히지 않음", "line": "가람시 규정과 동부구 세칙은 견인 유예시간이 다르다. 가람시 규정은 35분이고, 동부구 세칙은 90분이다. 동부구 세칙은 동부구 관할 구역에 한해 적용되며, 동부구 밖에서는 시 규정이 적용된다.", "problem": "unmarked_synthesis", "verdict": "fix"}, {"why": "근거는 서린투자리서치의 의견이므로 확정된 사실로 쓰면 안 됨", "line": "- 공유 전동킥보드 시장의 1위 사업자는 퀼론모빌리티이다.", "problem": "opinion_as_fact", "verdict": "fix"}, {"why": "근거[S1]에 ''20''이라는 숫자가 없음; 제정일은 [S2]에 있음.", "line": "- 가람시 동부구는 2026년 5월 20일 제정된 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」 제3조제2항에 따라 하천 산책로 구간을 즉시 견인 구간으로 지정하여 공고했다.", "problem": "number", "verdict": "fix"}], "dropped_lines": [], "lead_repaired": false, "thin_sections": 0, "cited_segments": 13, "prompt_version": "2026-12-13.1", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 1181, "carried_sections": 3, "dropped_off_picture": 0}', '2026-12-14 05:18:13.563886+00', 'agent', NULL, NULL),
	('rev_8zchbhhkqszk260j', 'art_3mmydk24nf8as8m6', 1, 'Quillon Mobility 증권사 전망 변화', '', '## 연표
| 날짜 | 변경 내용 | 출처 |
| --- | --- | --- |
| 2026-04-14 | Ninefold Research가 Quillon Mobility에 대해 Buy 등급, 목표주가 48,000원으로 분석 개시 | [@seg_5nvmz6hgn723ke10] |
| 2026-08-20 | Ninefold Research가 등급을 Buy에서 Hold로, 목표주가를 48,000원에서 41,500원으로 하향 조정 | [@seg_cvafdjnvt6z81ej8][@seg_np9nvjtr7gp2cj3c] |', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "questions": ["Ninefold Research가 Quillon Mobility에 대해 낸 전망은 무엇인가", "Quillon Mobility의 목표주가가 어떻게 변했나", "Ninefold Research가 Quillon Mobility 등급을 바꾼 이유는 무엇인가"], "amendments": [], "categories": ["증권사 전망", "Quillon Mobility", "Ninefold Research"]}', '{seg_5nvmz6hgn723ke10,seg_f1v7psq7ffmz61aa,seg_jz2v5h8ern436jxf,seg_nsmq4kgvc3gz5gzq,seg_cvafdjnvt6z81ej8,seg_np9nvjtr7gp2cj3c,seg_hkpykspcazj7kcxj,seg_th4bedq1apfpaby1}', '{doc_25t0y373gv3qbttr,doc_xdppx9gkh79wdgq1}', '{aud_all}', 0, '17a07679f2466533d29ee651bf48baebd09bda00e50ba2a038ea35090b22d8c4', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 3, "claims": {"dropped": 2, "untrusted": 0, "held_lines": [{"why": "number_not_cited", "line": "Ninefold Research는 2026년 4월 14일자 보고서에서 Quillon Mobility Co., Ltd.에 대해 Buy 등급과 12개월 목표주가 48,000원을 제시하며 분석을 시작했다. 동 보고서는 FY2026 매출을 1,824억 원, 영업이익률을 9.1%로 전망했으며, 이는 평균 7,300대의 활성 스쿠터와 4분기 기준 분기 250만 회 이", "numbers": ["1824", "250"]}, {"why": "number_not_cited", "line": "Ninefold Research는 2026년 8월 20일자 보고서에서 Quillon Mobility에 대한 등급을 Buy에서 Hold로, 12개월 목표주가를 48,000원에서 41,500원으로 하향 조정했다. 이 보고서는 2026년 4월 14일자 보고서의 전망을 대체하며, FY2026 매출 전망을 1,824억 원에서 1,639억 원으로, 영업이익률 전망을 ", "numbers": ["1824", "1639"]}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 3, "fix": 3, "cite": 0, "drop": 0, "kinds": {"fact": 3, "forecast": 2, "synthesis": 1}, "failed": false, "checked": 6, "linking": 0, "misread": 3, "problems": {"number": 3}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 1, "completion_tokens": 1582}, "patched": 0, "coverage": 1, "evidence": 8, "sections": 1, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [{"why": "근거에 ''12개월''이라는 기간이 명시되지 않음.", "line": "| 2026-04-14 | Ninefold Research가 Quillon Mobility에 대해 Buy 등급, 12개월 목표주가 48,000원으로 분석 개시 |  |", "problem": "number", "verdict": "fix"}, {"why": "근거에 숫자 1824, 250이 없음; 182.4와 2.5 million으로 표기됨.", "line": "Ninefold Research는 2026년 4월 14일자 보고서에서 Quillon Mobility Co., Ltd.에 대해 Buy 등급과 12개월 목표주가 48,000원을 제시하며 분석을 시작했다. 동 보고서는 FY2026 매출을 1,824억 원, 영업이익률을 9.1%로 전망했으며, ", "problem": "number", "verdict": "fix"}, {"why": "근거에 숫자 1824, 1639가 없음; 182.4와 163.9로 표기됨.", "line": "Ninefold Research는 2026년 8월 20일자 보고서에서 Quillon Mobility에 대한 등급을 Buy에서 Hold로, 12개월 목표주가를 48,000원에서 41,500원으로 하향 조정했다. 이 보고서는 2026년 4월 14일자 보고서의 전망을 대체하며, FY2026 ", "problem": "number", "verdict": "fix"}], "dropped_lines": [{"why": "number", "line": "Ninefold Research는 2026년 8월 20일 기준으로 Quillon Mobility Co., Ltd.에 대해 Hold 등급과 12개월 목표주가 41,500원을 제시했다. 이는 같은 증권사가 2026년 4월 14일에 발표한 Buy 등급과 목표주가 48,000원을 대체한 것이다.", "numbers": ["8", "4"]}], "lead_repaired": false, "thin_sections": 0, "cited_segments": 3, "prompt_version": "2026-12-13.1+synthesis1", "dropped_numbers": 1, "dropped_uncited": 0, "evidence_tokens": 619, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:18:39.467028+00', 'agent', NULL, NULL),
	('rev_wcb065t4w1mp08x5', 'art_56ftn30q8gyvkjnz', 1, 'Quillon Mobility 목표주가 및 실적 전망 변화', 'Ninefold Research는 2026년 4월 Quillon Mobility에 대해 Buy 등급과 목표주가 48,000원을 제시했으나, 2026년 8월 Garam City의 전동 스쿠터 주차 규제 강화(견인 유예 시간 단축 및 보관료 인상)를 반영해 등급을 Hold로, 목표주가를 41,500원으로 하향 조정했다. 같은 기간 Quillon Mobility의 2026년 상반기 실적은 매출 83,090백만 원, 영업이익 3,735백만 원을 기록했다.[@seg_5nvmz6hgn723ke10][@seg_cvafdjnvt6z81ej8][@seg_w0ntepqz39xk08r4]', '## Ninefold Research의 전망 변화와 Quillon Mobility 실적 비교

### Ninefold Research의 전망 변화

| 항목 | 2026년 4월 전망 (Ninefold Research) | 2026년 8월 전망 (Ninefold Research) |
| --- | --- | --- |
| 2026 회계연도 매출 (십억 원) | 182.4 | 163.9 [@seg_jz2v5h8ern436jxf][@seg_hkpykspcazj7kcxj] |
| 2026 회계연도 영업이익률 (%) | 9.1 | 6.2 [@seg_jz2v5h8ern436jxf][@seg_hkpykspcazj7kcxj] |
| 목표주가 (원) | 48,000 | 41,500 [@seg_hkpykspcazj7kcxj] |
| 등급 | Buy | Hold [@seg_hkpykspcazj7kcxj] |

### Quillon Mobility의 2026년 상반기 실적

Quillon Mobility Co., Ltd.는 2026년 8월 14일 발행한 운영 보고서에서 2026년 상반기 매출이 83,090백만 원, 영업이익이 3,735백만 원(영업이익률 4.5%)이라고 밝혔다[@seg_w0ntepqz39xk08r4]. 이는 2025년 상반기 대비 3.9% 증가한 수치다[@seg_w0ntepqz39xk08r4]. 구체적인 지표는 다음과 같다.

| 지표 | 2025년 상반기 | 2026년 상반기 | 변화 |
| --- | --- | --- | --- |
| 매출 (백만 원) | - | 83,090 | +3.9% [@seg_w0ntepqz39xk08r4] |
| 영업이익 (백만 원) | - | 3,735 | - [@seg_w0ntepqz39xk08r4] |
| 영업이익률 (%) | - | 4.5 | - [@seg_w0ntepqz39xk08r4] |
| 가동 스쿠터 (평균, 대) | 6,750 | 7,275 | +7.8% [@seg_wnk72ntc4ph1cyac] |
| 이용 건수 (천 건) | 4,520 | 5,090 | +12.6% [@seg_wnk72ntc4ph1cyac] |
| 스쿠터당 일일 이용 건수 (회) | 3.70 | 3.87 | +0.17 [@seg_wnk72ntc4ph1cyac] |
| 일일 배터리 교체 횟수 (회) | 1,180 | 1,105 | -6.4% [@seg_wnk72ntc4ph1cyac] |

### 분기별 실적 추이

| 분기 | 매출 (백만 원) | 이용 건수 (천 건) | 가동 스쿠터 (대) | 견인 및 보관료 (백만 원) |
| --- | --- | --- | --- | --- |
| 2025년 3분기 | 38,420 | 2,310 | 6,800 | 88.6 [@seg_hxzg5pqmkjpz7852] |
| 2025년 4분기 | 36,950 | 2,105 | 6,900 | 94.2 [@seg_hxzg5pqmkjpz7852] |
| 2026년 1분기 | 39,880 | 2,402 | 7,150 | 103.4 [@seg_hxzg5pqmkjpz7852] |
| 2026년 2분기 | 43,210 | 2,688 | 7,400 | 124.1 [@seg_hxzg5pqmkjpz7852] |

## 출처 비교 (AI 정리)

- **규제 영향**: Ninefold Research는 규제 개정(견인 유예 시간 50분→35분, 보관료 8,000원→12,000원)을 전망 하향의 주된 이유로 제시했다[@seg_1htv0q8rs0myw5h6]. Quillon Mobility는 2026년 상반기 보고서에서 동일한 규제 변화를 언급하며 4분기 비용 증가를 예상했다[@seg_f6sn3v2c8ezz1szt].
- **견인 및 보관료 추이**: Quillon Mobility의 분기별 견인 및 보관료는 2025년 3분기 88.6백만 원에서 2026년 2분기 124.1백만 원으로 증가했다[@seg_hxzg5pqmkjpz7852]. Ninefold Research는 2026년 2분기 견인 및 보관료가 1분기 대비 20% 증가했다고 분석했다[@seg_1htv0q8rs0myw5h6].', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "questions": ["Quillon Mobility 목표주가가 어떻게 변했나", "Ninefold Research가 Quillon Mobility 등급을 내린 이유는", "Quillon Mobility 2026년 상반기 실적은", "Garam City의 새 전동 스쿠터 규제 내용은"], "amendments": [], "categories": ["증권사 리포트", "실적 전망", "목표주가", "전동 스쿠터"]}', '{seg_5nvmz6hgn723ke10,seg_f1v7psq7ffmz61aa,seg_jz2v5h8ern436jxf,seg_nsmq4kgvc3gz5gzq,seg_hxzg5pqmkjpz7852,seg_ega22kmbqqhrrpv3,seg_w0ntepqz39xk08r4,seg_wnk72ntc4ph1cyac,seg_f6sn3v2c8ezz1szt,seg_cvafdjnvt6z81ej8,seg_np9nvjtr7gp2cj3c,seg_1htv0q8rs0myw5h6,seg_hkpykspcazj7kcxj,seg_th4bedq1apfpaby1}', '{doc_25t0y373gv3qbttr,doc_s6vcca1g9k1a5hh7,doc_x1bym0n10r8zqck4,doc_xdppx9gkh79wdgq1}', '{aud_all}', 0, '883153764eb7f86fe0b35b42f595222ade2b6a4fa218ad0c655493f42b9cff61', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 21, "claims": {"dropped": 5, "untrusted": 0, "held_lines": [{"why": "number_not_cited", "line": "Ninefold Research는 2026년 4월 14일 Quillon Mobility Co., Ltd.에 대해 Buy 등급과 12개월 목표주가 48,000원으로 분석을 시작했다. 같은 해 8월 20일에는 등급을 Buy에서 Hold로, 목표주가를 48,000원에서 41,500원으로 하향 조정했다. 이는 Garam City가 2026년 10월 1일부터 시행하", "numbers": ["10"]}, {"why": "number_not_cited", "line": "Ninefold Research는 2026년 4월 보고서에서 2026 회계연도 매출 1,824억 원, 영업이익률 9.1%를 전망했다. 2026년 8월 보고서에서는 2026 회계연도 매출 전망을 1,639억 원으로, 영업이익률 전망을 6.2%로 각각 낮췄다.", "numbers": ["1824", "1639"]}, {"why": "number_not_cited", "line": "Ninefold Research는 2026년 8월 보고서에서 전망 하향의 원인으로 Garam City의 규제 개정을 꼽았다. 개정안은 견인 유예 시간을 50분에서 35분으로 단축하고, 견인된 스쿠터의 일일 보관료를 8,000원에서 12,000원으로 인상한다. Ninefold Research는 2026년 2분기 Quillon Mobility가 지급한 견인 및", "numbers": ["2410"]}, {"why": "number_not_cited", "line": "Garam City의 개정된 규정은 2026년 10월 1일부터 시행된다. Quillon Mobility는 2026년 상반기 운영 보고서에서 4분기에 견인 및 보관 비용이 증가할 것으로 예상했으며, 9월 말까지 동부구에 RoveDock 도킹 스테이션 40기를 개장할 계획이라고 밝혔다. Ninefold Research는 2026년 8월 보고서에서 RoveDoc", "numbers": ["10"]}, {"why": "number_not_cited", "line": "- **전망 변화**: Ninefold Research는 2026년 4월에서 8월 사이에 Quillon Mobility의 2026 회계연도 매출 전망을 1,824억 원에서 1,639억 원으로, 영업이익률 전망을 9.1%에서 6.2%로 하향 조정했다. 이는 같은 기간 Quillon Mobility가 발표한 2026년 상반기 실적(매출 830.9억 원, 영업이", "numbers": ["1824", "1639", "830.9"]}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 19, "fix": 6, "cite": 0, "drop": 1, "kinds": {"fact": 16, "opinion": 2, "forecast": 5, "synthesis": 2}, "failed": false, "checked": 26, "linking": 0, "misread": 6, "problems": {"number": 2, "not_stated": 1, "opinion_as_fact": 4}, "unquoted": 0, "unverified": 0, "unsupported": 1, "cites_unquoted": 10, "completion_tokens": 4663}, "patched": 0, "coverage": 1, "evidence": 14, "sections": 5, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [{"why": "등급과 목표주가는 Ninefold Research의 의견/전망이므로 ''제시했다''는 사실처럼 썼으나 근거는 의견임. 영업이익은 [S7]에 있으나 ''영업이익''이라는 단어가 없으므로 ''영업이익''을 ''operating pr", "line": "Ninefold Research는 2026년 4월 Quillon Mobility에 대해 Buy 등급과 목표주가 48,000원을 제시했으나, 2026년 8월 Garam City의 전동 스쿠터 주차 규제 강화(견인 유예 시간 단축 및 보관료 인상)를 반영해 등급을 Hold로, 목표주가를 4", "problem": "opinion_as_fact", "verdict": "fix"}, {"why": "등급과 목표주가는 Ninefold Research의 의견/전망이므로 ''분석을 시작했다''는 사실처럼 썼으나 근거는 의견임. 숫자 10은 [S12]에 없으므로 제거.", "line": "Ninefold Research는 2026년 4월 14일 Quillon Mobility Co., Ltd.에 대해 Buy 등급과 12개월 목표주가 48,000원으로 분석을 시작했다. 같은 해 8월 20일에는 등급을 Buy에서 Hold로, 목표주가를 48,000원에서 41,500원으로 하향", "problem": "opinion_as_fact", "verdict": "fix"}, {"why": "전망을 사실처럼 썼음. ''전망했다''로 고침. 숫자 1824, 1639는 [S3][S13]에 있음.", "line": "Ninefold Research는 2026년 4월 보고서에서 2026 회계연도 매출 1,824억 원, 영업이익률 9.1%를 전망했다. 2026년 8월 보고서에서는 2026 회계연도 매출 전망을 1,639억 원으로, 영업이익률 전망을 6.2%로 각각 낮췄다.", "problem": "opinion_as_fact", "verdict": "fix"}, {"why": "규제 개정은 사실이지만, 전망 하향 원인은 Ninefold Research의 의견/분석이므로 ''꼽았다''는 의견으로 처리. 숫자 2410은 [S12]에 124.1 million으로 있음.", "line": "Ninefold Research는 2026년 8월 보고서에서 전망 하향의 원인으로 Garam City의 규제 개정을 꼽았다. 개정안은 견인 유예 시간을 50분에서 35분으로 단축하고, 견인된 스쿠터의 일일 보관료를 8,000원에서 12,000원으로 인상한다. Ninefold Resear", "problem": "opinion_as_fact", "verdict": "fix"}, {"why": "근거 번호가 없으며, [S5]는 분기별 실적 표를 제공하지만 ''다음과 같다''는 문장 자체는 근거에 없음.", "line": "Quillon Mobility의 분기별 실적은 다음과 같다.", "problem": "not_stated", "verdict": "drop"}, {"why": "근거에 없는 숫자 10 제거", "line": "Garam City의 개정된 규정은 2026년 10월 1일부터 시행된다. Quillon Mobility는 2026년 상반기 운영 보고서에서 4분기에 견인 및 보관 비용이 증가할 것으로 예상했으며, 9월 말까지 동부구에 RoveDock 도킹 스테이션 40기를 개장할 계획이라고 밝혔다. N", "problem": "number", "verdict": "fix"}, {"why": "근거에 없는 숫자 1824, 1639, 830.9 제거", "line": "- **전망 변화**: Ninefold Research는 2026년 4월에서 8월 사이에 Quillon Mobility의 2026 회계연도 매출 전망을 1,824억 원에서 1,639억 원으로, 영업이익률 전망을 9.1%에서 6.2%로 하향 조정했다. 이는 같은 기간 Quillon Mob", "problem": "number", "verdict": "fix"}], "dropped_lines": [{"why": "number", "line": "지역별로는 동부구가 매출 31,420백만 원(전년 동기 대비 +6.2%), 영업이익 2,140백만 원(영업이익률 6.8%)을 기록했다. 서부구는 매출 28,960백만 원(전년 동기 대비 -3.8%), 영업손실 310백만 원(영업이익률 -1.1%)을 기록했으며, 이는 5월에 강변 구역에서 스쿠터 120대를 이동하는 비용이 포함된 결과다. 도심은 매출 22,7", "numbers": ["5"]}], "lead_repaired": false, "thin_sections": 0, "cited_segments": 9, "prompt_version": "2026-12-13.1+synthesis1", "dropped_numbers": 1, "dropped_uncited": 0, "evidence_tokens": 1288, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:18:50.483601+00', 'agent', NULL, NULL),
	('rev_svxm08wxcw1bc69x', 'art_rxq8wva28sads82k', 2, 'Quillon Mobility: initiating coverage with Buy, target price KRW 48,000', 'Ninefold Research는 RoveDock이 Garam City 주차 규제 하에 견인되는 스쿠터 수를 줄일 것으로 본다[@seg_ah3ccwvk5x66em9a]. 현행 규정에 따르면 신고된 스쿠터는 운영자에게 통보된 후 50분이 지나면 견인될 수 있으며, 견인된 스쿠터 한 대당 Quillon에 KRW 30,000의 견인 수수료와 일일 보관료가 발생한다[@seg_ah3ccwvk5x66em9a].', '## 재무 전망

| 항목 | FY2025 (실적) | FY2026 (전망) |
| --- | --- | --- |
| 매출 (십억 원) | 160.0 | 182.4 [@seg_jz2v5h8ern436jxf] |
| 영업이익률 (%) | 7.4 | 9.1 [@seg_jz2v5h8ern436jxf] |
| 활성 스쿠터 (평균, 대) | 6,850 | 7,300 [@seg_jz2v5h8ern436jxf] |

## 매수 추천 이유
Ninefold Research는 RoveDock이 Garam City 주차 규제 하에 견인되는 스쿠터 수를 줄일 것으로 본다[@seg_ah3ccwvk5x66em9a]. 현행 규정에 따르면 신고된 스쿠터는 운영자에게 통보된 후 50분이 지나면 견인될 수 있으며, 견인된 스쿠터 한 대당 Quillon에 KRW 30,000의 견인 수수료와 일일 보관료가 발생한다[@seg_ah3ccwvk5x66em9a].

## 위험 요인
Ninefold Research는 주요 위험으로 규제를 꼽았다[@seg_nsmq4kgvc3gz5gzq]. Garam City에서 견인 유예 시간이 단축되거나 보관료가 인상되면 Quillon의 비용이 증가할 수 있다[@seg_nsmq4kgvc3gz5gzq]. 두 번째 위험은 라이더의 도크 채택 속도가 느려지는 것이다[@seg_nsmq4kgvc3gz5gzq].

## 원문 그대로 보기

**Summary**

{{원문:seg_f1v7psq7ffmz61aa}}

**Forecasts**

{{원문:seg_jz2v5h8ern436jxf}}

이 줄은 편집을 되돌릴 수 있음을 보이려고 시연 스크립트가 덧붙였다.', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "human": {"lines": [{"h": "a6b4b03d1cfcc27f", "by": "관리자", "seq": 2}]}, "aliases": [], "questions": ["Quillon Mobility의 투자 등급과 목표 주가는 무엇인가?", "Ninefold Research가 Quillon Mobility에 대해 Buy를 제시한 이유는 무엇인가?", "Quillon Mobility의 FY2026 재무 전망은 어떠한가?", "RoveDock이 Quillon Mobility의 비용에 미치는 영향은 무엇인가?", "Quillon Mobility의 주요 위험 요인은 무엇인가?"], "amendments": [], "categories": ["증권사 리포트", "주식 분석", "전동 스쿠터", "Ninefold Research"]}', '{seg_5nvmz6hgn723ke10,seg_f1v7psq7ffmz61aa,seg_jz2v5h8ern436jxf,seg_ah3ccwvk5x66em9a,seg_nsmq4kgvc3gz5gzq}', '{doc_25t0y373gv3qbttr}', '{aud_all}', 0, '8a4dffd60a4453a49fa99da34ca40d08e6be965bb71461957f6cad4c0e78f8d6', 'edit', 'demo: an edit to undo', 'user:usr_nx7ececfyccha2jx', NULL, '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 6, "claims": {"dropped": 2, "untrusted": 0, "held_lines": [{"why": "number_not_cited", "line": "Ninefold Research는 FY2026 매출을 1,824억 원으로 전망하며, 이는 FY2025 대비 14% 증가한 수치이다. FY2026 영업이익률은 9.1%로 예상된다. 이 전망은 2026년 평균 활성 스쿠터 7,300대와 4분기 기준 분기당 250만 회 이용을 가정한다.", "numbers": ["1824", "250"]}, {"why": "number_not_cited", "line": "Ninefold Research는 2026년 4월 14일자 보고서에서 Quillon Mobility Co., Ltd.에 대해 Buy 등급과 12개월 목표 주가 KRW 48,000을 제시하며 분석을 시작했다. 보고서는 FY2026 매출 1,824억 원, 영업이익률 9.1%를 전망하고, RoveDock 도입이 견인 비용을 줄여 수익성을 개선할 것으로 보았다. ", "numbers": ["1824"]}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 2, "verify": {"ok": 5, "fix": 3, "cite": 0, "drop": 0, "kinds": {"fact": 4, "opinion": 2, "forecast": 1, "synthesis": 1}, "failed": false, "checked": 8, "linking": 0, "misread": 3, "problems": {"number": 1, "subject": 1, "unmarked_synthesis": 1}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 2, "completion_tokens": 1511}, "carried": {"lines": 7, "carried": 7}, "patched": 0, "coverage": 1, "evidence": 5, "sections": 3, "line_gaps": [], "amendments": 0, "detail_links": 0, "lead_settled": {"left": 2, "fromBody": 0, "fromLead": 0}, "verify_notes": [{"why": "여러 출처를 종합했으나 문장에 종합임을 밝히지 않음", "line": "Ninefold Research는 2026년 4월 14일자 보고서에서 Quillon Mobility Co., Ltd.에 대해 Buy 등급과 12개월 목표 주가 KRW 48,000을 제시하며 분석을 시작했다. 보고서는 FY2026 매출 1,824억 원, 영업이익률 9.1%를 전망하고, R", "problem": "unmarked_synthesis", "verdict": "fix"}, {"why": "원문 ''fleet''은 ''차량대''로 번역해야 함", "line": "Ninefold Research는 2026년 4월 14일자 보고서에서 Quillon Mobility Co., Ltd.에 대해 Buy 등급과 12개월 목표 주가 KRW 48,000을 제시하며 분석을 시작했다. Quillon은 Garam City에서 가장 큰 공유 전동 스쿠터 차량을 운영하", "problem": "subject", "verdict": "fix"}, {"why": "숫자는 근거에 있음, 코드 대조 오류로 인한 fix 불필요", "line": "Ninefold Research는 FY2026 매출을 1,824억 원으로 전망하며, 이는 FY2025 대비 14% 증가한 수치이다. FY2026 영업이익률은 9.1%로 예상된다. 이 전망은 2026년 평균 활성 스쿠터 7,300대와 4분기 기준 분기당 250만 회 이용을 가정한다.", "problem": "number", "verdict": "fix"}], "dropped_lines": [{"why": "number", "line": "Ninefold Research는 2026년 4월 14일자 보고서에서 Quillon Mobility Co., Ltd.에 대해 Buy 등급과 12개월 목표 주가 KRW 48,000을 제시하며 분석을 시작했다. Quillon은 Garam City에서 가장 큰 공유 전동 스쿠터 차량대를 운영하며, 스쿠터를 충전하고 인도에서 치우는 도킹 스테이션 RoveDock을", "numbers": ["4"]}], "lead_repaired": false, "thin_sections": 0, "cited_segments": 4, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 1, "dropped_uncited": 0, "evidence_tokens": 410, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:20:39.114672+00', 'user', 'usr_nx7ececfyccha2jx', '관리자'),
	('rev_tqqt341558n6766e', 'art_rxq8wva28sads82k', 3, 'Quillon Mobility: initiating coverage with Buy, target price KRW 48,000', 'Ninefold Research는 RoveDock이 Garam City 주차 규제 하에 견인되는 스쿠터 수를 줄일 것으로 본다[@seg_ah3ccwvk5x66em9a]. 현행 규정에 따르면 신고된 스쿠터는 운영자에게 통보된 후 50분이 지나면 견인될 수 있으며, 견인된 스쿠터 한 대당 Quillon에 KRW 30,000의 견인 수수료와 일일 보관료가 발생한다[@seg_ah3ccwvk5x66em9a].', '## 재무 전망

| 항목 | FY2025 (실적) | FY2026 (전망) |
| --- | --- | --- |
| 매출 (십억 원) | 160.0 | 182.4 [@seg_jz2v5h8ern436jxf] |
| 영업이익률 (%) | 7.4 | 9.1 [@seg_jz2v5h8ern436jxf] |
| 활성 스쿠터 (평균, 대) | 6,850 | 7,300 [@seg_jz2v5h8ern436jxf] |

## 매수 추천 이유
Ninefold Research는 RoveDock이 Garam City 주차 규제 하에 견인되는 스쿠터 수를 줄일 것으로 본다[@seg_ah3ccwvk5x66em9a]. 현행 규정에 따르면 신고된 스쿠터는 운영자에게 통보된 후 50분이 지나면 견인될 수 있으며, 견인된 스쿠터 한 대당 Quillon에 KRW 30,000의 견인 수수료와 일일 보관료가 발생한다[@seg_ah3ccwvk5x66em9a].

## 위험 요인
Ninefold Research는 주요 위험으로 규제를 꼽았다[@seg_nsmq4kgvc3gz5gzq]. Garam City에서 견인 유예 시간이 단축되거나 보관료가 인상되면 Quillon의 비용이 증가할 수 있다[@seg_nsmq4kgvc3gz5gzq]. 두 번째 위험은 라이더의 도크 채택 속도가 느려지는 것이다[@seg_nsmq4kgvc3gz5gzq].

## 원문 그대로 보기

**Summary**

{{원문:seg_f1v7psq7ffmz61aa}}

**Forecasts**

{{원문:seg_jz2v5h8ern436jxf}}', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "questions": ["Quillon Mobility의 투자 등급과 목표 주가는 무엇인가?", "Ninefold Research가 Quillon Mobility에 대해 Buy를 제시한 이유는 무엇인가?", "Quillon Mobility의 FY2026 재무 전망은 어떠한가?", "RoveDock이 Quillon Mobility의 비용에 미치는 영향은 무엇인가?", "Quillon Mobility의 주요 위험 요인은 무엇인가?"], "amendments": [], "categories": ["증권사 리포트", "주식 분석", "전동 스쿠터", "Ninefold Research"]}', '{seg_5nvmz6hgn723ke10,seg_f1v7psq7ffmz61aa,seg_jz2v5h8ern436jxf,seg_ah3ccwvk5x66em9a,seg_nsmq4kgvc3gz5gzq}', '{doc_25t0y373gv3qbttr}', '{aud_all}', 0, '8a4dffd60a4453a49fa99da34ca40d08e6be965bb71461957f6cad4c0e78f8d6', 'revert', 'r1로 되돌림 — demo: undo the edit', 'user:usr_nx7ececfyccha2jx', NULL, '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 6, "claims": {"dropped": 2, "untrusted": 0, "held_lines": [{"why": "number_not_cited", "line": "Ninefold Research는 FY2026 매출을 1,824억 원으로 전망하며, 이는 FY2025 대비 14% 증가한 수치이다. FY2026 영업이익률은 9.1%로 예상된다. 이 전망은 2026년 평균 활성 스쿠터 7,300대와 4분기 기준 분기당 250만 회 이용을 가정한다.", "numbers": ["1824", "250"]}, {"why": "number_not_cited", "line": "Ninefold Research는 2026년 4월 14일자 보고서에서 Quillon Mobility Co., Ltd.에 대해 Buy 등급과 12개월 목표 주가 KRW 48,000을 제시하며 분석을 시작했다. 보고서는 FY2026 매출 1,824억 원, 영업이익률 9.1%를 전망하고, RoveDock 도입이 견인 비용을 줄여 수익성을 개선할 것으로 보았다. ", "numbers": ["1824"]}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 2, "verify": {"ok": 5, "fix": 3, "cite": 0, "drop": 0, "kinds": {"fact": 4, "opinion": 2, "forecast": 1, "synthesis": 1}, "failed": false, "checked": 8, "linking": 0, "misread": 3, "problems": {"number": 1, "subject": 1, "unmarked_synthesis": 1}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 2, "completion_tokens": 1511}, "carried": {"lines": 7, "carried": 7}, "patched": 0, "coverage": 1, "evidence": 5, "sections": 3, "line_gaps": [], "amendments": 0, "detail_links": 0, "lead_settled": {"left": 2, "fromBody": 0, "fromLead": 0}, "verify_notes": [{"why": "여러 출처를 종합했으나 문장에 종합임을 밝히지 않음", "line": "Ninefold Research는 2026년 4월 14일자 보고서에서 Quillon Mobility Co., Ltd.에 대해 Buy 등급과 12개월 목표 주가 KRW 48,000을 제시하며 분석을 시작했다. 보고서는 FY2026 매출 1,824억 원, 영업이익률 9.1%를 전망하고, R", "problem": "unmarked_synthesis", "verdict": "fix"}, {"why": "원문 ''fleet''은 ''차량대''로 번역해야 함", "line": "Ninefold Research는 2026년 4월 14일자 보고서에서 Quillon Mobility Co., Ltd.에 대해 Buy 등급과 12개월 목표 주가 KRW 48,000을 제시하며 분석을 시작했다. Quillon은 Garam City에서 가장 큰 공유 전동 스쿠터 차량을 운영하", "problem": "subject", "verdict": "fix"}, {"why": "숫자는 근거에 있음, 코드 대조 오류로 인한 fix 불필요", "line": "Ninefold Research는 FY2026 매출을 1,824억 원으로 전망하며, 이는 FY2025 대비 14% 증가한 수치이다. FY2026 영업이익률은 9.1%로 예상된다. 이 전망은 2026년 평균 활성 스쿠터 7,300대와 4분기 기준 분기당 250만 회 이용을 가정한다.", "problem": "number", "verdict": "fix"}], "dropped_lines": [{"why": "number", "line": "Ninefold Research는 2026년 4월 14일자 보고서에서 Quillon Mobility Co., Ltd.에 대해 Buy 등급과 12개월 목표 주가 KRW 48,000을 제시하며 분석을 시작했다. Quillon은 Garam City에서 가장 큰 공유 전동 스쿠터 차량대를 운영하며, 스쿠터를 충전하고 인도에서 치우는 도킹 스테이션 RoveDock을", "numbers": ["4"]}], "lead_repaired": false, "thin_sections": 0, "cited_segments": 4, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 1, "dropped_uncited": 0, "evidence_tokens": 410, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:20:39.269637+00', 'user', 'usr_nx7ececfyccha2jx', '관리자'),
	('rev_364aa5p82y7mee82', 'art_4qmgwq0c5t3r05x8', 1, '퀼론모빌리티', '퀼론모빌리티는 2026년 7월 1일부터 동부구 지하철역 주변에 거치대 RoveDock 40대를 설치한다.[@seg_wgy927ez2293eg56] 이는 공유 전동킥보드의 주차 문제를 개선하기 위한 조치로, 교통정책과와 운영팀이 함께 논의한 결과이다.[@seg_9tngq4k70rkhqjc2]', '가람시 교통정책과가 2026년 6월 30일 발행한 소식지에 따르면, 퀼론모빌리티는 2026년 7월 1일부터 동부구 지하철역 주변에 거치대 RoveDock 40대를 설치한다.[@seg_wgy927ez2293eg56]

## 실무회의 참석
가람시 교통정책과는 2026년 6월 4일 공유 전동킥보드 관리 실무회의를 열었다. 이 회의에는 교통정책과장, 보행안전팀장, 주차관리팀 주무관 2명, 퀼론모빌리티 운영팀장이 참석했다.[@seg_9tngq4k70rkhqjc2]

## 관련 원문

- 퀼론모빌리티: 투자의견 중립, 목표주가 39,000원 요약 (서린투자리서치, 2026-05-07)[@seg_6chzdw5v7r7dgwhc]', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "conflicts": {"items": [], "segments": ["seg_6chzdw5v7r7dgwhc", "seg_9tngq4k70rkhqjc2", "seg_wgy927ez2293eg56"], "checked_at": "2026-12-14T05:17:18.495Z"}, "questions": ["퀼론모빌리티의 투자의견과 목표주가는 무엇인가", "퀼론모빌리티가 거치대를 설치하는 장소와 시기는 언제인가", "퀼론모빌리티의 실적 부담 요인은 무엇인가"], "amendments": [], "categories": ["공유 전동킥보드", "가람시", "투자"]}', '{seg_6chzdw5v7r7dgwhc,seg_wgy927ez2293eg56,seg_9tngq4k70rkhqjc2}', '{doc_6zwh6kga778cg85m,doc_bez6fy5a3944bp5f,doc_d7a0rk85tpvdzgxz}', '{aud_all,aud_p6xs03hqnywwgf8r}', 0, '1126d19d2f89e27386450ee010d7aba0ef946d777f02f51d9f71844527e47d57', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 3, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "folded": ["거치대 설치 계획"], "quoted": 1, "verify": {"ok": 3, "fix": 0, "cite": 0, "drop": 1, "kinds": {"fact": 1, "opinion": 1, "unconfirmed": 1}, "failed": false, "checked": 4, "linking": 0, "misread": 1, "problems": {"unmarked_synthesis": 1}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 877}, "patched": 0, "coverage": 1, "evidence": 3, "sections": 2, "line_gaps": [], "amendments": 0, "folded_into": [""], "detail_links": 0, "verify_notes": [{"why": "여러 출처를 종합했으나 문장에 종합임을 밝히지 않음", "line": "퀼론모빌리티는 가람시 공유 전동킥보드 시장의 1위 사업자이다. 서린투자리서치는 2026년 5월 7일 기준 투자의견 중립, 목표주가 39,000원을 제시했으며, 견인 비용 증가가 실적 부담 요인이라고 보았다. 가람시 교통정책과는 2026년 6월 4일 실무회의를 열었고, 같은 해 6월 30", "problem": "unmarked_synthesis", "verdict": "fix"}], "dropped_lines": [{"why": "number", "line": "퀼론모빌리티는 가람시 공유 전동킥보드 시장의 1위 사업자이다. 서린투자리서치는 2026년 5월 7일 기준 퀼론모빌리티에 대한 투자의견을 중립으로 제시하고, 12개월 목표주가를 39,000원으로 정했다. 서린투자리서치는 견인 비용이 늘어나는 흐름이 실적의 부담이라고 보았다.", "numbers": ["5"]}], "lead_repaired": true, "thin_sections": 1, "cited_segments": 3, "prompt_version": "2026-12-13.1", "dropped_numbers": 1, "dropped_uncited": 0, "evidence_tokens": 159, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:17:09.177138+00', 'agent', NULL, NULL),
	('rev_cxtcnr6yjw7m9qkx', 'art_xtb92vyq789rywvf', 1, '공유 전동킥보드 관리 실무회의 결과', '가람시 교통정책과가 2026년 6월 4일 개최한 공유 전동킥보드 관리 실무회의의 결과를 기록한 내부 회의록이다. 회의에서는 견인 유예시간을 50분에서 35분으로 줄이고 보관료를 1일 12,000원으로 인상하기로 결정했으며, 물푸레길 거점 시범 주차구역(GR-PILOT-07)을 2026년 7월 1일부터 3개월간 운영하기로 했다.[@seg_9gmshxsckmpjb1qd][@seg_qaq6hygxa3abwdv3]', '## 회의 개요

이 회의는 2026년 6월 4일(목) 14:00부터 15:30까지 가람시청 별관 3층 소회의실에서 열렸다. 참석자는 교통정책과장, 보행안전팀장, 주차관리팀 주무관 2명, 퀼론모빌리티 운영팀장이다.[@seg_9tngq4k70rkhqjc2]

## 안건

회의에서는 세 가지 안건을 다루었다.[@seg_gvfc3nkd8h6bsebp]
- 「가람시 공유 전동킥보드 주차 관리 규정」 제5조의 견인 유예시간 조정[@seg_gvfc3nkd8h6bsebp]
- 같은 규정 별표 1의 보관료 조정[@seg_gvfc3nkd8h6bsebp]
- 물푸레길 거점 시범 주차구역 운영[@seg_gvfc3nkd8h6bsebp]

## 논의 내용

각 안건의 현황과 논의 내용은 다음과 같다.[@seg_1z7wc4h58p0dy4gc]

안건 | 현황 | 논의

- 견인 유예시간 안건에서는 3월부터 5월까지 신고 1,912건 가운데 유예시간 50분 안에 옮겨진 기기가 61%였으며, 유예시간이 길어 보행 불편이 오래 이어진다는 민원이 많았다.[@seg_1z7wc4h58p0dy4gc]
- 보관료 안건에서는 공유 전동킥보드 보관료가 1일 8,000원이었으며, 인근 시 평균 11,500원보다 낮아 장기 방치가 늘어난다는 현황이 논의되었다.[@seg_1z7wc4h58p0dy4gc]
- 시범 주차구역 안건에서는 물푸레길 거점 후보지 3곳 현장 확인이 완료되었고, 운영사가 거치대 설치비를 부담하기로 하였다.[@seg_1z7wc4h58p0dy4gc]

## 결정 사항

회의에서 확정된 결정 사항은 다음과 같다.[@seg_qaq6hygxa3abwdv3]
1. 규정 제5조의 견인 유예시간을 50분에서 35분으로 줄이는 개정안을 마련하여 2026년 9월 중 공포한다.[@seg_qaq6hygxa3abwdv3]
2. 별표 1의 공유 전동킥보드 보관료를 1일 12,000원으로 올린다.[@seg_qaq6hygxa3abwdv3]
3. 물푸레길 거점 시범 주차구역(시범사업 코드 GR-PILOT-07)을 2026년 7월 1일부터 3개월 동안 운영한다.[@seg_qaq6hygxa3abwdv3]

## 후속 조치

결정 사항에 따른 후속 조치와 마감일은 다음과 같다.[@seg_sj7mn5y9bpn9hvja]
- 주차관리팀은 개정안 초안을 2026년 6월 30일까지 작성하여 보고한다.[@seg_sj7mn5y9bpn9hvja]
- 보행안전팀은 시범 주차구역 운영 결과를 2026년 10월 15일까지 정리한다.[@seg_sj7mn5y9bpn9hvja]', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "questions": ["견인 유예시간이 얼마로 조정되었나?", "보관료가 얼마로 인상되었나?", "물푸레길 거점 시범 주차구역은 언제부터 운영되나?", "시범 주차구역의 시범사업 코드는 무엇인가?", "개정안 초안은 언제까지 작성해야 하나?", "시범 주차구역 운영 결과는 언제까지 정리해야 하나?"], "amendments": [], "categories": ["회의록", "공유 전동킥보드", "가람시", "퀼론모빌리티"]}', '{seg_9gmshxsckmpjb1qd,seg_9tngq4k70rkhqjc2,seg_gvfc3nkd8h6bsebp,seg_1z7wc4h58p0dy4gc,seg_qaq6hygxa3abwdv3,seg_sj7mn5y9bpn9hvja}', '{doc_d7a0rk85tpvdzgxz}', '{aud_p6xs03hqnywwgf8r}', 0, '38bbaac5b3d7f56628f57624e235ae5cc0e10b0f2186ebab7febe364b90aa49c', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 17, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 20, "fix": 0, "cite": 0, "drop": 0, "kinds": {"fact": 20}, "failed": false, "checked": 20, "linking": 0, "misread": 0, "problems": {}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 2775}, "carried": {"lines": 14, "carried": 14}, "patched": 1, "coverage": 1, "evidence": 6, "sections": 5, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [], "dropped_lines": [{"why": "uncited", "line": "견인 유예시간 | 3월부터 5월까지 신고 1,912건 가운데 유예시간 50분 안에 옮겨진 기기는 61% | 유예시간이 길어 보행 불편이 오래 이어진다는 민원이 많음"}, {"why": "uncited", "line": "보관료 | 공유 전동킥보드 1일 8,000원 | 인근 시 평균 11,500원보다 낮아 장기 방치가 늘어남"}, {"why": "uncited", "line": "시범 주차구역 | 물푸레길 거점 후보지 3곳 현장 확인 완료 | 운영사가 거치대 설치비를 부담하기로 함"}], "lead_repaired": false, "thin_sections": 0, "cited_segments": 6, "prompt_version": "2026-12-13.1+doc6", "dropped_numbers": 0, "dropped_uncited": 3, "evidence_tokens": 429, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:14:40.360085+00', 'agent', NULL, NULL),
	('rev_xxr47b98bf9fvfbh', 'art_2wrw9baqcyzj76nh', 2, '견인 유예시간', '견인 유예시간은 가람시 공유 전동킥보드 주차 관리 규정에서 정의한, 신고 접수 후 견인을 시작하기까지 운영사에 부여된 대기 시간이다[@seg_5f4w8hgvfjcfy865]. 2026년 3월부터 5월까지의 신고 현황에서 유예시간 50분 내에 기기가 옮겨진 비율이 61%에 그쳐 보행 불편을 초래한다는 민원이 제기되었고[@seg_1z7wc4h58p0dy4gc], 이에 따라 시는 유예시간을 35분으로 단축하는 개정안을 마련하여 2026년 9월 중 공포했다[@seg_qaq6hygxa3abwdv3][@seg_41tsmq3nhsbdfw5v]. 그러나 동부구는 자체 세칙을 통해 관할 구역 내에서 유예시간을 90분으로 별도 운영하고 있다[@seg_6kvvtdvzhwt8hng5]. 동부구 세칙 시행 초기에는 유예시간이 120분이었으나[@seg_20q64xk9zmvy35mj], 이후 개정되었다.', '견인 유예시간은 [[가람시 공유 전동킥보드 주차 관리 규정]] 제2조에 따라 "시장이 운영사에 신고 사실을 알린 때부터 견인을 미루는 시간"을 말한다[@seg_5f4w8hgvfjcfy865].

## 자료별 내용

[[공유 전동킥보드 관리 실무회의 결과]](가람시 교통정책과, 2026-06-04)는 2026년 3월부터 5월까지 신고 1,912건 가운데 유예시간 50분 안에 옮겨진 기기가 61%였다는 현황을 밝히고[@seg_1z7wc4h58p0dy4gc], 유예시간이 길어 보행 불편이 오래 이어진다는 민원이 많다고 논의했다[@seg_1z7wc4h58p0dy4gc]. 같은 회의는 규정 제5조의 견인 유예시간을 50분에서 35분으로 줄이는 개정안을 마련하여 2026년 9월 중 공포하기로 결정했다[@seg_qaq6hygxa3abwdv3].

[[퀼론모빌리티: 투자의견 중립, 목표주가 39,000원]](서린투자리서치, 2026-05-07)은 가람시가 견인 유예시간을 줄이거나 보관료를 올리면 비용이 더 늘어날 수 있다고 본다[@seg_dkrmak9qzff7a1x1].

## 자료 간 차이

[[가람시 공유 전동킥보드 주차 관리 규정]] 제5조(2026-09-01 개정)는 견인 유예시간을 35분으로 정한다[@seg_41tsmq3nhsbdfw5v]. 반면 [[가람시 동부구 공유 전동킥보드 주차 운영 세칙]] 제3조(2026-11-16 개정)는 동부구 관할 구역에 한하여 견인 유예시간을 90분으로 정한다[@seg_6kvvtdvzhwt8hng5]. 동부구 세칙은 동부구 밖에서는 시 규정이 그대로 적용된다[@seg_20q64xk9zmvy35mj].', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "conflicts": {"items": [{"a": {"quote": "알린 때부터 35분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.", "segment_id": "seg_41tsmq3nhsbdfw5v"}, "b": {"quote": "동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 90분으로 한다.", "segment_id": "seg_6kvvtdvzhwt8hng5"}, "topic": "견인 유예시간"}], "segments": ["seg_1z7wc4h58p0dy4gc", "seg_20q64xk9zmvy35mj", "seg_41tsmq3nhsbdfw5v", "seg_5f4w8hgvfjcfy865", "seg_6kvvtdvzhwt8hng5", "seg_dkrmak9qzff7a1x1", "seg_qaq6hygxa3abwdv3"], "checked_at": "2026-12-14T05:18:14.193Z"}, "questions": ["견인 유예시간이란 무엇인가", "가람시의 견인 유예시간은 얼마인가", "동부구의 견인 유예시간은 얼마인가", "견인 유예시간이 어떻게 변경되었는가"], "amendments": [], "categories": ["가람시 교통정책", "공유 전동킥보드 규정", "주차 관리"]}', '{seg_dkrmak9qzff7a1x1,seg_20q64xk9zmvy35mj,seg_1z7wc4h58p0dy4gc,seg_qaq6hygxa3abwdv3,seg_6kvvtdvzhwt8hng5,seg_5f4w8hgvfjcfy865,seg_41tsmq3nhsbdfw5v}', '{doc_6zwh6kga778cg85m,doc_bez6fy5a3944bp5f,doc_d7a0rk85tpvdzgxz,doc_t62wj06d0d03jrr3,doc_wczd37v135x5wbd3}', '{aud_all,aud_p6xs03hqnywwgf8r}', 0, '0301ad1eff391c80216acbe2dd7af885f34d57f8f9dfef9bab66996cfe8e133c', 'source_revision', '원문 개정 반영: 가람시 동부구 공유 전동킥보드 주차 운영 세칙 제3조(견인 유예시간) 수정, 가람시 공유 전동킥보드 주차 관리 규정 제5조(견인 유예시간) 수정 (‘관련 원문’ 절 삭제, ‘자료별 내용’·‘자료 간 차이’ 절 고침, 첫 문단 고침)', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 4, "claims": {"dropped": 3, "untrusted": 0, "held_lines": [{"why": "number_not_cited", "line": "[[가람시 공유 전동킥보드 주차 관리 규정]](가람시, 제117호, 2026-09-01 개정, 2026-10-01 시행) 제5조는 주차 금지구역에 세워진 기기에 대하여 신고가 접수되면 시장이 운영사에 이를 알리고, 알린 때부터 35분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다고 정한다. 제3조제1항제1호 및 제2호의 장소에 세워진 기기는 유예시간 없", "numbers": ["10"]}, {"why": "number_not_cited", "line": "[[가람시 동부구 공유 전동킥보드 주차 운영 세칙]](가람시, 제15호, 2026-11-16 개정, 2026-12-01 시행) 제3조는 동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간을 90분으로 정한다(2026-06-01 시행 당시에는 120분). 구청장이 공고로 지정한 하천 산책로 구간에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다", "numbers": ["12", "01"]}, {"why": "number_not_cited", "line": "견인 유예시간은 가람시 공유 전동킥보드 주차 관리 규정에서 \"시장이 운영사에 신고 사실을 알린 때부터 견인을 미루는 시간\"으로 정의된다. 2026년 6월 실무회의에서 유예시간을 50분에서 35분으로 줄이는 개정안이 마련되었고, 같은 해 9월 규정 개정을 통해 35분으로 확정되었다. 동부구는 별도 세칙으로 120분(2026-06-01 시행)에서 90분(202", "numbers": ["12"]}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "folded": ["정의"], "quoted": 0, "verify": {"ok": 4, "fix": 3, "cite": 0, "drop": 0, "kinds": {"fact": 4, "opinion": 1, "synthesis": 2}, "failed": false, "checked": 7, "linking": 0, "misread": 3, "problems": {"number": 2, "unmarked_synthesis": 1}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 1613}, "patched": 0, "coverage": 1, "evidence": 7, "sections": 3, "line_gaps": [], "amendments": 0, "folded_into": [""], "detail_links": 0, "verify_notes": [{"why": "여러 출처를 종합했으나 문장에 그 사실이 드러나지 않음", "line": "견인 유예시간은 가람시 공유 전동킥보드 주차 관리 규정에서 \"시장이 운영사에 신고 사실을 알린 때부터 견인을 미루는 시간\"으로 정의된다. 2026년 6월 실무회의에서 유예시간을 50분에서 35분으로 줄이는 개정안이 마련되었고, 같은 해 9월 규정 개정을 통해 35분으로 확정되었다. 동부", "problem": "unmarked_synthesis", "verdict": "fix"}, {"why": "달린 근거에 없는 숫자 10 제거", "line": "[[가람시 공유 전동킥보드 주차 관리 규정]](가람시, 제117호, 2026-09-01 개정, 2026-10-01 시행) 제5조는 주차 금지구역에 세워진 기기에 대하여 신고가 접수되면 시장이 운영사에 이를 알리고, 알린 때부터 35분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다고 ", "problem": "number", "verdict": "fix"}, {"why": "달린 근거에 없는 숫자 12, 01 제거", "line": "[[가람시 동부구 공유 전동킥보드 주차 운영 세칙]](가람시, 제15호, 2026-11-16 개정, 2026-12-01 시행) 제3조는 동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간을 90분으로 정한다(2026-06-01 시행 당시에는 120분). 구청장이 공고로 지정", "problem": "number", "verdict": "fix"}], "dropped_lines": [], "lead_repaired": true, "thin_sections": 1, "cited_segments": 7, "prompt_version": "2026-12-13.1", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 664, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:18:01.289318+00', 'agent', NULL, NULL),
	('rev_te8fqnwfwfnzctqv', 'art_emcvcpdhpse2z68f', 1, '공유 전동킥보드', '공유 전동킥보드는 운영사가 무인 대여 방식으로 빌려주는 최고속도 시속 25킬로미터 이하의 전동킥보드이다[@seg_5f4w8hgvfjcfy865]. 가람시에서는 2026년 4월 1일부터 주차 관리 규정이 시행되어 주차 금지구역이 지정되고 견인 유예시간이 적용된다[@seg_340jw7medydxs34p]. 가람시 동부구에서는 2026년 6월 1일부터 별도의 세칙이 시행되어 견인 유예시간과 견인료가 달리 적용된다[@seg_20q64xk9zmvy35mj].', '## 정의
{{원문:seg_5f4w8hgvfjcfy865}}

## 가람시의 주차 관리 규정
가람시에서는 2026년 4월 1일부터 「가람시 공유 전동킥보드 주차 관리 규정」이 시행되었다[@seg_340jw7medydxs34p]. 이 규정에 따라 횡단보도, 버스정류장 승강장, 점자블록 위에는 공유 전동킥보드를 세울 수 없다[@seg_340jw7medydxs34p]. 신고가 들어온 기기는 운영사에 알린 뒤 50분(견인 유예시간)이 지나면 견인될 수 있다[@seg_340jw7medydxs34p].

### 견인 실적
규정 시행 전 시범 운영 기간인 2026년 3월 한 달 동안 견인된 공유 전동킥보드는 1,284건이었으나[@seg_zyschq1gpbt82gra], 이후 2026년 5월 8일 가람시 교통정책과가 발행한 정정 안내에서 집계 과정에서 같은 기기를 두 번 센 36건이 있어 1,248건으로 바로잡았다[@seg_x2dbktrnf4khrdad]. 견인 사유의 절반 이상은 버스정류장 승강장 주변 주차였다[@seg_zyschq1gpbt82gra]. 2026년 2분기(4월~6월)에는 가람시 전체에서 3,906건이 견인되었다[@seg_qmzn0ht8d1bxqy7f].

## 가람시 동부구의 세칙
가람시 동부구에서는 2026년 6월 1일부터 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」이 시행되었다[@seg_20q64xk9zmvy35mj][@seg_jypcj5p8wxntyn78]. 이 세칙은 「가람시 공유 전동킥보드 주차 관리 규정」을 동부구 관할 구역에서 시행하는 데 필요한 사항을 정한다[@seg_wh4tsja2fnsyg30a]. 동부구 안에서는 견인 유예시간이 120분이고, 견인료는 1건에 25,000원이다[@seg_20q64xk9zmvy35mj]. 동부구 밖에서는 시 규정이 그대로 적용된다[@seg_20q64xk9zmvy35mj].

## 거치대 설치 효과
가람 도시모빌리티 연구실의 2026년 2월 10일 실무 노트에 따르면, 가람시 시범 지역에 거치대 여섯 곳을 설치한 결과, 거치대에서 300미터 안에서는 시 규정 초안에 맞게 주차된 비율이 71.2%에서 88.6%로 올랐다[@seg_8sswt7qv8t8k4f3w]. 거치대에서 먼 곳에서는 69.8%에서 71.5%로 거의 변하지 않았다[@seg_8sswt7qv8t8k4f3w]. 거치대는 이동 경로 위에 있을 때 주로 이용자가 이동을 마치는 곳을 바꾼다[@seg_8sswt7qv8t8k4f3w].

## 관련 제도 검토
가람시 교통정책과는 2026년 6월 4일 공유 전동킥보드 관리 실무회의에서 「가람시 공유 전동킥보드 주차 관리 규정」 제5조의 견인 유예시간 조정, 같은 규정 별표 1의 보관료 조정, 물푸레길 거점 시범 주차구역 운영을 안건으로 다루었다[@seg_gvfc3nkd8h6bsebp].

## 관련 원문

- 퀼론모빌리티: 투자의견 중립, 목표주가 39,000원 요약 (서린투자리서치, 2026-05-07)[@seg_6chzdw5v7r7dgwhc]
- 하천 산책로 공유 전동킥보드 즉시 견인 구간 지정 공고 1쪽 (가람시 동부구청, 2026-06-15)[@seg_f3bgt17z2728m5tt]', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "conflicts": {"items": [{"a": {"quote": "동부구 안에서는 견인 유예시간이 120분이고", "segment_id": "seg_20q64xk9zmvy35mj"}, "b": {"quote": "신고가 들어온 기기는 운영사에 알린 뒤 50분이 지나면 견인될 수 있습니다.", "segment_id": "seg_340jw7medydxs34p"}, "topic": "견인 유예시간"}], "segments": ["seg_20q64xk9zmvy35mj", "seg_340jw7medydxs34p", "seg_5f4w8hgvfjcfy865", "seg_6chzdw5v7r7dgwhc", "seg_8sswt7qv8t8k4f3w", "seg_f3bgt17z2728m5tt", "seg_gvfc3nkd8h6bsebp", "seg_jypcj5p8wxntyn78", "seg_qmzn0ht8d1bxqy7f", "seg_wh4tsja2fnsyg30a", "seg_x2dbktrnf4khrdad", "seg_zyschq1gpbt82gra"], "checked_at": "2026-12-14T05:17:26.486Z"}, "questions": ["공유 전동킥보드의 정의는 무엇인가?", "가람시에서 공유 전동킥보드 주차는 어떻게 규제되나?", "가람시 동부구의 공유 전동킥보드 주차 규정은 무엇인가?", "공유 전동킥보드 견인 유예시간은 얼마인가?", "가람시에서 공유 전동킥보드 견인 실적은 어떻게 되나?"], "amendments": [], "categories": ["교통", "모빌리티", "규정"]}', '{seg_6chzdw5v7r7dgwhc,seg_x2dbktrnf4khrdad,seg_20q64xk9zmvy35mj,seg_qmzn0ht8d1bxqy7f,seg_9gmshxsckmpjb1qd,seg_gvfc3nkd8h6bsebp,seg_f3bgt17z2728m5tt,seg_2sg0f03d5aa3vh7x,seg_8sswt7qv8t8k4f3w,seg_jypcj5p8wxntyn78,seg_wh4tsja2fnsyg30a,seg_340jw7medydxs34p,seg_zyschq1gpbt82gra,seg_5f4w8hgvfjcfy865}', '{doc_6zwh6kga778cg85m,doc_7kz8b5wtbpt56hs3,doc_bez6fy5a3944bp5f,doc_d7a0rk85tpvdzgxz,doc_hj6egzphyh7xjcq0,doc_s97s779x4b3mngwf,doc_t62wj06d0d03jrr3,doc_w40pbqv1pf3c5k58,doc_wczd37v135x5wbd3}', '{aud_all,aud_p6xs03hqnywwgf8r}', 0, 'a70f71d2b22555721560167a0da2dc0bb48bb6a8f1b89b161d32268769293af8', 'create', '최초 작성', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 7, "claims": {"dropped": 0, "untrusted": 0, "held_lines": [{"why": "unquoted", "line": "공유 전동킥보드는 운영사가 무인 대여 방식으로 빌려주는 최고속도 시속 25킬로미터 이하의 전동킥보드를 말한다."}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 2, "verify": {"ok": 9, "fix": 0, "cite": 0, "drop": 0, "kinds": {"fact": 5, "opinion": 1, "synthesis": 3}, "failed": false, "checked": 9, "linking": 0, "misread": 0, "problems": {}, "unquoted": 1, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 1913}, "patched": 0, "coverage": 1, "evidence": 14, "sections": 6, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [], "dropped_lines": [{"why": "number", "line": "가람시 동부구청은 2026년 7월 1일부터 물빛천 산책로 구간을 즉시 견인 구간으로 지정하였다. 이는 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」 제3조제2항에 따른 것이다.", "numbers": ["7"]}, {"why": "number", "line": "서린투자리서치는 2026년 5월 7일 보고서에서 퀼론모빌리티에 대한 투자의견을 중립, 12개월 목표주가를 39,000원으로 제시하였다. 퀼론모빌리티는 가람시 공유 전동킥보드 시장의 1위 사업자이지만, 견인 비용이 늘어나는 흐름이 실적의 부담이라고 보았다.", "numbers": ["7"]}], "lead_repaired": false, "thin_sections": 1, "cited_segments": 12, "prompt_version": "2026-12-13.1", "dropped_numbers": 2, "dropped_uncited": 0, "evidence_tokens": 1084, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:17:13.483253+00', 'agent', NULL, NULL),
	('rev_kw73aeb6qhckfb1s', 'art_emcvcpdhpse2z68f', 2, '공유 전동킥보드', '가람시에서 공유 전동킥보드는 「가람시 공유 전동킥보드 주차 관리 규정」에 따라 주차 금지구역에 세울 수 없으며, 신고 시 견인 유예시간이 적용된다[@seg_5f4w8hgvfjcfy865]. 가람시 동부구는 별도 세칙을 두어 견인 유예시간과 즉시 견인 구간을 정하고 있다[@seg_6kvvtdvzhwt8hng5][@seg_fafadhk391bkjqmt]. 2026년 3월 시범 운영 기간 중 1,248건이 견인되었고, 2분기에는 3,906건이 견인되었다[@seg_x2dbktrnf4khrdad][@seg_qmzn0ht8d1bxqy7f]. (위키 정리: [@seg_5f4w8hgvfjcfy865], [@seg_6kvvtdvzhwt8hng5], [@seg_fafadhk391bkjqmt], [@seg_x2dbktrnf4khrdad], [@seg_qmzn0ht8d1bxqy7f]의 내용을 종합함)', '## 정의

{{원문:seg_5f4w8hgvfjcfy865}}

## 가람시의 주차 관리 규정

가람시에서는 2026년 4월 1일부터 「가람시 공유 전동킥보드 주차 관리 규정」이 시행되었다[@seg_340jw7medydxs34p]. 이 규정에 따라 횡단보도, 버스정류장 승강장, 점자블록 위에는 공유 전동킥보드를 세울 수 없다[@seg_340jw7medydxs34p]. 신고가 들어온 기기는 운영사에 알린 뒤 35분(견인 유예시간)[@seg_41tsmq3nhsbdfw5v]이 지나면 견인될 수 있다. 제3조제1항제1호 및 제2호의 장소에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다[@seg_41tsmq3nhsbdfw5v].

### 견인 실적
규정 시행 전 시범 운영 기간인 2026년 3월 한 달 동안 견인된 공유 전동킥보드는 1,284건이었으나[@seg_zyschq1gpbt82gra], 이후 2026년 5월 8일 가람시 교통정책과가 발행한 정정 안내에서 집계 과정에서 같은 기기를 두 번 센 36건이 있어 1,248건으로 바로잡았다[@seg_x2dbktrnf4khrdad]. 견인 사유의 절반 이상은 버스정류장 승강장 주변 주차였다[@seg_zyschq1gpbt82gra]. 2026년 2분기(4월~6월)에는 가람시 전체에서 3,906건이 견인되었다[@seg_qmzn0ht8d1bxqy7f].

## 거치대 설치 효과

가람 도시모빌리티 연구실의 2026년 2월 10일 실무 노트에 따르면, 가람시 시범 지역에 거치대 여섯 곳을 설치한 결과, 거치대에서 300미터 안에서는 시 규정 초안에 맞게 주차된 비율이 71.2%에서 88.6%로 올랐다[@seg_8sswt7qv8t8k4f3w]. 거치대에서 먼 곳에서는 69.8%에서 71.5%로 거의 변하지 않았다[@seg_8sswt7qv8t8k4f3w]. 거치대는 이동 경로 위에 있을 때 주로 이용자가 이동을 마치는 곳을 바꾼다[@seg_8sswt7qv8t8k4f3w].

## 관련 제도 검토

가람시 교통정책과는 2026년 6월 4일 공유 전동킥보드 관리 실무회의에서 「가람시 공유 전동킥보드 주차 관리 규정」 제5조의 견인 유예시간 조정, 같은 규정 별표 1의 보관료 조정, 물푸레길 거점 시범 주차구역 운영을 안건으로 다루었다[@seg_gvfc3nkd8h6bsebp].

## 관련 원문

- 퀼론모빌리티: 투자의견 중립, 목표주가 39,000원 요약 (서린투자리서치, 2026-05-07)[@seg_6chzdw5v7r7dgwhc]
- 하천 산책로 공유 전동킥보드 즉시 견인 구간 지정 공고 1쪽 (가람시 동부구청, 2026-06-15)[@seg_f3bgt17z2728m5tt]
- 가람시 동부구 공유 전동킥보드 주차 운영 세칙 머리말 (가람시, 2026-11-16)[@seg_fafadhk391bkjqmt]', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "conflicts": {"items": [{"a": {"quote": "신고가 들어온 기기는 운영사에 알린 뒤 50분이 지나면 견인될 수 있습니다.", "segment_id": "seg_340jw7medydxs34p"}, "b": {"quote": "알린 때부터 35분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.", "segment_id": "seg_41tsmq3nhsbdfw5v"}, "topic": "견인 유예시간"}, {"a": {"quote": "알린 때부터 35분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.", "segment_id": "seg_41tsmq3nhsbdfw5v"}, "b": {"quote": "동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 90분으로 한다.", "segment_id": "seg_6kvvtdvzhwt8hng5"}, "topic": "견인 유예시간"}, {"a": {"quote": "신고가 들어온 기기는 운영사에 알린 뒤 50분이 지나면 견인될 수 있습니다.", "segment_id": "seg_340jw7medydxs34p"}, "b": {"quote": "동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 90분으로 한다.", "segment_id": "seg_6kvvtdvzhwt8hng5"}, "topic": "견인 유예시간"}], "segments": ["seg_340jw7medydxs34p", "seg_41tsmq3nhsbdfw5v", "seg_5f4w8hgvfjcfy865", "seg_6chzdw5v7r7dgwhc", "seg_6kvvtdvzhwt8hng5", "seg_8sswt7qv8t8k4f3w", "seg_f3bgt17z2728m5tt", "seg_fafadhk391bkjqmt", "seg_gvfc3nkd8h6bsebp", "seg_qmzn0ht8d1bxqy7f", "seg_x2dbktrnf4khrdad", "seg_zyschq1gpbt82gra"], "checked_at": "2026-12-14T05:18:15.046Z"}, "questions": ["공유 전동킥보드의 견인 유예시간은 얼마인가", "가람시 동부구의 견인 유예시간은 얼마인가", "2026년 3월 견인 실적은 몇 건인가", "가람시에서 공유 전동킥보드를 세울 수 없는 곳은 어디인가"], "amendments": [], "categories": ["가람시", "교통", "주차 규정", "공유 모빌리티"]}', '{seg_6chzdw5v7r7dgwhc,seg_x2dbktrnf4khrdad,seg_20q64xk9zmvy35mj,seg_6kvvtdvzhwt8hng5,seg_qmzn0ht8d1bxqy7f,seg_9gmshxsckmpjb1qd,seg_gvfc3nkd8h6bsebp,seg_f3bgt17z2728m5tt,seg_2sg0f03d5aa3vh7x,seg_8sswt7qv8t8k4f3w,seg_fafadhk391bkjqmt,seg_wh4tsja2fnsyg30a,seg_340jw7medydxs34p,seg_41tsmq3nhsbdfw5v,seg_zyschq1gpbt82gra,seg_5f4w8hgvfjcfy865}', '{doc_6zwh6kga778cg85m,doc_7kz8b5wtbpt56hs3,doc_bez6fy5a3944bp5f,doc_d7a0rk85tpvdzgxz,doc_hj6egzphyh7xjcq0,doc_s97s779x4b3mngwf,doc_t62wj06d0d03jrr3,doc_w40pbqv1pf3c5k58,doc_wczd37v135x5wbd3}', '{aud_all,aud_p6xs03hqnywwgf8r}', 0, '6f158d3df9da05fcf7a04aab890cc43ab1918185ae95dc7946d71fbc2eb60ef0', 'source_revision', '원문 개정 반영: 가람시 동부구 공유 전동킥보드 주차 운영 세칙 머리말 수정, 가람시 동부구 공유 전동킥보드 주차 운영 세칙 제3조(견인 유예시간) 수정, 가람시 공유 전동킥보드 주차 관리 규정 제5조(견인 유예시간) 수정 (‘가람시 동부구의 세칙’ 절 삭제, ‘가람시의 주차 관리 규정’·‘관련 원문’ 절 고침, 첫 문단 고침)', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 7, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 3, "verify": {"ok": 1, "fix": 3, "cite": 0, "drop": 0, "kinds": {"fact": 3, "synthesis": 1}, "failed": false, "checked": 4, "linking": 0, "misread": 3, "problems": {"time": 1, "scope": 1, "unmarked_synthesis": 1}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 1659}, "patched": 2, "coverage": 1, "evidence": 16, "sections": 5, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [{"why": "여러 출처를 묶었으나 종합 표시가 없음", "line": "가람시에서 공유 전동킥보드는 「가람시 공유 전동킥보드 주차 관리 규정」에 따라 주차 금지구역에 세울 수 없으며, 신고 시 견인 유예시간이 적용된다. 가람시 동부구는 별도 세칙을 두어 견인 유예시간과 즉시 견인 구간을 정하고 있다. 2026년 3월 시범 운영 기간 중 1,248건이 견인되", "problem": "unmarked_synthesis", "verdict": "fix"}, {"why": "50분은 개정 전 규정으로 현재 시점과 다름", "line": "가람시에서는 2026년 4월 1일부터 「가람시 공유 전동킥보드 주차 관리 규정」이 시행되었다. 이 규정에 따라 횡단보도, 버스정류장 승강장, 점자블록 위에는 공유 전동킥보드를 세울 수 없다. 신고가 들어온 기기는 운영사에 알린 뒤 35분(견인 유예시간)(2026-09-01 개정 전에는 ", "problem": "scope", "verdict": "fix"}, {"why": "120분은 개정 전 조항, 현재는 90분", "line": "가람시 동부구는 2026년 6월 1일부터 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」을 시행하였다. 동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 90분이다(2026-11-16 개정 전에는 120분). 견인료는 1건에 25,000원이다. 구청장이 공고로 지정한 ", "problem": "time", "verdict": "fix"}], "dropped_lines": [{"why": "number", "line": "가람시 동부구는 2026년 6월 1일부터 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」을 시행하였다. 동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 90분이다. 견인료는 1건에 25,000원이다. 구청장이 공고로 지정한 하천 산책로 구간에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다. 이에 따라 가람시 동부구청은 2026년 7월", "numbers": ["7"]}], "lead_repaired": false, "thin_sections": 1, "cited_segments": 12, "prompt_version": "2026-12-13.1", "dropped_numbers": 1, "dropped_uncited": 0, "evidence_tokens": 1280, "carried_sections": 3, "dropped_off_picture": 0}', '2026-12-14 05:17:58.726902+00', 'agent', NULL, NULL),
	('rev_6wvkfd8dreqk7d52', 'art_emcvcpdhpse2z68f', 3, '공유 전동킥보드', '가람시에서 공유 전동킥보드는 「가람시 공유 전동킥보드 주차 관리 규정」에 따라 주차 금지구역에 세울 수 없으며, 신고 시 견인 유예시간이 적용된다[@seg_5f4w8hgvfjcfy865]. 가람시 동부구는 별도 세칙을 두어 견인 유예시간과 즉시 견인 구간을 정하고 있다[@seg_6kvvtdvzhwt8hng5][@seg_fafadhk391bkjqmt]. 2026년 3월 시범 운영 기간 중 1,248건이 견인되었고, 2분기에는 3,906건이 견인되었다[@seg_x2dbktrnf4khrdad][@seg_qmzn0ht8d1bxqy7f]. (위키 정리: [@seg_5f4w8hgvfjcfy865], [@seg_6kvvtdvzhwt8hng5], [@seg_fafadhk391bkjqmt], [@seg_x2dbktrnf4khrdad], [@seg_qmzn0ht8d1bxqy7f]의 내용을 종합함)', '## 정의

{{원문:seg_5f4w8hgvfjcfy865}}

## 가람시의 주차 관리 규정

가람시에서는 2026년 4월 1일부터 「가람시 공유 전동킥보드 주차 관리 규정」이 시행되었다[@seg_340jw7medydxs34p]. 이 규정에 따라 횡단보도, 버스정류장 승강장, 점자블록 위에는 공유 전동킥보드를 세울 수 없다[@seg_340jw7medydxs34p]. 신고가 들어온 기기는 운영사에 알린 뒤 35분(견인 유예시간)[@seg_41tsmq3nhsbdfw5v]이 지나면 견인될 수 있다. 제3조제1항제1호 및 제2호의 장소에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다[@seg_41tsmq3nhsbdfw5v].

### 견인 실적
규정 시행 전 시범 운영 기간인 2026년 3월 한 달 동안 견인된 공유 전동킥보드는 1,284건이었으나[@seg_zyschq1gpbt82gra], 이후 2026년 5월 8일 가람시 교통정책과가 발행한 정정 안내에서 집계 과정에서 같은 기기를 두 번 센 36건이 있어 1,248건으로 바로잡았다[@seg_x2dbktrnf4khrdad]. 견인 사유의 절반 이상은 버스정류장 승강장 주변 주차였다[@seg_zyschq1gpbt82gra]. 2026년 2분기(4월~6월)에는 가람시 전체에서 3,906건이 견인되었다[@seg_qmzn0ht8d1bxqy7f].

## 거치대 설치 효과

가람 도시모빌리티 연구실의 2026년 2월 10일 실무 노트에 따르면, 가람시 시범 지역에 거치대 여섯 곳을 설치한 결과, 거치대에서 300미터 안에서는 시 규정 초안에 맞게 주차된 비율이 71.2%에서 88.6%로 올랐다[@seg_8sswt7qv8t8k4f3w]. 거치대에서 먼 곳에서는 69.8%에서 71.5%로 거의 변하지 않았다[@seg_8sswt7qv8t8k4f3w]. 거치대는 이동 경로 위에 있을 때 주로 이용자가 이동을 마치는 곳을 바꾼다[@seg_8sswt7qv8t8k4f3w].

## 관련 제도 검토

가람시 교통정책과는 2026년 6월 4일 공유 전동킥보드 관리 실무회의에서 「가람시 공유 전동킥보드 주차 관리 규정」 제5조의 견인 유예시간 조정, 같은 규정 별표 1의 보관료 조정, 물푸레길 거점 시범 주차구역 운영을 안건으로 다루었다[@seg_gvfc3nkd8h6bsebp].

회의에서는 견인 유예시간이 길어 보행 불편이 오래 이어진다는 민원이 많다는 점, 보관료가 인근 시 평균보다 낮아 장기 방치가 늘어난다는 점이 지적되었다[@seg_1z7wc4h58p0dy4gc]. 물푸레길 거점 시범 주차구역 후보지 3곳은 현장 확인을 마쳤으며, 운영사가 거치대 설치비를 부담하기로 하였다[@seg_1z7wc4h58p0dy4gc].

## 관련 원문

- 퀼론모빌리티: 투자의견 중립, 목표주가 39,000원 요약 (서린투자리서치, 2026-05-07)[@seg_6chzdw5v7r7dgwhc]
- 하천 산책로 공유 전동킥보드 즉시 견인 구간 지정 공고 1쪽 (가람시 동부구청, 2026-06-15)[@seg_f3bgt17z2728m5tt]
- 가람시 동부구 공유 전동킥보드 주차 운영 세칙 머리말 (가람시, 2026-11-16)[@seg_fafadhk391bkjqmt]', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "conflicts": {"items": [{"a": {"quote": "신고가 들어온 기기는 운영사에 알린 뒤 50분이 지나면 견인될 수 있습니다.", "segment_id": "seg_340jw7medydxs34p"}, "b": {"quote": "알린 때부터 35분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.", "segment_id": "seg_41tsmq3nhsbdfw5v"}, "topic": "견인 유예시간"}, {"a": {"quote": "알린 때부터 35분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.", "segment_id": "seg_41tsmq3nhsbdfw5v"}, "b": {"quote": "동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 90분으로 한다.", "segment_id": "seg_6kvvtdvzhwt8hng5"}, "topic": "견인 유예시간"}, {"a": {"quote": "신고가 들어온 기기는 운영사에 알린 뒤 50분이 지나면 견인될 수 있습니다.", "segment_id": "seg_340jw7medydxs34p"}, "b": {"quote": "동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 90분으로 한다.", "segment_id": "seg_6kvvtdvzhwt8hng5"}, "topic": "견인 유예시간"}], "segments": ["seg_1z7wc4h58p0dy4gc", "seg_340jw7medydxs34p", "seg_41tsmq3nhsbdfw5v", "seg_5f4w8hgvfjcfy865", "seg_6chzdw5v7r7dgwhc", "seg_6kvvtdvzhwt8hng5", "seg_8sswt7qv8t8k4f3w", "seg_f3bgt17z2728m5tt", "seg_fafadhk391bkjqmt", "seg_gvfc3nkd8h6bsebp", "seg_qmzn0ht8d1bxqy7f", "seg_x2dbktrnf4khrdad", "seg_zyschq1gpbt82gra"], "checked_at": "2026-12-14T05:20:31.862Z"}, "questions": ["공유 전동킥보드의 견인 유예시간은 얼마인가", "가람시 동부구의 견인 유예시간은 얼마인가", "2026년 3월 견인 실적은 몇 건인가", "가람시에서 공유 전동킥보드를 세울 수 없는 곳은 어디인가"], "amendments": [], "categories": ["가람시", "교통", "주차 규정", "공유 모빌리티"]}', '{seg_6chzdw5v7r7dgwhc,seg_x2dbktrnf4khrdad,seg_20q64xk9zmvy35mj,seg_6kvvtdvzhwt8hng5,seg_qmzn0ht8d1bxqy7f,seg_9gmshxsckmpjb1qd,seg_gvfc3nkd8h6bsebp,seg_1z7wc4h58p0dy4gc,seg_f3bgt17z2728m5tt,seg_2sg0f03d5aa3vh7x,seg_8sswt7qv8t8k4f3w,seg_fafadhk391bkjqmt,seg_wh4tsja2fnsyg30a,seg_340jw7medydxs34p,seg_41tsmq3nhsbdfw5v,seg_zyschq1gpbt82gra,seg_5f4w8hgvfjcfy865}', '{doc_6zwh6kga778cg85m,doc_7kz8b5wtbpt56hs3,doc_bez6fy5a3944bp5f,doc_d7a0rk85tpvdzgxz,doc_hj6egzphyh7xjcq0,doc_s97s779x4b3mngwf,doc_t62wj06d0d03jrr3,doc_w40pbqv1pf3c5k58,doc_wczd37v135x5wbd3}', '{aud_all,aud_p6xs03hqnywwgf8r}', 0, 'c2ed8ceb041ea30495c3c4df5c9757c9199ecdaf2085b4d5977157c742ed2e40', 'update', '공유 전동킥보드 관리 실무회의 결과(2026-06-04) 반영 (‘관련 제도 검토’ 절 고침)', 'agent:writer', 'deepseek/deepseek-v4-flash', '{"mode": "amend", "amend": {"kept": 0, "changes": 1, "deleted": 0, "ignored": 4, "version": "2026-12-08.5", "inserted": 1, "replaced": 0, "unsupported": 0}, "model": "deepseek/deepseek-v4-flash", "units": 8, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 3, "verify": {"ok": 1, "fix": 0, "cite": 0, "drop": 0, "kinds": {"fact": 1}, "failed": false, "checked": 1, "linking": 0, "misread": 0, "problems": {}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 286}, "patched": 0, "coverage": 1, "evidence": 17, "sections": 5, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [], "dropped_lines": [], "lead_repaired": false, "thin_sections": 0, "cited_segments": 13, "prompt_version": "2026-12-13.1", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 1408, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 05:20:29.713404+00', 'agent', NULL, NULL),
	('rev_m5bpw2423vgnq163', 'art_477z1aewyjbpp949', 2, 'RoveDock', 'RoveDock은 Quillon Mobility가 운영하는 공유 전동킥보드 거치대 겸 충전소로, 킥보드를 거치대에 반납하면 대여가 종료되고 충전이 시작된다. 2026년 7월 1일부터 가람시 동부구 지하철역 주변에 40대가 설치되었으며, 6베이 모델(RD-200)과 10베이 모델(RD-200X)이 있다.[@seg_6jgrdgfyh1xa9gyx][@seg_wgy927ez2293eg56][@seg_ff1arbdzeadzx1r5]', '## 개요
RoveDock은 Quillon Mobility Co., Ltd.가 운영하는 공유 전동킥보드 거치대 겸 충전소이다[@seg_6jgrdgfyh1xa9gyx]. 킥보드를 거치대의 빈 베이(bay)에 밀어 넣으면 조(jaw)가 잠기면서 대여가 종료되고, 거치대가 킥보드를 충전한다[@seg_ff1arbdzeadzx1r5]. 거치대에 잠긴 킥보드는 합법적으로 주차된 것으로 간주되며 견인되지 않는다[@seg_ff1arbdzeadzx1r5].

## 모델
RoveDock에는 6베이 모델(RD-200)과 10베이 모델(RD-200X)의 두 가지가 있다[@seg_6jgrdgfyh1xa9gyx]. 두 모델은 하나의 컨트롤러, 하나의 설치 절차, 하나의 오류 코드 세트를 공유하며, 차이가 있는 경우 명시된다[@seg_6jgrdgfyh1xa9gyx].

## 설치 및 운영
Quillon Mobility는 2026년 7월 1일부터 가람시 동부구 지하철역 주변에 RoveDock 40대를 설치했다[@seg_wgy927ez2293eg56]. Quillon Mobility는 2026년 8월 14일 보고서에서 9월 말까지 동부구에 RoveDock 40대를 추가로 열 계획이라고 밝혔다[@seg_f6sn3v2c8ezz1szt].

## 효과
RoveDock은 킥보드가 인도에 방치되는 문제를 줄이기 위해 설계되었다[@seg_bt7187dhb6rmsgey]. Ninefold Research는 2026년 4월 14일 보고서에서 RoveDock이 가람시 주차 규정에 따라 견인되는 킥보드 수를 줄일 것으로 전망했다[@seg_ah3ccwvk5x66em9a]. 동 보고서는 현행 규정에서 신고된 킥보드는 운영자에게 통보된 후 50분이 지나면 견인될 수 있으며, 견인된 킥보드 한 대당 30,000원의 견인료와 일일 보관료가 발생한다고 설명했다[@seg_ah3ccwvk5x66em9a]. Quillon Mobility의 2026년 7월 1일 발표자료에 따르면, 거치대 파일럿 테스트에서 거치대 반경 300m 이내의 주차 준수율이 71.2%에서 88.6%로 상승했다[@seg_bt7187dhb6rmsgey].

## 자료 간 차이
### 설치 시기
가람시 교통정책과의 2026년 6월 30일 발행 자료(가람 모빌리티 소식 제2호)는 Quillon Mobility가 2026년 7월 1일부터 동부구 지하철역 주변에 RoveDock 40대를 설치한다고 밝혔다[@seg_wgy927ez2293eg56]. 반면, Quillon Mobility의 2026년 8월 14일 보고서(Operating Report H1 2026)는 9월 말까지 동부구에 RoveDock 40대를 추가로 열 계획이라고 밝혀, 7월 설치분과 별도로 추가 설치가 예정되어 있음을 시사한다[@seg_f6sn3v2c8ezz1szt].

### 투자의견
Ninefold Research는 2026년 4월 14일 보고서에서 Quillon Mobility에 대해 Buy(매수) 의견과 목표주가 48,000원을 제시했다[@seg_f1v7psq7ffmz61aa]. 서린투자리서치는 2026년 5월 7일 보고서에서 중립 의견과 목표주가 39,000원을 제시했다[@seg_dkrmak9qzff7a1x1]. Ninefold Research는 2026년 8월 20일 보고서에서 의견을 Hold(보유)로 하향 조정하고 목표주가를 41,500원으로 낮췄다[@seg_th4bedq1apfpaby1].', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": ["RD-200", "RD-200X"], "conflicts": {"items": [{"a": {"quote": "Under the current rule a reported scooter may be towed 50 minutes after the operator is notified", "segment_id": "seg_ah3ccwvk5x66em9a"}, "b": {"quote": "The amended city regulation shortens the towing grace period from 50 to 35 minutes from 1 October 2026", "segment_id": "seg_f6sn3v2c8ezz1szt"}, "topic": "견인 유예시간"}], "segments": ["seg_6jgrdgfyh1xa9gyx", "seg_ah3ccwvk5x66em9a", "seg_bt7187dhb6rmsgey", "seg_dkrmak9qzff7a1x1", "seg_f1v7psq7ffmz61aa", "seg_f6sn3v2c8ezz1szt", "seg_ff1arbdzeadzx1r5", "seg_th4bedq1apfpaby1", "seg_wgy927ez2293eg56"], "checked_at": "2026-12-14T05:17:30.146Z"}, "questions": ["RoveDock이 무엇인가요", "RoveDock은 언제 설치되었나요", "RoveDock의 모델 종류는 무엇인가요", "RoveDock은 어떻게 작동하나요", "RoveDock 설치 위치는 어디인가요"], "amendments": [], "categories": ["거치대", "충전소", "전동킥보드", "퀼론모빌리티"], "alias_sources": [{"name": "RD-200", "segment_id": "seg_6jgrdgfyh1xa9gyx"}, {"name": "RD-200X", "segment_id": "seg_6jgrdgfyh1xa9gyx"}]}', '{seg_f1v7psq7ffmz61aa,seg_ah3ccwvk5x66em9a,seg_6jgrdgfyh1xa9gyx,seg_dkrmak9qzff7a1x1,seg_wgy927ez2293eg56,seg_bt7187dhb6rmsgey,seg_ff1arbdzeadzx1r5,seg_f6sn3v2c8ezz1szt,seg_th4bedq1apfpaby1}', '{doc_25t0y373gv3qbttr,doc_27xn7gnkemfc8erj,doc_6zwh6kga778cg85m,doc_bez6fy5a3944bp5f,doc_dbd6btdqyrcsvqwy,doc_x1bym0n10r8zqck4,doc_xdppx9gkh79wdgq1}', '{aud_all}', 0, '363cfc1bd7c3b20a9f643b2e3a8d1585bee9c94b928e00f1cf357ee7fc3459de', 'repair', '글쓴이가 남긴 작업 메모 삭제', 'system', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 6, "claims": {"dropped": 1, "untrusted": 0, "held_lines": [{"why": "number_not_cited", "line": "Ninefold Research의 2026년 4월 14일 보고서는 가람시 주차 규정상 견인 유예시간이 50분이라고 밝혔다. Quillon Mobility의 2026년 8월 14일 보고서는 2026년 10월 1일부터 개정된 시 규정이 견인 유예시간을 50분에서 35분으로 단축한다고 밝혀, 유예시간이 변경되었음을 보여준다.", "numbers": ["10"]}], "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 6, "fix": 2, "cite": 0, "drop": 0, "kinds": {"fact": 4, "opinion": 1, "synthesis": 3}, "failed": false, "checked": 8, "linking": 0, "misread": 2, "problems": {"number": 1, "unmarked_synthesis": 1}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 1733}, "patched": 0, "coverage": 1, "evidence": 9, "sections": 7, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [{"why": "여러 출처를 견주거나 묶은 줄이지만 문장에 그렇다는 말이 없음", "line": "RoveDock은 Quillon Mobility가 운영하는 공유 전동킥보드 거치대 겸 충전소로, 킥보드를 거치대에 반납하면 대여가 종료되고 충전이 시작된다. 2026년 7월 1일부터 가람시 동부구 지하철역 주변에 40대가 설치되었으며, 6베이 모델(RD-200)과 10베이 모델(RD-2", "problem": "unmarked_synthesis", "verdict": "fix"}, {"why": "코드 대조에서 숫자 10이 근거에 없다고 했으나 실제로는 35분이므로 10은 오류; 줄에서 10을 제거함", "line": "Ninefold Research의 2026년 4월 14일 보고서는 가람시 주차 규정상 견인 유예시간이 50분이라고 밝혔다. Quillon Mobility의 2026년 8월 14일 보고서는 2026년 10월 1일부터 개정된 시 규정이 견인 유예시간을 50분에서 35분으로 단축한다고 밝혀,", "problem": "number", "verdict": "fix"}], "dropped_lines": [], "lead_repaired": false, "thin_sections": 0, "cited_segments": 9, "prompt_version": "2026-12-13.1", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 741, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 07:55:29.559469+00', 'system', NULL, NULL),
	('rev_1cb9gw44qn79sagx', 'art_emcvcpdhpse2z68f', 4, '공유 전동킥보드', '가람시에서 공유 전동킥보드는 「가람시 공유 전동킥보드 주차 관리 규정」에 따라 주차 금지구역에 세울 수 없으며, 신고 시 견인 유예시간이 적용된다[@seg_5f4w8hgvfjcfy865]. 가람시 동부구는 별도 세칙을 두어 견인 유예시간과 즉시 견인 구간을 정하고 있다[@seg_6kvvtdvzhwt8hng5][@seg_fafadhk391bkjqmt]. 2026년 3월 시범 운영 기간 중 1,248건이 견인되었고, 2분기에는 3,906건이 견인되었다[@seg_x2dbktrnf4khrdad][@seg_qmzn0ht8d1bxqy7f].[@seg_5f4w8hgvfjcfy865][@seg_6kvvtdvzhwt8hng5][@seg_fafadhk391bkjqmt][@seg_x2dbktrnf4khrdad][@seg_qmzn0ht8d1bxqy7f]', '## 정의

{{원문:seg_5f4w8hgvfjcfy865}}

## 가람시의 주차 관리 규정

가람시에서는 2026년 4월 1일부터 「가람시 공유 전동킥보드 주차 관리 규정」이 시행되었다[@seg_340jw7medydxs34p]. 이 규정에 따라 횡단보도, 버스정류장 승강장, 점자블록 위에는 공유 전동킥보드를 세울 수 없다[@seg_340jw7medydxs34p]. 신고가 들어온 기기는 운영사에 알린 뒤 35분(견인 유예시간)[@seg_41tsmq3nhsbdfw5v]이 지나면 견인될 수 있다. 제3조제1항제1호 및 제2호의 장소에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다[@seg_41tsmq3nhsbdfw5v].

### 견인 실적
규정 시행 전 시범 운영 기간인 2026년 3월 한 달 동안 견인된 공유 전동킥보드는 1,284건이었으나[@seg_zyschq1gpbt82gra], 이후 2026년 5월 8일 가람시 교통정책과가 발행한 정정 안내에서 집계 과정에서 같은 기기를 두 번 센 36건이 있어 1,248건으로 바로잡았다[@seg_x2dbktrnf4khrdad]. 견인 사유의 절반 이상은 버스정류장 승강장 주변 주차였다[@seg_zyschq1gpbt82gra]. 2026년 2분기(4월~6월)에는 가람시 전체에서 3,906건이 견인되었다[@seg_qmzn0ht8d1bxqy7f].

## 거치대 설치 효과

가람 도시모빌리티 연구실의 2026년 2월 10일 실무 노트에 따르면, 가람시 시범 지역에 거치대 여섯 곳을 설치한 결과, 거치대에서 300미터 안에서는 시 규정 초안에 맞게 주차된 비율이 71.2%에서 88.6%로 올랐다[@seg_8sswt7qv8t8k4f3w]. 거치대에서 먼 곳에서는 69.8%에서 71.5%로 거의 변하지 않았다[@seg_8sswt7qv8t8k4f3w]. 거치대는 이동 경로 위에 있을 때 주로 이용자가 이동을 마치는 곳을 바꾼다[@seg_8sswt7qv8t8k4f3w].

## 관련 제도 검토

가람시 교통정책과는 2026년 6월 4일 공유 전동킥보드 관리 실무회의에서 「가람시 공유 전동킥보드 주차 관리 규정」 제5조의 견인 유예시간 조정, 같은 규정 별표 1의 보관료 조정, 물푸레길 거점 시범 주차구역 운영을 안건으로 다루었다[@seg_gvfc3nkd8h6bsebp].

회의에서는 견인 유예시간이 길어 보행 불편이 오래 이어진다는 민원이 많다는 점, 보관료가 인근 시 평균보다 낮아 장기 방치가 늘어난다는 점이 지적되었다[@seg_1z7wc4h58p0dy4gc]. 물푸레길 거점 시범 주차구역 후보지 3곳은 현장 확인을 마쳤으며, 운영사가 거치대 설치비를 부담하기로 하였다[@seg_1z7wc4h58p0dy4gc].

## 관련 원문

- 퀼론모빌리티: 투자의견 중립, 목표주가 39,000원 요약 (서린투자리서치, 2026-05-07)[@seg_6chzdw5v7r7dgwhc]
- 하천 산책로 공유 전동킥보드 즉시 견인 구간 지정 공고 1쪽 (가람시 동부구청, 2026-06-15)[@seg_f3bgt17z2728m5tt]
- 가람시 동부구 공유 전동킥보드 주차 운영 세칙 머리말 (가람시, 2026-11-16)[@seg_fafadhk391bkjqmt]', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "conflicts": {"items": [{"a": {"quote": "신고가 들어온 기기는 운영사에 알린 뒤 50분이 지나면 견인될 수 있습니다.", "segment_id": "seg_340jw7medydxs34p"}, "b": {"quote": "알린 때부터 35분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.", "segment_id": "seg_41tsmq3nhsbdfw5v"}, "topic": "견인 유예시간"}, {"a": {"quote": "알린 때부터 35분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.", "segment_id": "seg_41tsmq3nhsbdfw5v"}, "b": {"quote": "동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 90분으로 한다.", "segment_id": "seg_6kvvtdvzhwt8hng5"}, "topic": "견인 유예시간"}, {"a": {"quote": "신고가 들어온 기기는 운영사에 알린 뒤 50분이 지나면 견인될 수 있습니다.", "segment_id": "seg_340jw7medydxs34p"}, "b": {"quote": "동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 90분으로 한다.", "segment_id": "seg_6kvvtdvzhwt8hng5"}, "topic": "견인 유예시간"}], "segments": ["seg_1z7wc4h58p0dy4gc", "seg_340jw7medydxs34p", "seg_41tsmq3nhsbdfw5v", "seg_5f4w8hgvfjcfy865", "seg_6chzdw5v7r7dgwhc", "seg_6kvvtdvzhwt8hng5", "seg_8sswt7qv8t8k4f3w", "seg_f3bgt17z2728m5tt", "seg_fafadhk391bkjqmt", "seg_gvfc3nkd8h6bsebp", "seg_qmzn0ht8d1bxqy7f", "seg_x2dbktrnf4khrdad", "seg_zyschq1gpbt82gra"], "checked_at": "2026-12-14T05:20:31.862Z"}, "questions": ["공유 전동킥보드의 견인 유예시간은 얼마인가", "가람시 동부구의 견인 유예시간은 얼마인가", "2026년 3월 견인 실적은 몇 건인가", "가람시에서 공유 전동킥보드를 세울 수 없는 곳은 어디인가"], "amendments": [], "categories": ["가람시", "교통", "주차 규정", "공유 모빌리티"]}', '{seg_6chzdw5v7r7dgwhc,seg_x2dbktrnf4khrdad,seg_20q64xk9zmvy35mj,seg_6kvvtdvzhwt8hng5,seg_qmzn0ht8d1bxqy7f,seg_9gmshxsckmpjb1qd,seg_gvfc3nkd8h6bsebp,seg_1z7wc4h58p0dy4gc,seg_f3bgt17z2728m5tt,seg_2sg0f03d5aa3vh7x,seg_8sswt7qv8t8k4f3w,seg_fafadhk391bkjqmt,seg_wh4tsja2fnsyg30a,seg_340jw7medydxs34p,seg_41tsmq3nhsbdfw5v,seg_zyschq1gpbt82gra,seg_5f4w8hgvfjcfy865}', '{doc_6zwh6kga778cg85m,doc_7kz8b5wtbpt56hs3,doc_bez6fy5a3944bp5f,doc_d7a0rk85tpvdzgxz,doc_hj6egzphyh7xjcq0,doc_s97s779x4b3mngwf,doc_t62wj06d0d03jrr3,doc_w40pbqv1pf3c5k58,doc_wczd37v135x5wbd3}', '{aud_all,aud_p6xs03hqnywwgf8r}', 0, 'c2ed8ceb041ea30495c3c4df5c9757c9199ecdaf2085b4d5977157c742ed2e40', 'repair', '글쓴이가 남긴 작업 메모 삭제', 'system', 'deepseek/deepseek-v4-flash', '{"mode": "amend", "amend": {"kept": 0, "changes": 1, "deleted": 0, "ignored": 4, "version": "2026-12-08.5", "inserted": 1, "replaced": 0, "unsupported": 0}, "model": "deepseek/deepseek-v4-flash", "units": 8, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 3, "verify": {"ok": 1, "fix": 0, "cite": 0, "drop": 0, "kinds": {"fact": 1}, "failed": false, "checked": 1, "linking": 0, "misread": 0, "problems": {}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 286}, "patched": 0, "coverage": 1, "evidence": 17, "sections": 5, "line_gaps": [], "amendments": 0, "detail_links": 0, "verify_notes": [], "dropped_lines": [], "lead_repaired": false, "thin_sections": 0, "cited_segments": 13, "prompt_version": "2026-12-13.1", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 1408, "carried_sections": 0, "dropped_off_picture": 0}', '2026-12-14 07:55:29.707034+00', 'system', NULL, NULL),
	('rev_c2v32gc4vxatm6jp', 'art_z2jbz2s16bj70644', 3, '공유 전동킥보드', '가람시에서 운영되는 공유 전동킥보드는 무인 대여 방식으로 빌려주는 최고속도 시속 25킬로미터 이하의 전동킥보드이다[@seg_5f4w8hgvfjcfy865]. 가람시와 동부구는 각각 주차 관리 규정과 세칙을 시행하여 주차 금지구역과 견인 유예시간을 정하고 있으며, 2026년 3월부터 6월까지 견인 실적이 집계되었다[@seg_x2dbktrnf4khrdad][@seg_qmzn0ht8d1bxqy7f][@seg_340jw7medydxs34p]. 거치대 설치는 주변 지역의 주차 준수율을 높이는 효과가 있는 것으로 관찰되었다[@seg_8sswt7qv8t8k4f3w].[@seg_5f4w8hgvfjcfy865][@seg_x2dbktrnf4khrdad][@seg_qmzn0ht8d1bxqy7f][@seg_340jw7medydxs34p][@seg_8sswt7qv8t8k4f3w]', '## 정의

{{원문:seg_5f4w8hgvfjcfy865}}

- 서린투자리서치는 2026년 5월 7일 보고서에서 퀼론모빌리티를 가람시 공유 전동킥보드 시장의 1위 사업자로 보았다[@seg_6chzdw5v7r7dgwhc].

## 주차 및 견인 규정

「가람시 공유 전동킥보드 주차 관리 규정」이 2026년 4월 1일부터 시행되었다[@seg_340jw7medydxs34p]. 횡단보도, 버스정류장 승강장, 점자블록 위에는 공유 전동킥보드를 세울 수 없으며, 신고가 들어온 기기는 운영사에 알린 뒤 견인 유예시간이 지나면 견인될 수 있다[@seg_340jw7medydxs34p].

견인 유예시간은 시장이 운영사에 신고 사실을 알린 때부터 견인을 미루는 시간을 말한다[@seg_5f4w8hgvfjcfy865]. 가람시 규정상 견인 유예시간은 35분[@seg_41tsmq3nhsbdfw5v](2026-09-01 개정 전 규정에서는 50분[@seg_340jw7medydxs34p])이다. 다만 횡단보도, 버스정류장 승강장, 점자블록 위에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다[@seg_41tsmq3nhsbdfw5v].

가람시 동부구에서는 2026년 6월 1일부터 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」이 시행되었다[@seg_20q64xk9zmvy35mj]. 동부구 관할 구역의 견인 유예시간은 90분[@seg_6kvvtdvzhwt8hng5](2026-11-16 개정 전에는 120분[@seg_20q64xk9zmvy35mj])이며, 견인료는 1건에 25,000원이다[@seg_20q64xk9zmvy35mj]. 구청장이 공고로 지정한 하천 산책로 구간에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다[@seg_6kvvtdvzhwt8hng5]. 동부구 밖에서는 시 규정이 그대로 적용된다[@seg_20q64xk9zmvy35mj].

### 자료 간 차이

가람시 규정[@seg_41tsmq3nhsbdfw5v]과 동부구 세칙[@seg_6kvvtdvzhwt8hng5]은 견인 유예시간이 다르다. 가람시 규정은 35분[@seg_41tsmq3nhsbdfw5v]이고, 동부구 세칙은 90분[@seg_6kvvtdvzhwt8hng5]이다. 동부구 세칙은 동부구 관할 구역에 한해 적용되며, 동부구 밖에서는 시 규정이 적용된다[@seg_20q64xk9zmvy35mj].[@seg_41tsmq3nhsbdfw5v][@seg_6kvvtdvzhwt8hng5][@seg_20q64xk9zmvy35mj]

- 가람시 동부구는 2026년 5월 20일 제정된 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」 제3조제2항에 따라 하천 산책로 구간을 즉시 견인 구간으로 지정하여 공고했다[@seg_f3bgt17z2728m5tt][@seg_fafadhk391bkjqmt].

## 견인 실적

규정 시행 전 시범 운영 기간인 2026년 3월 한 달 동안 견인된 공유 전동킥보드는 1,284건이었으며, 견인 사유의 절반 이상은 버스정류장 승강장 주변 주차였다[@seg_zyschq1gpbt82gra]. 이후 가람시 교통정책과는 2026년 5월 8일자 정정 안내에서 집계 과정에서 같은 기기를 두 번 센 36건이 있어 3월 견인 실적을 1,248건으로 바로잡았다[@seg_x2dbktrnf4khrdad].

2026년 4월부터 6월까지 가람시 전체에서 견인된 공유 전동킥보드는 3,906건이었다[@seg_qmzn0ht8d1bxqy7f].

## 거치대 효과

가람 도시모빌리티 연구실은 2026년 2월 10일 발행한 실무 노트에서 가람시 시범 지역에 거치대 여섯 곳을 설치하기 전과 후를 관찰한 결과를 보고했다[@seg_2sg0f03d5aa3vh7x][@seg_8sswt7qv8t8k4f3w]. 거치대에서 300미터 안에서는 시 규정 초안에 맞게 주차된 비율이 71.2%에서 88.6%로 올랐고, 거치대에서 먼 곳에서는 69.8%에서 71.5%로 거의 변하지 않았다[@seg_8sswt7qv8t8k4f3w]. 거치대는 이동 경로 위에 있을 때 주로 이용자가 이동을 마치는 곳을 바꾼다[@seg_8sswt7qv8t8k4f3w].', '{"agent": {"id": "edp_general", "name": "일반 편집", "version": 1}, "aliases": [], "conflicts": {"items": [{"a": {"quote": "동부구 안에서는 견인 유예시간이 120분이고", "segment_id": "seg_20q64xk9zmvy35mj"}, "b": {"quote": "동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 90분으로 한다.", "segment_id": "seg_6kvvtdvzhwt8hng5"}, "topic": "견인 유예시간"}, {"a": {"quote": "신고가 들어온 기기는 운영사에 알린 뒤 50분이 지나면 견인될 수 있습니다.", "segment_id": "seg_340jw7medydxs34p"}, "b": {"quote": "알린 때부터 35분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.", "segment_id": "seg_41tsmq3nhsbdfw5v"}, "topic": "견인 유예시간 (시 규정)"}], "segments": ["seg_20q64xk9zmvy35mj", "seg_2sg0f03d5aa3vh7x", "seg_340jw7medydxs34p", "seg_41tsmq3nhsbdfw5v", "seg_5f4w8hgvfjcfy865", "seg_6chzdw5v7r7dgwhc", "seg_6kvvtdvzhwt8hng5", "seg_8sswt7qv8t8k4f3w", "seg_f3bgt17z2728m5tt", "seg_fafadhk391bkjqmt", "seg_qmzn0ht8d1bxqy7f", "seg_x2dbktrnf4khrdad", "seg_zyschq1gpbt82gra"], "checked_at": "2026-12-14T05:18:16.439Z"}, "questions": ["공유 전동킥보드의 정의는 무엇인가", "가람시에서 공유 전동킥보드 견인 유예시간은 얼마인가", "가람시 동부구의 견인 유예시간은 얼마인가", "2026년 3월 견인된 공유 전동킥보드는 몇 건인가", "거치대가 공유 전동킥보드 주차에 미치는 영향은 무엇인가"], "amendments": [], "categories": ["가람시", "교통", "공유 모빌리티", "규정"]}', '{seg_6chzdw5v7r7dgwhc,seg_x2dbktrnf4khrdad,seg_20q64xk9zmvy35mj,seg_6kvvtdvzhwt8hng5,seg_qmzn0ht8d1bxqy7f,seg_f3bgt17z2728m5tt,seg_2sg0f03d5aa3vh7x,seg_8sswt7qv8t8k4f3w,seg_fafadhk391bkjqmt,seg_wh4tsja2fnsyg30a,seg_340jw7medydxs34p,seg_41tsmq3nhsbdfw5v,seg_zyschq1gpbt82gra,seg_5f4w8hgvfjcfy865}', '{doc_6zwh6kga778cg85m,doc_7kz8b5wtbpt56hs3,doc_bez6fy5a3944bp5f,doc_hj6egzphyh7xjcq0,doc_s97s779x4b3mngwf,doc_t62wj06d0d03jrr3,doc_w40pbqv1pf3c5k58,doc_wczd37v135x5wbd3}', '{aud_all}', 0, 'dc6bce25a9d088bd39c4b104cd8388b89bc148d404ea9e9219f8840e7af9b825', 'repair', '글쓴이가 남긴 작업 메모 삭제', 'system', 'deepseek/deepseek-v4-flash', '{"mode": "write", "model": "deepseek/deepseek-v4-flash", "units": 9, "claims": {"dropped": 0, "untrusted": 0, "lead_untrusted": false, "contacts_removed": 0, "attributed_by_rule": 0, "attribution_unknown": 0}, "quoted": 0, "verify": {"ok": 1, "fix": 6, "cite": 0, "drop": 0, "kinds": {"fact": 4, "opinion": 1, "synthesis": 2}, "failed": false, "checked": 7, "linking": 0, "misread": 6, "problems": {"time": 2, "number": 1, "opinion_as_fact": 1, "unmarked_synthesis": 2}, "unquoted": 0, "unverified": 0, "unsupported": 0, "cites_unquoted": 0, "completion_tokens": 2308}, "patched": 3, "coverage": 1, "evidence": 14, "sections": 5, "line_gaps": [], "amendments": 0, "detail_links": 0, "patch_rounds": 2, "verify_notes": [{"why": "여러 출처를 견주거나 묶은 줄인데 종합임을 문장으로 밝히지 않음", "line": "가람시에서 운영되는 공유 전동킥보드는 무인 대여 방식으로 빌려주는 최고속도 시속 25킬로미터 이하의 전동킥보드이다. 가람시와 동부구는 각각 주차 관리 규정과 세칙을 시행하여 주차 금지구역과 견인 유예시간을 정하고 있으며, 2026년 3월부터 6월까지 견인 실적이 집계되었다. 거치대 설치", "problem": "unmarked_synthesis", "verdict": "fix"}, {"why": "50분은 개정 전 규정이므로 시점을 명시해야 함", "line": "견인 유예시간은 시장이 운영사에 신고 사실을 알린 때부터 견인을 미루는 시간을 말한다. 가람시 규정상 견인 유예시간은 35분(2026-09-01 개정 전에는 50분)이다. 다만 횡단보도, 버스정류장 승강장, 점자블록 위에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.", "problem": "time", "verdict": "fix"}, {"why": "120분은 개정 전이므로 시점을 명시해야 함", "line": "가람시 동부구에서는 2026년 6월 1일부터 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」이 시행되었다. 동부구 관할 구역의 견인 유예시간은 90분(2026-11-16 개정 전에는 120분)이며, 견인료는 1건에 25,000원이다. 구청장이 공고로 지정한 하천 산책로 구간에 세워진 ", "problem": "time", "verdict": "fix"}, {"why": "여러 출처를 견주는 줄인데 종합임을 문장으로 밝히지 않음", "line": "가람시 규정과 동부구 세칙은 견인 유예시간이 다르다. 가람시 규정은 35분이고, 동부구 세칙은 90분이다. 동부구 세칙은 동부구 관할 구역에 한해 적용되며, 동부구 밖에서는 시 규정이 적용된다.", "problem": "unmarked_synthesis", "verdict": "fix"}, {"why": "근거는 서린투자리서치의 의견이므로 확정된 사실로 쓰면 안 됨", "line": "- 공유 전동킥보드 시장의 1위 사업자는 퀼론모빌리티이다.", "problem": "opinion_as_fact", "verdict": "fix"}, {"why": "근거[S1]에 ''20''이라는 숫자가 없음; 제정일은 [S2]에 있음.", "line": "- 가람시 동부구는 2026년 5월 20일 제정된 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」 제3조제2항에 따라 하천 산책로 구간을 즉시 견인 구간으로 지정하여 공고했다.", "problem": "number", "verdict": "fix"}], "dropped_lines": [], "lead_repaired": false, "thin_sections": 0, "cited_segments": 13, "prompt_version": "2026-12-13.1", "dropped_numbers": 0, "dropped_uncited": 0, "evidence_tokens": 1181, "carried_sections": 3, "dropped_off_picture": 0}', '2026-12-14 07:55:29.756864+00', 'system', NULL, NULL);


--
-- Data for Name: schema_migrations; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.schema_migrations VALUES
	('001_init.sql', '2026-12-14 05:14:14.091105+00'),
	('002_patrol.sql', '2026-12-14 05:14:14.14917+00'),
	('003_media.sql', '2026-12-14 05:14:14.152787+00'),
	('004_removed_files.sql', '2026-12-14 05:14:14.156101+00'),
	('005_first_linked.sql', '2026-12-14 05:14:14.158858+00'),
	('006_agents.sql', '2026-12-14 05:14:14.160761+00'),
	('007_usage.sql', '2026-12-14 05:14:14.166876+00'),
	('008_disagreements.sql', '2026-12-14 05:14:14.169584+00'),
	('009_orders.sql', '2026-12-14 05:14:14.171871+00'),
	('010_oidc.sql', '2026-12-14 05:14:14.173578+00'),
	('011_agent_names.sql', '2026-12-14 05:14:14.17652+00'),
	('012_revision_authors.sql', '2026-12-14 05:14:14.178844+00'),
	('013_event_facts.sql', '2026-12-14 05:14:14.181324+00'),
	('014_agent_name_unique.sql', '2026-12-14 05:14:14.182637+00'),
	('015_event_detail_gone.sql', '2026-12-14 05:14:14.18418+00'),
	('016_order_time.sql', '2026-12-14 05:14:14.185722+00'),
	('017_read_paths.sql', '2026-12-14 05:14:14.187509+00'),
	('018_document_usage.sql', '2026-12-14 05:14:14.192654+00'),
	('019_scheduling.sql', '2026-12-14 05:14:14.197271+00'),
	('020_popularity.sql', '2026-12-14 05:14:14.201234+00'),
	('021_upkeep_at_scale.sql', '2026-12-14 05:14:14.208171+00'),
	('022_lanes.sql', '2026-12-14 05:14:14.214215+00'),
	('023_overview.sql', '2026-12-14 05:14:14.223238+00'),
	('024_ai_controls.sql', '2026-12-14 05:14:14.225316+00'),
	('025_extraction.sql', '2026-12-14 05:14:14.23304+00'),
	('026_document_memos.sql', '2026-12-14 05:14:14.23562+00'),
	('027_profiles_relations.sql', '2026-12-14 05:14:14.239939+00'),
	('028_discovery.sql', '2026-12-14 05:14:14.255863+00'),
	('029_extraction_quality.sql', '2026-12-14 05:14:14.270258+00'),
	('030_editor_agents.sql', '2026-12-14 05:14:14.275165+00'),
	('031_source_identity.sql', '2026-12-14 05:14:14.297467+00'),
	('032_claims.sql', '2026-12-14 05:14:14.301686+00'),
	('033_web_intake.sql', '2026-12-14 05:14:14.306647+00'),
	('034_plan_decisions.sql', '2026-12-14 05:14:14.322028+00'),
	('035_section_locks.sql', '2026-12-14 05:14:14.326855+00'),
	('036_web_returns.sql', '2026-12-14 05:14:14.331762+00'),
	('037_access_audit.sql', '2026-12-14 05:14:14.334709+00'),
	('038_settings_changes.sql', '2026-12-14 05:14:14.339858+00'),
	('039_usage_split.sql', '2026-12-14 05:14:14.344587+00'),
	('040_middle_dots.sql', '2026-12-14 05:14:14.34681+00'),
	('041_passage_successors.sql', '2026-12-14 05:14:14.348819+00'),
	('042_coverage.sql', '2026-12-14 05:14:14.352353+00');


--
-- Data for Name: segments; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.segments VALUES
	('seg_vq9rv4zdb31jys38', 'doc_wczd37v135x5wbd3', '69c7bdb98384944b1b0498a8109036ac', 'preamble', '머리말', '{}', '가람시 공유 전동킥보드 주차 관리 규정
제정 2026. 3. 2. 가람시 규정 제101호
[시행 2026. 4. 1.]
이 문서는 KiWi 시연용으로 지어낸 가상의 규정이다. 가람시와 이 규정은 실재하지 않는다.', 62, true, 'ver_hrpxsx1szf9ndqp6', '2026-12-14 05:14:17.215488+00', NULL),
	('seg_9w9n8e0vcamexqzj', 'doc_wczd37v135x5wbd3', '28406ba23e8e22a024c37b90278b2610', 'article', '제5조(견인 유예시간)', '{}', '제5조(견인 유예시간) ① 주차 금지구역에 세워진 기기에 대하여 신고가 접수되면 시장은 운영사에 이를 알리고, 알린 때부터 50분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.
② 제3조제1항제1호 및 제2호의 장소에 세워진 기기는 제1항에도 불구하고 유예시간 없이 즉시 견인할 수 있다.', 98, true, 'ver_hrpxsx1szf9ndqp6', '2026-12-14 05:14:17.215488+00', NULL),
	('seg_4q26jj4rysx4xkhm', 'doc_wczd37v135x5wbd3', '49e690f2f7a25f20bd4a94860ec0c1ed', 'article', '제8조(신고의 처리)', '{}', '제8조(신고의 처리) 시장은 주차 금지구역 신고를 받은 때부터 24시간 이내에 처리 결과를 신고인에게 알려야 한다.', 39, true, 'ver_hrpxsx1szf9ndqp6', '2026-12-14 05:14:17.215488+00', NULL),
	('seg_eyf3130r93vfqte8', 'doc_wczd37v135x5wbd3', 'f452074bc2b91a92a9da74bd1247b367', 'appendix', '[별표 1] 견인료와 보관료(제6조제1항 관련)', '{}', '[별표 1] 견인료와 보관료(제6조제1항 관련)
| 구분 | 견인료(원/건) | 보관료(원/일) |
| 공유 전동킥보드 | 30,000 | 8,000 |
| 공유 전기자전거 | 40,000 | 10,000 |
비고: 보관료는 제6조제2항에 따라 30일분을 넘지 아니한다.', 72, true, 'ver_hrpxsx1szf9ndqp6', '2026-12-14 05:14:17.215488+00', NULL),
	('seg_5nvmz6hgn723ke10', 'doc_25t0y373gv3qbttr', '390677f5957fb6fd1fbe4599c74ced5f', 'section', 'Quillon Mobility: initiating coverage with Buy, target price KRW 48,000', '{}', 'Quillon Mobility: initiating coverage with Buy, target price KRW 48,000
Ninefold Research · Equity note NR-2026-031 · 14 April 2026
Fictional document written for the KiWi demo corpus. Ninefold Research, Quillon Mobility and Garam City do not exist, and nothing here is investment advice.', 80, true, 'ver_d518kp6s9n86kecs', '2026-12-14 05:14:18.148122+00', NULL),
	('seg_f1v7psq7ffmz61aa', 'doc_25t0y373gv3qbttr', '2e2f3cd9f52df1f179a5c852a2959d60', 'section', 'Summary', '{"Quillon Mobility: initiating coverage with Buy, target price KRW 48,000"}', 'Summary
We initiate coverage of Quillon Mobility Co., Ltd. with a Buy rating and a 12-month target price of KRW 48,000. Quillon runs the largest shared e-scooter fleet in Garam City and is about to launch RoveDock, a docking station that charges scooters and keeps them off the pavement.', 80, true, 'ver_d518kp6s9n86kecs', '2026-12-14 05:14:18.148122+00', NULL),
	('seg_jz2v5h8ern436jxf', 'doc_25t0y373gv3qbttr', '8f36a4f75dcb935db9fa1a44af7b84ab', 'section', 'Forecasts', '{"Quillon Mobility: initiating coverage with Buy, target price KRW 48,000"}', 'Forecasts
We forecast FY2026 revenue of KRW 182.4 billion, up 14% on FY2025, and an operating margin of 9.1%. Our forecast assumes an average of 7,300 active scooters in 2026 and 2.5 million rides per quarter by the fourth quarter.
| Item | FY2025 (actual) | FY2026 (forecast) |
| --- | --- | --- |
| Revenue (KRW billion) | 160.0 | 182.4 |
| Operating margin (%) | 7.4 | 9.1 |
| Active scooters (average, units) | 6,850 | 7,300 |', 120, true, 'ver_d518kp6s9n86kecs', '2026-12-14 05:14:18.148122+00', NULL),
	('seg_ah3ccwvk5x66em9a', 'doc_25t0y373gv3qbttr', 'e805b6bd3665262774d1c847eab9e8d3', 'section', 'Why Buy', '{"Quillon Mobility: initiating coverage with Buy, target price KRW 48,000"}', 'Why Buy
RoveDock should lower the number of scooters towed under the Garam City parking regulation. Under the current rule a reported scooter may be towed 50 minutes after the operator is notified, and each towed scooter costs Quillon a KRW 30,000 towing fee plus daily storage fees.', 79, true, 'ver_d518kp6s9n86kecs', '2026-12-14 05:14:18.148122+00', NULL),
	('seg_geysjbtdgmzyjz3x', 'doc_dbd6btdqyrcsvqwy', '591e49568527ce3a43e17bf63161a3e2', 'section', '슬라이드 4', '{}', '슬라이드 4', 4, false, 'ver_0dgwjvpha6s1gmhr', '2026-12-14 05:14:36.013863+00', NULL),
	('seg_nsmq4kgvc3gz5gzq', 'doc_25t0y373gv3qbttr', 'dfa904a8c5424544ec521d35bab29c08', 'section', 'Risks', '{"Quillon Mobility: initiating coverage with Buy, target price KRW 48,000"}', 'Risks
The main risk is regulation. A shorter towing grace period or higher storage fees in Garam City would raise Quillon''s costs. A second risk is slower adoption of docks by riders.', 51, true, 'ver_d518kp6s9n86kecs', '2026-12-14 05:14:18.148122+00', NULL),
	('seg_9gmshxsckmpjb1qd', 'doc_d7a0rk85tpvdzgxz', '20f8f48225c8ba54d6d2599ef60cf049', 'section', '공유 전동킥보드 관리 실무회의 결과', '{}', '공유 전동킥보드 관리 실무회의 결과
가람시 교통정책과 · 내부 자료(직원 열람용) · 이 회의록은 KiWi 시연용으로 지어낸 가상 문서이다.', 46, true, 'ver_xrz0ffq7h4ecqep1', '2026-12-14 05:14:18.425427+00', NULL),
	('seg_9tngq4k70rkhqjc2', 'doc_d7a0rk85tpvdzgxz', 'bce4b639d9829d5246017376372bd8e6', 'section', '1. 회의 개요', '{"공유 전동킥보드 관리 실무회의 결과"}', '1. 회의 개요
일시: 2026년 6월 4일(목) 14:00–15:30
장소: 가람시청 별관 3층 소회의실
참석: 교통정책과장, 보행안전팀장, 주차관리팀 주무관 2명, 퀼론모빌리티 운영팀장', 56, true, 'ver_xrz0ffq7h4ecqep1', '2026-12-14 05:14:18.425427+00', NULL),
	('seg_gvfc3nkd8h6bsebp', 'doc_d7a0rk85tpvdzgxz', '5dfc95f334b8770e561f42ccb302f853', 'section', '2. 안건', '{"공유 전동킥보드 관리 실무회의 결과"}', '2. 안건
가. 「가람시 공유 전동킥보드 주차 관리 규정」 제5조의 견인 유예시간 조정
나. 같은 규정 별표 1의 보관료 조정
다. 물푸레길 거점 시범 주차구역 운영', 53, true, 'ver_xrz0ffq7h4ecqep1', '2026-12-14 05:14:18.425427+00', NULL),
	('seg_1z7wc4h58p0dy4gc', 'doc_d7a0rk85tpvdzgxz', '4a01dcb45a6cb1fef426043c42e23671', 'section', '3. 논의 내용', '{"공유 전동킥보드 관리 실무회의 결과"}', '3. 논의 내용
안건 | 현황 | 논의
견인 유예시간 | 3월부터 5월까지 신고 1,912건 가운데 유예시간 50분 안에 옮겨진 기기는 61% | 유예시간이 길어 보행 불편이 오래 이어진다는 민원이 많음
보관료 | 공유 전동킥보드 1일 8,000원 | 인근 시 평균 11,500원보다 낮아 장기 방치가 늘어남
시범 주차구역 | 물푸레길 거점 후보지 3곳 현장 확인 완료 | 운영사가 거치대 설치비를 부담하기로 함', 128, true, 'ver_xrz0ffq7h4ecqep1', '2026-12-14 05:14:18.425427+00', NULL),
	('seg_qaq6hygxa3abwdv3', 'doc_d7a0rk85tpvdzgxz', '525e1621d171d2ca7d6b090220805947', 'section', '4. 결정 사항', '{"공유 전동킥보드 관리 실무회의 결과"}', '4. 결정 사항
1. 규정 제5조의 견인 유예시간을 50분에서 35분으로 줄이는 개정안을 마련하여 2026년 9월 중 공포한다.
2. 별표 1의 공유 전동킥보드 보관료를 1일 12,000원으로 올린다.
3. 물푸레길 거점 시범 주차구역(시범사업 코드 GR-PILOT-07)을 2026년 7월 1일부터 3개월 동안 운영한다.', 94, true, 'ver_xrz0ffq7h4ecqep1', '2026-12-14 05:14:18.425427+00', NULL),
	('seg_sj7mn5y9bpn9hvja', 'doc_d7a0rk85tpvdzgxz', 'c9d5cbf295dc5eac7497f7e6a890321c', 'section', '5. 후속 조치', '{"공유 전동킥보드 관리 실무회의 결과"}', '5. 후속 조치
주차관리팀은 개정안 초안을 2026년 6월 30일까지 작성하여 보고한다.
보행안전팀은 시범 주차구역 운영 결과를 2026년 10월 15일까지 정리한다.', 52, true, 'ver_xrz0ffq7h4ecqep1', '2026-12-14 05:14:18.425427+00', NULL),
	('seg_jypcj5p8wxntyn78', 'doc_t62wj06d0d03jrr3', 'a62fca26b67c6b295079df33f5f25e3c', 'preamble', '머리말', '{}', '가람시 동부구 공유 전동킥보드 주차 운영 세칙
제정 2026. 5. 20. 가람시 동부구 세칙 제12호
[시행 2026. 6. 1.]
이 문서는 KiWi 시연용으로 지어낸 가상의 세칙이다. 가람시 동부구와 이 세칙은 실재하지 않는다.', 70, true, 'ver_rtgtaq9v79kwyhbr', '2026-12-14 05:14:19.477276+00', NULL),
	('seg_chs0aeqwc5x464d8', 'doc_t62wj06d0d03jrr3', 'b3f2c46e08eabe1d25d5b39de66e00aa', 'article', '제3조(견인 유예시간)', '{}', '제3조(견인 유예시간) ① 동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 120분으로 한다.
② 제1항에도 불구하고 구청장이 공고로 지정한 하천 산책로 구간에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.', 77, true, 'ver_rtgtaq9v79kwyhbr', '2026-12-14 05:14:19.477276+00', NULL),
	('seg_vw5b5ggtt3ef834a', 'doc_t62wj06d0d03jrr3', 'b19fbcaf152487a7f2c45a79656d78d5', 'article', '제6조(신고의 처리)', '{}', '제6조(신고의 처리) 구청장은 주차 금지구역 신고를 받은 때부터 48시간 이내에 처리 결과를 신고인에게 알려야 한다.', 40, true, 'ver_rtgtaq9v79kwyhbr', '2026-12-14 05:14:19.477276+00', NULL),
	('seg_cvafdjnvt6z81ej8', 'doc_xdppx9gkh79wdgq1', '4ac228105672a3d83a3f3f809b393c31', 'section', 'Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500', '{}', 'Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500
Ninefold Research · Equity note NR-2026-058 · 20 August 2026
Fictional document written for the KiWi demo corpus. Ninefold Research, Quillon Mobility and Garam City do not exist, and nothing here is investment advice.', 82, true, 'ver_2tg5jyn9323dajqj', '2026-12-14 05:14:19.537654+00', NULL),
	('seg_np9nvjtr7gp2cj3c', 'doc_xdppx9gkh79wdgq1', '19cafc6e4494d6c40bee43119f6708cb', 'section', 'Summary', '{"Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500"}', 'Summary
We downgrade Quillon Mobility Co., Ltd. from Buy to Hold and cut our 12-month target price from KRW 48,000 to KRW 41,500. This note replaces the forecasts in our initiation note NR-2026-031 of 14 April 2026.', 60, true, 'ver_2tg5jyn9323dajqj', '2026-12-14 05:14:19.537654+00', NULL),
	('seg_1htv0q8rs0myw5h6', 'doc_xdppx9gkh79wdgq1', '225109b99d957d9a88c04305ec22fc6f', 'section', 'What changed', '{"Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500"}', 'What changed
Garam City has announced an amendment to its shared e-scooter parking regulation. The towing grace period falls from 50 minutes to 35 minutes and the daily storage fee for a towed scooter rises from KRW 8,000 to KRW 12,000, both from 1 October 2026. Second-quarter towing and storage fees paid by Quillon were already KRW 124.1 million, up 20% on the first quarter.', 105, true, 'ver_2tg5jyn9323dajqj', '2026-12-14 05:14:19.537654+00', NULL),
	('seg_hkpykspcazj7kcxj', 'doc_xdppx9gkh79wdgq1', '4313001c31191c4336c874831dc77c8c', 'section', 'Revised forecasts', '{"Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500"}', 'Revised forecasts
We now forecast FY2026 revenue of KRW 163.9 billion, down from KRW 182.4 billion in our April note, and an operating margin of 6.2%, down from 9.1%.
| Item | April 2026 note | August 2026 note |
| --- | --- | --- |
| FY2026 revenue (KRW billion) | 182.4 | 163.9 |
| FY2026 operating margin (%) | 9.1 | 6.2 |
| Target price (KRW) | 48,000 | 41,500 |
| Rating | Buy | Hold |', 109, true, 'ver_2tg5jyn9323dajqj', '2026-12-14 05:14:19.537654+00', NULL),
	('seg_th4bedq1apfpaby1', 'doc_xdppx9gkh79wdgq1', 'fb621462d4bbb8c2355377196909b993', 'section', 'Risks to our view', '{"Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500"}', 'Risks to our view
RoveDock take-up is the upside risk: if most rides end at a dock, towing costs fall regardless of the new rules.', 37, true, 'ver_2tg5jyn9323dajqj', '2026-12-14 05:14:19.537654+00', NULL),
	('seg_svr3brfcnvxx6fa8', 'doc_w40pbqv1pf3c5k58', '50a025198b0d9aaa329e0c2dfbefa7a9', 'section', '가람 모빌리티 소식 제1호', '{}', '가람 모빌리티 소식 제1호
가람시 교통정책과 · 2026년 4월 30일 발행 · 이 소식지는 KiWi 시연용으로 지어낸 가상 문서이다.', 41, true, 'ver_dqfqm5ayft475fws', '2026-12-14 05:14:22.413606+00', NULL),
	('seg_340jw7medydxs34p', 'doc_w40pbqv1pf3c5k58', '9badd8443b719fbc6a8a870557dbf43d', 'section', '공유 전동킥보드 주차 관리 규정 시행', '{"가람 모빌리티 소식 제1호"}', '공유 전동킥보드 주차 관리 규정 시행
「가람시 공유 전동킥보드 주차 관리 규정」이 2026년 4월 1일부터 시행되었습니다. 횡단보도, 버스정류장 승강장, 점자블록 위에는 공유 전동킥보드를 세울 수 없으며, 신고가 들어온 기기는 운영사에 알린 뒤 50분이 지나면 견인될 수 있습니다.', 94, true, 'ver_dqfqm5ayft475fws', '2026-12-14 05:14:22.413606+00', NULL),
	('seg_zyschq1gpbt82gra', 'doc_w40pbqv1pf3c5k58', '34d28212cdb8ba3acd03ce2bcc068c8b', 'section', '3월 견인 실적', '{"가람 모빌리티 소식 제1호"}', '3월 견인 실적
규정 시행 전 시범 운영 기간인 3월 한 달 동안 견인된 공유 전동킥보드는 1,284건이었습니다. 견인 사유의 절반 이상은 버스정류장 승강장 주변 주차였습니다.', 58, true, 'ver_dqfqm5ayft475fws', '2026-12-14 05:14:22.413606+00', NULL),
	('seg_pnwrht3qf7z59sye', 'doc_w40pbqv1pf3c5k58', '87d2168e8d4ace93a3df9501aa84a63e', 'section', '신고하는 방법', '{"가람 모빌리티 소식 제1호"}', '신고하는 방법
잘못 세워진 기기를 보면 기기에 붙은 고유번호와 위치를 가람시 민원 앱에 남겨 주십시오. 신고를 받으면 24시간 안에 처리 결과를 알려 드립니다.', 55, true, 'ver_dqfqm5ayft475fws', '2026-12-14 05:14:22.413606+00', NULL),
	('seg_zw8j6t0axp5qsbca', 'doc_w40pbqv1pf3c5k58', '9467988f8f69f2407022c647863f3e01', 'section', '다음 호 예고', '{"가람 모빌리티 소식 제1호"}', '다음 호 예고
제2호에서는 동부구 세칙과 거치대 설치 계획을 소개합니다.', 25, true, 'ver_dqfqm5ayft475fws', '2026-12-14 05:14:22.413606+00', NULL),
	('seg_f3bgt17z2728m5tt', 'doc_hj6egzphyh7xjcq0', '615752f5bea8ae8654361bf8dfd36309', 'section', '1쪽', '{}', '가람시 동부구 공고 제2026-41호
하천 산책로 공유 전동킥보드 즉시 견인 구간 지정 공고
「가람시 동부구 공유 전동킥보드 주차 운영 세칙」 제3조제2항에 따라
다음 구간을 즉시 견인 구간으로 지정하여 공고합니다.', 72, true, 'ver_bcm15be0vv3vepqc', '2026-12-14 05:14:22.631872+00', NULL),
	('seg_61pzm36wav0h0zzt', 'doc_hj6egzphyh7xjcq0', '9e27799b9e6d5255d3259e4eddb59424', 'section', '1. 지정 구간: 물빛천 산책로 (물빛교부터 새봄교까지 2.4킬로미터)', '{}', '1. 지정 구간: 물빛천 산책로 (물빛교부터 새봄교까지 2.4킬로미터)', 23, true, 'ver_bcm15be0vv3vepqc', '2026-12-14 05:14:22.631872+00', NULL),
	('seg_44e3jczd5bfkq6jy', 'doc_hj6egzphyh7xjcq0', '50ecfacb8aee01211c41daef0236c7eb', 'section', '2. 지정 일자: 2026년 7월 1일', '{}', '2. 지정 일자: 2026년 7월 1일
3. 조치: 이 구간에 세워진 기기는 유예시간 없이 견인합니다.
2026년 6월 15일
가람시 동부구청장
이 공고는 KiWi 시연용으로 지어낸 가상 문서입니다.', 60, true, 'ver_bcm15be0vv3vepqc', '2026-12-14 05:14:22.631872+00', NULL),
	('seg_c78f6vm3mmshd001', 'doc_6zwh6kga778cg85m', '237ce483ed2f87e26f47724efe9e1ac4', 'section', '퀼론모빌리티: 투자의견 중립, 목표주가 39,000원', '{}', '퀼론모빌리티: 투자의견 중립, 목표주가 39,000원
서린투자리서치 · 기업분석 SR-0507 · 2026년 5월 7일
이 보고서는 KiWi 시연용으로 지어낸 가상 문서이다. 서린투자리서치와 퀼론모빌리티는 실재하지 않으며, 투자 권유가 아니다.', 76, true, 'ver_v0gg2zskx3tfzt9e', '2026-12-14 05:14:24.933914+00', NULL),
	('seg_6chzdw5v7r7dgwhc', 'doc_6zwh6kga778cg85m', '133caef7785b381573c41466789b794c', 'section', '요약', '{"퀼론모빌리티: 투자의견 중립, 목표주가 39,000원"}', '요약
퀼론모빌리티에 대한 투자의견을 중립으로 제시하고, 12개월 목표주가를 39,000원으로 정한다. 가람시 공유 전동킥보드 시장의 1위 사업자이지만, 견인 비용이 늘어나는 흐름이 실적의 부담이다.', 67, true, 'ver_v0gg2zskx3tfzt9e', '2026-12-14 05:14:24.933914+00', NULL),
	('seg_s5wjwbvpeg6ded01', 'doc_6zwh6kga778cg85m', 'e4af99e28a09ed9df98472ecf4968270', 'section', '실적 전망', '{"퀼론모빌리티: 투자의견 중립, 목표주가 39,000원"}', '실적 전망
2026년 매출액은 1,745억원으로 2025년보다 9% 늘고, 영업이익률은 7.8%로 예상한다.
항목 | 2025년(실적) | 2026년(전망)
매출액(억원) | 1,600 | 1,745
영업이익률(%) | 7.4 | 7.8
분기 견인·보관 비용(억원, 4분기 기준) | 0.9 | 1.4', 76, true, 'ver_v0gg2zskx3tfzt9e', '2026-12-14 05:14:24.933914+00', NULL),
	('seg_dkrmak9qzff7a1x1', 'doc_6zwh6kga778cg85m', '82511c698e943fece571e25dc03c7081', 'section', '판단 근거', '{"퀼론모빌리티: 투자의견 중립, 목표주가 39,000원"}', '판단 근거
거치대 제품 RoveDock이 7월에 출시되지만, 이용자가 거치대에 반납하는 비율이 자리 잡기까지는 시간이 걸린다. 가람시가 견인 유예시간을 줄이거나 보관료를 올리면 비용이 더 늘어날 수 있다.', 69, true, 'ver_v0gg2zskx3tfzt9e', '2026-12-14 05:14:24.933914+00', NULL),
	('seg_9thwh8r7nrne2pv5', 'doc_6zwh6kga778cg85m', '0c390e2dbc6d07c5dc7b09d4ea570df2', 'section', '위험 요인', '{"퀼론모빌리티: 투자의견 중립, 목표주가 39,000원"}', '위험 요인
동부구처럼 구 단위 세칙을 따로 두는 곳이 늘어나면 운영 기준이 구마다 달라져 관리 비용이 커진다.', 38, true, 'ver_v0gg2zskx3tfzt9e', '2026-12-14 05:14:24.933914+00', NULL),
	('seg_x2dbktrnf4khrdad', 'doc_7kz8b5wtbpt56hs3', 'd44318d4a84870b1a3e2c9d4a4dffeb8', 'section', '본문 1', '{}', '가람 모빌리티 소식 제1호 정정 안내
가람시 교통정책과 · 2026년 5월 8일
이 안내문은 KiWi 시연용으로 지어낸 가상 문서이다.
2026년 4월 30일에 발행한 「가람 모빌리티 소식 제1호」의 "3월 견인 실적"에 잘못된 숫자가 있어 바로잡습니다.
정정 전: 3월 한 달 동안 견인된 공유 전동킥보드는 1,284건이었습니다.
정정 후: 3월 한 달 동안 견인된 공유 전동킥보드는 1,248건이었습니다.
집계 과정에서 같은 기기를 두 번 센 36건이 있었습니다. 다른 내용은 바뀌지 않았습니다.', 156, true, 'ver_pg8x2vax93xnp49z', '2026-12-14 05:14:25.199968+00', NULL),
	('seg_pwp312meq3hfrvzp', 'doc_bez6fy5a3944bp5f', 'fd95d164c5ebabf4763396f73c2aadb1', 'section', '가람 모빌리티 소식 제2호', '{}', '가람 모빌리티 소식 제2호
가람시 교통정책과 · 2026년 6월 30일 발행 · 이 소식지는 KiWi 시연용으로 지어낸 가상 문서이다.', 41, true, 'ver_9zxm19ead9qazv9p', '2026-12-14 05:14:28.381486+00', NULL),
	('seg_20q64xk9zmvy35mj', 'doc_bez6fy5a3944bp5f', '684160e81debff0846b88527cc175377', 'section', '동부구 세칙 시행', '{"가람 모빌리티 소식 제2호"}', '동부구 세칙 시행
2026년 6월 1일부터 「가람시 동부구 공유 전동킥보드 주차 운영 세칙」이 시행되었습니다. 동부구 안에서는 견인 유예시간이 120분이고, 견인료는 1건에 25,000원입니다. 동부구 밖에서는 시 규정이 그대로 적용됩니다.', 78, true, 'ver_9zxm19ead9qazv9p', '2026-12-14 05:14:28.381486+00', NULL),
	('seg_73pjhhswq19579p5', 'doc_bez6fy5a3944bp5f', '592f2e9772bfd1bdb78ddaaf2d3ed3b8', 'section', '물빛천 산책로 즉시 견인', '{"가람 모빌리티 소식 제2호"}', '물빛천 산책로 즉시 견인
동부구는 2026년 7월 1일부터 물빛천 산책로를 즉시 견인 구간으로 지정했습니다. 산책로에 세워진 기기는 유예시간 없이 견인됩니다.', 54, true, 'ver_9zxm19ead9qazv9p', '2026-12-14 05:14:28.381486+00', NULL),
	('seg_qmzn0ht8d1bxqy7f', 'doc_bez6fy5a3944bp5f', '17e28195a223cfbc4b780c49670d95d9', 'section', '2분기 견인 실적', '{"가람 모빌리티 소식 제2호"}', '2분기 견인 실적
4월부터 6월까지 가람시 전체에서 견인된 공유 전동킥보드는 3,906건이었습니다.', 33, true, 'ver_9zxm19ead9qazv9p', '2026-12-14 05:14:28.381486+00', NULL),
	('seg_wgy927ez2293eg56', 'doc_bez6fy5a3944bp5f', '5dedfef27995c0b7565eeb47f1b9e511', 'section', '거치대 설치 계획', '{"가람 모빌리티 소식 제2호"}', '거치대 설치 계획
퀼론모빌리티가 7월 1일부터 동부구 지하철역 주변에 거치대 RoveDock 40대를 설치합니다.', 36, true, 'ver_9zxm19ead9qazv9p', '2026-12-14 05:14:28.381486+00', NULL),
	('seg_8bj8p0m9heqsxw81', 'doc_bez6fy5a3944bp5f', '0a3f0c968bbf75868fb21242ee14323f', 'section', '다음 호 예고', '{"가람 모빌리티 소식 제2호"}', '다음 호 예고
제3호에서는 거치대 설치 뒤 달라진 주차 실태를 소개합니다.', 26, true, 'ver_9zxm19ead9qazv9p', '2026-12-14 05:14:28.381486+00', NULL),
	('seg_ega22kmbqqhrrpv3', 'doc_x1bym0n10r8zqck4', '1c9d8c6b7423eab09517a318e8d5c4af', 'section', 'Quillon Mobility Operating Report, First Half 2026 (1쪽)', '{}', 'Quillon Mobility Operating Report, First Half 2026
Quillon Mobility Co., Ltd. · Report to shareholders · 14 August 2026
Fictional document written for the KiWi demo corpus. Quillon Mobility, its districts and its figures do not exist.', 65, true, 'ver_s25ategsea6jj4n5', '2026-12-14 05:14:30.997121+00', NULL),
	('seg_w0ntepqz39xk08r4', 'doc_x1bym0n10r8zqck4', '0853597fd3825d44d580e3476396475e', 'section', '1. Results by district', '{}', '1. Results by district
Revenue for the first half of 2026 was KRW 83,090 million, 3.9% more than in the first half of 2025. Seobu-gu made an operating loss while Dongbu-gu and the city centre grew.
| District | Revenue H1 2026 (KRW million) | Change on H1 2025 (%) | Operating profit (KRW million) [a] | Margin (%) |
| Dongbu-gu | 31,420 | +6.2 | 2,140 | 6.8 |
| Seobu-gu [b] | 28,960 | -3.8 | -310 | -1.1 |
| City centre | 22,710 | +11.5 | 1,905 | 8.4 |
| Total | 83,090 | +3.9 | 3,735 | 4.5 |
[a] Operating profit after allocated head-office costs of KRW 1,050 million.
[b] Includes the cost of moving 120 scooters out of the riverside zone in May.', 181, true, 'ver_s25ategsea6jj4n5', '2026-12-14 05:14:30.997121+00', NULL),
	('seg_h4e64c3t1s41de6b', 'doc_x1bym0n10r8zqck4', 'd63784efa8333acb4d2faee5b963cc3d', 'section', '2. Towing and storage', '{}', '2. Towing and storage
Scooters towed under the city and district rules cost Quillon KRW 227.5 million in the half year.
Storage fees grew faster than towing fees because towed scooters were collected later.
| Quarter | Scooters towed (count) | Towing fees (KRW million) | Storage fees (KRW million) | Total (KRW million) |
| 2026-Q1 | 2,003 | 60.1 | 43.3 | 103.4 |
| 2026-Q2 | 2,404 | 72.1 | 52.0 | 124.1 |
Quillon Mobility · Operating Report H1 2026 · page 1 of 2', 129, true, 'ver_s25ategsea6jj4n5', '2026-12-14 05:14:30.997121+00', NULL),
	('seg_wnk72ntc4ph1cyac', 'doc_x1bym0n10r8zqck4', 'a168708152782031090a14fc9dfc8e27', 'section', '3. Fleet and use', '{}', '3. Fleet and use
| Indicator | H1 2025 | H1 2026 | Change |
| Active scooters (average, units) | 6,750 | 7,275 | +7.8% |
| Rides (thousand) | 4,520 | 5,090 | +12.6% |
| Rides per scooter per day (rides) [c] | 3.70 | 3.87 | +0.17 |
| Battery swaps per day (count) | 1,180 | 1,105 | -6.4% |
[c] Rides divided by active scooters and by the 181 days of the half year; the change is in rides, not per cent.', 112, true, 'ver_s25ategsea6jj4n5', '2026-12-14 05:14:30.997121+00', NULL),
	('seg_f6sn3v2c8ezz1szt', 'doc_x1bym0n10r8zqck4', 'b7cffbeab5bff4140ed90fcc17c7ad54', 'section', '4. Outlook', '{}', '4. Outlook
The amended city regulation shortens the towing grace period from 50 to 35 minutes from 1 October 2026. Quillon expects towing and storage costs to rise in the fourth quarter and plans to open 40
RoveDock docks in Dongbu-gu by the end of September.
Quillon Mobility · Operating Report H1 2026 · page 2 of 2', 89, true, 'ver_s25ategsea6jj4n5', '2026-12-14 05:14:30.997121+00', NULL),
	('seg_yy55wnfr2kt9j6t5', 'doc_jv9tx13jbjwsbka0', '34186bf789abcac970bef2afd0443004', 'section', 'Parking Compliance near E-Scooter Docks (1쪽)', '{}', 'Parking Compliance near E-Scooter Docks
Garam Urban Mobility Lab · Working Note 2026-03 · 10 February 2026
Fictional document written for the KiWi demo corpus. The lab, the city and the pilot do not exist.
Abstract
We observed how shared e-scooters were parked before and after six docking points were installed in a pilot area of Garam City. Within 300 metres of a dock, the share of scooters parked in
compliance with the draft city rules rose from 71.2% to 88.6%. Farther from a dock the share hardly changed, from 69.8% to 71.5%. Docks change where riders end their trips mainly when a dock is on the way.', 170, true, 'ver_v5ffjf621v8mkbbn', '2026-12-14 05:14:31.313328+00', NULL),
	('seg_yb598zsszr7frwnd', 'doc_s97s779x4b3mngwf', '93493cecab90bac5af8396ad444d609a', 'section', '4. 논의', '{"거치대 주변 공유 전동킥보드의 주차 준수"}', '4. 논의
거치대가 주차 규정을 대신하지는 못한다. 시내 기기 대부분은 거치대에서 멀리 있기 때문이다. 다만 민원이 몰리는 지하철역 출구와 버스정류장에 두면 효과가 가장 크다. 거치대 주변에서는 더 빨리 견인하고 다른 곳에서는 유예시간을 길게 두는 규정도 같은 흐름을 따를 것이다. 앞선 조사에서는 막힌 점자블록이 가장 잦은 민원이었고[1], 견인이 운영사에 가장 비싼 대응이었다[2].', 132, true, 'ver_qf5y1y3r5hnjz937', '2026-12-14 05:14:33.095202+00', NULL),
	('seg_t9va29t3wsd4jsyp', 'doc_jv9tx13jbjwsbka0', '7404276d0c3a957c9a449123c21cfc88', 'section', '1. Introduction', '{}', '1. Introduction
Shared e-scooters are left on pavements, at bus stops and in front of station entrances. Cities
answer with parking rules and towing, which
move scooters after the fact. Docking points try to change where a trip ends. This note asks
how far from a dock that effect reaches.
Earlier work in the city counted where scooters were left but not why. Riders who end a trip
near their destination rarely walk back to a
dock, and riders who pass a dock on the way
often use it. If that is so, the effect of a dock
should fall off quickly with distance, and a city
that wants fewer scooters on its pavements
should place docks on the routes riders already take rather than spread them evenly. The
survey reported here was designed to test that expectation in one district before the city
decides where the next docks go.', 230, true, 'ver_v5ffjf621v8mkbbn', '2026-12-14 05:14:31.313328+00', NULL),
	('seg_6ktz82938s686rcs', 'doc_jv9tx13jbjwsbka0', 'f0bc7577b4cebfb57fe156611a4efd1a', 'section', '2. Data and method', '{}', '2. Data and method
Field staff recorded every parked scooter on 14 survey days, seven before and seven after the
docks opened, along fixed routes in the pilot
area. A scooter counted as compliant when it
stood clear of crossings, bus stop platforms,
tactile paving and station entrances, which are
the zones named in the city''s draft regulation
[3]. We recorded 1,450 parked scooters before and 1,512 after the docks opened.
Each scooter was assigned to the nearest dock by walking distance along the street network,
not by straight-line distance, because a dock across a river or a railway is far for a rider even when it is close on a map. Distances were
grouped into three bands. The same two
observers walked every route on every survey day, and a third observer repeated one route on four days to check that the counts agreed; they differed by fewer than two scooters a day.', 245, true, 'ver_v5ffjf621v8mkbbn', '2026-12-14 05:14:31.313328+00', NULL),
	('seg_6a7b4kpm6sm566jv', 'doc_jv9tx13jbjwsbka0', '7f49dd17b8cc425d7329f829723dcf5a', 'section', '3. Results', '{}', '3. Results
| Distance to nearest dock | Compliance before (%) | Compliance after (%) | Scooters observed after (count) |
| 0 to 300 m | 71.2 | 88.6 | 604 |
| 300 to 600 m | 70.5 | 76.9 | 455 |
| over 600 m | 69.8 | 71.5 | 453 |
Compliance improved most where a dock was within 300 metres. Between 300 and 600
metres the improvement was about a third as large. Beyond 600 metres the change was
within the day-to-day variation we saw before the docks opened.
Garam Urban Mobility Lab Working Note 2026-03 · page 1 of 2', 144, true, 'ver_v5ffjf621v8mkbbn', '2026-12-14 05:14:31.313328+00', NULL),
	('seg_0ac4nne607y2b3gn', 'doc_jv9tx13jbjwsbka0', '087b959730d92ffa3f624a52d486beb7', 'section', '4. Discussion', '{}', '4. Discussion
Docks are not a substitute for parking rules:
most scooters in the city are far from any dock.
They are worth placing where complaints
concentrate, such as metro exits and bus stops,
because that is where their effect is largest. A
rule that towed scooters sooner near docks,
while leaving a longer grace period elsewhere,
would follow the same pattern. Earlier surveys
found blocked tactile paving to be the most
frequent complaint [1], and towing to be the
costliest response for operators [2].', 142, true, 'ver_v5ffjf621v8mkbbn', '2026-12-14 05:14:31.313328+00', NULL),
	('seg_c3kq5dg8js0tys5j', 'doc_jv9tx13jbjwsbka0', 'e398e5f1e6272ab980d4d484173e598b', 'section', '5. Limitations', '{}', '5. Limitations
Survey days were not randomised, and the pilot
area is mostly residential. Results may differ in
business districts.
References
[1] Garam Urban Mobility Lab (2025).
Sidewalk Occupancy Survey 2025. Working
Note 2025-07.
[2] Northshore Transit Institute (2024).
Towing and Relocation Costs of Dockless
Vehicles. Report NTI-24-3.
[3] Garam City Transport Policy Division
(2026). Draft Shared E-Scooter Parking
Regulation, consultation edition, January
2026.
All three references are fictional, like this note.
Garam Urban Mobility Lab Working Note 2026-03 · page 2 of 2', 162, true, 'ver_v5ffjf621v8mkbbn', '2026-12-14 05:14:31.313328+00', NULL),
	('seg_2sg0f03d5aa3vh7x', 'doc_s97s779x4b3mngwf', '5395b9568b92282f7a60c8fdc53de073', 'section', '거치대 주변 공유 전동킥보드의 주차 준수', '{}', '거치대 주변 공유 전동킥보드의 주차 준수
가람 도시모빌리티 연구실 · 실무 노트 2026-03 · 2026년 2월 10일 (영어 원문의 한국어 번역본)
이 문서는 KiWi 시연용으로 지어낸 가상 문서이다. 연구실, 도시, 시범사업 모두 실재하지 않는다.', 78, true, 'ver_qf5y1y3r5hnjz937', '2026-12-14 05:14:33.095202+00', NULL),
	('seg_8sswt7qv8t8k4f3w', 'doc_s97s779x4b3mngwf', '421bf3d028c1073d3e21b8ab1e65afc8', 'section', '초록', '{"거치대 주변 공유 전동킥보드의 주차 준수"}', '초록
가람시 시범 지역에 거치대 여섯 곳을 설치하기 전과 후에 공유 전동킥보드가 어떻게 주차되었는지 관찰했다. 거치대에서 300미터 안에서는 시 규정 초안에 맞게 주차된 비율이 71.2%에서 88.6%로 올랐다. 거치대에서 먼 곳에서는 69.8%에서 71.5%로 거의 변하지 않았다. 거치대는 이동 경로 위에 있을 때 주로 이용자가 이동을 마치는 곳을 바꾼다.', 117, true, 'ver_qf5y1y3r5hnjz937', '2026-12-14 05:14:33.095202+00', NULL),
	('seg_ft17bz6tba9ch3jz', 'doc_s97s779x4b3mngwf', '69fdfc3e34d4da764f928a8ace42a7c9', 'section', '1. 머리말', '{"거치대 주변 공유 전동킥보드의 주차 준수"}', '1. 머리말
공유 전동킥보드는 보도, 버스정류장, 역 출입구 앞에 놓이곤 한다. 도시는 주차 규정과 견인으로 대응하지만, 이는 일이 벌어진 뒤 기기를 옮기는 방법이다. 거치대는 이동이 끝나는 곳 자체를 바꾸려 한다. 이 노트는 그 효과가 거치대에서 얼마나 멀리까지 미치는지 묻는다.', 96, true, 'ver_qf5y1y3r5hnjz937', '2026-12-14 05:14:33.095202+00', NULL),
	('seg_e68knmvrrrkkdqgz', 'doc_s97s779x4b3mngwf', 'cd436f46086ee31b1feab8dd444a8819', 'section', '2. 자료와 방법', '{"거치대 주변 공유 전동킥보드의 주차 준수"}', '2. 자료와 방법
조사원이 거치대 개통 전 7일, 개통 후 7일, 모두 14일 동안 시범 지역의 정해진 경로를 따라 주차된 기기를 모두 기록했다. 횡단보도, 버스정류장 승강장, 점자블록, 역 출입구에서 떨어져 세운 기기를 준수로 보았으며, 이는 시 규정 초안이 정한 구역이다[3]. 개통 전 1,450대, 개통 후 1,512대를 기록했다.', 107, true, 'ver_qf5y1y3r5hnjz937', '2026-12-14 05:14:33.095202+00', NULL),
	('seg_fmynr9zg06qahmxt', 'doc_s97s779x4b3mngwf', '0fb4554c82a5095f7503e39aac821646', 'section', '3. 결과', '{"거치대 주변 공유 전동킥보드의 주차 준수"}', '3. 결과
| 가장 가까운 거치대까지 거리 | 개통 전 준수율(%) | 개통 후 준수율(%) | 개통 후 관찰 대수(대) |
| --- | --- | --- | --- |
| 0~300m | 71.2 | 88.6 | 604 |
| 300~600m | 70.5 | 76.9 | 455 |
| 600m 초과 | 69.8 | 71.5 | 453 |
준수율은 300미터 안에 거치대가 있을 때 가장 많이 올랐다. 300미터에서 600미터 사이의 상승 폭은 그 3분의 1 정도였다. 600미터를 넘는 곳의 변화는 개통 전에 본 날마다의 차이 안에 들었다.', 134, true, 'ver_qf5y1y3r5hnjz937', '2026-12-14 05:14:33.095202+00', NULL),
	('seg_xrz7s6qfabvsabbc', 'doc_s97s779x4b3mngwf', '8aa57bce557fa61daeb20ee870e8c917', 'section', '5. 한계', '{"거치대 주변 공유 전동킥보드의 주차 준수"}', '5. 한계
조사일을 무작위로 고르지 않았고, 시범 지역은 대부분 주거 지역이다. 업무 지구에서는 결과가 다를 수 있다.', 40, true, 'ver_qf5y1y3r5hnjz937', '2026-12-14 05:14:33.095202+00', NULL),
	('seg_wxpvpny7hf6xk72v', 'doc_s97s779x4b3mngwf', 'd8ee12a98c8812002cd55524ee1c9d54', 'section', '참고문헌', '{"거치대 주변 공유 전동킥보드의 주차 준수"}', '참고문헌
[1] 가람 도시모빌리티 연구실(2025). 보도 점유 조사 2025. 실무 노트 2025-07.
[2] 노스쇼어 교통연구소(2024). 무거치 기기의 견인과 재배치 비용. 보고서 NTI-24-3.
[3] 가람시 교통정책과(2026). 공유 전동킥보드 주차 규정 초안, 의견 수렴본, 2026년 1월.
세 참고문헌 모두 이 노트처럼 지어낸 것이다.', 102, true, 'ver_qf5y1y3r5hnjz937', '2026-12-14 05:14:33.095202+00', NULL),
	('seg_6jgrdgfyh1xa9gyx', 'doc_27xn7gnkemfc8erj', 'fa57e0b7fdf2c53751abe9397fb75f7a', 'section', 'RoveDock RD-200 Docking Station (1쪽)', '{}', 'RoveDock RD-200 Docking Station
Installation and Operation Manual
Edition 1.2 · May 2026 · Quillon Mobility Co., Ltd.
Fictional document written for the KiWi demo corpus. Quillon Mobility and the RoveDock product do not exist. Do not use this manual for real equipment.
This manual covers two models: the RD-200 with six bays and the RD-200X with ten bays. Both
share one controller, one installation procedure and one set of error codes. Where they differ, the
difference is stated.
Contents: about this manual and definitions (page 2), safety (page 3), technical specifications (page 4), site requirements (pages 5 and 6), installation (pages 7 and 8), commissioning (page 9), daily
operation (pages 10 and 11), maintenance (pages 12 and 13), troubleshooting and error codes (page 14).', 219, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_bsf6km87wrrn8y6w', 'doc_27xn7gnkemfc8erj', '7e742b4aef5100084813ac01ebd3c41f', 'section', '1. About this manual', '{}', '1. About this manual
This manual is written for three groups of readers: site planners who choose where a dock stands, installers who anchor and connect it, and operations staff who look after it once it is in service. Read the safety chapter before any other work on a dock.
Text marked Caution describes a step in which equipment can be damaged or a person hurt. Text marked Note gives background that is useful but not required.', 120, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_9pfm4evg6ce7x9rd', 'doc_27xn7gnkemfc8erj', '9264487eeedc258e7129a62415ec2895', 'section', '2. Definitions', '{}', '2. Definitions
The terms below are used throughout the manual with the meanings given here.', 26, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_mrgcxccw6vr9v97g', 'doc_27xn7gnkemfc8erj', '3a06c76be5c840a9acef2660399bd0ca', 'section', '2.1 Bay', '{"2. Definitions"}', '2.1 Bay
A bay is one parking position of a dock. Each bay has a locking jaw, a charging contact and a status light. An RD-200 has six bays and an RD-200X has ten.', 45, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_sfr2q9rx197f198f', 'doc_27xn7gnkemfc8erj', '9233bb42ebc8c47dda1d7510c73100ae', 'section', '2.2 Rated Dock Interval (RDI)', '{"2. Definitions"}', '2.2 Rated Dock Interval (RDI)
The Rated Dock Interval is the longest time a scooter may stay locked in one bay without being
rented before the dock reports it as abandoned. For both models the Rated Dock Interval is 72 hours. It can be shortened, but not lengthened, from the operations centre.', 82, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_f12bzw976zege66n', 'doc_27xn7gnkemfc8erj', '0bd3ccb9430ace89b1420aa6ee515efd', 'section', '2.3 Dock controller', '{"2. Definitions"}', '2.3 Dock controller
The dock controller is the computer inside the base cabinet. It locks and releases bays, switches
charging on and off and reports to the operations centre over the mobile network.', 56, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_mpzas54z2etdnver', 'doc_27xn7gnkemfc8erj', '5ebb5d90da6db651bfbf6c5d6906b89c', 'section', '2.4 Return confirmation', '{"2. Definitions"}', '2.4 Return confirmation
A return confirmation is the message the dock sends when a scooter is locked in a bay. A rental ends only when the return confirmation has been received.', 50, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_n8bg3wp2w34f4kg0', 'doc_27xn7gnkemfc8erj', 'd351cc42c6602d3f4e01b1d870d9d675', 'section', '3. Safety', '{}', '3. Safety', 3, false, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_3q8fqak89rj0kdf2', 'doc_27xn7gnkemfc8erj', 'db1f8af19ff9eb12a133ebe0c7e802b4', 'section', '3.1 Electrical safety', '{"3. Safety"}', '3.1 Electrical safety
The dock is connected to a 220 V supply. Only a licensed electrician may open the power
compartment. Switch off the supply at the isolator and lock it before opening any cover marked with the lightning symbol. The bay contacts carry low voltage only while a scooter is locked in the bay.', 86, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_cyadsf3vhhkv33sf', 'doc_27xn7gnkemfc8erj', 'e2624c281f5130ad4acd72bf8e3a7485', 'section', '3.2 Moving parts', '{"3. Safety"}', '3.2 Moving parts
The locking jaws close with a force of up to 400 newtons. Keep fingers away from a bay while its light is flashing white, which means the jaw is about to move.
Caution: never force a jaw open by hand. Use the release command from the operations centre or the service key described in section 9.2.', 87, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_rc4bmwc8qnqzd2qr', 'doc_27xn7gnkemfc8erj', 'e79cac6765cee71ab344b681f1c4e666', 'section', '3.3 Working in a public area', '{"3. Safety"}', '3.3 Working in a public area
Docks stand on pavements and squares. Fence off the work area with barriers at least 1 metre from the dock, keep a clear walking route of at least 1.5 metres past the barriers and do not leave tools in the walking route.', 70, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_jbe1h1vf7f5gkx3y', 'doc_27xn7gnkemfc8erj', '4ed5de4ed4579dc6bc97e641db8474c4', 'section', '3.4 Weather', '{"3. Safety"}', '3.4 Weather
Do not install or service a dock in rain, in wind above 15 metres per second or when the ground is
frozen. The cabinet seals are rated for operation in rain, not for opening in it.', 54, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_tp64nbfnc8t3kv25', 'doc_27xn7gnkemfc8erj', 'c30b7863e12494f29c11986ee08cbcd5', 'section', '4. Technical specifications', '{}', '4. Technical specifications
The table below lists the main specifications. Values apply at an ambient temperature of 20 °C unless a note says otherwise.
| Parameter | RD-200 | RD-200X |
| Bays per dock (count) | 6 | 10 |
| Supply voltage (V AC) | 220 | 220 |
| Charging power per bay (W) [a] | 350 | 450 |
| Standby power (W) | 18 | 24 |
| Weight without canopy (kg) | 86 | 132 |
| Footprint (m) | 2.4 x 0.8 | 3.9 x 0.8 |
| Operating temperature (°C) [b] | -20 to 45 | -20 to 45 |
[a] Charging power drops to 200 W per bay when more than four bays charge at once on a 16 A supply.
[b] Below 0 °C the dock warms each scooter battery before charging, which adds up to 25 minutes to the charging
time.
All metal parts are galvanised steel with a powder coat. The canopy is polycarbonate. The base
cabinet has protection class IP55.', 230, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_gdshhbrykdkf44tx', 'doc_27xn7gnkemfc8erj', 'cbb482503dfe84485acc3cc51275ac4f', 'section', '5. Site requirements', '{}', '5. Site requirements', 6, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_ejr79d9a3nz648fe', 'doc_27xn7gnkemfc8erj', '0accba39ea7ec282cad763562b3355c3', 'section', '8. Daily operation', '{}', '8. Daily operation', 5, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_1qkd25xvfbsf5akd', 'doc_27xn7gnkemfc8erj', 'fb091ccad61299997c61b48614cf77bb', 'section', '5.1 Footprint and clearance', '{"5. Site requirements"}', '5.1 Footprint and clearance
Plan the site from the footprint in chapter 4. Add 0.6 metres in front of the bays so that a rider can roll a scooter in and out, and keep a clear walking route of at least 1.5 metres between the dock and any building, kerb or street furniture.', 76, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_3ssnemhmed7d0k44', 'doc_27xn7gnkemfc8erj', '33191efe2e8129bcc8595a00498f0d6f', 'section', '5.2 Ground', '{"5. Site requirements"}', '5.2 Ground
The dock is anchored with eight bolts into concrete at least 150 millimetres thick. Paving slabs on
sand are not strong enough. If the site is paved with slabs, lay a concrete pad of the size of the
footprint first and let it cure for seven days.
The ground may slope by no more than 3% along the length of the dock and 2% across it.', 96, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_b7amz6ydnm3fkygv', 'doc_27xn7gnkemfc8erj', '5e6afbbd7f0bd935280fdd0381d188ba', 'section', '5.3 Power supply', '{"5. Site requirements"}', '5.3 Power supply
Each dock needs its own 220 V circuit protected by a 16 A or 32 A breaker with a residual current
device. A 16 A supply is enough for an RD-200. An RD-200X should have a 32 A supply, or charging power per bay is reduced as described in note [a] of chapter 4.
Run the supply cable in a duct under the concrete pad. Leave 1 metre of cable coiled inside the base cabinet.', 107, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_j5z9nh9dcfdg1v46', 'doc_27xn7gnkemfc8erj', '25761dd9349ba576b8e7f9cf7c88e747', 'section', '5.4 Mobile network', '{"5. Site requirements"}', '5.4 Mobile network
The dock controller needs mobile network coverage of at least two bars at the cabinet. Test coverage at the site with a phone on the same network before the concrete pad is laid. A dock that cannot
report to the operations centre still locks and charges scooters, but rentals cannot end at it.', 87, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_24sy0ad07af2jnrq', 'doc_27xn7gnkemfc8erj', 'e1c362a11bbee5f72311b3ee87ab4f78', 'section', '5.5 Permits and local rules', '{"5. Site requirements"}', '5.5 Permits and local rules
A dock is street furniture, and the local authority''s permission is needed before it is installed. In
Garam City the dock must not stand in a zone where the city''s parking regulation forbids scooter
parking: within 3 metres of a pedestrian crossing, within 5 metres of a bus stop platform, on tactile
paving or within 3 metres of a metro station entrance.
Note: some districts set their own rules. Check the district rules as well as the city rules before
choosing a site.', 139, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_3g0zsehh4jhn1rss', 'doc_27xn7gnkemfc8erj', '4a5ae8b411cb4f40305f3dda0be635a2', 'section', '5.6 Visibility', '{"5. Site requirements"}', '5.6 Visibility
Place the dock where riders see it before they reach their destination. Surveys of dock pilots found that docks change where trips end mainly when the dock is on the rider''s way.', 54, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_fwc4c13gh3k24a83', 'doc_27xn7gnkemfc8erj', '76d9fa9f46cbc6da39c4a1bbe41539ce', 'section', '6. Installation', '{}', '6. Installation', 5, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_5d6vgnx45qsckayv', 'doc_27xn7gnkemfc8erj', '118a0b0162f0f9ac54583c3154e5dc49', 'section', '6.1 Unpacking', '{"6. Installation"}', '6.1 Unpacking
The dock is delivered in three crates: the base cabinet, the bay rail and the canopy. Check the crates for damage before signing the delivery note. Lift the base cabinet only with the two lifting eyes on its top and a lifting device rated for at least 200 kilograms.
Remove the transport lock from the bay rail before installation. It is the red bracket at the left end of the rail.', 110, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_ykvt4tpr10ry0mwd', 'doc_27xn7gnkemfc8erj', 'ad39bc737eaaf4b74f7086214f9ac839', 'section', '6.2 Anchoring', '{"6. Installation"}', '6.2 Anchoring
1. Mark the eight bolt holes with the drilling template supplied in the base crate.
2. Drill the holes 120 millimetres deep with a 16 millimetre drill.
3. Clean the holes with compressed air and fill them with the resin anchor supplied.
4. Set the base cabinet and the bay rail on the anchors and tighten the nuts to 60 newton metres.
Caution: do not load the dock for 24 hours while the resin cures.', 115, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_fmmbav4jkkkzwfv9', 'doc_27xn7gnkemfc8erj', '918b836794682670e19e0ab81e44b16d', 'section', '6.3 Electrical connection', '{"6. Installation"}', '6.3 Electrical connection
1. Lock off the supply at the isolator.
2. Bring the supply cable into the power compartment through the bottom gland.
3. Connect line, neutral and earth to the terminal block marked SUPPLY.
4. Connect the bay rail cable to the socket marked BAYS.
5. Close the power compartment and switch the supply on.
The controller starts within two minutes. The display shows the firmware version and then the word READY.', 122, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_vytvm26zesq3qfr1', 'doc_27xn7gnkemfc8erj', '08b6c8fd6af337cca6075cfde45b321d', 'section', '6.4 Mounting the canopy', '{"6. Installation"}', '6.4 Mounting the canopy
Fit the four canopy posts into the sockets on the bay rail and secure each with two screws. Lower the canopy onto the posts and fix it with the clips supplied. The canopy is optional where the local
authority does not allow roofs on street furniture; the dock works without it.', 84, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_7k0y0pvbybd4h2n6', 'doc_27xn7gnkemfc8erj', '4ef32037ec3cd8ac4980dcceb3521e67', 'section', '7. Commissioning', '{}', '7. Commissioning', 5, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_dx0m27spkgkqm81t', 'doc_27xn7gnkemfc8erj', 'eb6eacb2207697a65e0e360b5b116617', 'section', '7.1 First power-on', '{"7. Commissioning"}', '7.1 First power-on
When the display shows READY, open the service menu with the service key and enter the dock number printed on the type plate. The controller then registers with the operations centre.', 57, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_ba7680kh96b8zjvt', 'doc_27xn7gnkemfc8erj', 'b48f7e12921e2d2eb0a80cef288640ad', 'section', '7.2 Pairing with the operations centre', '{"7. Commissioning"}', '7.2 Pairing with the operations centre
The operations centre confirms the registration within ten minutes. Until it does, all bay lights flash amber.', 42, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_9vq45cv6tzew8982', 'doc_27xn7gnkemfc8erj', '54be92feda7b626057ae9360390de47e', 'section', '7.3 Test return', '{"7. Commissioning"}', '7.3 Test return
Lock a test scooter in every bay in turn. Each bay must send a return confirmation within 5 seconds and start charging within 30 seconds. Record the results on the commissioning sheet.', 56, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_z770kbxkcetygxfq', 'doc_27xn7gnkemfc8erj', '67b219ad104eafb1de49acb7ffa7e901', 'section', '7.4 Charging times', '{"7. Commissioning"}', '7.4 Charging times
Charging times measured with a standard 48 V scooter battery at 20 °C:
| Battery level at return (%) | Time to full, RD-200 bay (min) | Time to full, RD-200X bay (min) |
| 10 | 210 | 165 |
| 30 | 160 | 125 |
| 50 | 115 | 90 |
| 70 | 70 | 55 |', 73, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_jx2cd4p15g1p0v70', 'doc_27xn7gnkemfc8erj', '644c830f4852480d8b1874afaee5b69d', 'section', '8.1 Returning a scooter', '{"8. Daily operation"}', '8.1 Returning a scooter
A rider pushes the scooter into a free bay until the jaw closes. The bay light turns blue, the dock
sends a return confirmation and the rental ends in the app. If the light turns red, the scooter was not locked: pull it out and push it in again.', 75, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_kfcwkc0wa34fv6en', 'doc_27xn7gnkemfc8erj', 'ff49ee2f071fe003d08afacb241e3b0c', 'section', '8.2 Releasing a scooter', '{"8. Daily operation"}', '8.2 Releasing a scooter
A rider scans the code on the scooter with the app. The operations centre tells the dock to open the jaw, and the bay light flashes white for 3 seconds before the jaw opens. The rider has 20 seconds to take the scooter out; after that the jaw closes again and the rental is cancelled without charge.', 90, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_33531mzkfg14107n', 'doc_27xn7gnkemfc8erj', '5ede55fc8bcdc2a64acae60a561b1c26', 'section', '8.3 Charging while docked', '{"8. Daily operation"}', '8.3 Charging while docked
Charging starts automatically. The dock charges scooters with the lowest battery first when the
supply cannot charge all bays at full power.
8.4 Status lights
| Light | Meaning |
| Off | Bay free |
| Blue | Scooter locked and charging |
| Green | Scooter locked and fully charged |
| Flashing white | Jaw about to move |
| Red | Scooter not locked, or a fault in the bay |
| Flashing amber | Dock not connected to the operations centre |', 129, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_q0awbbzm69b7xavp', 'doc_27xn7gnkemfc8erj', 'aa1404ac6945253b5936112fce847c6c', 'section', '8.5 Reports to the operations centre', '{"8. Daily operation"}', '8.5 Reports to the operations centre
Every 15 minutes the dock reports which bays are occupied, the battery level of each scooter and any fault. It reports at once when a scooter is returned or released, when a jaw fails to close and when a scooter passes the Rated Dock Interval.', 78, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_kx9my63bsx6yx0zg', 'doc_27xn7gnkemfc8erj', '23b0c5a769d6bc3a3e17980cf94f2af1', 'section', '9. Maintenance', '{}', '9. Maintenance', 4, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_0cdmk3r5cgffaxdq', 'doc_27xn7gnkemfc8erj', 'e1ef68f362376301e33606d2ae271e96', 'section', '9.1 Weekly checks', '{"9. Maintenance"}', '9.1 Weekly checks
Once a week, operations staff should check every dock they look after:
1. Clean the bay contacts with a dry cloth.
2. Check that every bay light works by returning and releasing a test scooter.
3. Remove litter from the bay rail and the drainage slots.
4. Check that the canopy clips are tight.', 87, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_az57v0ew71mjyst7', 'doc_27xn7gnkemfc8erj', 'd47f52a483f894e0ba647ae6c6a7120e', 'section', '9.2 Quarterly service', '{"9. Maintenance"}', '9.2 Quarterly service
Every three months a technician should open the base cabinet, check the terminal block for
discolouration, test the residual current device and update the controller firmware. The service key opens the cabinet and also lets the technician open a single jaw by hand in an emergency.
Caution: switch off and lock the supply before opening the power compartment, as described in section 3.1.', 114, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_a5z0vvwx8xeyxvpw', 'doc_27xn7gnkemfc8erj', '3bdd566172f0076033562732ce4e091f', 'section', '9.3 Abandoned scooters', '{"9. Maintenance"}', '9.3 Abandoned scooters
A scooter that stays locked in a bay longer than the Rated Dock Interval defined in section 2.2 is
reported to the operations centre as abandoned. The bay light turns green and flashes slowly so that staff can find it.
Operations staff must collect an abandoned scooter within 24 hours of the report. Abandoned
scooters occupy bays that riders need, and a dock with every bay occupied sends riders back to
parking on the pavement.', 126, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_ehs3hk1spec0zntv', 'doc_27xn7gnkemfc8erj', '43a82f9c1a1ed3fcea4783771e86f066', 'section', '9.4 Docks and towing', '{"9. Maintenance"}', '9.4 Docks and towing
A scooter locked in a bay is parked lawfully and is not towed, even when the dock stands close to a no-parking zone. A scooter left next to a full dock, outside a bay, is parked like any other scooter and may be towed under the local rules. Keep enough free bays at busy docks to avoid this; the
operations centre can warn when a dock has fewer than two free bays.', 107, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_mczphp78d8azqc82', 'doc_27xn7gnkemfc8erj', '03ad3f91b1fc154aaa3d66dbf008b045', 'section', '10. Troubleshooting', '{}', '10. Troubleshooting
Most faults show as a red bay light or an error code on the display. Find the code in Appendix A and follow the action given. If the action does not clear the fault, call the operations centre and give the dock number from the type plate.', 72, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_816dr7wg6kfz6eyp', 'doc_27xn7gnkemfc8erj', 'cb9e69defc8687720a501cbbb21eda1d', 'section', 'Appendix A. Error codes', '{}', 'Appendix A. Error codes
| Code | Meaning | Action |
| E01 | Supply voltage too low | Check the breaker and the supply cable |
| E04 | Jaw did not close | Remove the scooter, clean the jaw and try again |
| E07 | Charging contact fault | Clean the bay contacts; call a technician if it returns |
| E12 | No mobile network | Check coverage; restart the controller |
| E19 | Scooter past the Rated Dock Interval | Collect the scooter within 24 hours |
End of manual. RoveDock and Quillon Mobility are fictional names used only in the KiWi demo
corpus.', 153, true, 'ver_5f2kabd5j52a6tjw', '2026-12-14 05:14:34.520083+00', NULL),
	('seg_hxzg5pqmkjpz7852', 'doc_s6vcca1g9k1a5hh7', '979cff47ec7d9998e639ac663f595601', 'section', 'Quarterly', '{}', 'Quarterly
| Quarter | Revenue (KRW million) | Rides (thousand) | Active scooters (units) | Towing and storage fees paid (KRW million) |
| 2025-Q3 | 38,420 | 2,310 | 6,800 | 88.6 |
| 2025-Q4 | 36,950 | 2,105 | 6,900 | 94.2 |
| 2026-Q1 | 39,880 | 2,402 | 7,150 | 103.4 |
| 2026-Q2 | 43,210 | 2,688 | 7,400 | 124.1 |
Quillon Mobility quarterly figures as of 30 June 2026. Fictional figures written for the KiWi demo corpus.', 117, true, 'ver_1vhwcv5eeg99kzt9', '2026-12-14 05:14:35.491241+00', NULL),
	('seg_sf2qptsvgdfqhsjv', 'doc_dbd6btdqyrcsvqwy', 'ee100b1a739e62c28cc69bad20903b2f', 'section', 'RoveDock launch in Garam City', '{}', 'RoveDock launch in Garam City
- Quillon Mobility · Launch briefing · 1 July 2026
- Fictional presentation written for the KiWi demo corpus
- Quillon Mobility, RoveDock and Garam City do not exist', 55, true, 'ver_0dgwjvpha6s1gmhr', '2026-12-14 05:14:36.013863+00', NULL),
	('seg_bt7187dhb6rmsgey', 'doc_dbd6btdqyrcsvqwy', '915eebf700ed86d80661afd92c7448a3', 'section', 'Why docks', '{}', 'Why docks
- Scooters left on pavements are the most frequent mobility complaint in Garam City
- Towing moves a scooter after the fact; a dock changes where the trip ends
- In a dock pilot, parking compliance within 300 m of a dock rose from 71.2% to 88.6%', 71, true, 'ver_0dgwjvpha6s1gmhr', '2026-12-14 05:14:36.013863+00', NULL),
	('seg_ff1arbdzeadzx1r5', 'doc_dbd6btdqyrcsvqwy', '1d0c969cab8bda91f473a07cda64f6df', 'section', 'How RoveDock works', '{}', 'How RoveDock works
- Push the scooter into a free bay: the jaw locks and the rental ends
- The dock charges the scooter while it waits for the next rider
- A scooter locked in a bay is parked lawfully and is never towed', 61, true, 'ver_0dgwjvpha6s1gmhr', '2026-12-14 05:14:36.013863+00', NULL),
	('seg_zk2vwy2nafynqh8b', 'doc_dbd6btdqyrcsvqwy', '7ed14ac2fed6f26e67ce1cce1831b57e', 'figure', '슬라이드 4의 그림', '{"슬라이드 4"}', '[그림]
이 그림은 RoveDock 서비스의 출시 가격 정보를 보여줍니다. 잠금 해제 수수료는 KRW 1,200이며, 주행 비용은 분당 KRW 180입니다. RoveDock에서 타행을 끝내는 경우 30% 할인 혜택이 적용됩니다. 이 가격은 2026년 7월 1일부터 유효합니다.
그림 속 글자:
LAUNCH PRICING
Unlock fee: KRW 1,200
Riding: KRW 180 per minute
Trip ending at a RoveDock: 30% off the ride
Valid from 1 July 2026', 120, true, 'ver_0dgwjvpha6s1gmhr', '2026-12-14 05:14:36.013863+00', 'b70d0a8088ebed34920dd523303e3a5ed7bc013b084296edfb07ace7dd61da3e'),
	('seg_z7sd3wspctcdzdex', 'doc_dbd6btdqyrcsvqwy', 'ebc1742fd64ed99fc709b5a5881c4b1b', 'section', 'Rollout plan', '{}', 'Rollout plan
| District | Docks (count) | Bays (count) | First dock opens |
| Dongbu-gu | 40 | 240 | 2026-07-01 |
| Seobu-gu | 25 | 150 | 2026-09-01 |
| City centre | 15 | 150 | 2026-10-15 |', 53, true, 'ver_0dgwjvpha6s1gmhr', '2026-12-14 05:14:36.013863+00', NULL),
	('seg_470k5pfgtqpphdex', 'doc_dbd6btdqyrcsvqwy', '2ca37ebe15b569de9f0b11479fcb6282', 'section', 'Targets for the fourth quarter of 2026', '{}', 'Targets for the fourth quarter of 2026
- 80 docks and 540 bays in service
- 45% of trips in Dongbu-gu ending at a dock
- Parking compliance of 90% within 300 m of a dock', 47, true, 'ver_0dgwjvpha6s1gmhr', '2026-12-14 05:14:36.013863+00', NULL),
	('seg_0qr5hhvk40dwhy8f', 'doc_dbd6btdqyrcsvqwy', '5e23145715cabac8f5b48e16cf441ea6', 'section', 'Questions', '{}', 'Questions
- Operations centre: available 24 hours a day
- This deck is fictional and was written for the KiWi demo corpus', 34, true, 'ver_0dgwjvpha6s1gmhr', '2026-12-14 05:14:36.013863+00', NULL),
	('seg_vz4ezz3b4y9vp2qz', 'doc_1sdzjw2j5gh2sxct', '6243c043d6f4801b2015141f2b013462', 'section', '본문 1', '{}', '| 구 | 분기 | 견인 대수(대) | 보관료 수입(천원) | 평균 보관 일수(일) |
| 동부구 | 2026-Q1 | 1012 | 22669 | 2.8 |
| 동부구 | 2026-Q2 | 1095 | 21024 | 2.4 |
| 서부구 | 2026-Q1 | 1188 | 24710 | 2.6 |
| 서부구 | 2026-Q2 | 1342 | 27914 | 2.6 |
| 중앙구 | 2026-Q1 | 1247 | 26935 | 2.7 |
| 중앙구 | 2026-Q2 | 1469 | 30555 | 2.6 |', 98, true, 'ver_xhgxz6t48r9ykemv', '2026-12-14 05:14:37.400454+00', NULL),
	('seg_gwvzz4x8ebag13vk', 'doc_wczd37v135x5wbd3', 'ec0c30ae54bc2e7466cdd5937fe0a899', 'preamble', '머리말', '{}', '가람시 공유 전동킥보드 주차 관리 규정
제정 2026. 3. 2. 가람시 규정 제101호
개정 2026. 9. 1. 가람시 규정 제117호
[시행 2026. 10. 1.]
이 문서는 KiWi 시연용으로 지어낸 가상의 규정이다. 가람시와 이 규정은 실재하지 않는다.', 74, true, 'ver_zbkd5vx0fkf3sjwe', '2026-12-14 05:17:39.644325+00', NULL),
	('seg_xz3j03ke14e5ydjd', 'doc_wczd37v135x5wbd3', '9e6f648157e5d03b7fac6d0635b96611', 'article', '제1조(목적)', '{}', '제1조(목적) 이 규정은 가람시 안에서 공유 전동킥보드를 빌려주는 사업자(이하 "운영사"라 한다)와 이용자가 지켜야 할 주차 기준과 무단으로 세워진 기기의 견인 절차를 정함을 목적으로 한다.', 65, true, 'ver_hrpxsx1szf9ndqp6', '2026-12-14 05:14:17.215488+00', NULL),
	('seg_5f4w8hgvfjcfy865', 'doc_wczd37v135x5wbd3', '7fa7a6863698849be92ab56b8ee8f69c', 'article', '제2조(정의)', '{}', '제2조(정의) 이 규정에서 사용하는 용어의 뜻은 다음과 같다.
1. "공유 전동킥보드"란 운영사가 무인 대여 방식으로 빌려주는 최고속도 시속 25킬로미터 이하의 전동킥보드를 말한다.
2. "주차 금지구역"이란 제3조에 따라 정해진 구역을 말한다.
3. "견인 유예시간"이란 시장이 운영사에 신고 사실을 알린 때부터 견인을 미루는 시간을 말한다.', 114, true, 'ver_hrpxsx1szf9ndqp6', '2026-12-14 05:14:17.215488+00', NULL),
	('seg_42f6n4mbs6rqnnp8', 'doc_wczd37v135x5wbd3', 'a04ad53d7497e352d73ac8816b309d4b', 'article', '제3조(주차 금지구역)', '{}', '제3조(주차 금지구역) ① 다음 각 호의 장소는 주차 금지구역으로 한다.
1. 횡단보도와 그 앞뒤 3미터 이내
2. 버스정류장 승강장과 그 앞뒤 5미터 이내
3. 점자블록 위와 지하철역 출입구 앞 3미터 이내
② 시장은 보행 안전을 위하여 필요하면 제1항 외의 장소를 주차 금지구역으로 지정하여 고시할 수 있다.', 102, true, 'ver_hrpxsx1szf9ndqp6', '2026-12-14 05:14:17.215488+00', NULL),
	('seg_3pf56z153qd65214', 'doc_wczd37v135x5wbd3', 'cba8a440dc55ba3f3dcdf1f555e5dab1', 'article', '제4조(운영사의 의무)', '{}', '제4조(운영사의 의무) 운영사는 기기마다 고유번호를 표시하고, 24시간 연락할 수 있는 신고 전화번호를 기기와 대여 앱에 게시하여야 한다.', 47, true, 'ver_hrpxsx1szf9ndqp6', '2026-12-14 05:14:17.215488+00', NULL),
	('seg_41tsmq3nhsbdfw5v', 'doc_wczd37v135x5wbd3', 'd7b17ee666b6fe2e7f535c05447ffe61', 'article', '제5조(견인 유예시간)', '{}', '제5조(견인 유예시간) ① 주차 금지구역에 세워진 기기에 대하여 신고가 접수되면 시장은 운영사에 이를 알리고, 알린 때부터 35분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.
② 제3조제1항제1호 및 제2호의 장소에 세워진 기기는 제1항에도 불구하고 유예시간 없이 즉시 견인할 수 있다.', 98, true, 'ver_zbkd5vx0fkf3sjwe', '2026-12-14 05:17:39.644325+00', NULL),
	('seg_4jy27tzyjrm2wz0w', 'doc_wczd37v135x5wbd3', '61c69407112030ee5ea0499aee7ec08a', 'article', '제6조(견인료와 보관료)', '{}', '제6조(견인료와 보관료) ① 시장은 견인한 기기에 대하여 운영사로부터 별표 1의 견인료와 보관료를 징수한다.
② 보관료는 견인한 날의 다음 날부터 운영사가 기기를 찾아간 날까지의 날수에 따라 계산하며, 30일분을 넘지 아니한다.', 77, true, 'ver_hrpxsx1szf9ndqp6', '2026-12-14 05:14:17.215488+00', NULL),
	('seg_116mpcc1ckw7wxay', 'doc_wczd37v135x5wbd3', '3c643f9d18b7d2f604d68bc1b4d06237', 'article', '제7조(기기의 반환)', '{}', '제7조(기기의 반환) 운영사는 견인된 기기를 견인한 날부터 30일 이내에 찾아가야 한다. 이 기간이 지나면 시장은 운영사에 한 번 더 알린 뒤 기기를 처분할 수 있다.', 56, true, 'ver_hrpxsx1szf9ndqp6', '2026-12-14 05:14:17.215488+00', NULL),
	('seg_5pjnh4eacmmp8pdp', 'doc_wczd37v135x5wbd3', '986fe334228a7ceccb2f9f4147ffe683', 'article', '제8조(신고의 처리)', '{}', '제8조(신고의 처리) 시장은 주차 금지구역 신고를 받은 때부터 12시간 이내에 처리 결과를 신고인에게 알려야 한다.', 39, true, 'ver_zbkd5vx0fkf3sjwe', '2026-12-14 05:17:39.644325+00', NULL),
	('seg_3q9agb1fn1x9g5ye', 'doc_wczd37v135x5wbd3', '7a7bcb6e2a2e5f80d18cd117d5f3ebd2', 'article', '제9조(자료 제출)', '{}', '제9조(자료 제출) 운영사는 매 분기가 끝난 날부터 15일 이내에 운영 기기 수, 이용 건수, 견인 건수를 시장에게 제출하여야 한다.', 44, true, 'ver_hrpxsx1szf9ndqp6', '2026-12-14 05:14:17.215488+00', NULL),
	('seg_xyp9za7jje99wpsj', 'doc_wczd37v135x5wbd3', 'd0660656c7503acb979a0d7c0efd521c', 'addendum', '부칙 1', '{}', '부칙
이 규정은 2026년 4월 1일부터 시행한다.', 15, true, 'ver_hrpxsx1szf9ndqp6', '2026-12-14 05:14:17.215488+00', NULL),
	('seg_5qvvwwcc3qw5564j', 'doc_wczd37v135x5wbd3', '205fef01ebe045ec728df448195d76bc', 'addendum', '부칙 <제117호, 2026. 9. 1.>', '{}', '부칙 <제117호, 2026. 9. 1.>
이 규정은 2026년 10월 1일부터 시행한다.', 22, true, 'ver_zbkd5vx0fkf3sjwe', '2026-12-14 05:17:39.644325+00', NULL),
	('seg_a1qtgqyecq0cqgzk', 'doc_wczd37v135x5wbd3', 'dedb87f7564785791d4bb141ac036494', 'appendix', '[별표 1] 견인료와 보관료(제6조제1항 관련)', '{}', '[별표 1] 견인료와 보관료(제6조제1항 관련)
| 구분 | 견인료(원/건) | 보관료(원/일) |
| 공유 전동킥보드 | 30,000 | 12,000 |
| 공유 전기자전거 | 40,000 | 10,000 |
비고: 보관료는 제6조제2항에 따라 30일분을 넘지 아니한다.', 72, true, 'ver_zbkd5vx0fkf3sjwe', '2026-12-14 05:17:39.644325+00', NULL),
	('seg_fafadhk391bkjqmt', 'doc_t62wj06d0d03jrr3', 'bbb621dbf418d3e5af6625c05ad910e9', 'preamble', '머리말', '{}', '가람시 동부구 공유 전동킥보드 주차 운영 세칙
제정 2026. 5. 20. 가람시 동부구 세칙 제12호
개정 2026. 11. 16. 가람시 동부구 세칙 제15호
[시행 2026. 12. 1.]
이 문서는 KiWi 시연용으로 지어낸 가상의 세칙이다. 가람시 동부구와 이 세칙은 실재하지 않는다.', 85, true, 'ver_2hrxfk0bv1qntnsx', '2026-12-14 05:17:41.188101+00', NULL),
	('seg_wh4tsja2fnsyg30a', 'doc_t62wj06d0d03jrr3', '9090b0ce0c906396865e515ae57d6637', 'article', '제1조(목적)', '{}', '제1조(목적) 이 세칙은 「가람시 공유 전동킥보드 주차 관리 규정」을 동부구 관할 구역에서 시행하는 데 필요한 사항을 정함을 목적으로 한다.', 48, true, 'ver_rtgtaq9v79kwyhbr', '2026-12-14 05:14:19.477276+00', NULL),
	('seg_gpjqsexhwv0ggdj2', 'doc_t62wj06d0d03jrr3', 'e8232ae2fd59622f29abf278ee856e34', 'article', '제2조(적용 범위)', '{}', '제2조(적용 범위) ① 이 세칙은 동부구 관할 구역에만 적용한다.
② 동부구 관할 구역에서 이 세칙과 「가람시 공유 전동킥보드 주차 관리 규정」이 같은 사항을 다르게 정한 때에는 이 세칙을 따른다.', 66, true, 'ver_rtgtaq9v79kwyhbr', '2026-12-14 05:14:19.477276+00', NULL),
	('seg_6kvvtdvzhwt8hng5', 'doc_t62wj06d0d03jrr3', '8f426d4dd13dff7d97479588dd40ac27', 'article', '제3조(견인 유예시간)', '{}', '제3조(견인 유예시간) ① 동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 90분으로 한다. <개정 2026. 11. 16.>
② 제1항에도 불구하고 구청장이 공고로 지정한 하천 산책로 구간에 세워진 기기는 유예시간 없이 즉시 견인할 수 있다.', 83, true, 'ver_2hrxfk0bv1qntnsx', '2026-12-14 05:17:41.188101+00', NULL),
	('seg_z5yyk3bp0734n02h', 'doc_t62wj06d0d03jrr3', '074a07b0ae6fababbfa1882b961291ca', 'article', '제4조(전용 주차구역)', '{}', '제4조(전용 주차구역) 구청장은 지하철역 출입구에서 50미터 안쪽에 공유 전동킥보드 전용 주차구역을 둘 수 있으며, 전용 주차구역에 바르게 세운 기기는 견인하지 아니한다.', 59, true, 'ver_rtgtaq9v79kwyhbr', '2026-12-14 05:14:19.477276+00', NULL),
	('seg_71hpy1d4t0aqggwj', 'doc_t62wj06d0d03jrr3', '5a57b02c75608045453a2534bc442c86', 'article', '제5조(견인 대행)', '{}', '제5조(견인 대행) ① 동부구 관할 구역의 견인은 구청장이 지정한 견인 대행업체가 한다.
② 동부구에서 견인한 공유 전동킥보드의 견인료는 1건에 25,000원으로 한다.', 55, true, 'ver_rtgtaq9v79kwyhbr', '2026-12-14 05:14:19.477276+00', NULL),
	('seg_b3czam4ynhvs13eq', 'doc_t62wj06d0d03jrr3', '956d45177de03e3927d2a41c7cc18e21', 'article', '제6조(신고의 처리)', '{}', '제6조(신고의 처리) 구청장은 주차 금지구역 신고를 받은 때부터 24시간 이내에 처리 결과를 신고인에게 알려야 한다. <개정 2026. 11. 16.>', 46, true, 'ver_2hrxfk0bv1qntnsx', '2026-12-14 05:17:41.188101+00', NULL),
	('seg_th89w3a7dq36w7ch', 'doc_t62wj06d0d03jrr3', 'e968612dc330a466d4c9ccddd16af30a', 'addendum', '부칙 1', '{}', '부칙
이 세칙은 2026년 6월 1일부터 시행한다.', 15, true, 'ver_rtgtaq9v79kwyhbr', '2026-12-14 05:14:19.477276+00', NULL),
	('seg_bryhttdmghn6kerc', 'doc_t62wj06d0d03jrr3', '02d944b6d13f8421041d7cccf2a46667', 'addendum', '부칙 <제15호, 2026. 11. 16.>', '{}', '부칙 <제15호, 2026. 11. 16.>
이 세칙은 2026년 12월 1일부터 시행한다.', 23, true, 'ver_2hrxfk0bv1qntnsx', '2026-12-14 05:17:41.188101+00', NULL);


--
-- Data for Name: topic_evidence; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.topic_evidence VALUES
	('top_ntwv25ydewvw3hdb', 'seg_9gmshxsckmpjb1qd', 'doc_d7a0rk85tpvdzgxz', 'outline', '2026-12-14 05:14:26.034576+00'),
	('top_ntwv25ydewvw3hdb', 'seg_9tngq4k70rkhqjc2', 'doc_d7a0rk85tpvdzgxz', 'outline', '2026-12-14 05:14:26.034576+00'),
	('top_ntwv25ydewvw3hdb', 'seg_gvfc3nkd8h6bsebp', 'doc_d7a0rk85tpvdzgxz', 'outline', '2026-12-14 05:14:26.034576+00'),
	('top_ntwv25ydewvw3hdb', 'seg_1z7wc4h58p0dy4gc', 'doc_d7a0rk85tpvdzgxz', 'outline', '2026-12-14 05:14:26.034576+00'),
	('top_ntwv25ydewvw3hdb', 'seg_qaq6hygxa3abwdv3', 'doc_d7a0rk85tpvdzgxz', 'outline', '2026-12-14 05:14:26.034576+00'),
	('top_ntwv25ydewvw3hdb', 'seg_sj7mn5y9bpn9hvja', 'doc_d7a0rk85tpvdzgxz', 'outline', '2026-12-14 05:14:26.034576+00'),
	('top_65ms3shbf6h30gcj', 'seg_1z7wc4h58p0dy4gc', 'doc_d7a0rk85tpvdzgxz', 'outline', '2026-12-14 05:14:26.715369+00'),
	('top_65ms3shbf6h30gcj', 'seg_qaq6hygxa3abwdv3', 'doc_d7a0rk85tpvdzgxz', 'outline', '2026-12-14 05:14:26.715369+00'),
	('top_m6gzym5vz9q5jc4n', 'seg_gvfc3nkd8h6bsebp', 'doc_d7a0rk85tpvdzgxz', 'outline', '2026-12-14 05:14:26.719212+00'),
	('top_m6gzym5vz9q5jc4n', 'seg_qaq6hygxa3abwdv3', 'doc_d7a0rk85tpvdzgxz', 'outline', '2026-12-14 05:14:26.719212+00'),
	('top_ytecmzq0yq5tdnpv', 'seg_xz3j03ke14e5ydjd', 'doc_wczd37v135x5wbd3', 'outline', '2026-12-14 05:14:27.756547+00'),
	('top_ytecmzq0yq5tdnpv', 'seg_5f4w8hgvfjcfy865', 'doc_wczd37v135x5wbd3', 'outline', '2026-12-14 05:14:27.756547+00'),
	('top_ytecmzq0yq5tdnpv', 'seg_42f6n4mbs6rqnnp8', 'doc_wczd37v135x5wbd3', 'outline', '2026-12-14 05:14:27.756547+00'),
	('top_ytecmzq0yq5tdnpv', 'seg_3pf56z153qd65214', 'doc_wczd37v135x5wbd3', 'outline', '2026-12-14 05:14:27.756547+00'),
	('top_ytecmzq0yq5tdnpv', 'seg_4jy27tzyjrm2wz0w', 'doc_wczd37v135x5wbd3', 'outline', '2026-12-14 05:14:27.756547+00'),
	('top_ytecmzq0yq5tdnpv', 'seg_116mpcc1ckw7wxay', 'doc_wczd37v135x5wbd3', 'outline', '2026-12-14 05:14:27.756547+00'),
	('top_ytecmzq0yq5tdnpv', 'seg_3q9agb1fn1x9g5ye', 'doc_wczd37v135x5wbd3', 'outline', '2026-12-14 05:14:27.756547+00'),
	('top_ytecmzq0yq5tdnpv', 'seg_xyp9za7jje99wpsj', 'doc_wczd37v135x5wbd3', 'outline', '2026-12-14 05:14:27.756547+00'),
	('top_4q42qpngcn3egex6', 'seg_5f4w8hgvfjcfy865', 'doc_wczd37v135x5wbd3', 'outline', '2026-12-14 05:14:27.78387+00'),
	('top_z0fakzkr9cwt34ky', 'seg_5f4w8hgvfjcfy865', 'doc_wczd37v135x5wbd3', 'outline', '2026-12-14 05:14:27.786617+00'),
	('top_z0fakzkr9cwt34ky', 'seg_42f6n4mbs6rqnnp8', 'doc_wczd37v135x5wbd3', 'outline', '2026-12-14 05:14:27.786617+00'),
	('top_65ms3shbf6h30gcj', 'seg_5f4w8hgvfjcfy865', 'doc_wczd37v135x5wbd3', 'outline', '2026-12-14 05:14:27.788514+00'),
	('top_kbr17vq5s5qmb4hn', 'seg_xz3j03ke14e5ydjd', 'doc_wczd37v135x5wbd3', 'outline', '2026-12-14 05:14:27.79036+00'),
	('top_5ty4mzvmtkf84qf4', 'seg_5nvmz6hgn723ke10', 'doc_25t0y373gv3qbttr', 'outline', '2026-12-14 05:14:28.370087+00'),
	('top_5ty4mzvmtkf84qf4', 'seg_f1v7psq7ffmz61aa', 'doc_25t0y373gv3qbttr', 'outline', '2026-12-14 05:14:28.370087+00'),
	('top_5ty4mzvmtkf84qf4', 'seg_jz2v5h8ern436jxf', 'doc_25t0y373gv3qbttr', 'outline', '2026-12-14 05:14:28.370087+00'),
	('top_5ty4mzvmtkf84qf4', 'seg_ah3ccwvk5x66em9a', 'doc_25t0y373gv3qbttr', 'outline', '2026-12-14 05:14:28.370087+00'),
	('top_5ty4mzvmtkf84qf4', 'seg_nsmq4kgvc3gz5gzq', 'doc_25t0y373gv3qbttr', 'outline', '2026-12-14 05:14:28.370087+00'),
	('top_g2nredx4gjvny3bp', 'seg_f1v7psq7ffmz61aa', 'doc_25t0y373gv3qbttr', 'outline', '2026-12-14 05:14:28.384301+00'),
	('top_tz4gfqbx3yc6a9dg', 'seg_f1v7psq7ffmz61aa', 'doc_25t0y373gv3qbttr', 'outline', '2026-12-14 05:14:28.388349+00'),
	('top_tz4gfqbx3yc6a9dg', 'seg_ah3ccwvk5x66em9a', 'doc_25t0y373gv3qbttr', 'outline', '2026-12-14 05:14:28.388349+00'),
	('top_8y1a65dm5cbcdsca', 'seg_ah3ccwvk5x66em9a', 'doc_25t0y373gv3qbttr', 'outline', '2026-12-14 05:14:28.393234+00'),
	('top_spv7znnxq8v8jesc', 'seg_cvafdjnvt6z81ej8', 'doc_xdppx9gkh79wdgq1', 'outline', '2026-12-14 05:14:42.411856+00'),
	('top_spv7znnxq8v8jesc', 'seg_np9nvjtr7gp2cj3c', 'doc_xdppx9gkh79wdgq1', 'outline', '2026-12-14 05:14:42.411856+00'),
	('top_spv7znnxq8v8jesc', 'seg_1htv0q8rs0myw5h6', 'doc_xdppx9gkh79wdgq1', 'outline', '2026-12-14 05:14:42.411856+00'),
	('top_spv7znnxq8v8jesc', 'seg_hkpykspcazj7kcxj', 'doc_xdppx9gkh79wdgq1', 'outline', '2026-12-14 05:14:42.411856+00'),
	('top_spv7znnxq8v8jesc', 'seg_th4bedq1apfpaby1', 'doc_xdppx9gkh79wdgq1', 'outline', '2026-12-14 05:14:42.411856+00'),
	('top_g2nredx4gjvny3bp', 'seg_cvafdjnvt6z81ej8', 'doc_xdppx9gkh79wdgq1', 'outline', '2026-12-14 05:14:42.882367+00'),
	('top_9fns620cfgezg7bk', 'seg_1htv0q8rs0myw5h6', 'doc_xdppx9gkh79wdgq1', 'outline', '2026-12-14 05:14:42.889509+00'),
	('top_tz4gfqbx3yc6a9dg', 'seg_th4bedq1apfpaby1', 'doc_xdppx9gkh79wdgq1', 'retrieval', '2026-12-14 05:14:42.900478+00'),
	('top_wtsxgkb518qz6453', 'seg_wh4tsja2fnsyg30a', 'doc_t62wj06d0d03jrr3', 'outline', '2026-12-14 05:14:43.686453+00'),
	('top_wtsxgkb518qz6453', 'seg_gpjqsexhwv0ggdj2', 'doc_t62wj06d0d03jrr3', 'outline', '2026-12-14 05:14:43.686453+00'),
	('top_wtsxgkb518qz6453', 'seg_z5yyk3bp0734n02h', 'doc_t62wj06d0d03jrr3', 'outline', '2026-12-14 05:14:43.686453+00'),
	('top_wtsxgkb518qz6453', 'seg_71hpy1d4t0aqggwj', 'doc_t62wj06d0d03jrr3', 'outline', '2026-12-14 05:14:43.686453+00'),
	('top_wtsxgkb518qz6453', 'seg_th89w3a7dq36w7ch', 'doc_t62wj06d0d03jrr3', 'outline', '2026-12-14 05:14:43.686453+00'),
	('top_98rjwxxyxddqh1ef', 'seg_z5yyk3bp0734n02h', 'doc_t62wj06d0d03jrr3', 'outline', '2026-12-14 05:14:43.715245+00'),
	('top_c87723b6ae04mj2n', 'seg_71hpy1d4t0aqggwj', 'doc_t62wj06d0d03jrr3', 'outline', '2026-12-14 05:14:43.71844+00'),
	('top_4q42qpngcn3egex6', 'seg_wh4tsja2fnsyg30a', 'doc_t62wj06d0d03jrr3', 'retrieval', '2026-12-14 05:14:43.723571+00'),
	('top_rba8v5qz9f9jmeac', 'seg_svr3brfcnvxx6fa8', 'doc_w40pbqv1pf3c5k58', 'outline', '2026-12-14 05:14:44.289661+00'),
	('top_rba8v5qz9f9jmeac', 'seg_340jw7medydxs34p', 'doc_w40pbqv1pf3c5k58', 'outline', '2026-12-14 05:14:44.289661+00'),
	('top_rba8v5qz9f9jmeac', 'seg_zyschq1gpbt82gra', 'doc_w40pbqv1pf3c5k58', 'outline', '2026-12-14 05:14:44.289661+00'),
	('top_rba8v5qz9f9jmeac', 'seg_pnwrht3qf7z59sye', 'doc_w40pbqv1pf3c5k58', 'outline', '2026-12-14 05:14:44.289661+00'),
	('top_rba8v5qz9f9jmeac', 'seg_zw8j6t0axp5qsbca', 'doc_w40pbqv1pf3c5k58', 'outline', '2026-12-14 05:14:44.289661+00'),
	('top_1eyzrt2nqq6hk25t', 'seg_f3bgt17z2728m5tt', 'doc_hj6egzphyh7xjcq0', 'outline', '2026-12-14 05:14:45.175726+00'),
	('top_1eyzrt2nqq6hk25t', 'seg_61pzm36wav0h0zzt', 'doc_hj6egzphyh7xjcq0', 'outline', '2026-12-14 05:14:45.175726+00'),
	('top_1eyzrt2nqq6hk25t', 'seg_44e3jczd5bfkq6jy', 'doc_hj6egzphyh7xjcq0', 'outline', '2026-12-14 05:14:45.175726+00'),
	('top_4q42qpngcn3egex6', 'seg_340jw7medydxs34p', 'doc_w40pbqv1pf3c5k58', 'retrieval', '2026-12-14 05:14:45.261133+00'),
	('top_4q42qpngcn3egex6', 'seg_zyschq1gpbt82gra', 'doc_w40pbqv1pf3c5k58', 'retrieval', '2026-12-14 05:14:45.261133+00'),
	('top_4q42qpngcn3egex6', 'seg_f3bgt17z2728m5tt', 'doc_hj6egzphyh7xjcq0', 'retrieval', '2026-12-14 05:14:46.322122+00'),
	('top_kc0mtm16jjc8xz9h', 'seg_c78f6vm3mmshd001', 'doc_6zwh6kga778cg85m', 'outline', '2026-12-14 05:14:48.265292+00'),
	('top_kc0mtm16jjc8xz9h', 'seg_6chzdw5v7r7dgwhc', 'doc_6zwh6kga778cg85m', 'outline', '2026-12-14 05:14:48.265292+00'),
	('top_kc0mtm16jjc8xz9h', 'seg_s5wjwbvpeg6ded01', 'doc_6zwh6kga778cg85m', 'outline', '2026-12-14 05:14:48.265292+00'),
	('top_kc0mtm16jjc8xz9h', 'seg_dkrmak9qzff7a1x1', 'doc_6zwh6kga778cg85m', 'outline', '2026-12-14 05:14:48.265292+00'),
	('top_kc0mtm16jjc8xz9h', 'seg_9thwh8r7nrne2pv5', 'doc_6zwh6kga778cg85m', 'outline', '2026-12-14 05:14:48.265292+00'),
	('top_4hhdvc7fx9kbcs69', 'seg_6chzdw5v7r7dgwhc', 'doc_6zwh6kga778cg85m', 'outline', '2026-12-14 05:14:48.275028+00'),
	('top_tz4gfqbx3yc6a9dg', 'seg_dkrmak9qzff7a1x1', 'doc_6zwh6kga778cg85m', 'outline', '2026-12-14 05:14:48.276724+00'),
	('top_4q42qpngcn3egex6', 'seg_6chzdw5v7r7dgwhc', 'doc_6zwh6kga778cg85m', 'retrieval', '2026-12-14 05:14:48.283021+00'),
	('top_65ms3shbf6h30gcj', 'seg_dkrmak9qzff7a1x1', 'doc_6zwh6kga778cg85m', 'retrieval', '2026-12-14 05:14:48.285338+00'),
	('top_yv58eas5xqfbnzk4', 'seg_x2dbktrnf4khrdad', 'doc_7kz8b5wtbpt56hs3', 'outline', '2026-12-14 05:14:49.635406+00'),
	('top_4q42qpngcn3egex6', 'seg_x2dbktrnf4khrdad', 'doc_7kz8b5wtbpt56hs3', 'retrieval', '2026-12-14 05:14:49.665496+00'),
	('top_1y5642ne88n5jr2w', 'seg_pwp312meq3hfrvzp', 'doc_bez6fy5a3944bp5f', 'outline', '2026-12-14 05:14:59.076098+00'),
	('top_1y5642ne88n5jr2w', 'seg_20q64xk9zmvy35mj', 'doc_bez6fy5a3944bp5f', 'outline', '2026-12-14 05:14:59.076098+00'),
	('top_1y5642ne88n5jr2w', 'seg_73pjhhswq19579p5', 'doc_bez6fy5a3944bp5f', 'outline', '2026-12-14 05:14:59.076098+00'),
	('top_1y5642ne88n5jr2w', 'seg_qmzn0ht8d1bxqy7f', 'doc_bez6fy5a3944bp5f', 'outline', '2026-12-14 05:14:59.076098+00'),
	('top_1y5642ne88n5jr2w', 'seg_wgy927ez2293eg56', 'doc_bez6fy5a3944bp5f', 'outline', '2026-12-14 05:14:59.076098+00'),
	('top_1y5642ne88n5jr2w', 'seg_8bj8p0m9heqsxw81', 'doc_bez6fy5a3944bp5f', 'outline', '2026-12-14 05:14:59.076098+00'),
	('top_tz4gfqbx3yc6a9dg', 'seg_wgy927ez2293eg56', 'doc_bez6fy5a3944bp5f', 'outline', '2026-12-14 05:14:59.621265+00'),
	('top_4q42qpngcn3egex6', 'seg_20q64xk9zmvy35mj', 'doc_bez6fy5a3944bp5f', 'retrieval', '2026-12-14 05:14:59.628351+00'),
	('top_4q42qpngcn3egex6', 'seg_qmzn0ht8d1bxqy7f', 'doc_bez6fy5a3944bp5f', 'retrieval', '2026-12-14 05:14:59.628351+00'),
	('top_65ms3shbf6h30gcj', 'seg_20q64xk9zmvy35mj', 'doc_bez6fy5a3944bp5f', 'retrieval', '2026-12-14 05:14:59.629324+00'),
	('top_4hhdvc7fx9kbcs69', 'seg_wgy927ez2293eg56', 'doc_bez6fy5a3944bp5f', 'retrieval', '2026-12-14 05:14:59.630503+00'),
	('top_06rwfg57j8993dnz', 'seg_ega22kmbqqhrrpv3', 'doc_x1bym0n10r8zqck4', 'outline', '2026-12-14 05:15:00.525435+00'),
	('top_06rwfg57j8993dnz', 'seg_w0ntepqz39xk08r4', 'doc_x1bym0n10r8zqck4', 'outline', '2026-12-14 05:15:00.525435+00'),
	('top_06rwfg57j8993dnz', 'seg_h4e64c3t1s41de6b', 'doc_x1bym0n10r8zqck4', 'outline', '2026-12-14 05:15:00.525435+00'),
	('top_06rwfg57j8993dnz', 'seg_wnk72ntc4ph1cyac', 'doc_x1bym0n10r8zqck4', 'outline', '2026-12-14 05:15:00.525435+00'),
	('top_06rwfg57j8993dnz', 'seg_f6sn3v2c8ezz1szt', 'doc_x1bym0n10r8zqck4', 'outline', '2026-12-14 05:15:00.525435+00'),
	('top_t0nnqvec64apegtb', 'seg_2sg0f03d5aa3vh7x', 'doc_s97s779x4b3mngwf', 'outline', '2026-12-14 05:15:00.939946+00'),
	('top_t0nnqvec64apegtb', 'seg_8sswt7qv8t8k4f3w', 'doc_s97s779x4b3mngwf', 'outline', '2026-12-14 05:15:00.939946+00'),
	('top_t0nnqvec64apegtb', 'seg_ft17bz6tba9ch3jz', 'doc_s97s779x4b3mngwf', 'outline', '2026-12-14 05:15:00.939946+00'),
	('top_t0nnqvec64apegtb', 'seg_e68knmvrrrkkdqgz', 'doc_s97s779x4b3mngwf', 'outline', '2026-12-14 05:15:00.939946+00'),
	('top_t0nnqvec64apegtb', 'seg_fmynr9zg06qahmxt', 'doc_s97s779x4b3mngwf', 'outline', '2026-12-14 05:15:00.939946+00'),
	('top_t0nnqvec64apegtb', 'seg_yb598zsszr7frwnd', 'doc_s97s779x4b3mngwf', 'outline', '2026-12-14 05:15:00.939946+00'),
	('top_t0nnqvec64apegtb', 'seg_xrz7s6qfabvsabbc', 'doc_s97s779x4b3mngwf', 'outline', '2026-12-14 05:15:00.939946+00'),
	('top_t0nnqvec64apegtb', 'seg_wxpvpny7hf6xk72v', 'doc_s97s779x4b3mngwf', 'outline', '2026-12-14 05:15:00.939946+00'),
	('top_4q42qpngcn3egex6', 'seg_2sg0f03d5aa3vh7x', 'doc_s97s779x4b3mngwf', 'retrieval', '2026-12-14 05:15:00.951709+00'),
	('top_4q42qpngcn3egex6', 'seg_8sswt7qv8t8k4f3w', 'doc_s97s779x4b3mngwf', 'retrieval', '2026-12-14 05:15:00.951709+00'),
	('top_g2nredx4gjvny3bp', 'seg_ega22kmbqqhrrpv3', 'doc_x1bym0n10r8zqck4', 'outline', '2026-12-14 05:15:01.063017+00'),
	('top_tz4gfqbx3yc6a9dg', 'seg_f6sn3v2c8ezz1szt', 'doc_x1bym0n10r8zqck4', 'outline', '2026-12-14 05:15:01.06724+00'),
	('top_dsbtx9nfp83e9rfd', 'seg_yy55wnfr2kt9j6t5', 'doc_jv9tx13jbjwsbka0', 'outline', '2026-12-14 05:15:01.877198+00'),
	('top_dsbtx9nfp83e9rfd', 'seg_t9va29t3wsd4jsyp', 'doc_jv9tx13jbjwsbka0', 'outline', '2026-12-14 05:15:01.877198+00'),
	('top_dsbtx9nfp83e9rfd', 'seg_6ktz82938s686rcs', 'doc_jv9tx13jbjwsbka0', 'outline', '2026-12-14 05:15:01.877198+00'),
	('top_dsbtx9nfp83e9rfd', 'seg_6a7b4kpm6sm566jv', 'doc_jv9tx13jbjwsbka0', 'outline', '2026-12-14 05:15:01.877198+00'),
	('top_dsbtx9nfp83e9rfd', 'seg_0ac4nne607y2b3gn', 'doc_jv9tx13jbjwsbka0', 'outline', '2026-12-14 05:15:01.877198+00'),
	('top_dsbtx9nfp83e9rfd', 'seg_c3kq5dg8js0tys5j', 'doc_jv9tx13jbjwsbka0', 'outline', '2026-12-14 05:15:01.877198+00'),
	('top_ddjkaqdr01kjsaft', 'seg_yy55wnfr2kt9j6t5', 'doc_jv9tx13jbjwsbka0', 'outline', '2026-12-14 05:15:01.885471+00'),
	('top_4j83pe2q60pbc7zg', 'seg_6ktz82938s686rcs', 'doc_jv9tx13jbjwsbka0', 'outline', '2026-12-14 05:15:01.888471+00'),
	('top_4j83pe2q60pbc7zg', 'seg_c3kq5dg8js0tys5j', 'doc_jv9tx13jbjwsbka0', 'outline', '2026-12-14 05:15:01.888471+00'),
	('top_9fns620cfgezg7bk', 'seg_yy55wnfr2kt9j6t5', 'doc_jv9tx13jbjwsbka0', 'retrieval', '2026-12-14 05:15:01.896805+00'),
	('top_9fns620cfgezg7bk', 'seg_c3kq5dg8js0tys5j', 'doc_jv9tx13jbjwsbka0', 'retrieval', '2026-12-14 05:15:01.896805+00'),
	('top_y4yrty9gkcxbec7a', 'seg_hxzg5pqmkjpz7852', 'doc_s6vcca1g9k1a5hh7', 'outline', '2026-12-14 05:15:03.438868+00'),
	('top_g2nredx4gjvny3bp', 'seg_hxzg5pqmkjpz7852', 'doc_s6vcca1g9k1a5hh7', 'retrieval', '2026-12-14 05:15:03.452028+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_6jgrdgfyh1xa9gyx', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_bsf6km87wrrn8y6w', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_9pfm4evg6ce7x9rd', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_mrgcxccw6vr9v97g', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_sfr2q9rx197f198f', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_f12bzw976zege66n', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_mpzas54z2etdnver', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_3q8fqak89rj0kdf2', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_cyadsf3vhhkv33sf', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_rc4bmwc8qnqzd2qr', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_jbe1h1vf7f5gkx3y', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_tp64nbfnc8t3kv25', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_gdshhbrykdkf44tx', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_1qkd25xvfbsf5akd', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_3ssnemhmed7d0k44', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_b7amz6ydnm3fkygv', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_j5z9nh9dcfdg1v46', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_24sy0ad07af2jnrq', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_3g0zsehh4jhn1rss', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_fwc4c13gh3k24a83', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_5d6vgnx45qsckayv', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_ykvt4tpr10ry0mwd', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_fmmbav4jkkkzwfv9', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_vytvm26zesq3qfr1', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_7k0y0pvbybd4h2n6', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_dx0m27spkgkqm81t', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_ba7680kh96b8zjvt', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_9vq45cv6tzew8982', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_z770kbxkcetygxfq', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_ejr79d9a3nz648fe', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_jx2cd4p15g1p0v70', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_kfcwkc0wa34fv6en', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_33531mzkfg14107n', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_q0awbbzm69b7xavp', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_kx9my63bsx6yx0zg', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_0cdmk3r5cgffaxdq', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_az57v0ew71mjyst7', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_a5z0vvwx8xeyxvpw', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_ehs3hk1spec0zntv', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_mczphp78d8azqc82', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_v6zk4ee2wbagvxaq', 'seg_816dr7wg6kfz6eyp', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.678588+00'),
	('top_7wdfv0e39fmzhmgc', 'seg_sfr2q9rx197f198f', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.694936+00'),
	('top_7rn5gykfsw54k084', 'seg_f12bzw976zege66n', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.700865+00'),
	('top_7b14c23fez5m2mnc', 'seg_mpzas54z2etdnver', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.703451+00'),
	('top_d8ehsda1pzajd286', 'seg_mrgcxccw6vr9v97g', 'doc_27xn7gnkemfc8erj', 'outline', '2026-12-14 05:15:09.706512+00'),
	('top_tz4gfqbx3yc6a9dg', 'seg_6jgrdgfyh1xa9gyx', 'doc_27xn7gnkemfc8erj', 'retrieval', '2026-12-14 05:15:11.211017+00'),
	('top_g2nredx4gjvny3bp', 'seg_6jgrdgfyh1xa9gyx', 'doc_27xn7gnkemfc8erj', 'retrieval', '2026-12-14 05:15:11.214228+00'),
	('top_rkyqhxdxdye07hpn', 'seg_vz4ezz3b4y9vp2qz', 'doc_1sdzjw2j5gh2sxct', 'outline', '2026-12-14 05:15:11.754712+00'),
	('top_eby7dbphhjem24h9', 'seg_sf2qptsvgdfqhsjv', 'doc_dbd6btdqyrcsvqwy', 'outline', '2026-12-14 05:15:16.698211+00'),
	('top_eby7dbphhjem24h9', 'seg_bt7187dhb6rmsgey', 'doc_dbd6btdqyrcsvqwy', 'outline', '2026-12-14 05:15:16.698211+00'),
	('top_eby7dbphhjem24h9', 'seg_ff1arbdzeadzx1r5', 'doc_dbd6btdqyrcsvqwy', 'outline', '2026-12-14 05:15:16.698211+00'),
	('top_eby7dbphhjem24h9', 'seg_zk2vwy2nafynqh8b', 'doc_dbd6btdqyrcsvqwy', 'outline', '2026-12-14 05:15:16.698211+00'),
	('top_eby7dbphhjem24h9', 'seg_z7sd3wspctcdzdex', 'doc_dbd6btdqyrcsvqwy', 'outline', '2026-12-14 05:15:16.698211+00'),
	('top_eby7dbphhjem24h9', 'seg_470k5pfgtqpphdex', 'doc_dbd6btdqyrcsvqwy', 'outline', '2026-12-14 05:15:16.698211+00'),
	('top_eby7dbphhjem24h9', 'seg_0qr5hhvk40dwhy8f', 'doc_dbd6btdqyrcsvqwy', 'outline', '2026-12-14 05:15:16.698211+00'),
	('top_tz4gfqbx3yc6a9dg', 'seg_bt7187dhb6rmsgey', 'doc_dbd6btdqyrcsvqwy', 'outline', '2026-12-14 05:15:17.466176+00'),
	('top_tz4gfqbx3yc6a9dg', 'seg_ff1arbdzeadzx1r5', 'doc_dbd6btdqyrcsvqwy', 'outline', '2026-12-14 05:15:17.466176+00'),
	('top_9fns620cfgezg7bk', 'seg_sf2qptsvgdfqhsjv', 'doc_dbd6btdqyrcsvqwy', 'outline', '2026-12-14 05:15:17.469322+00'),
	('top_9fns620cfgezg7bk', 'seg_bt7187dhb6rmsgey', 'doc_dbd6btdqyrcsvqwy', 'outline', '2026-12-14 05:15:17.469322+00'),
	('top_g2nredx4gjvny3bp', 'seg_sf2qptsvgdfqhsjv', 'doc_dbd6btdqyrcsvqwy', 'retrieval', '2026-12-14 05:15:17.480088+00'),
	('top_d8ehsda1pzajd286', 'seg_ff1arbdzeadzx1r5', 'doc_dbd6btdqyrcsvqwy', 'retrieval', '2026-12-14 05:15:17.4818+00'),
	('top_4hhdvc7fx9kbcs69', 'seg_9tngq4k70rkhqjc2', 'doc_d7a0rk85tpvdzgxz', 'retrieval', '2026-12-14 05:16:59.854644+00'),
	('top_4q42qpngcn3egex6', 'seg_9gmshxsckmpjb1qd', 'doc_d7a0rk85tpvdzgxz', 'retrieval', '2026-12-14 05:17:01.374435+00'),
	('top_4q42qpngcn3egex6', 'seg_gvfc3nkd8h6bsebp', 'doc_d7a0rk85tpvdzgxz', 'retrieval', '2026-12-14 05:17:01.374435+00'),
	('top_9fns620cfgezg7bk', 'seg_5nvmz6hgn723ke10', 'doc_25t0y373gv3qbttr', 'retrieval', '2026-12-14 05:17:17.583905+00'),
	('top_9fns620cfgezg7bk', 'seg_nsmq4kgvc3gz5gzq', 'doc_25t0y373gv3qbttr', 'retrieval', '2026-12-14 05:17:17.583905+00'),
	('top_9fns620cfgezg7bk', 'seg_24sy0ad07af2jnrq', 'doc_27xn7gnkemfc8erj', 'retrieval', '2026-12-14 05:17:17.588103+00'),
	('top_wtsxgkb518qz6453', 'seg_fafadhk391bkjqmt', 'doc_t62wj06d0d03jrr3', 'carried', '2026-12-14 05:17:46.519308+00'),
	('top_wtsxgkb518qz6453', 'seg_6kvvtdvzhwt8hng5', 'doc_t62wj06d0d03jrr3', 'carried', '2026-12-14 05:17:46.52144+00'),
	('top_wtsxgkb518qz6453', 'seg_b3czam4ynhvs13eq', 'doc_t62wj06d0d03jrr3', 'carried', '2026-12-14 05:17:46.522904+00'),
	('top_65ms3shbf6h30gcj', 'seg_6kvvtdvzhwt8hng5', 'doc_t62wj06d0d03jrr3', 'carried', '2026-12-14 05:17:46.524158+00'),
	('top_4q42qpngcn3egex6', 'seg_fafadhk391bkjqmt', 'doc_t62wj06d0d03jrr3', 'carried', '2026-12-14 05:17:46.526578+00'),
	('top_z0fakzkr9cwt34ky', 'seg_6kvvtdvzhwt8hng5', 'doc_t62wj06d0d03jrr3', 'carried', '2026-12-14 05:17:46.528112+00'),
	('top_z0fakzkr9cwt34ky', 'seg_b3czam4ynhvs13eq', 'doc_t62wj06d0d03jrr3', 'carried', '2026-12-14 05:17:46.530155+00'),
	('top_wtsxgkb518qz6453', 'seg_bryhttdmghn6kerc', 'doc_t62wj06d0d03jrr3', 'outline', '2026-12-14 05:17:47.356254+00'),
	('top_ytecmzq0yq5tdnpv', 'seg_gwvzz4x8ebag13vk', 'doc_wczd37v135x5wbd3', 'carried', '2026-12-14 05:17:47.545118+00'),
	('top_ytecmzq0yq5tdnpv', 'seg_41tsmq3nhsbdfw5v', 'doc_wczd37v135x5wbd3', 'carried', '2026-12-14 05:17:47.546961+00'),
	('top_ytecmzq0yq5tdnpv', 'seg_5pjnh4eacmmp8pdp', 'doc_wczd37v135x5wbd3', 'carried', '2026-12-14 05:17:47.548554+00'),
	('top_ytecmzq0yq5tdnpv', 'seg_a1qtgqyecq0cqgzk', 'doc_wczd37v135x5wbd3', 'carried', '2026-12-14 05:17:47.549778+00'),
	('top_65ms3shbf6h30gcj', 'seg_41tsmq3nhsbdfw5v', 'doc_wczd37v135x5wbd3', 'carried', '2026-12-14 05:17:47.551092+00'),
	('top_ytecmzq0yq5tdnpv', 'seg_5qvvwwcc3qw5564j', 'doc_wczd37v135x5wbd3', 'outline', '2026-12-14 05:17:48.164684+00'),
	('top_4q42qpngcn3egex6', 'seg_1z7wc4h58p0dy4gc', 'doc_d7a0rk85tpvdzgxz', 'editorial', '2026-12-14 05:18:25.656898+00'),
	('top_e79rvcnsvn3gs0s8', 'seg_cvafdjnvt6z81ej8', 'doc_xdppx9gkh79wdgq1', 'editorial', '2026-12-14 05:18:25.739635+00'),
	('top_e79rvcnsvn3gs0s8', 'seg_5nvmz6hgn723ke10', 'doc_25t0y373gv3qbttr', 'editorial', '2026-12-14 05:18:25.739635+00'),
	('top_e79rvcnsvn3gs0s8', 'seg_1htv0q8rs0myw5h6', 'doc_xdppx9gkh79wdgq1', 'editorial', '2026-12-14 05:18:25.739635+00'),
	('top_e79rvcnsvn3gs0s8', 'seg_f6sn3v2c8ezz1szt', 'doc_x1bym0n10r8zqck4', 'editorial', '2026-12-14 05:18:25.739635+00'),
	('top_e79rvcnsvn3gs0s8', 'seg_hkpykspcazj7kcxj', 'doc_xdppx9gkh79wdgq1', 'editorial', '2026-12-14 05:18:25.739635+00'),
	('top_e79rvcnsvn3gs0s8', 'seg_hxzg5pqmkjpz7852', 'doc_s6vcca1g9k1a5hh7', 'editorial', '2026-12-14 05:18:25.739635+00'),
	('top_e79rvcnsvn3gs0s8', 'seg_jz2v5h8ern436jxf', 'doc_25t0y373gv3qbttr', 'editorial', '2026-12-14 05:18:25.739635+00');
INSERT INTO public.topic_evidence VALUES
	('top_e79rvcnsvn3gs0s8', 'seg_w0ntepqz39xk08r4', 'doc_x1bym0n10r8zqck4', 'editorial', '2026-12-14 05:18:25.739635+00'),
	('top_e79rvcnsvn3gs0s8', 'seg_np9nvjtr7gp2cj3c', 'doc_xdppx9gkh79wdgq1', 'editorial', '2026-12-14 05:18:25.739635+00'),
	('top_e79rvcnsvn3gs0s8', 'seg_th4bedq1apfpaby1', 'doc_xdppx9gkh79wdgq1', 'editorial', '2026-12-14 05:18:25.739635+00'),
	('top_e79rvcnsvn3gs0s8', 'seg_f1v7psq7ffmz61aa', 'doc_25t0y373gv3qbttr', 'editorial', '2026-12-14 05:18:25.739635+00'),
	('top_e79rvcnsvn3gs0s8', 'seg_nsmq4kgvc3gz5gzq', 'doc_25t0y373gv3qbttr', 'editorial', '2026-12-14 05:18:25.739635+00'),
	('top_e79rvcnsvn3gs0s8', 'seg_ega22kmbqqhrrpv3', 'doc_x1bym0n10r8zqck4', 'editorial', '2026-12-14 05:18:25.739635+00'),
	('top_e79rvcnsvn3gs0s8', 'seg_wnk72ntc4ph1cyac', 'doc_x1bym0n10r8zqck4', 'editorial', '2026-12-14 05:18:25.739635+00'),
	('top_qyncfkrb67c21hrn', 'seg_5nvmz6hgn723ke10', 'doc_25t0y373gv3qbttr', 'editorial', '2026-12-14 05:18:28.619715+00'),
	('top_qyncfkrb67c21hrn', 'seg_cvafdjnvt6z81ej8', 'doc_xdppx9gkh79wdgq1', 'editorial', '2026-12-14 05:18:28.619715+00'),
	('top_qyncfkrb67c21hrn', 'seg_jz2v5h8ern436jxf', 'doc_25t0y373gv3qbttr', 'editorial', '2026-12-14 05:18:28.619715+00'),
	('top_qyncfkrb67c21hrn', 'seg_hkpykspcazj7kcxj', 'doc_xdppx9gkh79wdgq1', 'editorial', '2026-12-14 05:18:28.619715+00'),
	('top_qyncfkrb67c21hrn', 'seg_f1v7psq7ffmz61aa', 'doc_25t0y373gv3qbttr', 'editorial', '2026-12-14 05:18:28.619715+00'),
	('top_qyncfkrb67c21hrn', 'seg_nsmq4kgvc3gz5gzq', 'doc_25t0y373gv3qbttr', 'editorial', '2026-12-14 05:18:28.619715+00'),
	('top_qyncfkrb67c21hrn', 'seg_np9nvjtr7gp2cj3c', 'doc_xdppx9gkh79wdgq1', 'editorial', '2026-12-14 05:18:28.619715+00'),
	('top_qyncfkrb67c21hrn', 'seg_th4bedq1apfpaby1', 'doc_xdppx9gkh79wdgq1', 'editorial', '2026-12-14 05:18:28.619715+00');


--
-- Data for Name: topic_names; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.topic_names VALUES
	('top_65ms3shbf6h30gcj', '견인 유예시간', '견인유예시간', 'doc_d7a0rk85tpvdzgxz', '2026-12-14 05:14:26.713719+00'),
	('top_m6gzym5vz9q5jc4n', '물푸레길 거점 시범 주차구역', '물푸레길거점시범주차구역', 'doc_d7a0rk85tpvdzgxz', '2026-12-14 05:14:26.718245+00'),
	('top_m6gzym5vz9q5jc4n', 'GR-PILOT-07', 'grpilot07', 'doc_d7a0rk85tpvdzgxz', '2026-12-14 05:14:26.718696+00'),
	('top_4q42qpngcn3egex6', '공유 전동킥보드', '공유전동킥보드', 'doc_wczd37v135x5wbd3', '2026-12-14 05:14:27.783227+00'),
	('top_z0fakzkr9cwt34ky', '주차 금지구역', '주차금지구역', 'doc_wczd37v135x5wbd3', '2026-12-14 05:14:27.786045+00'),
	('top_65ms3shbf6h30gcj', '견인 유예시간', '견인유예시간', 'doc_wczd37v135x5wbd3', '2026-12-14 05:14:27.788002+00'),
	('top_kbr17vq5s5qmb4hn', '운영사', '운영사', 'doc_wczd37v135x5wbd3', '2026-12-14 05:14:27.789987+00'),
	('top_g2nredx4gjvny3bp', 'Quillon Mobility Co., Ltd.', 'quillonmobilitycoltd', 'doc_25t0y373gv3qbttr', '2026-12-14 05:14:28.38334+00'),
	('top_g2nredx4gjvny3bp', 'Quillon', 'quillon', 'doc_25t0y373gv3qbttr', '2026-12-14 05:14:28.383802+00'),
	('top_tz4gfqbx3yc6a9dg', 'RoveDock', 'rovedock', 'doc_25t0y373gv3qbttr', '2026-12-14 05:14:28.387181+00'),
	('top_8y1a65dm5cbcdsca', 'Garam City parking regulation', 'garamcityparkingregulation', 'doc_25t0y373gv3qbttr', '2026-12-14 05:14:28.390757+00'),
	('top_g2nredx4gjvny3bp', 'Quillon Mobility', 'quillonmobility', 'doc_xdppx9gkh79wdgq1', '2026-12-14 05:14:42.880698+00'),
	('top_9fns620cfgezg7bk', 'Garam City', 'garamcity', 'doc_xdppx9gkh79wdgq1', '2026-12-14 05:14:42.888412+00'),
	('top_65ms3shbf6h30gcj', '견인 유예시간', '견인유예시간', 'doc_t62wj06d0d03jrr3', '2026-12-14 05:14:43.702425+00'),
	('top_98rjwxxyxddqh1ef', '전용 주차구역', '전용주차구역', 'doc_t62wj06d0d03jrr3', '2026-12-14 05:14:43.710113+00'),
	('top_c87723b6ae04mj2n', '견인 대행업체', '견인대행업체', 'doc_t62wj06d0d03jrr3', '2026-12-14 05:14:43.717981+00'),
	('top_4hhdvc7fx9kbcs69', '퀼론모빌리티', '퀼론모빌리티', 'doc_6zwh6kga778cg85m', '2026-12-14 05:14:48.274569+00'),
	('top_tz4gfqbx3yc6a9dg', 'RoveDock', 'rovedock', 'doc_6zwh6kga778cg85m', '2026-12-14 05:14:48.276195+00'),
	('top_tz4gfqbx3yc6a9dg', 'RoveDock', 'rovedock', 'doc_bez6fy5a3944bp5f', '2026-12-14 05:14:59.620708+00'),
	('top_g2nredx4gjvny3bp', 'Quillon Mobility', 'quillonmobility', 'doc_x1bym0n10r8zqck4', '2026-12-14 05:15:01.06167+00'),
	('top_tz4gfqbx3yc6a9dg', 'RoveDock', 'rovedock', 'doc_x1bym0n10r8zqck4', '2026-12-14 05:15:01.066184+00'),
	('top_ddjkaqdr01kjsaft', '가람 도시 모빌리티 연구소', '가람도시모빌리티연구소', 'doc_jv9tx13jbjwsbka0', '2026-12-14 05:15:01.882893+00'),
	('top_ddjkaqdr01kjsaft', 'Garam Urban Mobility Lab', 'garamurbanmobilitylab', 'doc_jv9tx13jbjwsbka0', '2026-12-14 05:15:01.884474+00'),
	('top_4j83pe2q60pbc7zg', '가람시 공유 전동킥보드 주차 규정(초안)', '가람시공유전동킥보드주차규정초안', 'doc_jv9tx13jbjwsbka0', '2026-12-14 05:15:01.887476+00'),
	('top_4j83pe2q60pbc7zg', 'Draft Shared E-Scooter Parking Regulation', 'draftsharedescooterparkingregulation', 'doc_jv9tx13jbjwsbka0', '2026-12-14 05:15:01.887906+00'),
	('top_7wdfv0e39fmzhmgc', 'Rated Dock Interval (RDI)', 'rateddockintervalrdi', 'doc_27xn7gnkemfc8erj', '2026-12-14 05:15:09.693717+00'),
	('top_7wdfv0e39fmzhmgc', 'RDI', 'rdi', 'doc_27xn7gnkemfc8erj', '2026-12-14 05:15:09.694281+00'),
	('top_7rn5gykfsw54k084', 'Dock controller', 'dockcontroller', 'doc_27xn7gnkemfc8erj', '2026-12-14 05:15:09.700145+00'),
	('top_7b14c23fez5m2mnc', 'Return confirmation', 'returnconfirmation', 'doc_27xn7gnkemfc8erj', '2026-12-14 05:15:09.702905+00'),
	('top_d8ehsda1pzajd286', 'Bay', 'bay', 'doc_27xn7gnkemfc8erj', '2026-12-14 05:15:09.705722+00'),
	('top_tz4gfqbx3yc6a9dg', 'RoveDock', 'rovedock', 'doc_dbd6btdqyrcsvqwy', '2026-12-14 05:15:17.465155+00'),
	('top_9fns620cfgezg7bk', '가람시', '가람시', 'doc_dbd6btdqyrcsvqwy', '2026-12-14 05:15:17.468252+00'),
	('top_9fns620cfgezg7bk', 'Garam City', 'garamcity', 'doc_dbd6btdqyrcsvqwy', '2026-12-14 05:15:17.468768+00');


--
-- Data for Name: topic_relations; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.topic_relations VALUES
	('top_e79rvcnsvn3gs0s8', 'top_g2nredx4gjvny3bp', 'see_also'),
	('top_g2nredx4gjvny3bp', 'top_e79rvcnsvn3gs0s8', 'see_also'),
	('top_e79rvcnsvn3gs0s8', 'top_9fns620cfgezg7bk', 'see_also'),
	('top_9fns620cfgezg7bk', 'top_e79rvcnsvn3gs0s8', 'see_also'),
	('top_e79rvcnsvn3gs0s8', 'top_tz4gfqbx3yc6a9dg', 'see_also'),
	('top_tz4gfqbx3yc6a9dg', 'top_e79rvcnsvn3gs0s8', 'see_also'),
	('top_qyncfkrb67c21hrn', 'top_g2nredx4gjvny3bp', 'see_also'),
	('top_g2nredx4gjvny3bp', 'top_qyncfkrb67c21hrn', 'see_also');


--
-- Data for Name: topics; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.topics VALUES
	('top_yvgvrtyrhw0yxx88', 'concept', NULL, NULL, '은사시공원 임시 보관소', '은사시공원임시보관소', '견인된 공유 전동킥보드를 평일 오전 9시부터 오후 6시까지 찾을 수 있는 장소', 'active', NULL, false, '[]', '2026-12-14 05:20:48.427449+00', '2026-12-14 05:25:02.474125+00', 0, NULL, NULL),
	('top_65ms3shbf6h30gcj', 'concept', NULL, NULL, '견인 유예시간', '견인유예시간', '공유 전동킥보드가 불법 주차로 신고된 후 견인되기까지의 대기 시간이다.', 'active', NULL, false, '[]', '2026-12-14 05:14:26.711039+00', '2026-12-14 05:23:01.998501+00', 5, NULL, NULL),
	('top_1eyzrt2nqq6hk25t', 'doc', 'doc_hj6egzphyh7xjcq0', NULL, '하천 산책로 공유 전동킥보드 즉시 견인 구간 지정 공고', '하천산책로공유전동킥보드즉시견인구간지정공고', '', 'active', NULL, false, '[]', '2026-12-14 05:14:43.238573+00', '2026-12-14 05:14:52.389026+00', 0, NULL, NULL),
	('top_kbr17vq5s5qmb4hn', 'concept', NULL, NULL, '운영사', '운영사', '가람시 안에서 공유 전동킥보드를 빌려주는 사업자.', 'active', NULL, false, '[]', '2026-12-14 05:14:27.789626+00', '2026-12-14 05:16:28.08911+00', 1, NULL, NULL),
	('top_kc0mtm16jjc8xz9h', 'doc', 'doc_6zwh6kga778cg85m', NULL, '퀼론모빌리티: 투자의견 중립, 목표주가 39,000원', '퀼론모빌리티투자의견중립목표주가39000원', '', 'active', NULL, false, '[]', '2026-12-14 05:14:45.973819+00', '2026-12-14 05:14:58.144186+00', 0, NULL, NULL),
	('top_8y1a65dm5cbcdsca', 'concept', NULL, NULL, 'Garam City parking regulation', 'garamcityparkingregulation', '신고된 킥보드를 운영자에게 통보 후 50분이 지나면 견인할 수 있도록 하는 규정.', 'active', NULL, false, '[]', '2026-12-14 05:14:28.390367+00', '2026-12-14 05:16:28.600392+00', 1, NULL, NULL),
	('top_5ty4mzvmtkf84qf4', 'doc', 'doc_25t0y373gv3qbttr', NULL, 'Quillon Mobility: initiating coverage with Buy, target price KRW 48,000', 'quillonmobilityinitiatingcoveragewithbuytargetpricekrw48000', '', 'active', NULL, false, '[]', '2026-12-14 05:14:24.781512+00', '2026-12-14 05:14:39.681695+00', 0, NULL, NULL),
	('top_ntwv25ydewvw3hdb', 'doc', 'doc_d7a0rk85tpvdzgxz', NULL, '공유 전동킥보드 관리 실무회의 결과', '공유전동킥보드관리실무회의결과', '', 'active', NULL, false, '[]', '2026-12-14 05:14:23.220594+00', '2026-12-14 05:14:40.455622+00', 0, NULL, NULL),
	('top_rba8v5qz9f9jmeac', 'doc', 'doc_w40pbqv1pf3c5k58', NULL, '가람 모빌리티 소식 제1호', '가람모빌리티소식제1호', '', 'active', NULL, false, '[]', '2026-12-14 05:14:42.488504+00', '2026-12-14 05:18:00.624148+00', 0, NULL, NULL),
	('top_4hhdvc7fx9kbcs69', 'concept', NULL, NULL, '퀼론모빌리티', '퀼론모빌리티', '가상의 공유 전동킥보드 시장 1위 사업자로, 이 보고서의 분석 대상 기업이다.', 'active', NULL, false, '[]', '2026-12-14 05:14:48.274045+00', '2026-12-14 05:23:02.001114+00', 3, NULL, NULL),
	('top_m6gzym5vz9q5jc4n', 'concept', NULL, NULL, '물푸레길 거점 시범 주차구역', '물푸레길거점시범주차구역', '물푸레길 거점에 설치되는 시범 주차구역으로, 2026년 7월 1일부터 3개월간 운영된다.', 'active', NULL, false, '[]', '2026-12-14 05:14:26.717785+00', '2026-12-14 05:25:01.97381+00', 1, NULL, NULL),
	('top_98rjwxxyxddqh1ef', 'concept', NULL, NULL, '전용 주차구역', '전용주차구역', '구청장이 지하철역 출입구에서 50미터 안쪽에 둘 수 있는 공유 전동킥보드 전용 주차구역으로, 바르게 세운 기기는 견인하지 않는다.', 'active', NULL, false, '[]', '2026-12-14 05:14:43.709327+00', '2026-12-14 05:16:44.230585+00', 1, NULL, NULL),
	('top_spv7znnxq8v8jesc', 'doc', 'doc_xdppx9gkh79wdgq1', NULL, 'Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500', 'quillonmobilityforecastcutdowngradetoholdtargetpricekrw41500', '', 'active', NULL, false, '[]', '2026-12-14 05:14:40.940057+00', '2026-12-14 05:14:54.414702+00', 0, NULL, NULL),
	('top_yv58eas5xqfbnzk4', 'doc', 'doc_7kz8b5wtbpt56hs3', NULL, '가람 모빌리티 소식 제1호 정정 안내', '가람모빌리티소식제1호정정안내', '', 'active', NULL, false, '[]', '2026-12-14 05:14:48.256038+00', '2026-12-14 05:14:57.4281+00', 0, NULL, NULL),
	('top_c87723b6ae04mj2n', 'concept', NULL, NULL, '견인 대행업체', '견인대행업체', '동부구 관할 구역에서 공유 전동킥보드의 견인을 구청장이 지정하여 대행하는 업체로, 견인료는 1건에 25,000원이다.', 'active', NULL, false, '[]', '2026-12-14 05:14:43.717431+00', '2026-12-14 05:16:44.23393+00', 1, NULL, NULL),
	('top_9fns620cfgezg7bk', 'concept', NULL, NULL, 'Garam City', 'garamcity', '공유 전동킥보드 주차 규정을 개정한 도시로, 이 자료에서 규정 변경의 주체입니다.', 'active', NULL, false, '[]', '2026-12-14 05:14:42.887203+00', '2026-12-14 05:17:30.031631+00', 5, NULL, NULL),
	('top_g2nredx4gjvny3bp', 'concept', NULL, NULL, 'Quillon Mobility Co., Ltd.', 'quillonmobilitycoltd', 'Garam City에서 가장 큰 공유 전동킥보드 대여 서비스를 운영하는 회사.', 'active', NULL, false, '[]', '2026-12-14 05:14:28.382653+00', '2026-12-14 05:17:31.529808+00', 6, NULL, NULL),
	('top_z0fakzkr9cwt34ky', 'concept', NULL, NULL, '주차 금지구역', '주차금지구역', '제3조에 따라 정해진 구역으로, 횡단보도 앞뒤 3미터 이내, 버스정류장 승강장 앞뒤 5미터 이내, 점자블록 위와 지하철역 출입구 앞 3미터 이내 등이 포함된다.', 'active', NULL, false, '[]', '2026-12-14 05:14:27.78563+00', '2026-12-14 05:17:54.240777+00', 2, NULL, NULL),
	('top_wtsxgkb518qz6453', 'doc', 'doc_t62wj06d0d03jrr3', NULL, '가람시 동부구 공유 전동킥보드 주차 운영 세칙', '가람시동부구공유전동킥보드주차운영세칙', '', 'active', NULL, false, '[]', '2026-12-14 05:14:40.784978+00', '2026-12-14 05:17:55.610571+00', 0, NULL, NULL),
	('top_ytecmzq0yq5tdnpv', 'doc', 'doc_wczd37v135x5wbd3', NULL, '가람시 공유 전동킥보드 주차 관리 규정', '가람시공유전동킥보드주차관리규정', '', 'active', NULL, false, '[]', '2026-12-14 05:14:24.920562+00', '2026-12-14 05:18:10.438207+00', 0, NULL, NULL),
	('top_v6zk4ee2wbagvxaq', 'doc', 'doc_27xn7gnkemfc8erj', NULL, 'RoveDock RD-200 Docking Station Installation and Operation Manual', 'rovedockrd200dockingstationinstallationandoperationmanual', '', 'active', NULL, false, '[]', '2026-12-14 05:15:07.028901+00', '2026-12-14 05:20:39.390143+00', 0, NULL, NULL),
	('top_1y5642ne88n5jr2w', 'doc', 'doc_bez6fy5a3944bp5f', NULL, '가람 모빌리티 소식 제2호', '가람모빌리티소식제2호', '', 'active', NULL, false, '[]', '2026-12-14 05:14:57.16037+00', '2026-12-14 05:20:43.880749+00', 0, NULL, NULL),
	('top_9spespwr195mpvnx', 'concept', NULL, NULL, '은사시공원 시범구역', '은사시공원시범구역', '공유 전동킥보드 주차 견인 유예시간을 30분으로 줄여 시범 운영하는 구역', 'active', NULL, false, '[]', '2026-12-14 05:20:48.424383+00', '2026-12-14 05:25:02.467631+00', 0, NULL, NULL),
	('top_4j83pe2q60pbc7zg', 'concept', NULL, NULL, '가람시 공유 전동킥보드 주차 규정(초안)', '가람시공유전동킥보드주차규정초안', '가람시 교통정책과가 2026년 1월 발행한 공유 전동킥보드 주차에 관한 초안 규정으로, 횡단보도, 버스 정류장 플랫폼, 점자 블록, 역 출입구를 주차 금지 구역으로 지정한다.', 'active', NULL, false, '[]', '2026-12-14 05:15:01.88698+00', '2026-12-14 05:17:02.400942+00', 1, NULL, NULL),
	('top_t0nnqvec64apegtb', 'doc', 'doc_s97s779x4b3mngwf', NULL, '거치대 주변 공유 전동킥보드의 주차 준수', '거치대주변공유전동킥보드의주차준수', '', 'active', NULL, false, '[]', '2026-12-14 05:14:59.811089+00', '2026-12-14 05:15:16.109171+00', 0, NULL, NULL),
	('top_ddjkaqdr01kjsaft', 'concept', NULL, NULL, '가람 도시 모빌리티 연구소', '가람도시모빌리티연구소', '가람시의 도시 모빌리티 관련 연구를 수행하는 기관으로, 이 연구 노트를 발행했다.', 'active', NULL, false, '[]', '2026-12-14 05:15:01.882291+00', '2026-12-14 05:17:02.404035+00', 1, NULL, NULL),
	('top_d8ehsda1pzajd286', 'concept', NULL, NULL, 'Bay', 'bay', '도크의 주차 위치 하나로, 잠금 죠, 충전 접점 및 상태 표시등이 있으며 RD-200은 6개, RD-200X는 10개의 베이를 가집니다.', 'active', NULL, false, '[]', '2026-12-14 05:15:09.704866+00', '2026-12-14 05:17:26.808041+00', 2, NULL, NULL),
	('top_7rn5gykfsw54k084', 'concept', NULL, NULL, 'Dock controller', 'dockcontroller', '베이스 캐비닛 내부의 컴퓨터로, 베이의 잠금 및 해제, 충전 전환, 모바일 네트워크를 통한 운영 센터 보고를 담당합니다.', 'active', NULL, false, '[]', '2026-12-14 05:15:09.696763+00', '2026-12-14 05:17:11.480637+00', 1, NULL, NULL),
	('top_jp61czr290t3wq26', 'changes', 'doc_t62wj06d0d03jrr3', 'ver_2hrxfk0bv1qntnsx', '2026-11-16 제15호 개정', '20261116제15호개정', '', 'active', NULL, false, '[]', '2026-12-14 05:17:47.367196+00', '2026-12-14 05:17:56.825753+00', 0, NULL, NULL),
	('top_dsbtx9nfp83e9rfd', 'doc', 'doc_jv9tx13jbjwsbka0', NULL, 'Parking Compliance near E-Scooter Docks', 'parkingcompliancenearescooterdocks', '', 'active', NULL, false, '[]', '2026-12-14 05:14:59.496411+00', '2026-12-14 05:15:13.437731+00', 0, NULL, NULL),
	('top_06rwfg57j8993dnz', 'doc', 'doc_x1bym0n10r8zqck4', NULL, 'Quillon Mobility Operating Report, First Half 2026', 'quillonmobilityoperatingreportfirsthalf2026', '', 'active', NULL, false, '[]', '2026-12-14 05:14:57.926196+00', '2026-12-14 05:15:14.475968+00', 0, NULL, NULL),
	('top_rkyqhxdxdye07hpn', 'doc', 'doc_1sdzjw2j5gh2sxct', NULL, '구별 견인 대수, 보관료 수입, 평균 보관 일수 (2026년 분기별)', '구별견인대수보관료수입평균보관일수2026년분기별', '', 'active', NULL, false, '[]', '2026-12-14 05:15:10.754851+00', '2026-12-14 05:15:18.658832+00', 0, NULL, NULL),
	('top_eby7dbphhjem24h9', 'doc', 'doc_dbd6btdqyrcsvqwy', NULL, 'RoveDock launch in Garam City', 'rovedocklaunchingaramcity', '', 'active', NULL, false, '[]', '2026-12-14 05:15:14.156626+00', '2026-12-14 05:15:29.614467+00', 0, NULL, NULL),
	('top_7b14c23fez5m2mnc', 'concept', NULL, NULL, 'Return confirmation', 'returnconfirmation', '스쿠터가 베이에 잠겼을 때 도크가 보내는 메시지로, 이 메시지가 수신되어야만 대여가 종료됩니다.', 'active', NULL, false, '[]', '2026-12-14 05:15:09.702365+00', '2026-12-14 05:17:11.471709+00', 1, NULL, NULL),
	('top_7wdfv0e39fmzhmgc', 'concept', NULL, NULL, 'Rated Dock Interval (RDI)', 'rateddockintervalrdi', '스쿠터가 대여되지 않은 채 한 베이에 잠겨 있을 수 있는 최대 시간으로, 두 모델 모두 72시간이며 운영 센터에서 단축할 수 있지만 연장할 수 없습니다.', 'active', NULL, false, '[]', '2026-12-14 05:15:09.692961+00', '2026-12-14 05:17:11.483624+00', 1, NULL, NULL),
	('top_tz4gfqbx3yc6a9dg', 'concept', NULL, NULL, 'RoveDock', 'rovedock', '킥보드를 충전하고 인도에 방치되지 않도록 하는 도킹 스테이션.', 'active', NULL, false, '[]', '2026-12-14 05:14:28.38646+00', '2026-12-14 05:17:30.173857+00', 7, NULL, NULL),
	('top_y4yrty9gkcxbec7a', 'doc', 'doc_s6vcca1g9k1a5hh7', NULL, 'Quillon Mobility quarterly figures as of 30 June 2026', 'quillonmobilityquarterlyfiguresasof30june2026', '', 'active', NULL, false, '[]', '2026-12-14 05:15:01.641859+00', '2026-12-14 05:18:24.655688+00', 0, NULL, NULL),
	('top_pkbbzfwngnfkj4sf', 'changes', 'doc_wczd37v135x5wbd3', 'ver_zbkd5vx0fkf3sjwe', '2026-09-01 제117호 개정', '20260901제117호개정', '', 'active', NULL, false, '[]', '2026-12-14 05:17:48.173567+00', '2026-12-14 05:18:09.445032+00', 0, NULL, NULL),
	('top_qyncfkrb67c21hrn', 'synthesis', NULL, NULL, 'Quillon Mobility 증권사 전망 변화', 'quillonmobility증권사전망변화', 'Ninefold Research의 Quillon Mobility Co., Ltd.에 대한 FY2026 실적 전망과 목표주가, 등급이 2026년 4월에서 8월 사이에 어떻게 변했는지', 'active', NULL, false, '[]', '2026-12-14 05:18:28.585463+00', '2026-12-14 05:18:39.566637+00', 0, NULL, 'change_history'),
	('top_e79rvcnsvn3gs0s8', 'synthesis', NULL, NULL, 'Quillon Mobility 목표주가 및 실적 전망 변화', 'quillonmobility목표주가및실적전망변화', 'Ninefold Research의 Quillon Mobility에 대한 목표주가, 등급, 실적 전망이 2026년 4월과 8월 사이에 어떻게 달라졌는지, 그리고 회사 자체 실적과의 비교', 'active', NULL, false, '[]', '2026-12-14 05:18:25.665802+00', '2026-12-14 05:18:50.623345+00', 0, NULL, 'comparison'),
	('top_4q42qpngcn3egex6', 'concept', NULL, NULL, '공유 전동킥보드', '공유전동킥보드', '운영사가 무인 대여 방식으로 빌려주는 최고속도 시속 25킬로미터 이하의 전동킥보드.', 'active', NULL, false, '[]', '2026-12-14 05:14:27.782563+00', '2026-12-14 05:23:02.018096+00', 9, NULL, NULL);


--
-- Data for Name: users; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.users VALUES
	('usr_nx7ececfyccha2jx', 'admin', '관리자', '', 9, true, false, '2026-12-14 05:14:14.394294+00', NULL, NULL),
	('usr_2jv3qw7p6s96ag6w', 'demo-member', 'Demo member', '', 0, false, false, '2026-12-14 05:14:14.467767+00', NULL, NULL);


--
-- Data for Name: version_removed; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: version_segments; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.version_segments VALUES
	('ver_hrpxsx1szf9ndqp6', 0, 'seg_vq9rv4zdb31jys38', '머리', '머리말', '{}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_hrpxsx1szf9ndqp6', 1, 'seg_xz3j03ke14e5ydjd', '제1조', '제1조(목적)', '{}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_hrpxsx1szf9ndqp6', 2, 'seg_5f4w8hgvfjcfy865', '제2조', '제2조(정의)', '{}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_hrpxsx1szf9ndqp6', 3, 'seg_42f6n4mbs6rqnnp8', '제3조', '제3조(주차 금지구역)', '{}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_hrpxsx1szf9ndqp6', 4, 'seg_3pf56z153qd65214', '제4조', '제4조(운영사의 의무)', '{}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_hrpxsx1szf9ndqp6', 5, 'seg_9w9n8e0vcamexqzj', '제5조', '제5조(견인 유예시간)', '{}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_hrpxsx1szf9ndqp6', 6, 'seg_4jy27tzyjrm2wz0w', '제6조', '제6조(견인료와 보관료)', '{}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_hrpxsx1szf9ndqp6', 7, 'seg_116mpcc1ckw7wxay', '제7조', '제7조(기기의 반환)', '{}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_hrpxsx1szf9ndqp6', 8, 'seg_4q26jj4rysx4xkhm', '제8조', '제8조(신고의 처리)', '{}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_hrpxsx1szf9ndqp6', 9, 'seg_3q9agb1fn1x9g5ye', '제9조', '제9조(자료 제출)', '{}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_hrpxsx1szf9ndqp6', 10, 'seg_xyp9za7jje99wpsj', '부칙 1', '부칙 1', '{}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_hrpxsx1szf9ndqp6', 11, 'seg_eyf3130r93vfqte8', '별표 1', '[별표 1] 견인료와 보관료(제6조제1항 관련)', '{}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_d518kp6s9n86kecs', 0, 'seg_5nvmz6hgn723ke10', 'Quillon Mobility: initiating coverage with Buy, target price KRW 48,000#1', 'Quillon Mobility: initiating coverage with Buy, target price KRW 48,000', '{}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_d518kp6s9n86kecs', 1, 'seg_f1v7psq7ffmz61aa', 'Quillon Mobility: initiating coverage with Buy, target price KRW 48,000 > Summary#1', 'Summary', '{"Quillon Mobility: initiating coverage with Buy, target price KRW 48,000"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_d518kp6s9n86kecs', 2, 'seg_jz2v5h8ern436jxf', 'Quillon Mobility: initiating coverage with Buy, target price KRW 48,000 > Forecasts#1', 'Forecasts', '{"Quillon Mobility: initiating coverage with Buy, target price KRW 48,000"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_d518kp6s9n86kecs', 3, 'seg_ah3ccwvk5x66em9a', 'Quillon Mobility: initiating coverage with Buy, target price KRW 48,000 > Why Buy#1', 'Why Buy', '{"Quillon Mobility: initiating coverage with Buy, target price KRW 48,000"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_d518kp6s9n86kecs', 4, 'seg_nsmq4kgvc3gz5gzq', 'Quillon Mobility: initiating coverage with Buy, target price KRW 48,000 > Risks#1', 'Risks', '{"Quillon Mobility: initiating coverage with Buy, target price KRW 48,000"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_xrz0ffq7h4ecqep1', 0, 'seg_9gmshxsckmpjb1qd', '공유 전동킥보드 관리 실무회의 결과#1', '공유 전동킥보드 관리 실무회의 결과', '{}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_xrz0ffq7h4ecqep1', 1, 'seg_9tngq4k70rkhqjc2', '공유 전동킥보드 관리 실무회의 결과 > 1. 회의 개요#1', '1. 회의 개요', '{"공유 전동킥보드 관리 실무회의 결과"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_xrz0ffq7h4ecqep1', 2, 'seg_gvfc3nkd8h6bsebp', '공유 전동킥보드 관리 실무회의 결과 > 2. 안건#1', '2. 안건', '{"공유 전동킥보드 관리 실무회의 결과"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_xrz0ffq7h4ecqep1', 3, 'seg_1z7wc4h58p0dy4gc', '공유 전동킥보드 관리 실무회의 결과 > 3. 논의 내용#1', '3. 논의 내용', '{"공유 전동킥보드 관리 실무회의 결과"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_xrz0ffq7h4ecqep1', 4, 'seg_qaq6hygxa3abwdv3', '공유 전동킥보드 관리 실무회의 결과 > 4. 결정 사항#1', '4. 결정 사항', '{"공유 전동킥보드 관리 실무회의 결과"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_xrz0ffq7h4ecqep1', 5, 'seg_sj7mn5y9bpn9hvja', '공유 전동킥보드 관리 실무회의 결과 > 5. 후속 조치#1', '5. 후속 조치', '{"공유 전동킥보드 관리 실무회의 결과"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_rtgtaq9v79kwyhbr', 0, 'seg_jypcj5p8wxntyn78', '머리', '머리말', '{}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_rtgtaq9v79kwyhbr', 1, 'seg_wh4tsja2fnsyg30a', '제1조', '제1조(목적)', '{}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_rtgtaq9v79kwyhbr', 2, 'seg_gpjqsexhwv0ggdj2', '제2조', '제2조(적용 범위)', '{}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_rtgtaq9v79kwyhbr', 3, 'seg_chs0aeqwc5x464d8', '제3조', '제3조(견인 유예시간)', '{}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_rtgtaq9v79kwyhbr', 4, 'seg_z5yyk3bp0734n02h', '제4조', '제4조(전용 주차구역)', '{}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_rtgtaq9v79kwyhbr', 5, 'seg_71hpy1d4t0aqggwj', '제5조', '제5조(견인 대행)', '{}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_rtgtaq9v79kwyhbr', 6, 'seg_vw5b5ggtt3ef834a', '제6조', '제6조(신고의 처리)', '{}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_rtgtaq9v79kwyhbr', 7, 'seg_th89w3a7dq36w7ch', '부칙 1', '부칙 1', '{}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_2tg5jyn9323dajqj', 0, 'seg_cvafdjnvt6z81ej8', 'Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500#1', 'Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500', '{}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_2tg5jyn9323dajqj', 1, 'seg_np9nvjtr7gp2cj3c', 'Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500 > Summary#1', 'Summary', '{"Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_2tg5jyn9323dajqj', 2, 'seg_1htv0q8rs0myw5h6', 'Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500 > What changed#1', 'What changed', '{"Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_2tg5jyn9323dajqj', 3, 'seg_hkpykspcazj7kcxj', 'Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500 > Revised forecasts#1', 'Revised forecasts', '{"Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_2tg5jyn9323dajqj', 4, 'seg_th4bedq1apfpaby1', 'Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500 > Risks to our view#1', 'Risks to our view', '{"Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_dqfqm5ayft475fws', 0, 'seg_svr3brfcnvxx6fa8', '가람 모빌리티 소식 제1호#1', '가람 모빌리티 소식 제1호', '{}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_dqfqm5ayft475fws', 1, 'seg_340jw7medydxs34p', '가람 모빌리티 소식 제1호 > 공유 전동킥보드 주차 관리 규정 시행#1', '공유 전동킥보드 주차 관리 규정 시행', '{"가람 모빌리티 소식 제1호"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_dqfqm5ayft475fws', 2, 'seg_zyschq1gpbt82gra', '가람 모빌리티 소식 제1호 > 3월 견인 실적#1', '3월 견인 실적', '{"가람 모빌리티 소식 제1호"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_dqfqm5ayft475fws', 3, 'seg_pnwrht3qf7z59sye', '가람 모빌리티 소식 제1호 > 신고하는 방법#1', '신고하는 방법', '{"가람 모빌리티 소식 제1호"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_dqfqm5ayft475fws', 4, 'seg_zw8j6t0axp5qsbca', '가람 모빌리티 소식 제1호 > 다음 호 예고#1', '다음 호 예고', '{"가람 모빌리티 소식 제1호"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_bcm15be0vv3vepqc', 0, 'seg_f3bgt17z2728m5tt', '본문#1', '1쪽', '{}', 1, 1, NULL, 'added', NULL, NULL),
	('ver_bcm15be0vv3vepqc', 1, 'seg_61pzm36wav0h0zzt', '1. 지정 구간: 물빛천 산책로 (물빛교부터 새봄교까지 2.4킬로미터)#1', '1. 지정 구간: 물빛천 산책로 (물빛교부터 새봄교까지 2.4킬로미터)', '{}', 1, 1, NULL, 'added', NULL, NULL),
	('ver_bcm15be0vv3vepqc', 2, 'seg_44e3jczd5bfkq6jy', '2. 지정 일자: 2026년 7월 1일#1', '2. 지정 일자: 2026년 7월 1일', '{}', 1, 1, NULL, 'added', NULL, NULL),
	('ver_v0gg2zskx3tfzt9e', 0, 'seg_c78f6vm3mmshd001', '퀼론모빌리티: 투자의견 중립, 목표주가 39,000원#1', '퀼론모빌리티: 투자의견 중립, 목표주가 39,000원', '{}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_v0gg2zskx3tfzt9e', 1, 'seg_6chzdw5v7r7dgwhc', '퀼론모빌리티: 투자의견 중립, 목표주가 39,000원 > 요약#1', '요약', '{"퀼론모빌리티: 투자의견 중립, 목표주가 39,000원"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_v0gg2zskx3tfzt9e', 2, 'seg_s5wjwbvpeg6ded01', '퀼론모빌리티: 투자의견 중립, 목표주가 39,000원 > 실적 전망#1', '실적 전망', '{"퀼론모빌리티: 투자의견 중립, 목표주가 39,000원"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_v0gg2zskx3tfzt9e', 3, 'seg_dkrmak9qzff7a1x1', '퀼론모빌리티: 투자의견 중립, 목표주가 39,000원 > 판단 근거#1', '판단 근거', '{"퀼론모빌리티: 투자의견 중립, 목표주가 39,000원"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_v0gg2zskx3tfzt9e', 4, 'seg_9thwh8r7nrne2pv5', '퀼론모빌리티: 투자의견 중립, 목표주가 39,000원 > 위험 요인#1', '위험 요인', '{"퀼론모빌리티: 투자의견 중립, 목표주가 39,000원"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_pg8x2vax93xnp49z', 0, 'seg_x2dbktrnf4khrdad', '본문#1', '본문 1', '{}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_9zxm19ead9qazv9p', 0, 'seg_pwp312meq3hfrvzp', '가람 모빌리티 소식 제2호#1', '가람 모빌리티 소식 제2호', '{}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_9zxm19ead9qazv9p', 1, 'seg_20q64xk9zmvy35mj', '가람 모빌리티 소식 제2호 > 동부구 세칙 시행#1', '동부구 세칙 시행', '{"가람 모빌리티 소식 제2호"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_9zxm19ead9qazv9p', 2, 'seg_73pjhhswq19579p5', '가람 모빌리티 소식 제2호 > 물빛천 산책로 즉시 견인#1', '물빛천 산책로 즉시 견인', '{"가람 모빌리티 소식 제2호"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_9zxm19ead9qazv9p', 3, 'seg_qmzn0ht8d1bxqy7f', '가람 모빌리티 소식 제2호 > 2분기 견인 실적#1', '2분기 견인 실적', '{"가람 모빌리티 소식 제2호"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_9zxm19ead9qazv9p', 4, 'seg_wgy927ez2293eg56', '가람 모빌리티 소식 제2호 > 거치대 설치 계획#1', '거치대 설치 계획', '{"가람 모빌리티 소식 제2호"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_9zxm19ead9qazv9p', 5, 'seg_8bj8p0m9heqsxw81', '가람 모빌리티 소식 제2호 > 다음 호 예고#1', '다음 호 예고', '{"가람 모빌리티 소식 제2호"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_s25ategsea6jj4n5', 0, 'seg_ega22kmbqqhrrpv3', '본문#1', 'Quillon Mobility Operating Report, First Half 2026 (1쪽)', '{}', 1, 1, NULL, 'added', NULL, NULL),
	('ver_s25ategsea6jj4n5', 1, 'seg_w0ntepqz39xk08r4', '1. Results by district#1', '1. Results by district', '{}', 1, 1, NULL, 'added', NULL, NULL),
	('ver_s25ategsea6jj4n5', 2, 'seg_h4e64c3t1s41de6b', '2. Towing and storage#1', '2. Towing and storage', '{}', 1, 1, NULL, 'added', NULL, NULL),
	('ver_s25ategsea6jj4n5', 3, 'seg_wnk72ntc4ph1cyac', '3. Fleet and use#1', '3. Fleet and use', '{}', 2, 2, NULL, 'added', NULL, NULL),
	('ver_s25ategsea6jj4n5', 4, 'seg_f6sn3v2c8ezz1szt', '4. Outlook#1', '4. Outlook', '{}', 2, 2, NULL, 'added', NULL, NULL),
	('ver_v5ffjf621v8mkbbn', 0, 'seg_yy55wnfr2kt9j6t5', '본문#1', 'Parking Compliance near E-Scooter Docks (1쪽)', '{}', 1, 1, NULL, 'added', NULL, NULL),
	('ver_v5ffjf621v8mkbbn', 1, 'seg_t9va29t3wsd4jsyp', '1. Introduction#1', '1. Introduction', '{}', 1, 1, NULL, 'added', NULL, NULL),
	('ver_v5ffjf621v8mkbbn', 2, 'seg_6ktz82938s686rcs', '2. Data and method#1', '2. Data and method', '{}', 1, 1, NULL, 'added', NULL, NULL),
	('ver_v5ffjf621v8mkbbn', 3, 'seg_6a7b4kpm6sm566jv', '3. Results#1', '3. Results', '{}', 1, 1, NULL, 'added', NULL, NULL),
	('ver_v5ffjf621v8mkbbn', 4, 'seg_0ac4nne607y2b3gn', '4. Discussion#1', '4. Discussion', '{}', 2, 2, NULL, 'added', NULL, NULL),
	('ver_v5ffjf621v8mkbbn', 5, 'seg_c3kq5dg8js0tys5j', '5. Limitations#1', '5. Limitations', '{}', 2, 2, NULL, 'added', NULL, NULL),
	('ver_qf5y1y3r5hnjz937', 0, 'seg_2sg0f03d5aa3vh7x', '거치대 주변 공유 전동킥보드의 주차 준수#1', '거치대 주변 공유 전동킥보드의 주차 준수', '{}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_qf5y1y3r5hnjz937', 1, 'seg_8sswt7qv8t8k4f3w', '거치대 주변 공유 전동킥보드의 주차 준수 > 초록#1', '초록', '{"거치대 주변 공유 전동킥보드의 주차 준수"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_qf5y1y3r5hnjz937', 2, 'seg_ft17bz6tba9ch3jz', '거치대 주변 공유 전동킥보드의 주차 준수 > 1. 머리말#1', '1. 머리말', '{"거치대 주변 공유 전동킥보드의 주차 준수"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_qf5y1y3r5hnjz937', 3, 'seg_e68knmvrrrkkdqgz', '거치대 주변 공유 전동킥보드의 주차 준수 > 2. 자료와 방법#1', '2. 자료와 방법', '{"거치대 주변 공유 전동킥보드의 주차 준수"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_qf5y1y3r5hnjz937', 4, 'seg_fmynr9zg06qahmxt', '거치대 주변 공유 전동킥보드의 주차 준수 > 3. 결과#1', '3. 결과', '{"거치대 주변 공유 전동킥보드의 주차 준수"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_qf5y1y3r5hnjz937', 5, 'seg_yb598zsszr7frwnd', '거치대 주변 공유 전동킥보드의 주차 준수 > 4. 논의#1', '4. 논의', '{"거치대 주변 공유 전동킥보드의 주차 준수"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_qf5y1y3r5hnjz937', 6, 'seg_xrz7s6qfabvsabbc', '거치대 주변 공유 전동킥보드의 주차 준수 > 5. 한계#1', '5. 한계', '{"거치대 주변 공유 전동킥보드의 주차 준수"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_qf5y1y3r5hnjz937', 7, 'seg_wxpvpny7hf6xk72v', '거치대 주변 공유 전동킥보드의 주차 준수 > 참고문헌#1', '참고문헌', '{"거치대 주변 공유 전동킥보드의 주차 준수"}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 0, 'seg_6jgrdgfyh1xa9gyx', '본문#1', 'RoveDock RD-200 Docking Station (1쪽)', '{}', 1, 1, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 1, 'seg_bsf6km87wrrn8y6w', '1. About this manual#1', '1. About this manual', '{}', 2, 2, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 2, 'seg_9pfm4evg6ce7x9rd', '2. Definitions#1', '2. Definitions', '{}', 2, 2, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 3, 'seg_mrgcxccw6vr9v97g', '2. Definitions > 2.1 Bay#1', '2.1 Bay', '{"2. Definitions"}', 2, 2, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 4, 'seg_sfr2q9rx197f198f', '2. Definitions > 2.2 Rated Dock Interval (RDI)#1', '2.2 Rated Dock Interval (RDI)', '{"2. Definitions"}', 2, 2, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 5, 'seg_f12bzw976zege66n', '2. Definitions > 2.3 Dock controller#1', '2.3 Dock controller', '{"2. Definitions"}', 2, 2, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 6, 'seg_mpzas54z2etdnver', '2. Definitions > 2.4 Return confirmation#1', '2.4 Return confirmation', '{"2. Definitions"}', 2, 2, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 7, 'seg_n8bg3wp2w34f4kg0', '3. Safety#1', '3. Safety', '{}', 3, 3, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 8, 'seg_3q8fqak89rj0kdf2', '3. Safety > 3.1 Electrical safety#1', '3.1 Electrical safety', '{"3. Safety"}', 3, 3, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 9, 'seg_cyadsf3vhhkv33sf', '3. Safety > 3.2 Moving parts#1', '3.2 Moving parts', '{"3. Safety"}', 3, 3, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 10, 'seg_rc4bmwc8qnqzd2qr', '3. Safety > 3.3 Working in a public area#1', '3.3 Working in a public area', '{"3. Safety"}', 3, 3, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 11, 'seg_jbe1h1vf7f5gkx3y', '3. Safety > 3.4 Weather#1', '3.4 Weather', '{"3. Safety"}', 3, 3, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 12, 'seg_tp64nbfnc8t3kv25', '4. Technical specifications#1', '4. Technical specifications', '{}', 4, 4, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 13, 'seg_gdshhbrykdkf44tx', '5. Site requirements#1', '5. Site requirements', '{}', 5, 5, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 14, 'seg_1qkd25xvfbsf5akd', '5. Site requirements > 5.1 Footprint and clearance#1', '5.1 Footprint and clearance', '{"5. Site requirements"}', 5, 5, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 15, 'seg_3ssnemhmed7d0k44', '5. Site requirements > 5.2 Ground#1', '5.2 Ground', '{"5. Site requirements"}', 5, 5, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 16, 'seg_b7amz6ydnm3fkygv', '5. Site requirements > 5.3 Power supply#1', '5.3 Power supply', '{"5. Site requirements"}', 5, 5, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 17, 'seg_j5z9nh9dcfdg1v46', '5. Site requirements > 5.4 Mobile network#1', '5.4 Mobile network', '{"5. Site requirements"}', 6, 6, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 18, 'seg_24sy0ad07af2jnrq', '5. Site requirements > 5.5 Permits and local rules#1', '5.5 Permits and local rules', '{"5. Site requirements"}', 6, 6, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 19, 'seg_3g0zsehh4jhn1rss', '5. Site requirements > 5.6 Visibility#1', '5.6 Visibility', '{"5. Site requirements"}', 6, 6, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 20, 'seg_fwc4c13gh3k24a83', '6. Installation#1', '6. Installation', '{}', 7, 7, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 21, 'seg_5d6vgnx45qsckayv', '6. Installation > 6.1 Unpacking#1', '6.1 Unpacking', '{"6. Installation"}', 7, 7, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 22, 'seg_ykvt4tpr10ry0mwd', '6. Installation > 6.2 Anchoring#1', '6.2 Anchoring', '{"6. Installation"}', 7, 7, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 23, 'seg_fmmbav4jkkkzwfv9', '6. Installation > 6.3 Electrical connection#1', '6.3 Electrical connection', '{"6. Installation"}', 8, 8, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 24, 'seg_vytvm26zesq3qfr1', '6. Installation > 6.4 Mounting the canopy#1', '6.4 Mounting the canopy', '{"6. Installation"}', 8, 8, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 25, 'seg_7k0y0pvbybd4h2n6', '7. Commissioning#1', '7. Commissioning', '{}', 9, 9, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 26, 'seg_dx0m27spkgkqm81t', '7. Commissioning > 7.1 First power-on#1', '7.1 First power-on', '{"7. Commissioning"}', 9, 9, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 27, 'seg_ba7680kh96b8zjvt', '7. Commissioning > 7.2 Pairing with the operations centre#1', '7.2 Pairing with the operations centre', '{"7. Commissioning"}', 9, 9, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 28, 'seg_9vq45cv6tzew8982', '7. Commissioning > 7.3 Test return#1', '7.3 Test return', '{"7. Commissioning"}', 9, 9, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 29, 'seg_z770kbxkcetygxfq', '7. Commissioning > 7.4 Charging times#1', '7.4 Charging times', '{"7. Commissioning"}', 9, 9, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 30, 'seg_ejr79d9a3nz648fe', '8. Daily operation#1', '8. Daily operation', '{}', 10, 10, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 31, 'seg_jx2cd4p15g1p0v70', '8. Daily operation > 8.1 Returning a scooter#1', '8.1 Returning a scooter', '{"8. Daily operation"}', 10, 10, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 32, 'seg_kfcwkc0wa34fv6en', '8. Daily operation > 8.2 Releasing a scooter#1', '8.2 Releasing a scooter', '{"8. Daily operation"}', 10, 10, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 33, 'seg_33531mzkfg14107n', '8. Daily operation > 8.3 Charging while docked#1', '8.3 Charging while docked', '{"8. Daily operation"}', 10, 11, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 34, 'seg_q0awbbzm69b7xavp', '8. Daily operation > 8.5 Reports to the operations centre#1', '8.5 Reports to the operations centre', '{"8. Daily operation"}', 11, 11, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 35, 'seg_kx9my63bsx6yx0zg', '9. Maintenance#1', '9. Maintenance', '{}', 12, 12, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 36, 'seg_0cdmk3r5cgffaxdq', '9. Maintenance > 9.1 Weekly checks#1', '9.1 Weekly checks', '{"9. Maintenance"}', 12, 12, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 37, 'seg_az57v0ew71mjyst7', '9. Maintenance > 9.2 Quarterly service#1', '9.2 Quarterly service', '{"9. Maintenance"}', 12, 12, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 38, 'seg_a5z0vvwx8xeyxvpw', '9. Maintenance > 9.3 Abandoned scooters#1', '9.3 Abandoned scooters', '{"9. Maintenance"}', 13, 13, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 39, 'seg_ehs3hk1spec0zntv', '9. Maintenance > 9.4 Docks and towing#1', '9.4 Docks and towing', '{"9. Maintenance"}', 13, 13, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 40, 'seg_mczphp78d8azqc82', '10. Troubleshooting#1', '10. Troubleshooting', '{}', 14, 14, NULL, 'added', NULL, NULL),
	('ver_5f2kabd5j52a6tjw', 41, 'seg_816dr7wg6kfz6eyp', 'Appendix A. Error codes#1', 'Appendix A. Error codes', '{}', 14, 14, NULL, 'added', NULL, NULL),
	('ver_1vhwcv5eeg99kzt9', 0, 'seg_hxzg5pqmkjpz7852', 'Quarterly#1', 'Quarterly', '{}', 1, 1, NULL, 'added', NULL, NULL),
	('ver_0dgwjvpha6s1gmhr', 0, 'seg_sf2qptsvgdfqhsjv', 'RoveDock launch in Garam City#1', 'RoveDock launch in Garam City', '{}', 1, 1, NULL, 'added', NULL, NULL),
	('ver_0dgwjvpha6s1gmhr', 1, 'seg_bt7187dhb6rmsgey', 'Why docks#1', 'Why docks', '{}', 2, 2, NULL, 'added', NULL, NULL),
	('ver_0dgwjvpha6s1gmhr', 2, 'seg_ff1arbdzeadzx1r5', 'How RoveDock works#1', 'How RoveDock works', '{}', 3, 3, NULL, 'added', NULL, NULL),
	('ver_0dgwjvpha6s1gmhr', 3, 'seg_geysjbtdgmzyjz3x', '슬라이드 4#1', '슬라이드 4', '{}', 4, 4, NULL, 'added', NULL, NULL),
	('ver_0dgwjvpha6s1gmhr', 4, 'seg_zk2vwy2nafynqh8b', '그림:b70d0a8088ebed34', '슬라이드 4의 그림', '{"슬라이드 4"}', 4, 4, NULL, 'added', NULL, NULL),
	('ver_0dgwjvpha6s1gmhr', 5, 'seg_z7sd3wspctcdzdex', 'Rollout plan#1', 'Rollout plan', '{}', 5, 5, NULL, 'added', NULL, NULL),
	('ver_0dgwjvpha6s1gmhr', 6, 'seg_470k5pfgtqpphdex', 'Targets for the fourth quarter of 2026#1', 'Targets for the fourth quarter of 2026', '{}', 6, 6, NULL, 'added', NULL, NULL),
	('ver_0dgwjvpha6s1gmhr', 7, 'seg_0qr5hhvk40dwhy8f', 'Questions#1', 'Questions', '{}', 7, 7, NULL, 'added', NULL, NULL),
	('ver_xhgxz6t48r9ykemv', 0, 'seg_vz4ezz3b4y9vp2qz', '본문#1', '본문 1', '{}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_zbkd5vx0fkf3sjwe', 0, 'seg_gwvzz4x8ebag13vk', '머리', '머리말', '{}', NULL, NULL, 'seg_vq9rv4zdb31jys38', 'modified', 0.8700565, NULL),
	('ver_zbkd5vx0fkf3sjwe', 1, 'seg_xz3j03ke14e5ydjd', '제1조', '제1조(목적)', '{}', NULL, NULL, NULL, 'same', 1, NULL),
	('ver_zbkd5vx0fkf3sjwe', 2, 'seg_5f4w8hgvfjcfy865', '제2조', '제2조(정의)', '{}', NULL, NULL, NULL, 'same', 1, NULL),
	('ver_zbkd5vx0fkf3sjwe', 3, 'seg_42f6n4mbs6rqnnp8', '제3조', '제3조(주차 금지구역)', '{}', NULL, NULL, NULL, 'same', 1, NULL),
	('ver_zbkd5vx0fkf3sjwe', 4, 'seg_3pf56z153qd65214', '제4조', '제4조(운영사의 의무)', '{}', NULL, NULL, NULL, 'same', 1, NULL),
	('ver_zbkd5vx0fkf3sjwe', 5, 'seg_41tsmq3nhsbdfw5v', '제5조', '제5조(견인 유예시간)', '{}', NULL, NULL, 'seg_9w9n8e0vcamexqzj', 'modified', 0.9745763, NULL),
	('ver_zbkd5vx0fkf3sjwe', 6, 'seg_4jy27tzyjrm2wz0w', '제6조', '제6조(견인료와 보관료)', '{}', NULL, NULL, NULL, 'same', 1, NULL),
	('ver_zbkd5vx0fkf3sjwe', 7, 'seg_116mpcc1ckw7wxay', '제7조', '제7조(기기의 반환)', '{}', NULL, NULL, NULL, 'same', 1, NULL),
	('ver_zbkd5vx0fkf3sjwe', 8, 'seg_5pjnh4eacmmp8pdp', '제8조', '제8조(신고의 처리)', '{}', NULL, NULL, 'seg_4q26jj4rysx4xkhm', 'modified', 0.9347826, NULL),
	('ver_zbkd5vx0fkf3sjwe', 9, 'seg_3q9agb1fn1x9g5ye', '제9조', '제9조(자료 제출)', '{}', NULL, NULL, NULL, 'same', 1, NULL),
	('ver_zbkd5vx0fkf3sjwe', 10, 'seg_xyp9za7jje99wpsj', '부칙 1', '부칙 1', '{}', NULL, NULL, NULL, 'same', 1, NULL),
	('ver_zbkd5vx0fkf3sjwe', 11, 'seg_5qvvwwcc3qw5564j', '부칙 2', '부칙 <제117호, 2026. 9. 1.>', '{}', NULL, NULL, NULL, 'added', NULL, NULL),
	('ver_zbkd5vx0fkf3sjwe', 12, 'seg_a1qtgqyecq0cqgzk', '별표 1', '[별표 1] 견인료와 보관료(제6조제1항 관련)', '{}', NULL, NULL, 'seg_eyf3130r93vfqte8', 'modified', 0.972973, NULL),
	('ver_2hrxfk0bv1qntnsx', 0, 'seg_fafadhk391bkjqmt', '머리', '머리말', '{}', NULL, NULL, 'seg_jypcj5p8wxntyn78', 'modified', 0.8743719, NULL),
	('ver_2hrxfk0bv1qntnsx', 1, 'seg_wh4tsja2fnsyg30a', '제1조', '제1조(목적)', '{}', NULL, NULL, NULL, 'same', 1, NULL),
	('ver_2hrxfk0bv1qntnsx', 2, 'seg_gpjqsexhwv0ggdj2', '제2조', '제2조(적용 범위)', '{}', NULL, NULL, NULL, 'same', 1, NULL),
	('ver_2hrxfk0bv1qntnsx', 3, 'seg_6kvvtdvzhwt8hng5', '제3조', '제3조(견인 유예시간)', '{}', NULL, NULL, 'seg_chs0aeqwc5x464d8', 'modified', 0.921466, NULL),
	('ver_2hrxfk0bv1qntnsx', 4, 'seg_z5yyk3bp0734n02h', '제4조', '제4조(전용 주차구역)', '{}', NULL, NULL, NULL, 'same', 1, NULL),
	('ver_2hrxfk0bv1qntnsx', 5, 'seg_71hpy1d4t0aqggwj', '제5조', '제5조(견인 대행)', '{}', NULL, NULL, NULL, 'same', 1, NULL),
	('ver_2hrxfk0bv1qntnsx', 6, 'seg_b3czam4ynhvs13eq', '제6조', '제6조(신고의 처리)', '{}', NULL, NULL, 'seg_vw5b5ggtt3ef834a', 'modified', 0.84615386, NULL),
	('ver_2hrxfk0bv1qntnsx', 7, 'seg_th89w3a7dq36w7ch', '부칙 1', '부칙 1', '{}', NULL, NULL, NULL, 'same', 1, NULL),
	('ver_2hrxfk0bv1qntnsx', 8, 'seg_bryhttdmghn6kerc', '부칙 2', '부칙 <제15호, 2026. 11. 16.>', '{}', NULL, NULL, NULL, 'added', NULL, NULL);


--
-- Name: access_changes_id_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.access_changes_id_seq', 2, true);


--
-- Name: agent_events_id_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.agent_events_id_seq', 1, false);


--
-- Name: agent_memory_id_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.agent_memory_id_seq', 1, false);


--
-- Name: click_log_id_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.click_log_id_seq', 2, true);


--
-- Name: editor_profile_history_id_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.editor_profile_history_id_seq', 16, true);


--
-- Name: events_id_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.events_id_seq', 73, true);


--
-- Name: llm_calls_id_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.llm_calls_id_seq', 341, true);


--
-- Name: plan_decisions_id_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.plan_decisions_id_seq', 32, true);


--
-- Name: search_log_id_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.search_log_id_seq', 74, true);


--
-- Name: settings_changes_id_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.settings_changes_id_seq', 2, true);


--
-- Name: tasks_id_seq; Type: SEQUENCE SET; Schema: public; Owner: -
--

SELECT pg_catalog.setval('public.tasks_id_seq', 203, true);


--
-- Name: access_changes access_changes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.access_changes
    ADD CONSTRAINT access_changes_pkey PRIMARY KEY (id);


--
-- Name: agent_events agent_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_events
    ADD CONSTRAINT agent_events_pkey PRIMARY KEY (id);


--
-- Name: agent_memory agent_memory_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_memory
    ADD CONSTRAINT agent_memory_pkey PRIMARY KEY (id);


--
-- Name: agent_trials agent_trials_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_trials
    ADD CONSTRAINT agent_trials_pkey PRIMARY KEY (id);


--
-- Name: agents agents_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agents
    ADD CONSTRAINT agents_pkey PRIMARY KEY (id);


--
-- Name: agents agents_seat_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agents
    ADD CONSTRAINT agents_seat_key UNIQUE (seat);


--
-- Name: article_names article_names_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.article_names
    ADD CONSTRAINT article_names_pkey PRIMARY KEY (article_id, norm);


--
-- Name: articles articles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.articles
    ADD CONSTRAINT articles_pkey PRIMARY KEY (id);


--
-- Name: articles articles_topic_id_variant_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.articles
    ADD CONSTRAINT articles_topic_id_variant_key_key UNIQUE (topic_id, variant_key);


--
-- Name: audiences audiences_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audiences
    ADD CONSTRAINT audiences_key_key UNIQUE (key);


--
-- Name: audiences audiences_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audiences
    ADD CONSTRAINT audiences_pkey PRIMARY KEY (id);


--
-- Name: citations citations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.citations
    ADD CONSTRAINT citations_pkey PRIMARY KEY (revision_id, segment_id);


--
-- Name: claim_support claim_support_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.claim_support
    ADD CONSTRAINT claim_support_pkey PRIMARY KEY (claim_key, segment_id);


--
-- Name: click_log click_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.click_log
    ADD CONSTRAINT click_log_pkey PRIMARY KEY (id);


--
-- Name: collections collections_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.collections
    ADD CONSTRAINT collections_name_key UNIQUE (name);


--
-- Name: collections collections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.collections
    ADD CONSTRAINT collections_pkey PRIMARY KEY (id);


--
-- Name: concept_twins concept_twins_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.concept_twins
    ADD CONSTRAINT concept_twins_pkey PRIMARY KEY (a_id, b_id);


--
-- Name: coverage_history coverage_history_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coverage_history
    ADD CONSTRAINT coverage_history_pkey PRIMARY KEY (day);


--
-- Name: demand_terms demand_terms_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.demand_terms
    ADD CONSTRAINT demand_terms_pkey PRIMARY KEY (q_norm);


--
-- Name: disagreement_reviews disagreement_reviews_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.disagreement_reviews
    ADD CONSTRAINT disagreement_reviews_pkey PRIMARY KEY (key);


--
-- Name: discovery_rounds discovery_rounds_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.discovery_rounds
    ADD CONSTRAINT discovery_rounds_pkey PRIMARY KEY (id);


--
-- Name: discovery_seeds discovery_seeds_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.discovery_seeds
    ADD CONSTRAINT discovery_seeds_pkey PRIMARY KEY (seed, start);


--
-- Name: document_coverage document_coverage_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_coverage
    ADD CONSTRAINT document_coverage_pkey PRIMARY KEY (document_id);


--
-- Name: document_memos document_memos_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_memos
    ADD CONSTRAINT document_memos_pkey PRIMARY KEY (version_id);


--
-- Name: document_overrides document_overrides_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_overrides
    ADD CONSTRAINT document_overrides_pkey PRIMARY KEY (document_id, field);


--
-- Name: document_profiles document_profiles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_profiles
    ADD CONSTRAINT document_profiles_pkey PRIMARY KEY (version_id);


--
-- Name: document_relations document_relations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_relations
    ADD CONSTRAINT document_relations_pkey PRIMARY KEY (id);


--
-- Name: document_usage_counted document_usage_counted_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_usage_counted
    ADD CONSTRAINT document_usage_counted_pkey PRIMARY KEY (days);


--
-- Name: document_usage document_usage_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_usage
    ADD CONSTRAINT document_usage_pkey PRIMARY KEY (days, document_id);


--
-- Name: document_versions document_versions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_versions
    ADD CONSTRAINT document_versions_pkey PRIMARY KEY (id);


--
-- Name: documents documents_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_pkey PRIMARY KEY (id);


--
-- Name: editor_profile_history editor_profile_history_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.editor_profile_history
    ADD CONSTRAINT editor_profile_history_pkey PRIMARY KEY (id);


--
-- Name: editor_profiles editor_profiles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.editor_profiles
    ADD CONSTRAINT editor_profiles_pkey PRIMARY KEY (id);


--
-- Name: editorial_decisions editorial_decisions_fingerprint_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.editorial_decisions
    ADD CONSTRAINT editorial_decisions_fingerprint_key UNIQUE (fingerprint);


--
-- Name: editorial_decisions editorial_decisions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.editorial_decisions
    ADD CONSTRAINT editorial_decisions_pkey PRIMARY KEY (id);


--
-- Name: embedding_cache embedding_cache_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.embedding_cache
    ADD CONSTRAINT embedding_cache_pkey PRIMARY KEY (hash);


--
-- Name: events events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_pkey PRIMARY KEY (id);


--
-- Name: group_members group_members_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.group_members
    ADD CONSTRAINT group_members_pkey PRIMARY KEY (group_id, user_id);


--
-- Name: groups groups_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.groups
    ADD CONSTRAINT groups_key_key UNIQUE (key);


--
-- Name: groups groups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.groups
    ADD CONSTRAINT groups_pkey PRIMARY KEY (id);


--
-- Name: job_state job_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.job_state
    ADD CONSTRAINT job_state_pkey PRIMARY KEY (name);


--
-- Name: links links_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.links
    ADD CONSTRAINT links_pkey PRIMARY KEY (from_article_id, target_norm);


--
-- Name: llm_calls llm_calls_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.llm_calls
    ADD CONSTRAINT llm_calls_pkey PRIMARY KEY (id);


--
-- Name: media media_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.media
    ADD CONSTRAINT media_pkey PRIMARY KEY (id);


--
-- Name: mention_judgements mention_judgements_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mention_judgements
    ADD CONSTRAINT mention_judgements_pkey PRIMARY KEY (topic_id, segment_id, input_hash);


--
-- Name: oidc_logins oidc_logins_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oidc_logins
    ADD CONSTRAINT oidc_logins_pkey PRIMARY KEY (id);


--
-- Name: passage_quality passage_quality_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.passage_quality
    ADD CONSTRAINT passage_quality_pkey PRIMARY KEY (version_id, ordinal);


--
-- Name: passage_successors passage_successors_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.passage_successors
    ADD CONSTRAINT passage_successors_pkey PRIMARY KEY (segment_id);


--
-- Name: pins pins_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pins
    ADD CONSTRAINT pins_pkey PRIMARY KEY (id);


--
-- Name: plan_decisions plan_decisions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.plan_decisions
    ADD CONSTRAINT plan_decisions_pkey PRIMARY KEY (id);


--
-- Name: popularity popularity_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.popularity
    ADD CONSTRAINT popularity_pkey PRIMARY KEY (subject_type, subject_id);


--
-- Name: profile_spend_hourly profile_spend_hourly_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profile_spend_hourly
    ADD CONSTRAINT profile_spend_hourly_pkey PRIMARY KEY (profile_id, hour);


--
-- Name: proposal_reviews proposal_reviews_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.proposal_reviews
    ADD CONSTRAINT proposal_reviews_pkey PRIMARY KEY (id);


--
-- Name: proposals proposals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.proposals
    ADD CONSTRAINT proposals_pkey PRIMARY KEY (id);


--
-- Name: query_clicks query_clicks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.query_clicks
    ADD CONSTRAINT query_clicks_pkey PRIMARY KEY (q_norm, subject_type, subject_id);


--
-- Name: relation_judgements relation_judgements_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.relation_judgements
    ADD CONSTRAINT relation_judgements_pkey PRIMARY KEY (pair_key, input_hash);


--
-- Name: removed_files removed_files_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.removed_files
    ADD CONSTRAINT removed_files_pkey PRIMARY KEY (collection_id, sha256);


--
-- Name: revisions revisions_article_id_seq_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.revisions
    ADD CONSTRAINT revisions_article_id_seq_key UNIQUE (article_id, seq);


--
-- Name: revisions revisions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.revisions
    ADD CONSTRAINT revisions_pkey PRIMARY KEY (id);


--
-- Name: schema_migrations schema_migrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.schema_migrations
    ADD CONSTRAINT schema_migrations_pkey PRIMARY KEY (name);


--
-- Name: search_log search_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.search_log
    ADD CONSTRAINT search_log_pkey PRIMARY KEY (id);


--
-- Name: section_locks section_locks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.section_locks
    ADD CONSTRAINT section_locks_pkey PRIMARY KEY (article_id, key);


--
-- Name: segments segments_document_id_norm_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.segments
    ADD CONSTRAINT segments_document_id_norm_hash_key UNIQUE (document_id, norm_hash);


--
-- Name: segments segments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.segments
    ADD CONSTRAINT segments_pkey PRIMARY KEY (id);


--
-- Name: sessions sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_pkey PRIMARY KEY (id);


--
-- Name: settings_changes settings_changes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.settings_changes
    ADD CONSTRAINT settings_changes_pkey PRIMARY KEY (id);


--
-- Name: settings settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.settings
    ADD CONSTRAINT settings_pkey PRIMARY KEY (key);


--
-- Name: spend_hourly spend_hourly_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.spend_hourly
    ADD CONSTRAINT spend_hourly_pkey PRIMARY KEY (hour);


--
-- Name: task_totals task_totals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.task_totals
    ADD CONSTRAINT task_totals_pkey PRIMARY KEY (kind);


--
-- Name: tasks tasks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tasks
    ADD CONSTRAINT tasks_pkey PRIMARY KEY (id);


--
-- Name: topic_evidence topic_evidence_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.topic_evidence
    ADD CONSTRAINT topic_evidence_pkey PRIMARY KEY (topic_id, segment_id);


--
-- Name: topic_names topic_names_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.topic_names
    ADD CONSTRAINT topic_names_pkey PRIMARY KEY (topic_id, norm, document_id);


--
-- Name: topic_relations topic_relations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.topic_relations
    ADD CONSTRAINT topic_relations_pkey PRIMARY KEY (topic_id, related_id, relation);


--
-- Name: topics topics_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.topics
    ADD CONSTRAINT topics_pkey PRIMARY KEY (id);


--
-- Name: usage_daily usage_daily_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.usage_daily
    ADD CONSTRAINT usage_daily_pkey PRIMARY KEY (subject_type, subject_id, kind, day);


--
-- Name: users users_login_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_login_key UNIQUE (login);


--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);


--
-- Name: version_drafts version_drafts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.version_drafts
    ADD CONSTRAINT version_drafts_pkey PRIMARY KEY (version_id);


--
-- Name: version_removed version_removed_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.version_removed
    ADD CONSTRAINT version_removed_pkey PRIMARY KEY (version_id, segment_id);


--
-- Name: version_segments version_segments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.version_segments
    ADD CONSTRAINT version_segments_pkey PRIMARY KEY (version_id, ordinal);


--
-- Name: visit_salts visit_salts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.visit_salts
    ADD CONSTRAINT visit_salts_pkey PRIMARY KEY (day);


--
-- Name: visits_seen visits_seen_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.visits_seen
    ADD CONSTRAINT visits_seen_pkey PRIMARY KEY (day, key, visitor);


--
-- Name: web_host_leases web_host_leases_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_host_leases
    ADD CONSTRAINT web_host_leases_pkey PRIMARY KEY (host, page_id);


--
-- Name: web_hosts web_hosts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_hosts
    ADD CONSTRAINT web_hosts_pkey PRIMARY KEY (host);


--
-- Name: web_pages web_pages_collection_id_url_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_pages
    ADD CONSTRAINT web_pages_collection_id_url_key UNIQUE (collection_id, url);


--
-- Name: web_pages web_pages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_pages
    ADD CONSTRAINT web_pages_pkey PRIMARY KEY (id);


--
-- Name: web_robots web_robots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_robots
    ADD CONSTRAINT web_robots_pkey PRIMARY KEY (origin);


--
-- Name: web_sources web_sources_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_sources
    ADD CONSTRAINT web_sources_pkey PRIMARY KEY (id);


--
-- Name: worker_beats worker_beats_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.worker_beats
    ADD CONSTRAINT worker_beats_pkey PRIMARY KEY (worker);


--
-- Name: access_changes_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX access_changes_at ON public.access_changes USING btree (at DESC, id DESC);


--
-- Name: access_changes_own; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX access_changes_own ON public.access_changes USING btree (at DESC) WHERE own;


--
-- Name: access_changes_subject; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX access_changes_subject ON public.access_changes USING btree (subject_type, subject_id, at DESC);


--
-- Name: agent_events_agent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX agent_events_agent ON public.agent_events USING btree (agent_id, at DESC);


--
-- Name: agent_memory_profile; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX agent_memory_profile ON public.agent_memory USING btree (profile_id, kind, id DESC);


--
-- Name: agent_memory_recheck; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX agent_memory_recheck ON public.agent_memory USING gin (document_ids) WHERE ((kind = 'recheck'::text) AND (resolved_at IS NULL));


--
-- Name: agent_memory_topic; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX agent_memory_topic ON public.agent_memory USING btree (topic_id, kind) WHERE (topic_id IS NOT NULL);


--
-- Name: agent_trials_recent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX agent_trials_recent ON public.agent_trials USING btree (created_at DESC);


--
-- Name: agents_name_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX agents_name_key ON public.agents USING btree (lower(name));


--
-- Name: article_names_norm; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX article_names_norm ON public.article_names USING btree (norm);


--
-- Name: articles_ai_mode; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX articles_ai_mode ON public.articles USING btree (ai_mode) WHERE (ai_mode IS NOT NULL);


--
-- Name: articles_current_revision; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX articles_current_revision ON public.articles USING btree (current_revision_id) WHERE (current_revision_id IS NOT NULL);


--
-- Name: articles_inlinks; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX articles_inlinks ON public.articles USING btree (inlinks DESC, updated_at DESC);


--
-- Name: articles_title_norm; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX articles_title_norm ON public.articles USING btree (title_norm);


--
-- Name: articles_updated; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX articles_updated ON public.articles USING btree (updated_at);


--
-- Name: citations_segment; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX citations_segment ON public.citations USING btree (segment_id);


--
-- Name: claim_support_segment; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX claim_support_segment ON public.claim_support USING btree (segment_id);


--
-- Name: concept_twins_waiting; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX concept_twins_waiting ON public.concept_twins USING btree (created_at DESC) WHERE (status = 'suggested'::text);


--
-- Name: discovery_rounds_recent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX discovery_rounds_recent ON public.discovery_rounds USING btree (started_at DESC);


--
-- Name: document_coverage_share; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX document_coverage_share ON public.document_coverage USING btree ((((carried)::double precision / (NULLIF(lines, 0))::double precision))) WHERE (NOT stale);


--
-- Name: document_coverage_stale; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX document_coverage_stale ON public.document_coverage USING btree (document_id) WHERE stale;


--
-- Name: document_memos_document; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX document_memos_document ON public.document_memos USING btree (document_id);


--
-- Name: document_profiles_terms; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX document_profiles_terms ON public.document_profiles USING gin (terms);


--
-- Name: document_relations_from; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX document_relations_from ON public.document_relations USING btree (from_document_id);


--
-- Name: document_relations_pair; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX document_relations_pair ON public.document_relations USING btree (LEAST(from_document_id, to_document_id), GREATEST(from_document_id, to_document_id));


--
-- Name: document_relations_to; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX document_relations_to ON public.document_relations USING btree (to_document_id);


--
-- Name: document_relations_uncertain; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX document_relations_uncertain ON public.document_relations USING btree (updated_at DESC) WHERE (status = 'uncertain'::text);


--
-- Name: document_versions_collection_sha; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX document_versions_collection_sha ON public.document_versions USING btree (collection_id, sha256) WHERE ((intake ->> 'same_as'::text) IS NULL);


--
-- Name: document_versions_doc; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX document_versions_doc ON public.document_versions USING btree (document_id, version_seq);


--
-- Name: document_versions_extraction_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX document_versions_extraction_status ON public.document_versions USING btree (((extraction ->> 'status'::text))) WHERE ((extraction IS NOT NULL) AND ((extraction ->> 'status'::text) <> 'ok'::text));


--
-- Name: document_versions_sha; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX document_versions_sha ON public.document_versions USING btree (collection_id, sha256);


--
-- Name: documents_title_norm; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX documents_title_norm ON public.documents USING btree (collection_id, title_norm);


--
-- Name: editor_profile_history_profile; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX editor_profile_history_profile ON public.editor_profile_history USING btree (profile_id, id DESC);


--
-- Name: editor_profiles_default; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX editor_profiles_default ON public.editor_profiles USING btree (is_default) WHERE is_default;


--
-- Name: editor_profiles_name; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX editor_profiles_name ON public.editor_profiles USING btree (lower(name)) WHERE (status <> 'archived'::text);


--
-- Name: editorial_decisions_candidate; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX editorial_decisions_candidate ON public.editorial_decisions USING btree (candidate_key, created_at DESC);


--
-- Name: editorial_decisions_documents; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX editorial_decisions_documents ON public.editorial_decisions USING gin (documents);


--
-- Name: editorial_decisions_recent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX editorial_decisions_recent ON public.editorial_decisions USING btree (created_at DESC);


--
-- Name: editorial_decisions_targets; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX editorial_decisions_targets ON public.editorial_decisions USING gin (targets);


--
-- Name: editorial_decisions_topic; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX editorial_decisions_topic ON public.editorial_decisions USING btree (topic_id) WHERE (topic_id IS NOT NULL);


--
-- Name: events_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX events_at ON public.events USING btree (at DESC);


--
-- Name: events_changes; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX events_changes ON public.events USING btree (id) WHERE (kind <> 'article.created'::text);


--
-- Name: events_documents; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX events_documents ON public.events USING btree (id) WHERE (subject_type = 'document'::text);


--
-- Name: events_people; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX events_people ON public.events USING btree (id) WHERE (actor ~~ 'user:%'::text);


--
-- Name: group_members_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX group_members_user ON public.group_members USING btree (user_id);


--
-- Name: links_target; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX links_target ON public.links USING btree (target_norm);


--
-- Name: links_to_topic; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX links_to_topic ON public.links USING btree (to_topic_id);


--
-- Name: llm_calls_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX llm_calls_created ON public.llm_calls USING btree (created_at);


--
-- Name: llm_calls_profile; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX llm_calls_profile ON public.llm_calls USING btree (profile_id, created_at) WHERE (profile_id IS NOT NULL);


--
-- Name: llm_calls_task; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX llm_calls_task ON public.llm_calls USING btree (task_id) WHERE (task_id IS NOT NULL);


--
-- Name: oidc_logins_expiry; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX oidc_logins_expiry ON public.oidc_logins USING btree (expires_at);


--
-- Name: passage_quality_flags; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX passage_quality_flags ON public.passage_quality USING gin (flags);


--
-- Name: passage_successors_successor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX passage_successors_successor ON public.passage_successors USING btree (successor_id);


--
-- Name: pins_topic; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX pins_topic ON public.pins USING btree (topic_id) WHERE (status = 'active'::text);


--
-- Name: plan_decisions_document; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX plan_decisions_document ON public.plan_decisions USING btree (document_id, created_at DESC);


--
-- Name: popularity_top; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX popularity_top ON public.popularity USING btree (subject_type, weight DESC);


--
-- Name: proposal_reviews_proposal; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX proposal_reviews_proposal ON public.proposal_reviews USING btree (proposal_id, round);


--
-- Name: proposal_reviews_reviewer; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX proposal_reviews_reviewer ON public.proposal_reviews USING btree (reviewer_profile_id, created_at DESC);


--
-- Name: proposal_reviews_topic; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX proposal_reviews_topic ON public.proposal_reviews USING btree (topic_id, created_at DESC);


--
-- Name: proposals_documents; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX proposals_documents ON public.proposals USING gin (evidence_document_ids);


--
-- Name: proposals_in_review; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX proposals_in_review ON public.proposals USING btree (created_at) WHERE (review_stage = 'in_review'::text);


--
-- Name: proposals_page; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX proposals_page ON public.proposals USING btree (topic_id, variant_key, created_at DESC);


--
-- Name: proposals_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX proposals_status ON public.proposals USING btree (status, created_at DESC);


--
-- Name: proposals_waiting; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX proposals_waiting ON public.proposals USING btree (topic_id, variant_key) WHERE (status = 'pending'::text);


--
-- Name: revisions_disputed; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX revisions_disputed ON public.revisions USING btree (article_id) WHERE (meta @? '$."conflicts"."items"[0]'::jsonpath);


--
-- Name: revisions_edited; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX revisions_edited ON public.revisions USING btree (article_id) WHERE (meta ? 'human'::text);


--
-- Name: revisions_evidence_documents; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX revisions_evidence_documents ON public.revisions USING gin (evidence_document_ids);


--
-- Name: revisions_human; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX revisions_human ON public.revisions USING btree (article_id) WHERE jsonb_exists(meta, 'human'::text);


--
-- Name: search_log_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX search_log_at ON public.search_log USING btree (at DESC);


--
-- Name: search_log_q; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX search_log_q ON public.search_log USING btree (q_norm);


--
-- Name: segments_hash; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX segments_hash ON public.segments USING btree (norm_hash);


--
-- Name: segments_media; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX segments_media ON public.segments USING btree (media_id) WHERE (media_id IS NOT NULL);


--
-- Name: sessions_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sessions_user ON public.sessions USING btree (user_id, created_at DESC);


--
-- Name: settings_changes_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX settings_changes_at ON public.settings_changes USING btree (at DESC, id DESC);


--
-- Name: settings_changes_key; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX settings_changes_key ON public.settings_changes USING btree (key, at DESC);


--
-- Name: tasks_agent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tasks_agent ON public.tasks USING btree (agent_id) WHERE ((status = 'queued'::text) AND (agent_id IS NOT NULL));


--
-- Name: tasks_finished; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tasks_finished ON public.tasks USING btree (finished_at DESC) WHERE (status = 'done'::text);


--
-- Name: tasks_kind_key; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tasks_kind_key ON public.tasks USING btree (kind, key);


--
-- Name: tasks_kind_pick; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tasks_kind_pick ON public.tasks USING btree (kind, priority, turn, id) WHERE (status = 'queued'::text);


--
-- Name: tasks_lane_pick; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tasks_lane_pick ON public.tasks USING btree (lane, priority, turn, id) WHERE (status = 'queued'::text);


--
-- Name: tasks_lane_running; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tasks_lane_running ON public.tasks USING btree (lane) WHERE (status = 'running'::text);


--
-- Name: tasks_pick; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tasks_pick ON public.tasks USING btree (priority, id) WHERE (status = 'queued'::text);


--
-- Name: tasks_pick_turn; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tasks_pick_turn ON public.tasks USING btree (priority, turn, id) WHERE (status = 'queued'::text);


--
-- Name: tasks_profile_recent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tasks_profile_recent ON public.tasks USING btree (profile_id, id DESC) WHERE (profile_id IS NOT NULL);


--
-- Name: tasks_profile_running; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tasks_profile_running ON public.tasks USING btree (profile_id) WHERE (status = 'running'::text);


--
-- Name: tasks_queued_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX tasks_queued_unique ON public.tasks USING btree (kind, key) WHERE (status = 'queued'::text);


--
-- Name: tasks_running; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tasks_running ON public.tasks USING btree (kind, key) WHERE (status = 'running'::text);


--
-- Name: tasks_scope_turn; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tasks_scope_turn ON public.tasks USING btree (scope, priority, turn) WHERE ((status = 'queued'::text) AND (scope IS NOT NULL));


--
-- Name: tasks_status_kind; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tasks_status_kind ON public.tasks USING btree (status, kind);


--
-- Name: topic_evidence_document; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX topic_evidence_document ON public.topic_evidence USING btree (document_id);


--
-- Name: topic_evidence_segment; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX topic_evidence_segment ON public.topic_evidence USING btree (segment_id);


--
-- Name: topic_names_added; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX topic_names_added ON public.topic_names USING btree (added_at);


--
-- Name: topic_names_norm; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX topic_names_norm ON public.topic_names USING btree (norm);


--
-- Name: topic_names_trgm; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX topic_names_trgm ON public.topic_names USING gin (norm public.gin_trgm_ops);


--
-- Name: topics_concept_name; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX topics_concept_name ON public.topics USING btree (name_norm) WHERE ((kind = 'concept'::text) AND (status = 'active'::text));


--
-- Name: topics_dirty; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX topics_dirty ON public.topics USING btree (dirty) WHERE dirty;


--
-- Name: topics_doc; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX topics_doc ON public.topics USING btree (document_id, kind);


--
-- Name: topics_held; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX topics_held ON public.topics USING btree (held_at) WHERE (held_at IS NOT NULL);


--
-- Name: topics_name; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX topics_name ON public.topics USING btree (kind, name_norm);


--
-- Name: usage_daily_day; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX usage_daily_day ON public.usage_daily USING btree (day);


--
-- Name: usage_daily_subject; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX usage_daily_subject ON public.usage_daily USING btree (subject_type, subject_id);


--
-- Name: users_oidc_subject; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX users_oidc_subject ON public.users USING btree (oidc_issuer, oidc_sub) WHERE (oidc_sub IS NOT NULL);


--
-- Name: version_segments_segment; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX version_segments_segment ON public.version_segments USING btree (segment_id);


--
-- Name: web_pages_aliases; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX web_pages_aliases ON public.web_pages USING gin (aliases);


--
-- Name: web_pages_source; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX web_pages_source ON public.web_pages USING btree (source_id, state);


--
-- Name: web_sources_collection; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX web_sources_collection ON public.web_sources USING btree (collection_id);


--
-- Name: web_sources_due; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX web_sources_due ON public.web_sources USING btree (next_run_at) WHERE (enabled AND (recheck_hours IS NOT NULL));


--
-- Name: articles articles_coverage_stale; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER articles_coverage_stale AFTER INSERT OR UPDATE OF current_revision_id, status ON public.articles FOR EACH ROW EXECUTE FUNCTION public.coverage_stale_for_page();


--
-- Name: document_versions document_versions_intake_fixed; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER document_versions_intake_fixed BEFORE UPDATE OF intake ON public.document_versions FOR EACH ROW EXECUTE FUNCTION public.document_versions_intake_fixed();


--
-- Name: documents documents_coverage_stale; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER documents_coverage_stale AFTER UPDATE OF current_version_id ON public.documents FOR EACH ROW WHEN ((new.current_version_id IS DISTINCT FROM old.current_version_id)) EXECUTE FUNCTION public.coverage_stale_for_edition();


--
-- Name: version_segments version_segments_page_label; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER version_segments_page_label BEFORE INSERT OR UPDATE OF page_start, version_id ON public.version_segments FOR EACH ROW EXECUTE FUNCTION public.version_segments_page_label();


--
-- Name: agent_events agent_events_agent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_events
    ADD CONSTRAINT agent_events_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES public.agents(id) ON DELETE CASCADE;


--
-- Name: agent_memory agent_memory_profile_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_memory
    ADD CONSTRAINT agent_memory_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES public.editor_profiles(id) ON DELETE CASCADE;


--
-- Name: article_names article_names_article_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.article_names
    ADD CONSTRAINT article_names_article_id_fkey FOREIGN KEY (article_id) REFERENCES public.articles(id) ON DELETE CASCADE;


--
-- Name: articles articles_topic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.articles
    ADD CONSTRAINT articles_topic_id_fkey FOREIGN KEY (topic_id) REFERENCES public.topics(id) ON DELETE CASCADE;


--
-- Name: citations citations_revision_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.citations
    ADD CONSTRAINT citations_revision_id_fkey FOREIGN KEY (revision_id) REFERENCES public.revisions(id) ON DELETE CASCADE;


--
-- Name: citations citations_segment_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.citations
    ADD CONSTRAINT citations_segment_id_fkey FOREIGN KEY (segment_id) REFERENCES public.segments(id) ON DELETE CASCADE;


--
-- Name: claim_support claim_support_segment_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.claim_support
    ADD CONSTRAINT claim_support_segment_id_fkey FOREIGN KEY (segment_id) REFERENCES public.segments(id) ON DELETE CASCADE;


--
-- Name: collections collections_audience_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.collections
    ADD CONSTRAINT collections_audience_id_fkey FOREIGN KEY (audience_id) REFERENCES public.audiences(id);


--
-- Name: document_coverage document_coverage_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_coverage
    ADD CONSTRAINT document_coverage_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE;


--
-- Name: document_memos document_memos_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_memos
    ADD CONSTRAINT document_memos_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE;


--
-- Name: document_memos document_memos_version_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_memos
    ADD CONSTRAINT document_memos_version_id_fkey FOREIGN KEY (version_id) REFERENCES public.document_versions(id) ON DELETE CASCADE;


--
-- Name: document_overrides document_overrides_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_overrides
    ADD CONSTRAINT document_overrides_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE;


--
-- Name: document_profiles document_profiles_version_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_profiles
    ADD CONSTRAINT document_profiles_version_id_fkey FOREIGN KEY (version_id) REFERENCES public.document_versions(id) ON DELETE CASCADE;


--
-- Name: document_relations document_relations_from_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_relations
    ADD CONSTRAINT document_relations_from_document_id_fkey FOREIGN KEY (from_document_id) REFERENCES public.documents(id) ON DELETE CASCADE;


--
-- Name: document_relations document_relations_from_version_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_relations
    ADD CONSTRAINT document_relations_from_version_id_fkey FOREIGN KEY (from_version_id) REFERENCES public.document_versions(id) ON DELETE SET NULL;


--
-- Name: document_relations document_relations_to_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_relations
    ADD CONSTRAINT document_relations_to_document_id_fkey FOREIGN KEY (to_document_id) REFERENCES public.documents(id) ON DELETE CASCADE;


--
-- Name: document_relations document_relations_to_version_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_relations
    ADD CONSTRAINT document_relations_to_version_id_fkey FOREIGN KEY (to_version_id) REFERENCES public.document_versions(id) ON DELETE SET NULL;


--
-- Name: document_usage document_usage_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_usage
    ADD CONSTRAINT document_usage_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE;


--
-- Name: document_versions document_versions_collection_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_versions
    ADD CONSTRAINT document_versions_collection_id_fkey FOREIGN KEY (collection_id) REFERENCES public.collections(id);


--
-- Name: document_versions document_versions_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_versions
    ADD CONSTRAINT document_versions_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE;


--
-- Name: document_versions document_versions_uploaded_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_versions
    ADD CONSTRAINT document_versions_uploaded_by_fkey FOREIGN KEY (uploaded_by) REFERENCES public.users(id);


--
-- Name: documents documents_audience_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_audience_id_fkey FOREIGN KEY (audience_id) REFERENCES public.audiences(id);


--
-- Name: documents documents_collection_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_collection_id_fkey FOREIGN KEY (collection_id) REFERENCES public.collections(id);


--
-- Name: editor_profile_history editor_profile_history_profile_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.editor_profile_history
    ADD CONSTRAINT editor_profile_history_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES public.editor_profiles(id) ON DELETE CASCADE;


--
-- Name: editorial_decisions editorial_decisions_round_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.editorial_decisions
    ADD CONSTRAINT editorial_decisions_round_id_fkey FOREIGN KEY (round_id) REFERENCES public.discovery_rounds(id) ON DELETE SET NULL;


--
-- Name: editorial_decisions editorial_decisions_topic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.editorial_decisions
    ADD CONSTRAINT editorial_decisions_topic_id_fkey FOREIGN KEY (topic_id) REFERENCES public.topics(id) ON DELETE SET NULL;


--
-- Name: group_members group_members_group_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.group_members
    ADD CONSTRAINT group_members_group_id_fkey FOREIGN KEY (group_id) REFERENCES public.groups(id) ON DELETE CASCADE;


--
-- Name: group_members group_members_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.group_members
    ADD CONSTRAINT group_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: links links_from_article_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.links
    ADD CONSTRAINT links_from_article_id_fkey FOREIGN KEY (from_article_id) REFERENCES public.articles(id) ON DELETE CASCADE;


--
-- Name: mention_judgements mention_judgements_segment_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mention_judgements
    ADD CONSTRAINT mention_judgements_segment_id_fkey FOREIGN KEY (segment_id) REFERENCES public.segments(id) ON DELETE CASCADE;


--
-- Name: mention_judgements mention_judgements_topic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mention_judgements
    ADD CONSTRAINT mention_judgements_topic_id_fkey FOREIGN KEY (topic_id) REFERENCES public.topics(id) ON DELETE CASCADE;


--
-- Name: passage_quality passage_quality_version_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.passage_quality
    ADD CONSTRAINT passage_quality_version_id_fkey FOREIGN KEY (version_id) REFERENCES public.document_versions(id) ON DELETE CASCADE;


--
-- Name: passage_successors passage_successors_segment_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.passage_successors
    ADD CONSTRAINT passage_successors_segment_id_fkey FOREIGN KEY (segment_id) REFERENCES public.segments(id) ON DELETE CASCADE;


--
-- Name: passage_successors passage_successors_successor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.passage_successors
    ADD CONSTRAINT passage_successors_successor_id_fkey FOREIGN KEY (successor_id) REFERENCES public.segments(id) ON DELETE CASCADE;


--
-- Name: passage_successors passage_successors_version_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.passage_successors
    ADD CONSTRAINT passage_successors_version_id_fkey FOREIGN KEY (version_id) REFERENCES public.document_versions(id) ON DELETE CASCADE;


--
-- Name: pins pins_topic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pins
    ADD CONSTRAINT pins_topic_id_fkey FOREIGN KEY (topic_id) REFERENCES public.topics(id) ON DELETE CASCADE;


--
-- Name: plan_decisions plan_decisions_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.plan_decisions
    ADD CONSTRAINT plan_decisions_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE;


--
-- Name: plan_decisions plan_decisions_topic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.plan_decisions
    ADD CONSTRAINT plan_decisions_topic_id_fkey FOREIGN KEY (topic_id) REFERENCES public.topics(id) ON DELETE SET NULL;


--
-- Name: proposal_reviews proposal_reviews_proposal_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.proposal_reviews
    ADD CONSTRAINT proposal_reviews_proposal_id_fkey FOREIGN KEY (proposal_id) REFERENCES public.proposals(id) ON DELETE CASCADE;


--
-- Name: proposals proposals_article_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.proposals
    ADD CONSTRAINT proposals_article_id_fkey FOREIGN KEY (article_id) REFERENCES public.articles(id) ON DELETE CASCADE;


--
-- Name: proposals proposals_topic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.proposals
    ADD CONSTRAINT proposals_topic_id_fkey FOREIGN KEY (topic_id) REFERENCES public.topics(id) ON DELETE CASCADE;


--
-- Name: removed_files removed_files_collection_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.removed_files
    ADD CONSTRAINT removed_files_collection_id_fkey FOREIGN KEY (collection_id) REFERENCES public.collections(id) ON DELETE CASCADE;


--
-- Name: revisions revisions_article_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.revisions
    ADD CONSTRAINT revisions_article_id_fkey FOREIGN KEY (article_id) REFERENCES public.articles(id) ON DELETE CASCADE;


--
-- Name: section_locks section_locks_article_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.section_locks
    ADD CONSTRAINT section_locks_article_id_fkey FOREIGN KEY (article_id) REFERENCES public.articles(id) ON DELETE CASCADE;


--
-- Name: section_locks section_locks_locked_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.section_locks
    ADD CONSTRAINT section_locks_locked_by_fkey FOREIGN KEY (locked_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: segments segments_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.segments
    ADD CONSTRAINT segments_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE;


--
-- Name: segments segments_media_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.segments
    ADD CONSTRAINT segments_media_id_fkey FOREIGN KEY (media_id) REFERENCES public.media(id);


--
-- Name: sessions sessions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: topic_evidence topic_evidence_segment_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.topic_evidence
    ADD CONSTRAINT topic_evidence_segment_id_fkey FOREIGN KEY (segment_id) REFERENCES public.segments(id) ON DELETE CASCADE;


--
-- Name: topic_evidence topic_evidence_topic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.topic_evidence
    ADD CONSTRAINT topic_evidence_topic_id_fkey FOREIGN KEY (topic_id) REFERENCES public.topics(id) ON DELETE CASCADE;


--
-- Name: topic_names topic_names_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.topic_names
    ADD CONSTRAINT topic_names_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE;


--
-- Name: topic_names topic_names_topic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.topic_names
    ADD CONSTRAINT topic_names_topic_id_fkey FOREIGN KEY (topic_id) REFERENCES public.topics(id) ON DELETE CASCADE;


--
-- Name: topic_relations topic_relations_related_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.topic_relations
    ADD CONSTRAINT topic_relations_related_id_fkey FOREIGN KEY (related_id) REFERENCES public.topics(id) ON DELETE CASCADE;


--
-- Name: topic_relations topic_relations_topic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.topic_relations
    ADD CONSTRAINT topic_relations_topic_id_fkey FOREIGN KEY (topic_id) REFERENCES public.topics(id) ON DELETE CASCADE;


--
-- Name: topics topics_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.topics
    ADD CONSTRAINT topics_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE;


--
-- Name: version_drafts version_drafts_version_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.version_drafts
    ADD CONSTRAINT version_drafts_version_id_fkey FOREIGN KEY (version_id) REFERENCES public.document_versions(id) ON DELETE CASCADE;


--
-- Name: version_removed version_removed_segment_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.version_removed
    ADD CONSTRAINT version_removed_segment_id_fkey FOREIGN KEY (segment_id) REFERENCES public.segments(id) ON DELETE CASCADE;


--
-- Name: version_removed version_removed_version_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.version_removed
    ADD CONSTRAINT version_removed_version_id_fkey FOREIGN KEY (version_id) REFERENCES public.document_versions(id) ON DELETE CASCADE;


--
-- Name: version_segments version_segments_segment_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.version_segments
    ADD CONSTRAINT version_segments_segment_id_fkey FOREIGN KEY (segment_id) REFERENCES public.segments(id) ON DELETE CASCADE;


--
-- Name: version_segments version_segments_version_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.version_segments
    ADD CONSTRAINT version_segments_version_id_fkey FOREIGN KEY (version_id) REFERENCES public.document_versions(id) ON DELETE CASCADE;


--
-- Name: web_pages web_pages_collection_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_pages
    ADD CONSTRAINT web_pages_collection_id_fkey FOREIGN KEY (collection_id) REFERENCES public.collections(id) ON DELETE CASCADE;


--
-- Name: web_pages web_pages_source_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_pages
    ADD CONSTRAINT web_pages_source_id_fkey FOREIGN KEY (source_id) REFERENCES public.web_sources(id) ON DELETE SET NULL;


--
-- Name: web_sources web_sources_collection_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_sources
    ADD CONSTRAINT web_sources_collection_id_fkey FOREIGN KEY (collection_id) REFERENCES public.collections(id) ON DELETE CASCADE;


--
-- PostgreSQL database dump complete
--


