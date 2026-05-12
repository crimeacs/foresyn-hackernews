# Foresyn HN

A pixel-faithful Hacker News clone with a virality predictor and a live calibration ledger.

Paste a draft title + URL → get a predicted score (raw HN points + p10/p90 + virality 0-99), the top-5 similar past hits, the simulated takedown comments your post would attract, and auto-generated rewrites that climb. Every 10 minutes the same model scores HN's actual live front page and the predicted-vs-actual ledger gets published.

Powering [`hackernews.foresyn.ai`](https://hackernews.foresyn.ai). This is the full engine: frontend, prediction API, training scripts, and Supabase schema.

> Built by [Artemii Novoselov](https://github.com/crimeacs) over a weekend. MIT licensed.

## What's in here

```
src/
├── pages/hackernews/        # Next.js Pages-router routes (mounted at /hackernews/* — see "Routing")
│   ├── index.tsx            #   front page + submit form
│   ├── submit.tsx           #   bare submit page
│   ├── item/[id].tsx        #   one draft + score + rewrites + comment sim
│   ├── news.tsx + news/[page].tsx   #   chronological feed
│   ├── leaderboard.tsx      #   top drafts by predicted virality
│   ├── predictions.tsx              #   live HN front page scored every 10 min
│   ├── predictions/story/[item_id]  #   per-story predicted-vs-actual timeline
│   └── about.tsx                    #   model card + holdout metrics
├── pages/api/hackernews/            # API routes
│   ├── predict.ts                   #   POST title+url → prediction
│   ├── rewrites.ts                  #   POST title → 3 LLM rewrites scored
│   ├── auto-improve.ts              #   SSE: multi-iteration hill-climb
│   ├── comments-simulator.ts        #   SSE: 5 archetypal comments grounded in kNN siblings
│   ├── submissions/[id].ts          #   PATCH submission (edit & rescore)
│   ├── items/[id].ts                #   GET item detail
│   ├── og.tsx                       #   Open Graph card renderer
│   └── {robots,sitemap,llms}.ts     #   SEO surface
├── components/hackernews/   # All the React components
├── lib/hackernews/
│   ├── server/              # Server-only: Supabase client, prediction, kNN, rate limit
│   ├── client/              # Client-only: analytics, share helpers, time-ago
│   └── model/               # LightGBM models compiled to JS via m2cgen + feature schema
└── styles/hackernews.module.css

scripts/                     # Python — corpus ingest, embeddings, training
├── ingest_algolia.py        # pull stories from public HN Algolia API → hn_items
├── embed_items.py           # embed titles+bodies via Gemini text-embedding-004 → hn_item_embeddings
├── embed_service.py         # optional sentence-transformers sidecar (FastAPI)
├── train_predictor.py       # train LightGBM heads (regressor + p10/p90 + frontpage classifier)
├── train_predictor_v2.py    # v2 with chunked numpy kNN over the full corpus, time-causal
└── train_when_ready.sh      # one-shot orchestrator: polls corpus → ingests → trains → commits

supabase/migrations/
└── 0001_init.sql            # All tables + RPC functions in one file
```

## Quick start

1. **Create a Supabase project.** Hosted is fine; halfvec (pgvector >= 0.5) and pg_trgm need to be available.
2. **Apply the schema:**
   ```bash
   # via supabase CLI:
   supabase link --project-ref YOUR-PROJECT-REF
   supabase db push
   # OR: paste supabase/migrations/0001_init.sql into the Supabase SQL editor.
   ```
3. **Set up env vars.** Copy `.env.example` → `.env.local` and fill in:
   - `SUPABASE_URL`, `SUPABASE_SERVICE_KEY` — from project settings
   - `GEMINI_API_KEY` — from https://aistudio.google.com/app/apikey
4. **Ingest the corpus.** Pulls top-scoring HN stories from the public Algolia API:
   ```bash
   python -m venv .venv && source .venv/bin/activate
   pip install supabase requests numpy pandas aiohttp
   python scripts/ingest_algolia.py --min-score 5 --limit 50000
   ```
   You can stop / resume; it's idempotent on `(id)`.
5. **Embed the corpus.** Costs ~$1 per 10K rows on Gemini text-embedding-004:
   ```bash
   python scripts/embed_items.py --batch-size 64
   ```
6. **Train the predictor:**
   ```bash
   pip install lightgbm scikit-learn m2cgen
   python scripts/train_predictor_v2.py --output-dir src/lib/hackernews/model
   ```
   Produces 4 model files (regressor, p10, p90, frontpage classifier) plus `v1_metrics.json` (holdout ρ + MAE + AUC) and `v1_features.json` (feature schema). The website's `/about` page reads `v1_metrics.json` at build time so you cannot quietly inflate the numbers later.
7. **Run the dev server:**
   ```bash
   npm install
   npm run dev
   # → http://localhost:3000
   ```

## Routing

This repo uses Next.js **Pages Router**. All routes live under `src/pages/hackernews/*` rather than at the root — that's the layout the engine ships in, because in the original Foresyn monorepo a middleware rewrite serves `hackernews.foresyn.ai/<path>` from `/hackernews/<path>`.

You have two options:

**Option A — keep the `/hackernews/` prefix.** Easiest. Pages live at `localhost:3000/hackernews`, `localhost:3000/hackernews/news`, etc.

**Option B — mount at the root.** Move every file from `src/pages/hackernews/<x>` to `src/pages/<x>` (and `src/pages/api/hackernews/<x>` to `src/pages/api/<x>`), then search-and-replace the `/hackernews/` prefix in the JSX. The components and lib code don't need to change.

If you're deploying to a subdomain (e.g., `hn.example.com`), Option A + a host-conditional rewrite in `next.config.js` is cleanest:

```js
async rewrites() {
  return [{ source: '/:path*', destination: '/hackernews/:path*', has: [{ type: 'host', value: 'hn.example.com' }] }];
}
```

## Architecture notes

**Predictor.** LightGBM gradient-boosted regressor trained on a 148K-story HN corpus, plus α=0.1/0.9 quantile heads for the prediction interval, plus a binary classifier head for "score ≥ 100." All four models are converted to plain JavaScript via [`m2cgen`](https://github.com/BayesWitnesses/m2cgen) so inference runs in the Vercel function with zero ML runtime dependency. ~10 MB bundle, sub-millisecond inference.

**Feature vector (31-dim, see `src/lib/hackernews/model/v1_features.json`):**
- kNN-derived (16): neighbor score p10/p50/p90, max, mean log, frontpage rate, mean cosine, recency, etc. Computed from a top-50 cosine-neighbor lookup at query time.
- Title craft (7): length in chars + words, has-question, has-show-prefix, has-ask-prefix, has-colon, digit ratio.
- Time (4): hour-of-day sin/cos, day-of-week, is-weekend.
- Domain priors (4): one-hot of top-N domains, log frequency, target-encoded mean log score.

**kNN.** halfvec(3072) embeddings stored in Postgres via [pgvector](https://github.com/pgvector/pgvector); HNSW index over a binary-quantized prefilter then cosine rescore on the half-precision vectors. The hybrid pattern keeps queries fast at corpus sizes the naive halfvec HNSW would crawl on. See `hn_search_items_by_embedding` in the migration.

**Time-causal training.** All kNN features at training time are computed over `neighbor.time < candidate.time` so the model can't peek at the future. This is the part most "I trained a model on HN" attempts get wrong; chronological-split alone isn't enough if the neighbor lookup leaks.

**Comment simulator.** Top-5 high-scoring kNN neighbors → Gemini Flash with a 5-shot prompt → 5 archetypal comment-comment pairs (the-skeptic, the-pedant, the-tangent, the-supportive, the-correction). Each comment cites the neighbor that motivated it, so the simulation is grounded, not riffed.

**Rewriter.** Same neighbor-grounded prompt; generates 3-5 title variants, scores each through the live predictor, keeps the ones that beat the base score. Auto-improve runs N rounds of this and shows the climb.

**Calibration ledger.** A cron (or systemd timer) hits `/api/hackernews/score-frontpage` every 10 min, pulls HN's top 30 via the Firebase API, scores each through the same model, and writes to `hn_frontpage_snapshots`. The `/predictions` page renders the predicted-vs-actual delta in real time. The `/predictions/story/[item_id]` page shows the per-story prediction timeline.

## What this isn't

- It's not a replacement for posting good content.
- The holdout Spearman ρ ~ 0.33 is in line with the published HN-prediction literature (ontology2 2014 logistic regression AUC 0.77, Dubach 2024-25 BERT fine-tunes AUC 0.65-0.69). Early-vote stochasticity caps the achievable signal — don't expect ρ > 0.6 honestly.
- The Algolia-ingested corpus is biased toward stories that already cleared HN's "show me content" minimums. It does not include `/newest` dropouts. The model knows nothing about the bottom 80% of submissions.
- The comment simulator is a riff on what kinds of comments similar posts attracted. It's directionally honest, not literally predictive.

## Contributing

PRs welcome. A few high-leverage directions:

- **Feature additions.** The 31-feature schema is conservative; user-history features (karma, prior post mean log-score) would lift ρ meaningfully if you have the author data ingested. The comment payload also has rich signals (early-comment sentiment, top-commenter karma) that aren't in the current vector.
- **A second corpus source.** The Algolia API has score ceilings on its ingest. BigQuery's `bigquery-public-data.hacker_news.full` has full historical fidelity. A `scripts/ingest_bigquery.py` would be welcome.
- **A better calibration metric.** Spearman ρ is fine but precision-at-K=30 is what HN's audience actually cares about (the front page is 30 slots). Surfacing per-K precision in the calibration trend would be high-value.

## Acknowledgments

- The original 2014 baseline by [Paul Houle](https://ontology2.com/essays/HackerNewsRanking/) for the title-only logistic regression that everyone's been trying to beat for a decade.
- [Philipp Dubach](https://philippdubach.com)'s 2024-25 BERT fine-tuning work and the honest accuracy numbers.
- Hacker News and Y Combinator for the platform, the trade dress, and the patience for clones. Not affiliated with Hacker News or Y Combinator. A Foresyn project.

## License

MIT. See [LICENSE](LICENSE).
