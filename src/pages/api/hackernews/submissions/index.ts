import type { NextApiRequest, NextApiResponse } from "next";
import { embedQuery } from "@/lib/hackernews/server/gemini";
import { similarItems } from "@/lib/hackernews/server/similar";
import { buildFeatures } from "@/lib/hackernews/server/featureExtract";
import { predict } from "@/lib/hackernews/server/predict";
import { client } from "@/lib/hackernews/server/data";
import { checkRate, clientIp, ipHash } from "@/lib/hackernews/server/rateLimit";
import { slugify } from "@/lib/hackernews/client/slug";

export const config = { maxDuration: 60 };

type Body = {
  title?: string;
  url?: string;
  body?: string;
  by?: string;
};

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "method_not_allowed" });
  }
  const ip = clientIp(req.headers as Record<string, string | string[] | undefined>);
  const key = ipHash(ip);
  if (!checkRate(`submit:${key}`, 5, 60_000)) {
    return res.status(429).json({ error: "rate_limited", message: "Too many submissions — try again in a minute." });
  }

  const b = (req.body ?? {}) as Body;
  const title = (b.title ?? "").toString().trim();
  if (!title) return res.status(400).json({ error: "title_required" });
  if (title.length > 200) return res.status(400).json({ error: "title_too_long" });
  const text = b.body ? b.body.toString().slice(0, 4000) : null;
  const handle = b.by ? b.by.toString().slice(0, 32).replace(/[^a-zA-Z0-9_-]/g, "") || "anon" : "anon";

  // URL handling: auto-prepend https:// when the user types `example.com`,
  // then sanity-check with URL parsing. Any leftover garbage falls back to null.
  let url: string | null = null;
  if (b.url) {
    const raw = b.url.toString().trim();
    if (raw) {
      const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
      try {
        const parsed = new URL(withScheme);
        if (!/^https?:$/.test(parsed.protocol)) {
          return res.status(400).json({ error: "url_invalid", message: "URL must be http(s)." });
        }
        url = withScheme.slice(0, 2000);
      } catch {
        return res.status(400).json({ error: "url_invalid", message: "URL doesn't look right." });
      }
    }
  }

  const t0 = Date.now();
  const queryText = `${title}\n${(text ?? "").slice(0, 200)}`.trim();
  const emb = await embedQuery(queryText);
  const neighbors = await similarItems({ embedding: emb, limit: 50, minScore: 0.0 });
  const features = buildFeatures({ raw: { title, url, body: text }, neighbors, queryEmbedding: emb });
  const prediction = await predict(features);
  const latency = Date.now() - t0;

  const id = slugify(title);
  const c = client();
  const row = {
    id,
    title,
    url,
    body: text,
    by_handle: handle,
    predicted_log_score: prediction.predicted_log_score,
    predicted_score: prediction.predicted_score,
    predicted_p10: prediction.predicted_p10,
    predicted_p90: prediction.predicted_p90,
    predicted_p_frontpage: prediction.predicted_p_frontpage,
    top_neighbors: neighbors.slice(0, 8).map((n) => ({
      id: n.item_id,
      title: n.title,
      score: n.hn_score,
      descendants: n.descendants,
      domain: n.domain,
      cosine: n.cosine,
      posted_at: n.posted_at,
    })),
    feature_contributions: prediction.feature_contributions,
    diagnostic: prediction.diagnostic,
    edit_history: [
      {
        at: new Date().toISOString(),
        title,
        url,
        body: text,
        predicted_score: prediction.predicted_score,
        predicted_p10: prediction.predicted_p10,
        predicted_p90: prediction.predicted_p90,
      },
    ],
    ip_hash: key,
  };
  const { error } = await c.from("hn_user_submissions").insert(row);
  if (error) {
    console.error("[submit] insert failed:", error.message);
    return res.status(500).json({ error: "submit_failed" });
  }
  // fire-and-forget audit
  c.from("hn_predictions_audit")
    .insert({
      submission_id: id,
      model_version: prediction.model_version,
      features_jsonb: features,
      prediction_jsonb: prediction,
      latency_ms: latency,
    })
    .then(() => {});

  return res.status(201).json({ id, prediction, neighbors: row.top_neighbors });
}
