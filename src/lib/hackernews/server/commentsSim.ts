// Archetype simulator — given a draft + kNN neighbors + their real top
// comments, ask Gemini Flash to generate 5 grounded archetype comments.
//
// Output is structured: each comment is labeled with an archetype, the
// motivated_by_neighbor_idx ties it back to one of the neighbors so the UI
// can render "motivated by <neighbor title>" attribution.

import type { Neighbor } from "./similar";
import type { CommentRow } from "./comments";

const FLASH = "gemini-flash-latest";

export type SimulatedComment = {
  archetype: string;
  text: string;
  motivated_by_neighbor_idx: number;
};

const ARCHETYPES = [
  "the-skeptic",
  "the-pedant",
  "the-anecdote",
  "the-historical-precedent",
  "the-correction",
  "the-supportive",
  "the-tangent",
] as const;

function apiKey(): string {
  const k = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!k) throw new Error("GEMINI_API_KEY not set");
  return k;
}

export async function simulateComments(args: {
  title: string;
  url: string | null;
  body: string | null;
  neighbors: Neighbor[];
  commentsByStory: Map<number, CommentRow[]>;
  count?: number;
}): Promise<SimulatedComment[]> {
  const count = args.count ?? 5;
  const usableNeighbors = args.neighbors
    .filter((n) => (args.commentsByStory.get(n.item_id)?.length ?? 0) > 0)
    .slice(0, 5);
  if (usableNeighbors.length === 0) return [];

  const exemplarBlocks = usableNeighbors.map((n, i) => {
    const cs = (args.commentsByStory.get(n.item_id) ?? []).slice(0, 4);
    const lines = cs
      .map((c, j) => `    ${j + 1}. (${c.points ?? 0} pts) ${c.text.replace(/\s+/g, " ").slice(0, 240)}`)
      .join("\n");
    return `Neighbor ${i + 1}: "${n.title}" (${n.hn_score ?? 0} pts, ${(n.posted_at ?? "").slice(0, 10)})\n${lines}`;
  }).join("\n\n");

  const prompt = `You are simulating the comments a Hacker News post would attract, grounded in real top comments from similar past posts.

USER'S DRAFT:
Title: ${args.title}
URL: ${args.url ?? "(none)"}
${args.body ? `Body: ${args.body.slice(0, 500)}` : ""}

REAL TOP COMMENTS ON SIMILAR PAST HN POSTS (these are ground truth — every generated comment must imitate the *style and angle* of one of these, not the surface text):

${exemplarBlocks}

Generate ${count} distinct comments your draft would attract. The realistic HN length distribution skews short: ~40% of real top comments are one sentence, ~40% are two sentences, only ~20% run longer.

Match that mix:
- 2 comments must be VERY SHORT (15–80 chars, one terse sentence — the kind of pithy reply that gets upvoted on its own).
- 2 comments must be MEDIUM (100–250 chars, one or two sentences).
- 1 comment may be LONGER (300–500 chars, multi-clause argument).

Each comment must:
- Read like a real HN comment (no marketing tone, no emoji, no "great post!"). HN voice: terse, opinionated, often pedantic, often citing personal experience. Short comments especially: punchy, declarative, sometimes just a counter-claim or a one-liner.
- Reference the USER'S draft (not the neighbor post). The comment is about the user's submission.
- Be labeled with exactly ONE archetype from this set: ${ARCHETYPES.join(", ")}.
- Cover a mix of archetypes — don't return five skeptics.
- Cite \`motivated_by_neighbor_idx\` (1..${usableNeighbors.length}) — the neighbor whose comment-style your generation most closely mirrors.

Output ONLY a JSON object: {"comments":[{"archetype":"...","text":"...","motivated_by_neighbor_idx":N}, ...]}.`;

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${FLASH}:generateContent?key=${apiKey()}`;
  const schema = {
    type: "object",
    properties: {
      comments: {
        type: "array",
        items: {
          type: "object",
          properties: {
            archetype: { type: "string" },
            text: { type: "string" },
            motivated_by_neighbor_idx: { type: "integer" },
          },
          required: ["archetype", "text", "motivated_by_neighbor_idx"],
        },
      },
    },
    required: ["comments"],
  };
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.65,
        maxOutputTokens: 1024,
        responseMimeType: "application/json",
        responseSchema: schema,
        thinkingConfig: { thinkingBudget: 0 },
      },
    }),
  });
  if (!res.ok) throw new Error(`gemini sim HTTP ${res.status}: ${await res.text()}`);
  const json = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
  const text = json.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) return [];
  try {
    const parsed = JSON.parse(text) as { comments?: SimulatedComment[] };
    return (parsed.comments ?? [])
      .filter((c) => typeof c.text === "string" && c.text.trim().length > 0)
      .slice(0, count)
      .map((c) => ({
        archetype: typeof c.archetype === "string" ? c.archetype : "the-anecdote",
        text: c.text.trim(),
        motivated_by_neighbor_idx: Number.isFinite(c.motivated_by_neighbor_idx)
          ? Math.max(1, Math.min(usableNeighbors.length, c.motivated_by_neighbor_idx))
          : 1,
      }));
  } catch {
    return [];
  }
}
