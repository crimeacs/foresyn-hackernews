// Trained LightGBM predictor — pure-JS via m2cgen, no runtime stack.
// Each model is a stack of nested if-else over the 31-feature input vector.
// Total bundle weight ~10 MB; sub-ms inference; ships in the Vercel function.
//
// Replaces the 6-feature heuristic blend that has been live since launch.
// Holdout metrics (chronological split, see /about):
//   Spearman ρ   0.643
//   MAE log      1.256
//   AUC frontpage 0.888
//   Precision@30 1.000

import type { FeatureVector } from "./featureExtract";
import { virality, type Virality } from "./virality";
import { diagnose, type Diagnostic } from "./diagnose";
import featuresMeta from "@/lib/hackernews/model/v1_features.json";

// m2cgen-emitted scoring functions. Each takes number[] (length 31) and
// returns either a scalar (regressor / quantile heads) or [p_neg, p_pos]
// for the binary classifier.
import { v1_regressor_score } from "@/lib/hackernews/model/v1_regressor.js";
import { v1_quantile_10_score } from "@/lib/hackernews/model/v1_quantile_10.js";
import { v1_quantile_90_score } from "@/lib/hackernews/model/v1_quantile_90.js";
import { v1_frontpage_score } from "@/lib/hackernews/model/v1_frontpage.js";

export type Prediction = {
  predicted_log_score: number;
  predicted_score: number;
  predicted_p10: number;
  predicted_p90: number;
  predicted_p_frontpage: number;
  virality: Virality;
  feature_contributions: { name: string; delta: number }[];
  diagnostic: Diagnostic;
  model_version: string;
};

const FEATURE_NAMES = featuresMeta.feature_names as string[];
const ISO_X = featuresMeta.isotonic_x as number[];
const ISO_Y = featuresMeta.isotonic_y as number[];
const MODEL_VERSION = featuresMeta.model_version as string;

// Build the feature vector in the exact order the models were trained on.
// FEATURE_NAMES is the source of truth for the column order.
function vectorize(f: FeatureVector): number[] {
  // The TS FeatureVector is a flat object with keys matching FEATURE_NAMES.
  // Index by name to keep this resilient if FEATURE_NAMES changes shape.
  const obj = f as unknown as Record<string, number>;
  const v = new Array<number>(FEATURE_NAMES.length);
  for (let i = 0; i < FEATURE_NAMES.length; i++) {
    const name = FEATURE_NAMES[i];
    const x = obj[name];
    v[i] = typeof x === "number" && Number.isFinite(x) ? x : 0;
  }
  return v;
}

// Linear interpolation through the isotonic-fit calibration curve so the
// classifier's raw probability becomes a calibrated frontpage probability.
function applyIsotonic(p: number): number {
  if (p <= ISO_X[0]) return ISO_Y[0];
  if (p >= ISO_X[ISO_X.length - 1]) return ISO_Y[ISO_Y.length - 1];
  // Binary search for the bracket. ISO_X is monotone-increasing.
  let lo = 0;
  let hi = ISO_X.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (ISO_X[mid] <= p) lo = mid;
    else hi = mid;
  }
  const x0 = ISO_X[lo], x1 = ISO_X[hi];
  const y0 = ISO_Y[lo], y1 = ISO_Y[hi];
  if (x1 === x0) return y0;
  return y0 + ((p - x0) / (x1 - x0)) * (y1 - y0);
}

// Per-feature ablation deltas for the breakdown UI: zero each feature,
// re-predict, take the gap. ~31 calls × <0.1ms each ~= 3ms.
function featureContributions(v: number[], baseLog: number): { name: string; delta: number }[] {
  const out: { name: string; delta: number }[] = [];
  for (let i = 0; i < v.length; i++) {
    if (v[i] === 0) continue; // zero feature → zero contribution by ablation
    const orig = v[i];
    v[i] = 0;
    const ablated = v1_regressor_score(v);
    v[i] = orig;
    const delta = baseLog - ablated;
    if (Math.abs(delta) > 0.01) {
      out.push({ name: FEATURE_NAMES[i], delta });
    }
  }
  out.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  return out.slice(0, 8);
}

export async function predictLgbm(features: FeatureVector): Promise<Prediction> {
  const v = vectorize(features);
  const logScore = v1_regressor_score(v) as number;
  const logP10 = v1_quantile_10_score(v) as number;
  const logP90 = v1_quantile_90_score(v) as number;
  const fpRaw = v1_frontpage_score(v) as [number, number];
  const fpCalibrated = applyIsotonic(fpRaw[1]);

  const score = Math.round(Math.expm1(Math.max(0, logScore)));
  const p10 = Math.round(Math.expm1(Math.max(0, logP10)));
  const p90 = Math.round(Math.expm1(Math.max(0, logP90)));

  return {
    predicted_log_score: logScore,
    predicted_score: score,
    predicted_p10: p10,
    predicted_p90: p90,
    predicted_p_frontpage: fpCalibrated,
    virality: virality(score),
    feature_contributions: featureContributions(v, logScore),
    diagnostic: diagnose(features),
    model_version: MODEL_VERSION,
  };
}
