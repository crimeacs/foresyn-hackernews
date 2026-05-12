import type { NextApiRequest, NextApiResponse } from "next";

export default function handler(_req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=3600");
  res.send(
    [
      "# Foresyn Hacker News",
      "",
      "Pixel-faithful Hacker News clone hosting a virality predictor over a kNN-augmented gradient boosting model.",
      "Not affiliated with Hacker News or Y Combinator. A Foresyn project.",
      "",
      "/             — front page (best-of HN by predicted log score)",
      "/news         — newest user submissions",
      "/submit       — submit a draft and get a virality prediction",
      "/item?id=...  — story detail with kNN neighbors and breakdown",
      "/about        — model card with honest holdout metrics",
      "",
      "POST /api/hackernews/predict     — { title, url, body, rewrite? } -> { prediction, neighbors, rewrites }",
      "POST /api/hackernews/submissions — create a persistent submission",
      "PATCH /api/hackernews/submissions/<id> — re-predict on edit",
      "",
    ].join("\n"),
  );
}
