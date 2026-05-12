import type { NextApiRequest, NextApiResponse } from "next";
import { getItem } from "@/lib/hackernews/server/data";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "method_not_allowed" });
  }
  const id = (req.query.id ?? "").toString();
  if (!id) return res.status(400).json({ error: "id_required" });
  const result = await getItem(id);
  if (!result) return res.status(404).json({ error: "not_found" });
  return res.status(200).json(result);
}
