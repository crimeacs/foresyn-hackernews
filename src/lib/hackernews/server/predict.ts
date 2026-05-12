// Inference path for the HN virality predictor.
//
// Default v1: trained LightGBM via m2cgen-emitted JS (no runtime stack,
// ~10 MB bundle, sub-ms inference). Holdout ρ=0.643, AUC=0.888.
// Set HN_PREDICTOR=heuristic to fall back to the 6-feature blend that
// shipped before the LightGBM port — fast rollback if anything regresses.

import type { FeatureVector } from "./featureExtract";
import { virality, type Virality } from "./virality";
import { diagnose, type Diagnostic } from "./diagnose";
import { predictLgbm } from "./predictLgbm";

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

function heuristicPrediction(f: FeatureVector): Prediction {
  // kNN log-score mean blended with title-craft features. Same shape the
  // trained model would produce; lets the iteration loop and breakdown UI
  // exercise end-to-end before the trained ONNX model lands.
  const base = f.nbr_score_mean;
  const adj =
    base
    + 0.10 * f.nbr_frontpage_rate
    + 0.05 * f.has_show_hn
    + 0.05 * f.has_ask_hn
    + 0.04 * (f.title_len_words >= 6 && f.title_len_words <= 14 ? 1 : 0)
    - 0.05 * (f.has_question_mark ? 1 : 0)
    - 0.05 * (f.title_len_chars > 90 ? 1 : 0);
  const p10 = Math.max(0, adj - 0.6);
  const p90 = adj + 0.9;
  const pFront = Math.min(0.95, Math.max(0.02, 0.20 + 0.45 * f.nbr_frontpage_rate));
  const baseline = 1.5;
  const contribs: { name: string; delta: number }[] = [
    { name: "nbr_score_mean", delta: f.nbr_score_mean - baseline },
    { name: "nbr_frontpage_rate", delta: 0.10 * f.nbr_frontpage_rate },
    { name: "has_show_hn", delta: 0.05 * f.has_show_hn },
    { name: "title_len_words", delta: 0.04 * (f.title_len_words >= 6 && f.title_len_words <= 14 ? 1 : 0) },
    { name: "has_question_mark", delta: -0.05 * f.has_question_mark },
  ].filter((c) => Math.abs(c.delta) > 0.001);
  contribs.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  const score = Math.round(Math.expm1(Math.max(0, adj)));
  return {
    predicted_log_score: adj,
    predicted_score: score,
    predicted_p10: Math.round(Math.expm1(Math.max(0, p10))),
    predicted_p90: Math.round(Math.expm1(Math.max(0, p90))),
    predicted_p_frontpage: pFront,
    virality: virality(score),
    feature_contributions: contribs.slice(0, 5),
    diagnostic: diagnose(f),
    model_version: "heuristic_v0",
  };
}

export async function predict(features: FeatureVector): Promise<Prediction> {
  if (process.env.HN_PREDICTOR === "heuristic") {
    return heuristicPrediction(features);
  }
  try {
    return await predictLgbm(features);
  } catch (e) {
    // Fall back to the heuristic if anything in the LightGBM JS evaluators
    // throws — better to ship a worse prediction than a 500.
    console.warn("[predict] LightGBM path failed, falling back to heuristic:", (e as Error).message);
    return heuristicPrediction(features);
  }
}
