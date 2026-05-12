import type { NextApiRequest, NextApiResponse } from "next";
import crypto from "crypto";
import { embedQuery } from "@/lib/hackernews/server/gemini";
import { similarItems } from "@/lib/hackernews/server/similar";
import { topCommentsForStories } from "@/lib/hackernews/server/comments";
import { simulateComments } from "@/lib/hackernews/server/commentsSim";
import { checkRate, clientIp, ipHash } from "@/lib/hackernews/server/rateLimit";
import { client as supabaseClient } from "@/lib/hackernews/server/data";

export const config = { maxDuration: 30 };

const CACHE_TTL_HOURS = 24;

type Body = {
  title?: string;
  url?: string;
  body?: string;
};

function contentHash(title: string, url: string | null, body: string | null): string {
  return crypto
    .createHash("sha256")
    .update(`${title}|${url ?? ""}|${(body ?? "").slice(0, 4000)}`)
    .digest("hex");
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "method_not_allowed" });
  }
  const ip = clientIp(req.headers as Record<string, string | string[] | undefined>);
  const key = ipHash(ip);
  if (!checkRate(`commentsim:${key}`, 8, 60_000)) {
    return res.status(429).json({ error: "rate_limited", message: "Too many simulations — try again in a minute." });
  }

  const b = (req.body ?? {}) as Body;
  const title = (b.title ?? "").toString().trim();
  if (!title) return res.status(400).json({ error: "title_required" });
  const url = b.url ? b.url.toString().slice(0, 2000) : null;
  const text = b.body ? b.body.toString().slice(0, 4000) : null;

  // Cache lookup. CommentsSimulator now auto-runs on every item-page mount,
  // so without this cache a popular page could trigger one $0.005 Gemini run
  // per visitor. Hash on (title, url, body) — same draft = same simulation.
  const hash = contentHash(title, url, text);
  const cutoff = new Date(Date.now() - CACHE_TTL_HOURS * 3_600_000).toISOString();
  try {
    const db = supabaseClient();
    const { data: cached } = await db
      .from("hn_comments_sim_cache")
      .select("comments, neighbors, created_at")
      .eq("content_hash", hash)
      .gte("created_at", cutoff)
      .maybeSingle();
    if (cached) {
      return res.status(200).json({
        comments: cached.comments,
        neighbors: cached.neighbors,
        cached: true,
      });
    }
  } catch (e) {
    // Cache miss path is fine — fall through to live generation.
    console.warn("[commentsim] cache read failed:", (e as Error).message);
  }

  const t0 = Date.now();
  const queryText = `${title}\n${(text ?? "").slice(0, 200)}`.trim();
  const emb = await embedQuery(queryText);
  // limit=5 — we only feed 5 neighbors into Gemini anyway, and each fewer
  // neighbor saves ~150-200ms of Algolia comment fetch when cold-cached.
  const neighbors = await similarItems({ embedding: emb, limit: 5 });
  const tNeighbors = Date.now() - t0;

  const t1 = Date.now();
  const commentsByStory = await topCommentsForStories(neighbors.map((n) => n.item_id));
  const tComments = Date.now() - t1;

  const t2 = Date.now();
  const comments = await simulateComments({
    title,
    url,
    body: text,
    neighbors,
    commentsByStory,
    count: 5,
  });
  const tSim = Date.now() - t2;

  // Build a thin neighbor view for the UI's attribution rendering.
  const usableNeighbors = neighbors
    .filter((n) => (commentsByStory.get(n.item_id)?.length ?? 0) > 0)
    .slice(0, 5)
    .map((n) => ({
      id: n.item_id,
      title: n.title,
      score: n.hn_score,
      posted_at: n.posted_at,
      sample_comment: (commentsByStory.get(n.item_id) ?? [])[0]?.text?.slice(0, 280) ?? null,
    }));

  // Persist to cache so the next visitor on the same draft is free.
  try {
    const db = supabaseClient();
    await db
      .from("hn_comments_sim_cache")
      .upsert({ content_hash: hash, comments, neighbors: usableNeighbors }, { onConflict: "content_hash" });
  } catch (e) {
    console.warn("[commentsim] cache write failed:", (e as Error).message);
  }

  return res.status(200).json({
    comments,
    neighbors: usableNeighbors,
    cached: false,
    timings: {
      neighbors_ms: tNeighbors,
      comments_fetch_ms: tComments,
      simulate_ms: tSim,
      total_ms: Date.now() - t0,
    },
  });
}
