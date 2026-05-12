import { client } from "./data";
import { embeddingToLiteral } from "./gemini";

export type Neighbor = {
  item_id: number;
  cosine: number;
  title: string;
  hn_score: number | null;
  descendants: number | null;
  domain: string | null;
  posted_at: string | null;
};

/** Top-N cosine neighbors via the hn_search_items_by_embedding RPC. */
export async function similarItems(args: {
  embedding: Float32Array;
  limit: number;
  minScore?: number;
  beforeTime?: string | null;
}): Promise<Neighbor[]> {
  const { data, error } = await client().rpc("hn_search_items_by_embedding", {
    p_embedding: embeddingToLiteral(args.embedding),
    p_limit: args.limit,
    p_min_score: args.minScore ?? 0.0,
    p_before_time: args.beforeTime ?? null,
  });
  if (error) throw new Error(`hn_search_items_by_embedding: ${error.message}`);
  return (data ?? []) as Neighbor[];
}
