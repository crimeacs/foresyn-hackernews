-- Foresyn HN — initial schema
--
-- Required extensions: pgvector (>=0.5 for halfvec), pg_trgm (for fuzzy
-- title match in hn_user_crossovers).
--
-- Apply with: supabase db push  (after `supabase link` to your project)
-- or paste into the Supabase SQL editor.

create extension if not exists "pg_trgm";
create extension if not exists "vector";

-- Corpus of real HN stories ingested from the public Algolia HN search API.
-- See scripts/ingest_algolia.py.
create table if not exists public.hn_items (
  id            bigint primary key,
  type          text not null,           -- 'story' | 'job' | 'comment' (we keep 'story')
  by            text,
  title         text,
  url           text,
  domain        text,
  body          text,
  score         int4,
  descendants   int4,
  "time"        timestamptz not null,
  time_dow      int2,
  time_hour_utc int2,
  has_question     boolean default false,
  has_show_prefix  boolean default false,
  has_ask_prefix   boolean default false,
  title_len_chars  int4,
  title_len_words  int4,
  source           text not null default 'algolia',
  ingested_at      timestamptz not null default now()
);
create index if not exists hn_items_time_idx on public.hn_items ("time" desc);
create index if not exists hn_items_score_idx on public.hn_items (score desc nulls last);
create index if not exists hn_items_title_trgm on public.hn_items using gin (title gin_trgm_ops);

-- Title+body embeddings for kNN retrieval. halfvec(3072) is Gemini
-- text-embedding-004 output dimensionality at half precision.
create table if not exists public.hn_item_embeddings (
  item_id        bigint primary key references public.hn_items(id) on delete cascade,
  embedding      halfvec(3072) not null,
  embedded_text  text not null,
  content_hash   text not null,
  model          text not null,
  embedded_at    timestamptz not null default now(),
  embedding_bin  bit(3072)                  -- binary-quantized prefilter, optional
);
-- HNSW on the binary prefilter for fast Hamming search; cosine rescore on the
-- halfvec slice. See hn_search_items_by_embedding RPC below.
create index if not exists hn_item_embeddings_bin_hnsw
  on public.hn_item_embeddings using hnsw (embedding_bin bit_hamming_ops)
  with (m=16, ef_construction=64);

-- User-submitted drafts (predictions + edit history).
create table if not exists public.hn_user_submissions (
  id                       text primary key,
  title                    text not null,
  url                      text,
  body                     text,
  by_handle                text,
  predicted_log_score      float8,
  predicted_score          int4,
  predicted_p10            int4,
  predicted_p90            int4,
  predicted_p_frontpage    float8,
  top_neighbors            jsonb default '[]'::jsonb,
  edit_history             jsonb default '[]'::jsonb,
  feature_contributions    jsonb default '[]'::jsonb,
  diagnostic               jsonb,
  ip_hash                  text,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now()
);
create index if not exists hn_user_submissions_created_idx
  on public.hn_user_submissions (created_at desc);
create index if not exists hn_user_submissions_pred_idx
  on public.hn_user_submissions (predicted_score desc nulls last);

-- Comments from real HN stories (fetched via Algolia threads endpoint;
-- used to ground the comment simulator).
create table if not exists public.hn_comments (
  comment_id bigint primary key,
  story_id   bigint not null,
  parent_id  bigint,
  by         text,
  text       text not null,
  points     int4,
  "time"     timestamptz not null,
  fetched_at timestamptz not null default now()
);
create index if not exists hn_comments_story_idx on public.hn_comments (story_id);

-- Cache for Gemini-generated comment simulations + rewrites, keyed by
-- sha256(title|url|first 4000 chars of body).
create table if not exists public.hn_comments_sim_cache (
  content_hash text primary key,
  comments     jsonb not null,
  neighbors    jsonb not null,
  created_at   timestamptz not null default now()
);
create table if not exists public.hn_rewrites_cache (
  content_hash      text primary key,
  rewrites          jsonb not null,
  base              jsonb,
  candidates_scored int4,
  rounds_run        int4,
  positives_found   int4,
  created_at        timestamptz not null default now()
);

-- Live-front-page snapshots from the score-frontpage cron (every 10 min).
create table if not exists public.hn_frontpage_snapshots (
  id                       uuid primary key default gen_random_uuid(),
  snapshot_id              uuid not null,
  captured_at              timestamptz not null default now(),
  rank                     int4 not null,
  item_id                  bigint not null,
  title                    text not null,
  url                      text,
  domain                   text,
  by_handle                text,
  posted_at                timestamptz,
  actual_score             int4,
  actual_descendants       int4,
  predicted_score          int4 not null,
  predicted_p10            int4 not null,
  predicted_p90            int4 not null,
  predicted_p_frontpage    float4 not null,
  virality_score           int4 not null,
  virality_label           text not null,
  virality_band            text not null,
  neighbors_summary        jsonb,
  hours_old                float4,
  log_score_err            float4,
  notes                    text
);
create index if not exists hn_frontpage_captured_idx
  on public.hn_frontpage_snapshots (captured_at desc);
create index if not exists hn_frontpage_item_idx
  on public.hn_frontpage_snapshots (item_id);
create index if not exists hn_frontpage_snapshot_idx
  on public.hn_frontpage_snapshots (snapshot_id);

-- Append-only audit of every prediction the API serves.
create sequence if not exists public.hn_predictions_audit_id_seq;
create table if not exists public.hn_predictions_audit (
  id              bigint primary key default nextval('public.hn_predictions_audit_id_seq'::regclass),
  submission_id   text,
  model_version   text not null,
  features_jsonb  jsonb,
  prediction_jsonb jsonb,
  latency_ms      int4,
  created_at      timestamptz not null default now()
);
create index if not exists hn_predictions_audit_created_idx
  on public.hn_predictions_audit (created_at desc);

--------------------------------------------------------------------------
-- RPC: hybrid binary-prefilter + halfvec cosine rescore. Fast and accurate
-- at ~100k-1M corpus scale. Used by /api/hackernews/predict and similar.
--------------------------------------------------------------------------
create or replace function public.hn_search_items_by_embedding(
  p_embedding   halfvec,
  p_limit       int default 50,
  p_min_score   float8 default 0.0,
  p_before_time timestamptz default null
)
returns table (
  item_id      bigint,
  cosine       float8,
  title        text,
  hn_score     int4,
  descendants  int4,
  domain       text,
  posted_at    timestamptz
)
language plpgsql
stable
set statement_timeout to '15s'
as $$
begin
  perform set_config('hnsw.ef_search', '100', true);
  return query
  with hamming as (
    select e.item_id
    from public.hn_item_embeddings e
    where e.embedding_bin is not null
    order by e.embedding_bin <~> binary_quantize(p_embedding)::bit(3072)
    limit greatest(p_limit * 4, 200)
  ),
  rescored as (
    select e.item_id, (e.embedding <=> p_embedding)::float8 as dist
    from hamming h
    join public.hn_item_embeddings e on e.item_id = h.item_id
  )
  select k.item_id, (1.0 - k.dist)::float8 as cosine,
         i.title, i.score as hn_score, i.descendants, i.domain, i."time" as posted_at
  from rescored k
  join public.hn_items i on i.id = k.item_id
  where (1.0 - k.dist) >= p_min_score
    and (p_before_time is null or i."time" < p_before_time)
  order by k.dist
  limit p_limit;
end $$;

--------------------------------------------------------------------------
-- RPC: fuzzy-title crossover detection between user submissions and the
-- live-snapshot front page. Returns each match bucketed by causality:
--   forecast  — scored before HN posted (>30 min lead)
--   concurrent — scored within ±30 min of HN's submission
--   replay    — scored after HN already had the story
--------------------------------------------------------------------------
create or replace function public.hn_user_crossovers(
  sim_threshold float8 default 0.45,
  row_limit     int default 30
)
returns table (
  sub_id                text,
  user_title            text,
  predicted_score       int4,
  predicted_p_frontpage float8,
  scored_at             timestamptz,
  hn_item_id            int4,
  hn_title              text,
  similarity            real,
  hn_posted_at          timestamptz,
  hn_first_seen_at      timestamptz,
  hn_first_rank         int4,
  hn_last_seen_at       timestamptz,
  peak_actual           int4,
  causality             text,
  lead_minutes          int4
)
language sql
stable
as $$
  with user_subs as (
    select id, title, predicted_score::int as predicted_score,
           predicted_p_frontpage, created_at
    from public.hn_user_submissions
    where length(title) >= 12 and predicted_score is not null
  ),
  fp_earliest as (
    select distinct on (item_id) *
    from public.hn_frontpage_snapshots
    order by item_id, captured_at asc
  ),
  ranked as (
    select
      u.id   as sub_id,
      u.title as user_title,
      u.predicted_score,
      u.predicted_p_frontpage,
      u.created_at as scored_at,
      s.item_id::int as hn_item_id,
      s.title  as hn_title,
      similarity(u.title, s.title) as sim,
      s.posted_at  as hn_posted_at,
      s.captured_at as hn_first_seen_at,
      s.rank       as hn_first_rank,
      row_number() over (
        partition by u.id
        order by similarity(u.title, s.title) desc, s.captured_at asc
      ) as rn
    from user_subs u
    join fp_earliest s
      on similarity(u.title, s.title) > sim_threshold
  ),
  best as (select * from ranked where rn = 1)
  select
    b.sub_id, b.user_title, b.predicted_score, b.predicted_p_frontpage,
    b.scored_at, b.hn_item_id, b.hn_title, b.sim as similarity,
    b.hn_posted_at, b.hn_first_seen_at, b.hn_first_rank,
    (select max(captured_at) from public.hn_frontpage_snapshots where item_id = b.hn_item_id)
      as hn_last_seen_at,
    (select max(actual_score)::int from public.hn_frontpage_snapshots where item_id = b.hn_item_id)
      as peak_actual,
    case
      when b.hn_posted_at is null then 'unknown'
      when b.scored_at < b.hn_posted_at - interval '30 minutes' then 'forecast'
      when abs(extract(epoch from (b.scored_at - b.hn_posted_at))) < 1800 then 'concurrent'
      else 'replay'
    end as causality,
    case
      when b.hn_posted_at is null then null
      else round(extract(epoch from (b.hn_posted_at - b.scored_at)) / 60)::int
    end as lead_minutes
  from best b
  order by
    case
      when b.hn_posted_at is null then 3
      when b.scored_at < b.hn_posted_at - interval '30 minutes' then 0
      when abs(extract(epoch from (b.scored_at - b.hn_posted_at))) < 1800 then 1
      else 2
    end,
    (select max(actual_score) from public.hn_frontpage_snapshots where item_id = b.hn_item_id)
      desc nulls last
  limit row_limit;
$$;
