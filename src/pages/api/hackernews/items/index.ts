import type { NextApiRequest, NextApiResponse } from "next";
import { listFrontPage, listSubmissions } from "@/lib/hackernews/server/data";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "method_not_allowed" });
  }
  const mode = (req.query.mode ?? "front").toString();
  const n = Math.min(parseInt((req.query.n ?? "30").toString(), 10) || 30, 100);
  if (mode === "front") {
    const items = await listFrontPage(n);
    return res.status(200).json({ mode, items });
  }
  if (mode === "new") {
    const items = await listSubmissions(n);
    return res.status(200).json({ mode, items });
  }
  return res.status(400).json({ error: "bad_mode" });
}
