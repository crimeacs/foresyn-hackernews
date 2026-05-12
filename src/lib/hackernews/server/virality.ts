// Map predicted_score (raw HN points) -> virality 0..99 with a qualitative
// label, calibrated against published HN-distribution buckets so users get
// intuitive meaning instead of a bare integer.
//
// Empirical anchors:
//   <5 pts: "dead in /newest" — what most posts get
//   ~50-100 pts: borderline-frontpage band
//   ~500 pts: solid top-of-HN day
//   1000+ pts: certified-viral
//
// The curve is piecewise linear within bands tuned so the mid-frontpage
// (around 100 pts) lands near 70 — i.e. "obviously good" without being
// "definitely viral", reserving 90+ for posts that would actually clear
// the top ten on the day.

export type Virality = {
  score: number;       // 0..99
  label: string;       // qualitative band
  band: "dead" | "low" | "bubbling" | "frontpage" | "strong" | "viral";
};

export function virality(predictedScore: number): Virality {
  const s = Math.max(0, predictedScore);
  let v: number;
  let band: Virality["band"];
  let label: string;

  if (s < 5) {
    v = 0 + (s / 5) * 18;
    band = "dead";
    label = "Dead in /newest";
  } else if (s < 20) {
    v = 18 + ((s - 5) / 15) * 17;
    band = "low";
    label = "Niche, low traction";
  } else if (s < 50) {
    v = 35 + ((s - 20) / 30) * 20;
    band = "bubbling";
    label = "Bubbling";
  } else if (s < 100) {
    v = 55 + ((s - 50) / 50) * 15;
    band = "frontpage";
    label = "Borderline frontpage";
  } else if (s < 250) {
    v = 70 + ((s - 100) / 150) * 12;
    band = "frontpage";
    label = "Solid frontpage day";
  } else if (s < 500) {
    v = 82 + ((s - 250) / 250) * 8;
    band = "strong";
    label = "Strong frontpage";
  } else if (s < 1000) {
    v = 90 + ((s - 500) / 500) * 5;
    band = "strong";
    label = "Top of HN";
  } else {
    v = Math.min(99, 95 + Math.log10(s / 1000) * 2);
    band = "viral";
    label = "Viral";
  }

  return { score: Math.round(v), label, band };
}
