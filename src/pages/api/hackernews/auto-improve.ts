import type { NextApiRequest, NextApiResponse } from "next";
import crypto from "crypto";
import { embedQuery, rewriteTitle } from "@/lib/hackernews/server/gemini";
import { similarItems, type Neighbor } from "@/lib/hackernews/server/similar";
import { buildFeatures } from "@/lib/hackernews/server/featureExtract";
import { predict, type Prediction } from "@/lib/hackernews/server/predict";
import { checkRateWithRetry, clientIp, ipHash } from "@/lib/hackernews/server/rateLimit";
import { client as supabaseClient } from "@/lib/hackernews/server/data";

// SSE-streamed greedy hill-climb across the rewriter. At each iteration:
//   1. Predict the current best title (base on iter 1, last winner after).
//   2. Generate 8 rewrite candidates via Gemini Flash, primed with the
//      base's neighbor anchors + LightGBM feature contributions.
//   3. Score each candidate (embed + RPC + LightGBM).
//   4. If the top candidate beats current best, it becomes the new "current"
//      and we recurse. Otherwise we stop (plateau).
// Cap at MAX_ITERATIONS so a runaway-but-improving loop doesn't bill out.
//
// Each iteration_complete event carries the full 8-candidate ranked list
// so the UI can render the branching tree, not just the winning chain.

export const config = { maxDuration: 90 };

const CACHE_TTL_HOURS = 24;
const MAX_ITERATIONS = 5;

type Body = { title?: string; url?: string; body?: string };

type Scored = {
  title: string;
  predicted_score: number;
  predicted_p10: number;
  predicted_p90: number;
  predicted_p_frontpage: number;
  virality: { score: number; label: string; band: string };
  delta: number; // vs the iteration's parent
};

type ChainNode = {
  title: string;
  predicted_score: number;
  predicted_p_frontpage: number;
  virality: { score: number; label: string; band: string };
};

function contentHash(title: string, url: string | null, body: string | null): string {
  return crypto
    .createHash("sha256")
    .update(`auto:${title}|${url ?? ""}|${(body ?? "").slice(0, 4000)}`)
    .digest("hex");
}

function sse(res: NextApiResponse, event: string, data: unknown) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  // Type cast — flushHeaders & flush exist on Node Response but not all type defs.
  const r = res as unknown as { flush?: () => void };
  if (typeof r.flush === "function") r.flush();
}

async function predictTitle(
  args: { title: string; url: string | null; body: string | null },
): Promise<{ prediction: Prediction; neighbors: Neighbor[]; emb: Float32Array }> {
  const queryText = `${args.title}\n${(args.body ?? "").slice(0, 200)}`.trim();
  const emb = await embedQuery(queryText);
  const neighbors = await similarItems({ embedding: emb, limit: 50, minScore: 0.0 });
  const features = buildFeatures({ raw: { title: args.title, url: args.url, body: args.body }, neighbors, queryEmbedding: emb });
  const prediction = await predict(features);
  return { prediction, neighbors, emb };
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "method_not_allowed" });
  }
  const ip = clientIp(req.headers as Record<string, string | string[] | undefined>);
  const key = ipHash(ip);
  const rate = checkRateWithRetry(`auto-improve:${key}`, 3, 60_000);
  if (!rate.ok) {
    res.setHeader("Retry-After", String(rate.retryAfterSec));
    return res.status(429).json({
      error: "rate_limited",
      message: `Auto-improve is rate-limited to 3 runs per minute. Try again in ${rate.retryAfterSec}s.`,
      retry_after_sec: rate.retryAfterSec,
    });
  }

  const b = (req.body ?? {}) as Body;
  const title = (b.title ?? "").toString().trim();
  if (!title) return res.status(400).json({ error: "title_required" });
  const url = b.url ? b.url.toString().slice(0, 2000) : null;
  const text = b.body ? b.body.toString().slice(0, 4000) : null;

  // SSE headers
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
  });

  // Cache hit short-circuits the entire stream.
  const hash = contentHash(title, url, text);
  const cutoff = new Date(Date.now() - CACHE_TTL_HOURS * 3_600_000).toISOString();
  try {
    const db = supabaseClient();
    const { data: cached } = await db
      .from("hn_rewrites_cache")
      .select("rewrites, base, created_at")
      .eq("content_hash", hash)
      .gte("created_at", cutoff)
      .maybeSingle();
    if (cached) {
      const payload = cached.rewrites as { iterations: unknown[]; chain: ChainNode[]; top: Scored[]; stopReason: string };
      sse(res, "cached", { ...payload, base: cached.base, cached: true });
      sse(res, "done", {});
      res.end();
      return;
    }
  } catch (e) {
    console.warn("[auto-improve] cache read failed:", (e as Error).message);
  }

  // Honour mid-stream client disconnect
  let aborted = false;
  req.on("close", () => { aborted = true; });

  const iterationsLog: { parent: ChainNode; candidates: Scored[] }[] = [];
  const chain: ChainNode[] = [];
  let stopReason: "plateau" | "max_iterations" | "error" = "max_iterations";

  try {
    // Iteration 0: predict the original draft.
    const { prediction: basePred, neighbors: baseNeighbors } = await predictTitle({ title, url, body: text });
    const baseNode: ChainNode = {
      title,
      predicted_score: basePred.predicted_score,
      predicted_p_frontpage: basePred.predicted_p_frontpage,
      virality: basePred.virality,
    };
    chain.push(baseNode);
    sse(res, "start", { base: baseNode });

    let currentTitle = title;
    let currentPred = basePred;
    let currentNeighbors = baseNeighbors;

    for (let iter = 1; iter <= MAX_ITERATIONS; iter++) {
      if (aborted) { stopReason = "error"; break; }
      const anchors = currentNeighbors.slice(0, 8).map((n) => n.title);

      const candidateTitles = await rewriteTitle({
        title: currentTitle,
        url,
        body: text,
        neighborTitles: anchors,
        weaknesses: currentPred.diagnostic.weaknesses,
        featureContributions: currentPred.feature_contributions,
        scoreToBeat: currentPred.predicted_score,
      });

      const seen = new Set<string>([currentTitle.trim().toLowerCase()]);
      // Also avoid revisiting any title that's already in the chain.
      for (const c of chain) seen.add(c.title.trim().toLowerCase());

      const dedupedCandidates = candidateTitles
        .map((t) => t.trim())
        .filter((t) => {
          const k = t.toLowerCase();
          if (!t || seen.has(k)) return false;
          seen.add(k);
          return true;
        })
        .slice(0, 8);

      // Score in parallel.
      const scoredRaw = await Promise.all(
        dedupedCandidates.map(async (alt): Promise<Scored | null> => {
          try {
            const { prediction: altPred } = await predictTitle({ title: alt, url, body: text });
            return {
              title: alt,
              predicted_score: altPred.predicted_score,
              predicted_p10: altPred.predicted_p10,
              predicted_p90: altPred.predicted_p90,
              predicted_p_frontpage: altPred.predicted_p_frontpage,
              virality: altPred.virality,
              delta: altPred.predicted_score - currentPred.predicted_score,
            };
          } catch (e) {
            console.warn("[auto-improve] candidate scoring failed:", alt, (e as Error).message);
            return null;
          }
        }),
      );
      const scored = scoredRaw.filter((s): s is Scored => s !== null);
      scored.sort((a, b) => b.predicted_score - a.predicted_score);

      const parentNode: ChainNode = {
        title: currentTitle,
        predicted_score: currentPred.predicted_score,
        predicted_p_frontpage: currentPred.predicted_p_frontpage,
        virality: currentPred.virality,
      };
      iterationsLog.push({ parent: parentNode, candidates: scored });
      sse(res, "iteration", { iter, parent: parentNode, candidates: scored });

      if (aborted) { stopReason = "error"; break; }

      const winner = scored[0];
      if (!winner || winner.delta <= 0) {
        stopReason = "plateau";
        break;
      }

      // Promote winner to current, fetch its neighbors for the next round's
      // anchor set + feature contributions.
      const { prediction: nextPred, neighbors: nextNeighbors } = await predictTitle({ title: winner.title, url, body: text });
      currentTitle = winner.title;
      currentPred = nextPred;
      currentNeighbors = nextNeighbors;
      chain.push({
        title: winner.title,
        predicted_score: nextPred.predicted_score,
        predicted_p_frontpage: nextPred.predicted_p_frontpage,
        virality: nextPred.virality,
      });
    }

    // Top-3 across the entire search tree.
    const everything: Scored[] = iterationsLog.flatMap((it) => it.candidates);
    everything.sort((a, b) => b.predicted_score - a.predicted_score);
    const top: Scored[] = [];
    const topSeen = new Set<string>();
    for (const c of everything) {
      const k = c.title.trim().toLowerCase();
      if (topSeen.has(k)) continue;
      topSeen.add(k);
      top.push(c);
      if (top.length >= 3) break;
    }

    sse(res, "final", { chain, top, stopReason, iterations: iterationsLog });
    sse(res, "done", {});

    // Cache the full tree
    try {
      const db = supabaseClient();
      await db.from("hn_rewrites_cache").upsert(
        {
          content_hash: hash,
          rewrites: { iterations: iterationsLog, chain, top, stopReason },
          base: chain[0],
          candidates_scored: everything.length,
          rounds_run: iterationsLog.length,
          positives_found: chain.length - 1,
        },
        { onConflict: "content_hash" },
      );
    } catch (e) {
      console.warn("[auto-improve] cache write failed:", (e as Error).message);
    }
  } catch (e) {
    sse(res, "error", { message: (e as Error).message });
  } finally {
    res.end();
  }
}
