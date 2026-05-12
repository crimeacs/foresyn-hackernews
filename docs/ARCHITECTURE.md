# Architecture

The two-page tour of what's going on inside Foresyn HN.

## Request flow: `POST /api/hackernews/predict`

```
client
  │  { title, url, body }
  ▼
predict.ts (Next.js API route, Node runtime)
  │
  ├──► gemini.ts  ───► Gemini text-embedding-004  ─────► halfvec(3072)
  │                                                     (~150-250ms — slow leg)
  │
  ├──► hn_search_items_by_embedding RPC ────► pgvector HNSW
  │                                           (binary-prefilter + cosine rescore)
  │                                           ───► top-50 neighbor rows
  │                                                (~30-80ms at 100k-1M corpus)
  │
  ├──► featureExtract.ts ───► 31-dim feature vector
  │     (16 kNN-derived + 7 title-craft + 4 time + 4 domain)
  │
  ├──► predictLgbm.ts ───► v1_regressor / quantile_10 / quantile_90 / frontpage
  │     (m2cgen-compiled JS; no ML runtime; sub-ms inference each)
  │
  ├──► virality.ts → score 0-99 + band + label
  ├──► diagnose.ts → human-readable feature contributions
  │
  └──► hn_predictions_audit (append-only) + return JSON
```

End-to-end p50: ~280ms cached, ~500ms cold (Gemini embedding dominates).

## Training flow

```
public Algolia HN search API
  │
  ▼  scripts/ingest_algolia.py
hn_items (100k+ rows)
  │
  ▼  scripts/embed_items.py
hn_item_embeddings (halfvec(3072) + binary-quantized)
  │
  ▼  scripts/train_predictor_v2.py
  │
  │  1. chronological train/val/holdout split (no random splits — leakage)
  │  2. chunked numpy kNN over the corpus, time-causal
  │     (neighbor.time < candidate.time always — same constraint as prod)
  │  3. LightGBM training:
  │      ┌─ regressor (log1p(score), MSE)
  │      ├─ quantile head α=0.1 (p10)
  │      ├─ quantile head α=0.9 (p90)
  │      └─ binary classifier (score ≥ 100, isotonic-calibrated)
  │  4. m2cgen export → v1_*.js (pure JS, no ML runtime)
  │  5. holdout metrics → v1_metrics.json (read by /about at build time)
  │
  ▼
src/lib/hackernews/model/
  ├── v1_regressor.js          (~2 MB)
  ├── v1_quantile_10.js
  ├── v1_quantile_90.js
  ├── v1_frontpage.js
  ├── v1_features.json         (feature schema + top-N domain list)
  ├── v1_domain_counts.json
  ├── v1_domain_mean_log_score.json
  └── v1_metrics.json          (holdout ρ, MAE, AUC, P@30)
```

## Calibration loop

```
cron every 10 min  ───►  Firebase HN API (top 30 stories)
                          │
                          ▼
                       predict.ts  (same code path as user-facing predictions)
                          │
                          ▼
                       hn_frontpage_snapshots
                          │
                          ▼
   /predictions page reads last snapshot → live ρ + MAE + bias
   /predictions/story/[item_id] reads all snapshots for one story
```

The cron isn't in this repo — it's a 30-line script that hits a `POST /api/hackernews/score-frontpage` endpoint you'd add. The simplest deployment is a Vercel Cron Job (Hobby tier caps daily, so for 10-min cadence use a free systemd timer on any VM).

## Why the design is the way it is

- **Pure-JS inference, no ML runtime.** Vercel function cold-start is a real problem for any Python-backed predictor; ONNX-in-TS or m2cgen-compiled JS sidesteps it entirely. ~10MB bundle but it serves <50ms warm. This was the single biggest engineering call.
- **Binary-prefilter + halfvec rescore.** Plain pgvector HNSW on a 3072-dim halfvec crawls past ~100k rows. The hybrid (Hamming search over `bit(3072)` then cosine rescore over the candidates) keeps queries under 80ms at 1M-row scale.
- **Time-causal kNN at training time.** This is the part most "I trained on HN" projects get wrong. Chronological train/val split alone isn't enough — the neighbor lookup itself has to enforce `neighbor.time < candidate.time` or the model learns to cheat from future data.
- **Server-side rate limiting + audit table.** Every prediction is logged with the feature vector for post-hoc debugging. Not RGPD-grade; don't store anything you wouldn't put in a server log.
- **Comments simulator is neighbor-grounded, not riffed.** The 5 archetypal comments cite specific kNN-retrieved neighbor stories as the motivating data point. Cheaper than a fine-tune; lands close enough to ground truth that HN's "this is just GPT" tells don't fire.

## Cost envelope

Per prediction:
- Gemini embedding: ~$0.00001 / call
- Optional Gemini rewriter call (3 rewrites): ~$0.0005
- Optional Gemini comment-simulator call (5 comments): ~$0.005

At ~1000 predictions/day, total Gemini spend is well under $5/month. Supabase free tier handles the storage + HNSW comfortably up to ~500k corpus rows.

## What this isn't

- Not RGPD-clean out of the box. The audit table logs IP hashes; surface that in your privacy policy if you deploy.
- Not auth-guarded. Anyone can POST predictions. Add a rate-limit / captcha layer if you expect abuse.
- Not a model you should retrain on your own data and claim novel results without re-running the holdout split. The chronological split / time-causal kNN are critical; copy them, don't shortcut them.
