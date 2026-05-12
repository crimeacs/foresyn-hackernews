// Top-comments fetch + cache for the archetype simulator.
// Source: HN Algolia search API (https://hn.algolia.com/api/v1/search), filtered to
// `tags=comment,story_<id>`. We pull the top 8 comments per story (sorted by
// points), strip HTML, and upsert to hn_comments. Subsequent calls hit cache.

import { client } from "./data";

export type CommentRow = {
  comment_id: number;
  story_id: number;
  by: string | null;
  text: string;
  points: number | null;
  time: string;
};

const ALGOLIA = "https://hn.algolia.com/api/v1/search";
const PER_STORY = 5;  // dropped from 8 — half the Gemini context, sub-10s headroom
const CACHE_FRESH_HOURS = 24 * 30; // 30 days — old HN comments don't change

function decodeHtml(s: string): string {
  if (!s) return "";
  return s
    .replace(/<p>/g, "\n\n")
    .replace(/<\/p>/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function fetchAlgoliaCommentsForStory(storyId: number): Promise<CommentRow[]> {
  const params = new URLSearchParams({
    tags: `comment,story_${storyId}`,
    hitsPerPage: String(PER_STORY),
  });
  // Cap each story's Algolia fetch at 4s — if it's slow we'd rather skip
  // this neighbor and ship the simulation than 504 on the user.
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4000);
  let r: Response;
  try {
    r = await fetch(`${ALGOLIA}?${params.toString()}`, {
      headers: { "user-agent": "foresyn-hackernews/1.0" },
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  if (!r.ok) {
    throw new Error(`algolia comments HTTP ${r.status}`);
  }
  const json = (await r.json()) as { hits?: Array<Record<string, unknown>> };
  const hits = json.hits ?? [];
  const rows: CommentRow[] = [];
  for (const h of hits) {
    const cid = Number(h.objectID ?? 0);
    if (!cid) continue;
    const txt = decodeHtml(typeof h.comment_text === "string" ? h.comment_text : "");
    if (!txt) continue;
    const created = h.created_at_i;
    if (typeof created !== "number") continue;
    rows.push({
      comment_id: cid,
      story_id: storyId,
      by: typeof h.author === "string" ? h.author : null,
      text: txt.slice(0, 4000),
      points: typeof h.points === "number" ? h.points : null,
      time: new Date(created * 1000).toISOString(),
    });
  }
  return rows;
}

async function readCachedComments(storyIds: number[]): Promise<Map<number, CommentRow[]>> {
  const out = new Map<number, CommentRow[]>();
  if (storyIds.length === 0) return out;
  const { data, error } = await client()
    .from("hn_comments")
    .select("comment_id, story_id, by, text, points, time")
    .in("story_id", storyIds)
    .order("points", { ascending: false, nullsFirst: false });
  if (error) {
    console.warn("[comments] cache read failed:", error.message);
    return out;
  }
  for (const r of (data ?? []) as CommentRow[]) {
    const arr = out.get(r.story_id) ?? [];
    arr.push(r);
    out.set(r.story_id, arr);
  }
  return out;
}

async function recordFreshness(storyIds: number[]) {
  // We use a single dedicated marker row keyed at comment_id = 0 per story to
  // avoid round-tripping ALL comment rows just to know when we last fetched.
  // Implementation deferred — for v1, having any cached row is enough.
  void storyIds;
}

/**
 * Returns at most PER_STORY top comments for each story id. Anything not in
 * cache is fetched from Algolia, persisted, and added to the result. Concurrent
 * fetches across distinct stories.
 */
export async function topCommentsForStories(storyIds: number[]): Promise<Map<number, CommentRow[]>> {
  const unique = Array.from(new Set(storyIds.filter((n) => Number.isFinite(n))));
  if (unique.length === 0) return new Map();
  const cached = await readCachedComments(unique);
  const missing = unique.filter((id) => !cached.has(id) || (cached.get(id)?.length ?? 0) === 0);
  if (missing.length === 0) return cached;

  const fetched: CommentRow[] = [];
  const settled = await Promise.allSettled(
    missing.map(async (sid) => {
      try {
        const rows = await fetchAlgoliaCommentsForStory(sid);
        rows.forEach((r) => fetched.push(r));
        return { sid, rows };
      } catch (e) {
        console.warn(`[comments] fetch failed for story ${sid}:`, (e as Error).message);
        return { sid, rows: [] as CommentRow[] };
      }
    }),
  );

  if (fetched.length > 0) {
    const { error } = await client()
      .from("hn_comments")
      .upsert(fetched, { onConflict: "comment_id" });
    if (error) {
      console.warn("[comments] upsert failed:", error.message);
    }
  }
  await recordFreshness(missing);

  for (const r of settled) {
    if (r.status === "fulfilled") {
      const existing = cached.get(r.value.sid) ?? [];
      cached.set(r.value.sid, existing.concat(r.value.rows));
    }
  }
  return cached;
}
