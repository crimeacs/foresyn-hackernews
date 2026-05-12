// Per-feature diagnostic — turns the raw FeatureVector into a human-readable
// breakdown grouped by category, with one-line explanations and (where it
// applies) a concrete fix. Drives the "What pushed your score" panel and
// feeds the rewrite generator with explicit targets.

import { buildFeatures, type FeatureVector } from "./featureExtract";
import type { Neighbor } from "./similar";

export type DiagnosticItem = {
  feature: string;
  label: string;
  value: string;          // human-readable value ("4 words", "yes", "0.42")
  signal: "helps" | "hurts" | "neutral";
  weight: number;         // approximate log-point contribution (rough)
  note: string;           // explanation
  fix: string | null;     // concrete suggestion if we have one
};

export type DiagnosticGroup = {
  name: string;
  items: DiagnosticItem[];
};

export type Diagnostic = {
  groups: DiagnosticGroup[];
  weaknesses: string[];   // short imperative bullets the rewriter can target
};

function fmt(v: number, digits = 2): string {
  return Number.isFinite(v) ? v.toFixed(digits) : "?";
}

export function diagnose(f: FeatureVector): Diagnostic {
  // ---------- kNN-derived ----------
  const meanLogScore = f.nbr_score_mean;
  const fpRate = f.nbr_frontpage_rate;
  const density = f.nbr_density;

  const knnItems: DiagnosticItem[] = [
    {
      feature: "nbr_score_mean",
      label: "Neighbor avg score",
      value: `${Math.round(Math.expm1(meanLogScore))} pts (log ${fmt(meanLogScore)})`,
      signal: meanLogScore > 4 ? "helps" : meanLogScore > 2.5 ? "neutral" : "hurts",
      weight: meanLogScore - 1.5,
      note:
        meanLogScore > 4
          ? "The 50 closest historical posts averaged a strong score — your title sits in a high-performing topic neighborhood."
          : meanLogScore > 2.5
            ? "Closest neighbors averaged a middling score — neutral topic."
            : "The closest neighbors mostly flopped. Your title's topic neighborhood is cold; reframe toward a livelier angle.",
      fix:
        meanLogScore < 2.5
          ? "Reframe the title so it lands closer to historically high-scoring HN topics (system, security, performance, contrarian opinion)."
          : null,
    },
    {
      feature: "nbr_frontpage_rate",
      label: "Neighbor front-page rate",
      value: `${Math.round(fpRate * 100)}%`,
      signal: fpRate > 0.4 ? "helps" : fpRate > 0.15 ? "neutral" : "hurts",
      weight: 0.10 * fpRate,
      note:
        fpRate > 0.4
          ? "Most close neighbors made the front page — strong topic signal."
          : fpRate > 0.15
            ? "A reasonable share of neighbors made the front page."
            : "Few neighbors hit the front page. Either the topic is niche or the title doesn't read like front-page material.",
      fix: null,
    },
    {
      feature: "nbr_density",
      label: "Topic match (mean cosine)",
      value: fmt(density, 3),
      signal: density > 0.7 ? "helps" : density > 0.55 ? "neutral" : "hurts",
      weight: 0,
      note:
        density > 0.7
          ? "Tight semantic match with the corpus — clear topic."
          : density > 0.55
            ? "Moderate match — title is on-topic but not a direct echo of past posts."
            : "Weak match — corpus has nothing close to your title. Could be original, could be off-topic for HN.",
      fix:
        density < 0.55
          ? "If you want a recognizable HN topic, add a known-anchor word (Postgres, Rust, Claude, Linux, kernel, embedded)."
          : null,
    },
  ];

  // ---------- title craft ----------
  const titleItems: DiagnosticItem[] = [
    {
      feature: "title_len_words",
      label: "Length",
      value: `${f.title_len_words} words / ${f.title_len_chars} chars`,
      signal:
        f.title_len_words >= 6 && f.title_len_words <= 14
          ? "helps"
          : f.title_len_words < 6
            ? "hurts"
            : "neutral",
      weight: f.title_len_words >= 6 && f.title_len_words <= 14 ? 0.04 : 0,
      note:
        f.title_len_words >= 6 && f.title_len_words <= 14
          ? "Inside the 6–14 word sweet spot."
          : f.title_len_words < 6
            ? "Too short — HN front-page titles average 8–10 words. Yours doesn't give the reader enough hook."
            : f.title_len_chars > 90
              ? "Too long — titles over 80 chars get truncated and read as marketing copy."
              : "Long but parseable.",
      fix:
        f.title_len_words < 6
          ? "Expand to 8–14 words: add a concrete noun, the action, and the result."
          : f.title_len_chars > 90
            ? "Trim to ≤80 chars by dropping marketing verbs."
            : null,
    },
    {
      feature: "has_show_hn",
      label: "Show HN prefix",
      value: f.has_show_hn ? "yes" : "no",
      signal: f.has_show_hn ? "helps" : "neutral",
      weight: 0.05 * f.has_show_hn,
      note: f.has_show_hn
        ? "Show HN prefix attracts the maker tribe."
        : "No Show HN prefix — adding one to a built thing typically lifts the score by 15–25 pts.",
      fix: !f.has_show_hn && f.has_url ? "If the URL is something you built, prefix the title with 'Show HN: '." : null,
    },
    {
      feature: "has_ask_hn",
      label: "Ask HN prefix",
      value: f.has_ask_hn ? "yes" : "no",
      signal: f.has_ask_hn ? "helps" : "neutral",
      weight: 0.05 * f.has_ask_hn,
      note: f.has_ask_hn
        ? "Ask HN posts have their own engaged audience."
        : "No Ask HN prefix — only useful if your post is a question to the community.",
      fix: null,
    },
    {
      feature: "has_question_mark",
      label: "Question mark",
      value: f.has_question_mark ? "yes" : "no",
      signal: f.has_question_mark ? "hurts" : "neutral",
      weight: -0.05 * f.has_question_mark,
      note: f.has_question_mark
        ? "Questions in titles often read as low-confidence; HN readers reward declarative claims."
        : "Declarative phrasing — good for HN.",
      fix: f.has_question_mark
        ? "Convert the question into a declarative claim (e.g. 'Why X is hard' → 'X is hard because of Y')."
        : null,
    },
    {
      feature: "has_colon",
      label: "Has colon",
      value: f.has_colon ? "yes" : "no",
      signal: f.has_colon ? "helps" : "neutral",
      weight: 0,
      note: f.has_colon
        ? "Colon-prefixed titles ('X: Y') anchor the topic and hook in one line."
        : "No colon — fine, but a 'Topic: hook' shape often performs well.",
      fix: null,
    },
    {
      feature: "all_caps_ratio",
      label: "All-caps share",
      value: `${Math.round(f.all_caps_ratio * 100)}%`,
      signal: f.all_caps_ratio > 0.2 ? "hurts" : "neutral",
      weight: 0,
      note: f.all_caps_ratio > 0.2 ? "Too many capitals reads as marketing." : "Normal capitalization.",
      fix: f.all_caps_ratio > 0.2 ? "Drop the SHOUTING — HN treats it as spam." : null,
    },
  ];

  // ---------- domain ----------
  const domainItems: DiagnosticItem[] = [];
  if (f.has_url) {
    domainItems.push({
      feature: "is_github",
      label: "Hosted on GitHub",
      value: f.is_github ? "yes" : "no",
      signal: f.is_github ? "helps" : "neutral",
      weight: 0,
      note: f.is_github
        ? "GitHub-hosted projects play well with the maker audience."
        : "Not on GitHub — a GitHub URL signals 'open source, look at the code'.",
      fix: null,
    });
    domainItems.push({
      feature: "is_arxiv",
      label: "On arXiv",
      value: f.is_arxiv ? "yes" : "no",
      signal: f.is_arxiv ? "helps" : "neutral",
      weight: 0,
      note: f.is_arxiv ? "arXiv URLs draw the academic-curious." : "Not on arXiv.",
      fix: null,
    });
    domainItems.push({
      feature: "domain_log_count",
      label: "Domain familiarity",
      value: f.domain_log_count > 1 ? "known" : "unknown",
      signal: f.domain_log_count > 1 ? "helps" : "neutral",
      weight: 0,
      note:
        f.domain_log_count > 1
          ? "The domain has past appearances in the corpus — readers may recognize it."
          : "The domain is new to the corpus — no built-in trust.",
      fix: null,
    });
  } else {
    domainItems.push({
      feature: "has_url",
      label: "URL",
      value: "none",
      signal: "neutral",
      weight: 0,
      note: "No URL — treated as text-only post (Ask HN-style).",
      fix: "If you have a link to back the title, add it. URL-bearing posts have access to domain priors that can lift the score.",
    });
  }

  // ---------- time ----------
  const dow = Math.round((Math.atan2(f.dow_sin, f.dow_cos) / (2 * Math.PI)) * 7);
  const hour = Math.round((Math.atan2(f.hour_sin, f.hour_cos) / (2 * Math.PI)) * 24);
  const niceDow = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][((dow % 7) + 7) % 7];
  const niceHour = ((hour % 24) + 24) % 24;
  const isPrimeWindow = niceHour >= 13 && niceHour <= 17 && !f.is_weekend;
  const timeItems: DiagnosticItem[] = [
    {
      feature: "post_time",
      label: "Posting time (UTC)",
      value: `${niceDow} ${String(niceHour).padStart(2, "0")}:00`,
      signal: isPrimeWindow ? "helps" : f.is_weekend ? "hurts" : "neutral",
      weight: 0,
      note: isPrimeWindow
        ? "Inside the prime HN window (Tue–Thu, 13–17 UTC) — peak readership."
        : f.is_weekend
          ? "Weekend posts usually see lower throughput on /newest."
          : "Outside the prime window but still plausible.",
      fix:
        f.is_weekend || !isPrimeWindow
          ? "If you can wait, post Tuesday–Thursday 13:00–17:00 UTC for peak readership."
          : null,
    },
  ];

  const groups: DiagnosticGroup[] = [
    { name: "Topic neighborhood", items: knnItems },
    { name: "Title craft", items: titleItems },
    { name: "Domain priors", items: domainItems },
    { name: "Posting time", items: timeItems },
  ];

  // Weaknesses — pulled from any item with signal=hurts and a fix.
  const weaknesses: string[] = groups
    .flatMap((g) => g.items)
    .filter((i) => i.signal === "hurts" && i.fix)
    .map((i) => `${i.label}: ${i.fix!}`);

  return { groups, weaknesses };
}

/**
 * Hydrate a diagnostic for a saved submission that pre-dates the diagnostic
 * column. We don't re-embed (slow) — we rebuild features from the title +
 * the saved top_neighbors so the diagnostic is ~complete and the user gets
 * the rich panel on every old item page.
 */
export function diagnoseFromSavedSubmission(args: {
  title: string;
  url: string | null;
  body: string | null;
  topNeighbors: Array<{
    id: number;
    title: string;
    score: number | null;
    descendants: number | null;
    domain: string | null;
    cosine: number;
    posted_at: string | null;
  }>;
  postedAt?: string;
}): Diagnostic {
  const neighbors: Neighbor[] = args.topNeighbors.map((n) => ({
    item_id: n.id,
    cosine: n.cosine,
    title: n.title,
    hn_score: n.score,
    descendants: n.descendants,
    domain: n.domain,
    posted_at: n.posted_at,
  }));
  const now = args.postedAt ? new Date(args.postedAt) : new Date();
  const features = buildFeatures({
    raw: { title: args.title, url: args.url, body: args.body, now },
    neighbors,
  });
  return diagnose(features);
}
