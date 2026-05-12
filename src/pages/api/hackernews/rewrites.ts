import type { NextApiRequest, NextApiResponse } from "next";
import crypto from "crypto";
import { embedQuery, rewriteTitle } from "@/lib/hackernews/server/gemini";
import { similarItems } from "@/lib/hackernews/server/similar";
import { buildFeatures } from "@/lib/hackernews/server/featureExtract";
import { predict } from "@/lib/hackernews/server/predict";
import { checkRateWithRetry, clientIp, ipHash } from "@/lib/hackernews/server/rateLimit";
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
  const rate = checkRateWithRetry(`rewrites:${key}`, 6, 60_000);
  if (!rate.ok) {
    res.setHeader("Retry-After", String(rate.retryAfterSec));
    return res.status(429).json({
      error: "rate_limited",
      message: `Rewrite requests are rate-limited to 6 per minute. Try again in ${rate.retryAfterSec}s.`,
      retry_after_sec: rate.retryAfterSec,
    });
  }

  const b = (req.body ?? {}) as Body;
  const title = (b.title ?? "").toString().trim();
  if (!title) return res.status(400).json({ error: "title_required" });
  const url = b.url ? b.url.toString().slice(0, 2000) : null;
  const text = b.body ? b.body.toString().slice(0, 4000) : null;

  // Cache lookup. Rewrites auto-fetch on every item-page mount + every
  // rewrite-applied state change. A popular item page could trigger 10+
  // Gemini-Flash calls per visit. Hash on (title, url, body) — same draft
  // = same rewrites for the next 24h.
  const hash = contentHash(title, url, text);
  const cutoff = new Date(Date.now() - CACHE_TTL_HOURS * 3_600_000).toISOString();
  try {
    const db = supabaseClient();
    const { data: cached } = await db
      .from("hn_rewrites_cache")
      .select("rewrites, base, candidates_scored, rounds_run, positives_found, created_at")
      .eq("content_hash", hash)
      .gte("created_at", cutoff)
      .maybeSingle();
    if (cached) {
      return res.status(200).json({
        base: cached.base,
        rewrites: cached.rewrites,
        candidates_scored: cached.candidates_scored,
        positives_found: cached.positives_found,
        rounds_run: cached.rounds_run,
        cached: true,
      });
    }
  } catch (e) {
    console.warn("[rewrites] cache read failed:", (e as Error).message);
  }

  // Step 1: get neighbors of the current draft so the rewriter has style
  // anchors from the same topic neighborhood.
  // Use limit=50 (same as /api/hackernews/predict) for the base prediction
  // so its score matches what the user already sees on the page. Earlier
  // this used limit=8 here and limit=50 for alts, which made the base
  // and alt features incommensurable: same draft predicted differently in
  // each path, deltas didn't match the on-page numbers.
  const t0 = Date.now();
  const queryText = `${title}\n${(text ?? "").slice(0, 200)}`.trim();
  const baseEmb = await embedQuery(queryText);
  const baseNeighbors = await similarItems({ embedding: baseEmb, limit: 50, minScore: 0.0 });
  const baseFeatures = buildFeatures({ raw: { title, url, body: text }, neighbors: baseNeighbors, queryEmbedding: baseEmb });
  const basePrediction = await predict(baseFeatures);
  // The rewriter prompt only wants ~8 anchor titles, not all 50.
  const rewriteAnchors = baseNeighbors.slice(0, 8);

  type Scored = {
    title: string;
    predicted_score: number;
    predicted_p10: number;
    predicted_p90: number;
    predicted_p_frontpage: number;
    virality: { score: number; label: string; band: string };
    delta: number;
  };

  async function scoreCandidate(alt: string): Promise<Scored | null> {
    try {
      const altQuery = `${alt}\n${(text ?? "").slice(0, 200)}`.trim();
      const altEmb = await embedQuery(altQuery);
      const altNeighbors = await similarItems({ embedding: altEmb, limit: 50, minScore: 0.0 });
      const altFeatures = buildFeatures({ raw: { title: alt, url, body: text }, neighbors: altNeighbors, queryEmbedding: altEmb });
      const altPrediction = await predict(altFeatures);
      return {
        title: alt,
        predicted_score: altPrediction.predicted_score,
        predicted_p10: altPrediction.predicted_p10,
        predicted_p90: altPrediction.predicted_p90,
        predicted_p_frontpage: altPrediction.predicted_p_frontpage,
        virality: altPrediction.virality,
        delta: altPrediction.predicted_score - basePrediction.predicted_score,
      };
    } catch (e) {
      console.warn("[rewrites] candidate scoring failed:", alt, (e as Error).message);
      return null;
    }
  }

  // Round 1: 8 candidates across strategies, no winner-feedback yet.
  const round1Titles = await rewriteTitle({
    title,
    url,
    body: text,
    neighborTitles: rewriteAnchors.map((n) => n.title),
    weaknesses: basePrediction.diagnostic.weaknesses,
    featureContributions: basePrediction.feature_contributions,
  });

  const seen = new Set<string>();
  const dedupe = (s: string) => {
    const k = s.trim().toLowerCase();
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  };

  const round1Scored = (
    await Promise.all(round1Titles.slice(0, 8).filter(dedupe).map(scoreCandidate))
  ).filter((s): s is Scored => s !== null);
  const round1Positive = round1Scored.filter((s) => s.delta > 0);
  const round1Negative = round1Scored.filter((s) => s.delta <= 0);

  let allScored: Scored[] = round1Scored.slice();
  let totalCandidates = round1Scored.length;
  let roundsRun = 1;

  // Round 2: only if round 1 didn't produce 3 actual improvements. Use the
  // round-1 outcome as feedback so Gemini stops generating known losers and
  // amplifies winners.
  if (round1Positive.length < 3) {
    const round2Titles = await rewriteTitle({
      title,
      url,
      body: text,
      neighborTitles: rewriteAnchors.map((n) => n.title),
      weaknesses: basePrediction.diagnostic.weaknesses,
      featureContributions: basePrediction.feature_contributions,
      winners: round1Positive.map((p) => ({ title: p.title, score: p.predicted_score })),
      losers: round1Negative.map((l) => ({ title: l.title, score: l.predicted_score })),
      scoreToBeat: basePrediction.predicted_score,
    });
    const round2Scored = (
      await Promise.all(round2Titles.slice(0, 8).filter(dedupe).map(scoreCandidate))
    ).filter((s): s is Scored => s !== null);
    allScored = allScored.concat(round2Scored);
    totalCandidates += round2Scored.length;
    roundsRun = 2;
  }

  // Always return the top-3 by predicted score, even when no candidate
  // beat the base. The UI distinguishes winners (delta>0) from
  // best-of-bad-options (delta<=0) so saturated-genre drafts still see
  // what the rewriter explored — clearer than an empty list.
  allScored.sort((a, b) => b.predicted_score - a.predicted_score);
  const allPositive = allScored.filter((s) => s.delta > 0);
  const top = allScored.slice(0, 3);

  const baseSnapshot = {
    title,
    predicted_score: basePrediction.predicted_score,
    predicted_p10: basePrediction.predicted_p10,
    predicted_p90: basePrediction.predicted_p90,
    virality: basePrediction.virality,
  };

  // Persist to cache so the next visitor on the same draft is free.
  try {
    const db = supabaseClient();
    await db
      .from("hn_rewrites_cache")
      .upsert(
        {
          content_hash: hash,
          rewrites: top,
          base: baseSnapshot,
          candidates_scored: totalCandidates,
          rounds_run: roundsRun,
          positives_found: allPositive.length,
        },
        { onConflict: "content_hash" },
      );
  } catch (e) {
    console.warn("[rewrites] cache write failed:", (e as Error).message);
  }

  return res.status(200).json({
    base: baseSnapshot,
    rewrites: top,
    candidates_scored: totalCandidates,
    positives_found: allPositive.length,
    rounds_run: roundsRun,
    cached: false,
    timings: { total_ms: Date.now() - t0 },
  });
}
