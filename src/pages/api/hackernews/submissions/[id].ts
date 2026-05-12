import type { NextApiRequest, NextApiResponse } from "next";
import { embedQuery } from "@/lib/hackernews/server/gemini";
import { similarItems } from "@/lib/hackernews/server/similar";
import { buildFeatures } from "@/lib/hackernews/server/featureExtract";
import { predict } from "@/lib/hackernews/server/predict";
import { client } from "@/lib/hackernews/server/data";
import { checkRate, clientIp, ipHash } from "@/lib/hackernews/server/rateLimit";

export const config = { maxDuration: 60 };

type Body = {
  title?: string;
  url?: string;
  body?: string;
};

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "PATCH" && req.method !== "POST") {
    res.setHeader("Allow", "PATCH, POST");
    return res.status(405).json({ error: "method_not_allowed" });
  }
  const id = (req.query.id ?? "").toString();
  if (!id) return res.status(400).json({ error: "id_required" });

  const ip = clientIp(req.headers as Record<string, string | string[] | undefined>);
  const key = ipHash(ip);
  if (!checkRate(`edit:${key}`, 30, 60_000)) {
    return res.status(429).json({ error: "rate_limited" });
  }

  const c = client();
  const { data: existing, error: fetchErr } = await c
    .from("hn_user_submissions")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (fetchErr) return res.status(500).json({ error: "fetch_failed" });
  if (!existing) return res.status(404).json({ error: "not_found" });

  const b = (req.body ?? {}) as Body;
  const title = (b.title ?? existing.title).toString().trim();
  if (!title) return res.status(400).json({ error: "title_required" });
  if (title.length > 200) return res.status(400).json({ error: "title_too_long" });
  const text = b.body !== undefined ? (b.body ? b.body.toString().slice(0, 4000) : null) : existing.body;

  let url: string | null = existing.url;
  if (b.url !== undefined) {
    if (!b.url) {
      url = null;
    } else {
      const raw = b.url.toString().trim();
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

  const queryText = `${title}\n${(text ?? "").slice(0, 200)}`.trim();
  const emb = await embedQuery(queryText);
  const neighbors = await similarItems({ embedding: emb, limit: 50, minScore: 0.0 });
  const features = buildFeatures({ raw: { title, url, body: text }, neighbors });
  const prediction = await predict(features);

  const newEntry = {
    at: new Date().toISOString(),
    title,
    url,
    body: text,
    predicted_score: prediction.predicted_score,
    predicted_p10: prediction.predicted_p10,
    predicted_p90: prediction.predicted_p90,
  };
  const history = Array.isArray(existing.edit_history) ? existing.edit_history.slice(-19) : [];
  history.push(newEntry);

  const { error } = await c
    .from("hn_user_submissions")
    .update({
      title,
      url,
      body: text,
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
      edit_history: history,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (error) return res.status(500).json({ error: "update_failed" });

  return res.status(200).json({ id, prediction, neighbors: neighbors.slice(0, 5) });
}
