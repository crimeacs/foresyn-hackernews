// Server-side data layer for hackernews.foresyn.ai.
// Reuses the Foresyn_data Supabase project and the SUPABASE_SERVICE_KEY env
// already present in production. RLS is permissive on read (public corpus +
// public submissions) and tight on write (service-role only).

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let _client: SupabaseClient | null = null;
export function client(): SupabaseClient {
  if (_client) return _client;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    throw new Error("missing SUPABASE_URL / SUPABASE_SERVICE_KEY");
  }
  _client = createClient(url, key, { auth: { persistSession: false } });
  return _client;
}

export type CorpusItem = {
  id: number;
  type: string;
  by: string | null;
  title: string;
  url: string | null;
  domain: string | null;
  body: string | null;
  score: number | null;
  descendants: number | null;
  time: string;
  time_dow: number | null;
  time_hour_utc: number | null;
  has_question: boolean;
  has_show_prefix: boolean;
  has_ask_prefix: boolean;
  title_len_chars: number | null;
  title_len_words: number | null;
};

export type UserSubmission = {
  id: string;
  title: string;
  url: string | null;
  body: string | null;
  by_handle: string | null;
  predicted_log_score: number | null;
  predicted_score: number | null;
  predicted_p10: number | null;
  predicted_p90: number | null;
  predicted_p_frontpage: number | null;
  top_neighbors: Neighbor[];
  edit_history: EditEntry[];
  feature_contributions: FeatureContribution[];
  diagnostic?: unknown;
  created_at: string;
  updated_at: string;
};

export type Neighbor = {
  id: number;
  title: string;
  score: number | null;
  descendants: number | null;
  domain: string | null;
  cosine: number;
  posted_at: string | null;
};

export type EditEntry = {
  at: string;
  title: string;
  url: string | null;
  body: string | null;
  predicted_score: number;
  predicted_p10: number;
  predicted_p90: number;
};

export type FeatureContribution = {
  name: string;
  delta: number;
};

/** Front-page synthetic feed: top corpus stories by score (proxy for predicted_log_score). */
export async function listFrontPage(limit: number): Promise<CorpusItem[]> {
  const c = client();
  const { data, error } = await c
    .from("hn_items")
    .select("*")
    .gte("score", 50)
    .order("score", { ascending: false })
    .order("time", { ascending: false })
    .limit(limit);
  if (error) throw new Error(`hn_items front fetch: ${error.message}`);
  return (data ?? []) as CorpusItem[];
}

/** Newest user submissions, chronological. */
export async function listSubmissions(limit: number, offset = 0): Promise<UserSubmission[]> {
  const c = client();
  const { data, error } = await c
    .from("hn_user_submissions")
    .select("*")
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);
  if (error) throw new Error(`hn_user_submissions list: ${error.message}`);
  return (data ?? []) as UserSubmission[];
}

export type Crossover = {
  sub_id: string;
  user_title: string;
  predicted_score: number;
  predicted_p_frontpage: number;
  scored_at: string;
  hn_item_id: number;
  hn_title: string;
  similarity: number;
  /** HN's actual submission timestamp — ground truth for causality. */
  hn_posted_at: string | null;
  hn_first_seen_at: string;
  hn_first_rank: number;
  hn_last_seen_at: string;
  peak_actual: number | null;
  /** 'forecast' = scored before HN posted; 'concurrent' = within ±30 min;
   *  'replay' = scored after HN already had it. */
  causality: "forecast" | "concurrent" | "replay" | "unknown";
  /** Minutes between scored_at and hn_posted_at (positive = scored EARLIER
   *  than HN's submission; negative = scored after). */
  lead_minutes: number | null;
};

/** User submissions on hackernews.foresyn.ai/news whose title fuzzy-matched
 *  a story that subsequently (or concurrently) appeared on HN's actual front
 *  page. Title-similarity threshold 0.45 via pg_trgm to cut noise. */
export async function listHnCrossovers(limit = 30): Promise<Crossover[]> {
  const c = client();
  const { data, error } = await c.rpc("hn_user_crossovers", {
    sim_threshold: 0.45,
    row_limit: limit,
  });
  if (error) throw new Error(`hn_user_crossovers rpc: ${error.message}`);
  return (data ?? []) as Crossover[];
}

/** Top user submissions by predicted_score within a time window.
 *  windowHours=null means all time.
 *  Excludes very-low-content submissions (title length < 12) since those are
 *  almost always test pokes that gamed the score by chance. */
export async function listTopSubmissions(
  limit: number,
  windowHours: number | null = null,
): Promise<UserSubmission[]> {
  const c = client();
  // Overfetch by 2× so the post-fetch title-length filter can't cause the
  // visible list to fall under `limit`. The char_length() cut isn't a
  // PostgREST first-class filter without an RPC, so JS-side is fine here;
  // total result set is small (a few hundred rows).
  let q = c
    .from("hn_user_submissions")
    .select("*")
    .gte("predicted_score", 1)
    .order("predicted_score", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(limit * 2);
  if (windowHours != null) {
    const cutoff = new Date(Date.now() - windowHours * 3_600_000).toISOString();
    q = q.gte("created_at", cutoff);
  }
  const { data, error } = await q;
  if (error) throw new Error(`hn_user_submissions top: ${error.message}`);
  return ((data ?? []) as UserSubmission[])
    .filter((s) => (s.title?.length ?? 0) >= 12)
    .slice(0, limit);
}

/** Total user-submission count (passes the same filter as listTopSubmissions
 *  so the leaderboard header can honestly say "top N of M drafts"). */
export async function userSubmissionCount(): Promise<number> {
  const c = client();
  const { count, error } = await c
    .from("hn_user_submissions")
    .select("id", { head: true, count: "exact" })
    .gte("predicted_score", 1);
  if (error) throw new Error(`hn_user_submissions count: ${error.message}`);
  return count ?? 0;
}

/** Resolve any /item?id=X — corpus row (numeric id) or user-submission slug. */
export async function getItem(
  id: string,
): Promise<{ kind: "corpus"; item: CorpusItem } | { kind: "submission"; item: UserSubmission } | null> {
  const c = client();
  // Numeric id → corpus first.
  if (/^\d+$/.test(id)) {
    const { data, error } = await c.from("hn_items").select("*").eq("id", Number(id)).maybeSingle();
    if (error) throw new Error(`hn_items get: ${error.message}`);
    if (data) return { kind: "corpus", item: data as CorpusItem };
  }
  const { data: sub, error: subErr } = await c
    .from("hn_user_submissions")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (subErr) throw new Error(`hn_user_submissions get: ${subErr.message}`);
  if (sub) return { kind: "submission", item: sub as UserSubmission };
  return null;
}

export async function corpusCount(): Promise<number> {
  const c = client();
  const { count, error } = await c
    .from("hn_items")
    .select("id", { count: "exact", head: true });
  if (error) return 0;
  return count ?? 0;
}
