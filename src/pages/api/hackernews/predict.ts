import type { NextApiRequest, NextApiResponse } from "next";
import { embedQuery, rewriteTitle } from "@/lib/hackernews/server/gemini";
import { similarItems } from "@/lib/hackernews/server/similar";
import { buildFeatures } from "@/lib/hackernews/server/featureExtract";
import { predict } from "@/lib/hackernews/server/predict";
import { checkRate, clientIp, ipHash } from "@/lib/hackernews/server/rateLimit";

// Until the bit/halfvec hybrid index lands, predict relies on a seq scan
// over hn_item_embeddings (~30s cold, 10-15s warm on Nano). Bump maxDuration
// so warm-cache requests succeed end-to-end.
export const config = { maxDuration: 60 };

type Body = {
  title?: string;
  url?: string;
  body?: string;
  rewrite?: boolean;
};

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "method_not_allowed" });
  }
  const ip = clientIp(req.headers as Record<string, string | string[] | undefined>);
  const key = ipHash(ip);
  if (!checkRate(`predict:${key}`, 30, 60_000)) {
    return res.status(429).json({ error: "rate_limited", message: "Slow down — try again in a minute." });
  }

  const body = (req.body ?? {}) as Body;
  const title = (body.title ?? "").toString().trim();
  if (!title) return res.status(400).json({ error: "title_required" });
  if (title.length > 200) return res.status(400).json({ error: "title_too_long" });

  const url = body.url ? body.url.toString().slice(0, 2000) : null;
  const text = body.body ? body.body.toString().slice(0, 4000) : null;
  const wantRewrite = body.rewrite === true;

  const t0 = Date.now();
  const queryText = `${title}\n${(text ?? "").slice(0, 200)}`.trim();
  const emb = await embedQuery(queryText);
  const tEmbed = Date.now() - t0;

  const t1 = Date.now();
  const neighbors = await similarItems({ embedding: emb, limit: 50, minScore: 0.0 });
  const tNeighbors = Date.now() - t1;

  const t2 = Date.now();
  const features = buildFeatures({
    raw: { title, url, body: text },
    neighbors,
    queryEmbedding: emb,
  });
  const prediction = await predict(features);
  const tPredict = Date.now() - t2;

  let rewrites: string[] = [];
  if (wantRewrite && neighbors.length > 0) {
    try {
      rewrites = await rewriteTitle({
        title,
        url,
        body: text,
        neighborTitles: neighbors.slice(0, 8).map((n) => n.title),
      });
    } catch (e) {
      console.warn("[predict] rewrite failed:", (e as Error).message);
      rewrites = [];
    }
  }

  return res.status(200).json({
    prediction,
    neighbors: neighbors.slice(0, 5).map((n) => ({
      id: n.item_id,
      title: n.title,
      score: n.hn_score,
      descendants: n.descendants,
      domain: n.domain,
      cosine: n.cosine,
      posted_at: n.posted_at,
    })),
    rewrites,
    timings: { embed_ms: tEmbed, neighbors_ms: tNeighbors, predict_ms: tPredict, total_ms: Date.now() - t0 },
  });
}
