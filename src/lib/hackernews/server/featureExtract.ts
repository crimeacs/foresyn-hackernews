// Feature extraction for the HN virality predictor.
// Same vector shape used at training time (scripts/hackernews/train_predictor.py)
// and at inference time (api/hackernews/predict.ts). Keep the two in lockstep.

import type { Neighbor } from "./similar";
import domainCountsRaw from "@/lib/hackernews/model/v1_domain_counts.json";
import domainMeanLogRaw from "@/lib/hackernews/model/v1_domain_mean_log_score.json";
import featuresMeta from "@/lib/hackernews/model/v1_features.json";

// Top-1000 domains from the corpus, precomputed. Long tail (~28K domains
// not in this map) defaults to 0 — same behavior the trainer emits for
// rare domains via log1p(0)=0.
const DOMAIN_COUNTS: Record<string, number> = domainCountsRaw as Record<string, number>;
// Mean log1p(score) per domain, top-1000. Lets the model finally tell
// e.g. github.com (mean ~3.3 = 26 pts) apart from medium.com (mean ~2.0
// = 6 pts) for the same title.
const DOMAIN_MEAN_LOG: Record<string, number> = domainMeanLogRaw as Record<string, number>;

// v2: viral_direction = cos(query_emb, mean(viral_train) - mean(dead_train)).
// Centroid is shipped in v1_features.json by the trainer. Empty array when
// the trainer didn't compute one (older v1 builds) — feature falls back to 0.
const VIRAL_CENTROID: Float32Array = (() => {
  const c = (featuresMeta as { viral_direction_centroid?: number[] }).viral_direction_centroid;
  return Array.isArray(c) ? new Float32Array(c) : new Float32Array(0);
})();

function dotProduct(a: Float32Array, b: Float32Array): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

export type RawInput = {
  title: string;
  url: string | null;
  body: string | null;
  // Inference-time clock — defaults to now() — so the kNN-derived "recency"
  // features measure neighbor age relative to when this prediction is made.
  now?: Date;
};

export type FeatureVector = {
  // kNN-derived
  nbr_count: number;
  nbr_score_p10: number;
  nbr_score_p50: number;
  nbr_score_p90: number;
  nbr_score_max: number;
  nbr_score_mean: number;
  nbr_density: number;
  nbr_recency_mean_days: number;
  nbr_frontpage_rate: number;
  nbr_count_above_100: number;
  // time
  hour_sin: number;
  hour_cos: number;
  dow_sin: number;
  dow_cos: number;
  is_weekend: number;
  // domain
  domain_log_count: number;
  domain_mean_log_score: number;
  is_github: number;
  is_arxiv: number;
  is_youtube: number;
  is_blog_heuristic: number;
  has_url: number;
  // title craft
  title_len_chars: number;
  title_len_words: number;
  has_question_mark: number;
  has_show_hn: number;
  has_ask_hn: number;
  has_colon: number;
  starts_with_year: number;
  all_caps_ratio: number;
  digit_ratio: number;
  has_brackets: number;
  // v2: cos(query_emb, viral_centroid) — global semantic prior on virality
  viral_direction: number;
};

export const FEATURE_NAMES: (keyof FeatureVector)[] = [
  "nbr_count",
  "nbr_score_p10",
  "nbr_score_p50",
  "nbr_score_p90",
  "nbr_score_max",
  "nbr_score_mean",
  "nbr_density",
  "nbr_recency_mean_days",
  "nbr_frontpage_rate",
  "nbr_count_above_100",
  "hour_sin",
  "hour_cos",
  "dow_sin",
  "dow_cos",
  "is_weekend",
  "domain_log_count",
  "domain_mean_log_score",
  "is_github",
  "is_arxiv",
  "is_youtube",
  "is_blog_heuristic",
  "has_url",
  "title_len_chars",
  "title_len_words",
  "has_question_mark",
  "has_show_hn",
  "has_ask_hn",
  "has_colon",
  "starts_with_year",
  "all_caps_ratio",
  "digit_ratio",
  "has_brackets",
  "viral_direction",
];

function quantile(sortedAsc: number[], q: number): number {
  if (sortedAsc.length === 0) return 0;
  const idx = (sortedAsc.length - 1) * q;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sortedAsc[lo];
  return sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (idx - lo);
}

function hostnameOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

export function buildFeatures(args: {
  raw: RawInput;
  neighbors: Neighbor[];
  // v2: query embedding from the production embedder. Required for
  // viral_direction; if absent the feature degrades to 0.
  queryEmbedding?: Float32Array;
}): FeatureVector {
  const { raw, neighbors } = args;
  const now = raw.now ?? new Date();
  const nbrScores = neighbors
    .map((n) => Math.log1p(Math.max(0, n.hn_score ?? 0)))
    .filter((v) => Number.isFinite(v));
  const nbrSorted = [...nbrScores].sort((a, b) => a - b);
  const nbrMean = nbrScores.length ? nbrScores.reduce((a, b) => a + b, 0) / nbrScores.length : 0;
  const cosines = neighbors.map((n) => n.cosine);
  const density = cosines.length ? cosines.reduce((a, b) => a + b, 0) / cosines.length : 0;
  // Train/inference distribution match: training computed neighbor age as
  // (candidate.time - neighbor.time) for each row in the corpus. The corpus
  // ended ~mid-2026, so the largest age in training was ~the corpus span
  // (~6-8 years for the oldest 2018 neighbor of a 2024 candidate). For a
  // user draft submitted now, the candidate is "now" but neighbors are from
  // the corpus, so the gap can be larger than anything training saw — the
  // model walks off-distribution and the trained LightGBM collapses to ~0.
  // Cap at the training-distribution maximum so the model stays in-domain.
  const RECENCY_TRAINING_MAX_DAYS = 1500; // ~4 years; conservative upper bound on training distribution
  const recencyDays = neighbors.map((n) => {
    if (!n.posted_at) return 365;
    const t = new Date(n.posted_at).getTime();
    if (Number.isNaN(t)) return 365;
    const raw = Math.max(0, (now.getTime() - t) / 86400000);
    return Math.min(RECENCY_TRAINING_MAX_DAYS, raw);
  });
  const recencyMean = recencyDays.length ? recencyDays.reduce((a, b) => a + b, 0) / recencyDays.length : 365;
  const fpHits = neighbors.filter((n) => (n.hn_score ?? 0) >= 100 || (n.descendants ?? 0) >= 50).length;
  const fpRate = neighbors.length ? fpHits / neighbors.length : 0;
  const above100 = neighbors.filter((n) => (n.hn_score ?? 0) >= 100).length;

  // Day-of-week encoding has to match Python's weekday() convention
  // (Mon=0..Sun=6) so dow_sin/dow_cos produce the same values training
  // saw. JS getUTCDay() returns Sun=0..Sat=6 — rotate by +6 mod 7.
  const jsDow = now.getUTCDay();
  const dow = (jsDow + 6) % 7;
  const hour = now.getUTCHours();
  const TWO_PI = 2 * Math.PI;
  const hourSin = Math.sin((TWO_PI * hour) / 24);
  const hourCos = Math.cos((TWO_PI * hour) / 24);
  const dowSin = Math.sin((TWO_PI * dow) / 7);
  const dowCos = Math.cos((TWO_PI * dow) / 7);
  // is_weekend works in either convention — Sat/Sun are 5/6 in Python.
  const isWeekend = dow === 5 || dow === 6 ? 1 : 0;

  const host = hostnameOf(raw.url);
  const isGithub = host === "github.com" ? 1 : 0;
  const isArxiv = host === "arxiv.org" ? 1 : 0;
  const isYoutube = host === "youtube.com" || host === "youtu.be" ? 1 : 0;
  // Match Python's substring semantics: any of these as a substring of host.
  // Bare `medium.com` / `wordpress.com` (no subdomain prefix) hit too.
  const BLOG_NEEDLES = ["substack.com", "medium.com", "wordpress.com", ".blog"];
  const isBlog = host && BLOG_NEEDLES.some((s) => host.includes(s)) ? 1 : 0;
  const hasUrl = raw.url ? 1 : 0;
  // Match training: log1p(corpus_count_of_domain). v1_domain_counts.json
  // ships the top-1000 domains from the corpus; long-tail unknowns get 0
  // which is also what the trainer emits for rare/unseen domains.
  const domainLogCount = host ? Math.log1p(DOMAIN_COUNTS[host] ?? 0) : 0;
  // Mean log1p(score) per domain — the actual "this domain tends to do well"
  // signal that domain_log_count couldn't carry on its own.
  const domainMeanLogScore = host ? (DOMAIN_MEAN_LOG[host] ?? 0) : 0;

  const title = raw.title || "";
  const lower = title.toLowerCase();
  const words = title.split(/\s+/).filter(Boolean);
  const letters = title.replace(/[^A-Za-z]/g, "");
  const upper = title.replace(/[^A-Z]/g, "");
  const digits = title.replace(/[^0-9]/g, "");

  return {
    nbr_count: neighbors.length,
    nbr_score_p10: quantile(nbrSorted, 0.1),
    nbr_score_p50: quantile(nbrSorted, 0.5),
    nbr_score_p90: quantile(nbrSorted, 0.9),
    nbr_score_max: nbrSorted.length ? nbrSorted[nbrSorted.length - 1] : 0,
    nbr_score_mean: nbrMean,
    nbr_density: density,
    nbr_recency_mean_days: recencyMean,
    nbr_frontpage_rate: fpRate,
    nbr_count_above_100: above100,
    hour_sin: hourSin,
    hour_cos: hourCos,
    dow_sin: dowSin,
    dow_cos: dowCos,
    is_weekend: isWeekend,
    domain_log_count: domainLogCount,
    domain_mean_log_score: domainMeanLogScore,
    is_github: isGithub,
    is_arxiv: isArxiv,
    is_youtube: isYoutube,
    is_blog_heuristic: isBlog,
    has_url: hasUrl,
    title_len_chars: title.length,
    title_len_words: words.length,
    has_question_mark: title.includes("?") ? 1 : 0,
    has_show_hn: lower.startsWith("show hn") ? 1 : 0,
    has_ask_hn: lower.startsWith("ask hn") ? 1 : 0,
    has_colon: title.includes(":") ? 1 : 0,
    starts_with_year: /^(19|20)\d{2}/.test(title) ? 1 : 0,
    all_caps_ratio: letters.length ? upper.length / letters.length : 0,
    digit_ratio: title.length ? digits.length / title.length : 0,
    has_brackets: /[\[\]]/.test(title) ? 1 : 0,
    viral_direction: args.queryEmbedding ? dotProduct(args.queryEmbedding, VIRAL_CENTROID) : 0,
  };
}

export function featuresToArray(f: FeatureVector): number[] {
  return FEATURE_NAMES.map((k) => f[k]);
}
