// Gemini Flash embedding for hackernews.foresyn.ai.
// Mirrors the techweek client (gemini-embedding-001 / 3072 dims) so we can
// reuse the halfvec(3072) column shape and HNSW index pattern.

const EMBED_MODEL = "gemini-embedding-001";

function apiKey(): string {
  const k =
    process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || process.env.GOOGLE_GENAI_API_KEY;
  if (!k) throw new Error("GEMINI_API_KEY (or GOOGLE_API_KEY) is not set");
  return k;
}

async function embed(text: string, taskType: "RETRIEVAL_QUERY" | "RETRIEVAL_DOCUMENT"): Promise<Float32Array> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${EMBED_MODEL}:embedContent?key=${apiKey()}`;
  const body = {
    model: `models/${EMBED_MODEL}`,
    content: { parts: [{ text }] },
    taskType,
  };
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`embed HTTP ${res.status}: ${await res.text()}`);
      const json = (await res.json()) as { embedding?: { values?: number[] } };
      const v = json.embedding?.values;
      if (!v || v.length !== 3072) throw new Error(`embed bad shape: ${v?.length ?? "missing"}`);
      return new Float32Array(v);
    } catch (e) {
      lastErr = e;
      if (attempt < 2) await new Promise((r) => setTimeout(r, 800 * Math.pow(2, attempt)));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("gemini embed failed");
}

export function embedQuery(text: string): Promise<Float32Array> {
  return embed(text, "RETRIEVAL_QUERY");
}

export function embedDocument(text: string): Promise<Float32Array> {
  return embed(text, "RETRIEVAL_DOCUMENT");
}

export function embeddingToLiteral(emb: Float32Array): string {
  // pgvector halfvec literal — same shape the techweek RPC accepts.
  return `[${Array.from(emb).map((v) => v.toPrecision(5)).join(",")}]`;
}

const REWRITE_MODEL = "gemini-flash-latest";

export async function rewriteTitle(args: {
  title: string;
  url: string | null;
  body: string | null;
  neighborTitles: string[];
  weaknesses?: string[];
  // LightGBM ablation deltas for the base draft. Negative-delta features
  // are what's *hurting* the prediction; positive ones are *helping*.
  // Feeding these to the rewriter gives it concrete numerical targets
  // ("viral_direction is at -0.58, push it positive") rather than just
  // human-readable rules-of-thumb.
  featureContributions?: { name: string; delta: number }[];
  // Optional round-2 feedback: known winners/losers from a prior scoring
  // round. When present, the prompt pivots from "wide strategy search" to
  // "amplify what worked, avoid what didn't, beat the score-to-beat."
  winners?: { title: string; score: number }[];
  losers?: { title: string; score: number }[];
  scoreToBeat?: number;
}): Promise<string[]> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${REWRITE_MODEL}:generateContent?key=${apiKey()}`;
  const examples = args.neighborTitles
    .slice(0, 10)
    .map((t, i) => `${i + 1}. ${t}`)
    .join("\n");
  const weaknessBlock = (args.weaknesses ?? []).length > 0
    ? `\n\nDIAGNOSED WEAKNESSES (the model already identified what's hurting this title — your rewrites MUST fix at least one of these per candidate):\n${(args.weaknesses ?? []).map((w) => `- ${w}`).join("\n")}\n`
    : "";

  // Inject feature contributions: the LightGBM model's own per-feature
  // ablation deltas. Hurts (delta<0) are knobs to push positive; helps are
  // signals to preserve. Friendly explanations for the non-obvious feature
  // names so the LLM has actionable hooks.
  const FEATURE_HINTS: Record<string, { hurt: string; help: string }> = {
    viral_direction: {
      hurt: "your title's embedding sits closer to historically dead posts than viral hits. Reframe toward classic HN topics (system design, contrarian opinion, performance, security, indie devs, simple tools).",
      help: "your title's embedding sits in the viral direction — keep that semantic flavor.",
    },
    nbr_score_mean: {
      hurt: "the 50 closest historical posts averaged a low score. Pivot the topic to a livelier neighborhood.",
      help: "your closest neighbors averaged strong scores — strong topic fit.",
    },
    nbr_frontpage_rate: {
      hurt: "few of your neighbors made the front page. Lean into a more proven angle.",
      help: "many neighbors hit the front page — your topic is on a hot streak.",
    },
    has_show_hn: { hurt: "consider whether 'Show HN:' fits — it boosts when there's a built thing to demo.", help: "Show HN prefix is helping. Keep it." },
    has_ask_hn: { hurt: "Ask HN didn't help here — try 'Show HN' or a punchy declarative.", help: "Ask HN framing is working." },
    title_len_words: { hurt: "title length is off the sweet spot (6–14 words). Compress or expand.", help: "title length is in the sweet spot." },
    title_len_chars: { hurt: "title chars are off the sweet spot (40–80). Tighten or extend.", help: "title length is well-tuned." },
    has_question_mark: { hurt: "'?' tends to underperform unless it's an Ask HN — drop it.", help: "the question framing is helping." },
    has_colon: { hurt: "colon-heavy titles can read clinical — consider a punchier alternative.", help: "the colon split is helping the title parse." },
    domain_mean_log_score: { hurt: "this domain has a poor track record on HN — substitute a higher-trust source if accurate.", help: "domain has a strong HN track record — keep it." },
    nbr_recency_mean_days: { hurt: "your neighbors are old; the model penalizes stale topic signals. Reframe toward something current.", help: "neighbors are recent — fresh topic." },
  };
  const fcSorted = (args.featureContributions ?? [])
    .filter((c) => Math.abs(c.delta) > 0.05)
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
    .slice(0, 8);
  const fcBlock = fcSorted.length > 0
    ? `\n\nMODEL FEATURE CONTRIBUTIONS (LightGBM ablation deltas in log-score space — what each feature is doing to the prediction RIGHT NOW):
${fcSorted.map((c) => {
        const sign = c.delta > 0 ? "HELPS" : "HURTS";
        const hint = FEATURE_HINTS[c.name];
        const explanation = hint ? (c.delta > 0 ? hint.help : hint.hurt) : "";
        return `- ${c.name} ${sign} by ${c.delta.toFixed(2)} log-pts${explanation ? ` — ${explanation}` : ""}`;
      }).join("\n")}

PRIORITY: aim each rewrite at flipping the top HURTS positive while preserving the HELPS. The biggest negative is the most important target.\n`
    : "";

  const isRound2 = (args.winners ?? []).length + (args.losers ?? []).length > 0;
  const round2Block = isRound2
    ? `\n\nROUND 2 FEEDBACK — we already ran 8 candidates through the scorer; here is what we learned:

${(args.winners ?? []).length > 0
        ? `WORKED — these scored ABOVE the base draft (${args.scoreToBeat ?? "?"} pts):\n${(args.winners ?? []).map((w) => `- "${w.title}" → ${w.score} pts`).join("\n")}`
        : `NOTHING from round 1 beat the base draft (${args.scoreToBeat ?? "?"} pts).`}

DID NOT WORK — these scored AT-OR-BELOW the base:
${(args.losers ?? []).slice(0, 6).map((l) => `- "${l.title}" → ${l.score} pts`).join("\n")}

For round 2 your job changes: every candidate MUST be a plausible improvement on the BASE (≥ ${args.scoreToBeat ?? "?"} pts). Lean into whatever worked. Do not repeat any strategy that produced a loser unless you fix it materially. Strong HN-native moves to try this round if round 1 missed them: front-load a concrete number, lead with a contrarian claim, name a specific technology, or compress to a 4–7 word punchy declarative.\n`
    : "";

  const prompt = `You are rewriting a Hacker News title to maximize predicted score without lying about the content. The current draft is weak. We will run each candidate through a virality model and keep ONLY rewrites that beat the base; your job is to give us 8 plausible improvements.

DRAFT TITLE: ${args.title}
${args.url ? `URL: ${args.url}` : ""}
${args.body ? `BODY (first 400 chars):\n${args.body.slice(0, 400)}` : ""}

HIGH-SCORING TITLES IN THE SAME NEIGHBORHOOD (the style HN actually upvotes):
${examples}${weaknessBlock}${fcBlock}${round2Block}

Generate EXACTLY 8 alternative titles. Each MUST use a different strategy from the list below — number them 1..8 in your output and follow the strategy literally:

1. SHOW HN / LAUNCH HN / ASK HN prefix — pick the one that fits the content. (Show HN for a built thing; Ask HN for a question; Launch HN only if there's a YC cohort tag.)
2. CONTRARIAN — flip a common assumption. ("X considered harmful", "Stop using X", "X is a myth").
3. NUMBER — front-load a concrete quantity that anchors the value. ("How I cut Y by 80%", "1,211 events, you'll make 6", "Building X in 200 lines").
4. QUESTION — phrase as a HN-native question. ("Why does X always Y?" "What if X were Z?")
5. PERSONAL EXPERIENCE — first-person, time-bounded. ("After 8 years of X, I'm done", "I spent a weekend on X").
6. CONCRETE OUTCOME — name the result/benefit. ("We saved $Nk by X", "From X to Y in N steps").
7. PUNCHY SHORT — strip to 3–7 words, the kind of one-liner HN front-page loves. ("Claude is uncanny", "Postgres is enough", "The Lisp curse").
8. TECHNICAL DEPTH — lead with the specific technology or paper that makes the dev tribe click. ("Implementing X in WebAssembly", "A new approach to X using Y").

Hard constraints for every candidate:
- Must remain factually accurate given the URL/body. If the body is empty, infer reasonably from the title's topic.
- ≤ 80 chars.
- HN house style: no clickbait, no emoji, no marketing tone, no "the ultimate guide".
- Distinct from each other and from the original.

Output ONLY a JSON object: {"rewrites": ["...", ..., "..."]} — exactly 8 entries in the order of the strategies above.`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.75,
        maxOutputTokens: 1024,
        responseMimeType: "application/json",
        responseSchema: {
          type: "object",
          properties: {
            rewrites: { type: "array", items: { type: "string" } },
          },
          required: ["rewrites"],
        },
        // thinkingBudget=0 — schema-constrained generation was punting empty
        // when a thinking pass ran. The 8-strategy prompt is already
        // structured enough that the model doesn't need a thinking pass.
        thinkingConfig: { thinkingBudget: 0 },
      },
    }),
  });
  if (!res.ok) throw new Error(`rewrite HTTP ${res.status}: ${await res.text()}`);
  const json = (await res.json()) as {
    candidates?: { content?: { parts?: { text?: string }[] } }[];
  };
  const text = json.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) return [];
  try {
    const parsed = JSON.parse(text) as { rewrites?: unknown };
    if (!Array.isArray(parsed.rewrites)) return [];
    return parsed.rewrites.filter((s): s is string => typeof s === "string").slice(0, 8);
  } catch {
    return [];
  }
}
