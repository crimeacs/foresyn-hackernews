/* eslint-disable @next/next/no-html-link-for-pages */
import { Chrome } from "@/components/hackernews/Chrome";
import { PageHead } from "@/components/hackernews/PageHead";
import { KeepInTouch } from "@/components/hackernews/KeepInTouch";
import styles from "@/styles/hackernews.module.css";
import metrics from "@/lib/hackernews/model/v1_metrics.json";

type Metrics = {
  model_version: string;
  trained_at: string | null;
  corpus_size: number | null;
  split: { kind?: string; train_until?: string; val_until?: string; holdout_until?: string } | null;
  metrics: {
    spearman_log_score: number | null;
    mae_log_score: number | null;
    auc_frontpage: number | null;
    brier_frontpage: number | null;
    precision_at_30: number | null;
  };
  notes: string | null;
};

const m = metrics as unknown as Metrics;

function fmt(v: number | null, digits = 3): string {
  if (v == null) return "—";
  return v.toFixed(digits);
}

function AboutPage() {
  return (
    <>
      <PageHead
        title="About — Foresyn Hacker News"
        description="How Foresyn Hacker News predicts your HN virality before you post — the corpus, the LightGBM model, the comment simulator, the rewriter, and the honest holdout metrics."
        path="/about"
      />
      <Chrome active="about">
        <div className={styles.aboutBody}>
          <h1 style={{ fontSize: "14pt", margin: "8px 0 6px", fontWeight: 700 }}>
            Foresyn HN — model card
          </h1>
          <div style={{ fontSize: "9pt", color: "#828282", marginBottom: 10, lineHeight: 1.5 }}>
            Built solo by Artemii Novoselov · launched 2026-05-08 ·{" "}
            <a href="https://github.com/crimeacs" target="_blank" rel="noopener noreferrer" style={{ color: "#828282", textDecoration: "underline" }}>
              github.com/crimeacs
            </a>{" "}
            ·{" "}
            <a href="https://x.com/earthml1" target="_blank" rel="noopener noreferrer" style={{ color: "#828282", textDecoration: "underline" }}>
              x.com/earthml1
            </a>
          </div>
          {/* Headline holdout metrics — surfaced under the H1 so a skim-reader
              has the receipt before doing any scrolling. Pulled from
              v1_metrics.json so the numbers can't drift from training. */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
              gap: 10,
              padding: "10px 12px",
              border: "1px solid #d6d2c0",
              background: "#fff",
              marginBottom: 18,
              fontSize: "9pt",
            }}
            className={styles.aboutMetrics}
          >
            <div>
              <div style={{ color: "#828282", textTransform: "uppercase", fontSize: "7.5pt", letterSpacing: "0.05em" }}>Spearman ρ</div>
              <div style={{ fontFamily: "ui-monospace, monospace", fontSize: "13pt", fontWeight: 700, color: "#000" }}>
                {fmt(m.metrics.spearman_log_score, 2)}
              </div>
              <div style={{ color: "#828282", fontSize: "8pt" }}>holdout, log-score</div>
            </div>
            <div>
              <div style={{ color: "#828282", textTransform: "uppercase", fontSize: "7.5pt", letterSpacing: "0.05em" }}>MAE log-score</div>
              <div style={{ fontFamily: "ui-monospace, monospace", fontSize: "13pt", fontWeight: 700, color: "#000" }}>
                {fmt(m.metrics.mae_log_score, 2)}
              </div>
              <div style={{ color: "#828282", fontSize: "8pt" }}>typical raw-pts factor ~{m.metrics.mae_log_score != null ? Math.exp(m.metrics.mae_log_score).toFixed(1) : "—"}×</div>
            </div>
            <div>
              <div style={{ color: "#828282", textTransform: "uppercase", fontSize: "7.5pt", letterSpacing: "0.05em" }}>AUC frontpage</div>
              <div style={{ fontFamily: "ui-monospace, monospace", fontSize: "13pt", fontWeight: 700, color: "#000" }}>
                {fmt(m.metrics.auc_frontpage, 2)}
              </div>
              <div style={{ color: "#828282", fontSize: "8pt" }}>score ≥ 100 hit</div>
            </div>
            <div>
              <div style={{ color: "#828282", textTransform: "uppercase", fontSize: "7.5pt", letterSpacing: "0.05em" }}>Corpus</div>
              <div style={{ fontFamily: "ui-monospace, monospace", fontSize: "13pt", fontWeight: 700, color: "#000" }}>
                {m.corpus_size ? m.corpus_size.toLocaleString() : "—"}
              </div>
              <div style={{ color: "#828282", fontSize: "8pt" }}>real HN posts, chrono split</div>
            </div>
          </div>
          <div
            style={{
              padding: "10px 12px",
              background: "#fff5e6",
              borderLeft: "3px solid #ff6600",
              fontSize: "10pt",
              lineHeight: 1.45,
              marginBottom: 18,
            }}
          >
            <strong>Open-source.</strong> Source at{" "}
            <a href="https://github.com/crimeacs/foresyn-hackernews" target="_blank" rel="noopener noreferrer">
              github.com/crimeacs/foresyn-hackernews
            </a>
            . Bugs / UX holes / model-disagreement examples → open an issue
            there. MIT-licensed; fork freely.
          </div>

          <h2>What this is</h2>
          <p>
            <strong>Foresyn Hacker News</strong> predicts your HN virality
            before you post. Paste a draft. We score it against a corpus of
            real HN stories, simulate the top comments — including the
            takedowns — your post would attract, and generate rewrites that
            actually beat the base score. Click a rewrite; the predicted
            score and the audience reaction both refresh, and you keep
            iterating until you&apos;re ready to submit on real HN.
          </p>
          <p>
            The pixel-faithful HN chrome is the joke; the predictor + comment
            simulator are what make the loop useful. Every shipped rewrite
            comes with measured evidence that it lifts the score, not vibes.
            Live <a href="/predictions">accuracy ledger</a> tracks the
            predictor against the actual HN front page, daily.
          </p>
          <p className={styles.footerNote}>
            Not affiliated with Hacker News or Y Combinator. A Foresyn project.
          </p>

          <h2>Sections</h2>
          <ul>
            <li><a href="/">/ — front page + submit form</a></li>
            <li><a href="/news">/news — newest user drafts</a></li>
            <li><a href="/predictions">/predictions — live HN front page, scored by us, refreshed daily at peak US time</a></li>
            <li><a href="/submit">/submit — score a fresh draft</a></li>
          </ul>

          <h2>Corpus</h2>
          <p>
            Two numbers show up across the site, intentionally distinct.{" "}
            <strong>Training corpus is 148,400 stories</strong> — used by{" "}
            <code>scripts/hackernews/train_predictor.py</code> with a
            chronological holdout (train &lt; 2025-07-01, val 2025-07-01 to
            2025-12-01, holdout after) so neighbor-leakage from the future
            can&apos;t inflate metrics.{" "}
            <strong>Live serving uses ~39K embedded stories</strong> stored
            in a <code>halfvec(3072)</code> HNSW index on Supabase — the
            higher-quality slice we kept for fast cosine kNN at query time.
            Every prediction you see on the site retrieves its top-50
            neighbors from this 39K subset; the score model itself was
            trained on the full 148K so it generalizes beyond what&apos;s
            indexed.
          </p>

          <h2>How the predictor works</h2>
          <ol>
            <li>
              Title + first 200 chars of body are embedded with{" "}
              <code>gemini-embedding-001</code> (3072 dims).
            </li>
            <li>
              Top-50 cosine neighbors are retrieved from a{" "}
              <code>halfvec(3072)</code> HNSW index over the corpus.
            </li>
            <li>
              ~31 features are computed: kNN-derived (neighbor score
              p10/p50/p90, mean cosine, front-page rate), time of day, domain
              priors, title craft (length, prefixes, punctuation).
            </li>
            <li>
              A LightGBM gradient-boosted regressor predicts{" "}
              <code>log1p(score)</code> with α=0.1/0.5/0.9 quantile heads for
              the interval, plus a calibrated binary classifier for &ldquo;made
              the front page&rdquo; (score≥100). Live serving currently uses a
              heuristic blend of the same kNN-derived features (LightGBM ONNX
              runtime didn&apos;t fit Vercel&apos;s 250&nbsp;MB function size
              cap; wiring it up via Python sibling is a follow-up).
            </li>
          </ol>

          <h2>How the comments are simulated</h2>
          <p>
            For each draft, we pull the 5 closest historical neighbors and
            fetch up to 5 of each neighbor&apos;s real top comments via the
            Algolia HN API (cached). Gemini Flash mirrors the style and
            archetype mix in the neighborhood — skeptic, pedant, anecdote,
            historical precedent, correction — and produces 5 comments your
            draft would attract, with [src] links back to the real comments
            that anchored each one. Not real votes; an audience preview.
          </p>

          <h2>How the rewrites work</h2>
          <p>
            8 candidates are generated across distinct strategies (Show HN,
            contrarian, number, question, personal, outcome, punchy,
            technical), each scored against the same predictor. We filter to
            score-positive deltas only — if fewer than 3 beat the base, a
            second round runs with the round-1 winners and losers as feedback.
            Only rewrites that actually lift the score are shown. Click any
            of them and the page re-scores + regenerates.
          </p>

          <h2>Honest holdout metrics</h2>
          <p>
            Chronological split — train on items before the cutoff, evaluate
            on items posted strictly after. Single training run, no
            cherry-picking.
          </p>
          <table className={styles.metricsTable}>
            <tbody>
              <tr><td>Model version</td><td>{m.model_version}</td></tr>
              <tr><td>Trained at</td><td>{m.trained_at ?? "—"}</td></tr>
              <tr><td>Corpus size</td><td>{m.corpus_size ?? "—"}</td></tr>
              <tr><td>Spearman ρ on log_score</td><td>{fmt(m.metrics.spearman_log_score)}</td></tr>
              <tr><td>MAE on log_score</td><td>{fmt(m.metrics.mae_log_score)}</td></tr>
              <tr><td>AUC on score≥100</td><td>{fmt(m.metrics.auc_frontpage)}</td></tr>
              <tr><td>Brier on score≥100</td><td>{fmt(m.metrics.brier_frontpage)}</td></tr>
              <tr><td>Precision@K=30</td><td>{fmt(m.metrics.precision_at_30)}</td></tr>
            </tbody>
          </table>
          <p className={styles.footerNote}>
            {m.notes}
          </p>

          <h2>Why these targets are believable</h2>
          <p>
            Early-vote stochasticity caps achievable AUC near 0.80; published
            title-only baselines on HN sit in the low-0.70s (e.g.{" "}
            <a href="https://www.ontology2.com/the-book/2014/02/predicting-when-stories-make-it-to-the-front-page-of-hacker-news.html"
               target="_blank" rel="noopener noreferrer">Brust 2014</a>{" "}
            hit AUC 0.74–0.77 with logistic regression on title + hostname).
            We blend embedding-derived neighbor signals, time-of-day, domain
            priors, and title craft. Modern transformer fine-tunes generally
            underperform GBDT here because they overfit the small corpus.
            The live <a href="/predictions">accuracy ledger</a> tracks
            these claims against the actual HN front page once daily — biggest
            miss in each direction is surfaced, not buried.
          </p>
          <p>
            <strong>Live serving uses the trained LightGBM</strong> — emitted
            as zero-dependency JavaScript via{" "}
            <a href="https://github.com/BayesWitnesses/m2cgen" target="_blank" rel="noopener noreferrer">m2cgen</a>{" "}
            (a stack of nested if-else over the 31-feature input vector,
            tree-shaken into the API function bundle). No ONNX runtime, no
            WASM, no proxy hop — the model is part of the same Vercel
            function. The earlier heuristic blend is kept as a fallback if
            anything in the JS evaluator throws, and remains accessible via
            <code> HN_PREDICTOR=heuristic</code> env override. See{" "}
            <a href="/predictions">/predictions</a> for the live calibration
            against the actual HN front page.
          </p>

          <h2>How to give feedback</h2>
          <p>
            Things I specifically want to know from anyone who actually
            posts on HN:
          </p>
          <ul>
            <li>Submit a draft you&apos;ve actually shipped (or are about to). Does the model agree with what happened?</li>
            <li>The simulated comments — do they read like the comments your post would actually attract? Where do they miss?</li>
            <li>Auto-improve — does the &quot;winning&quot; rewrite read as actually better, or just keyword-stuffed?</li>
            <li>Anything that looks broken, slow, or confusing.</li>
          </ul>
          <p>
            Drop bugs / UX issues / model-disagreement examples as issues
            on{" "}
            <a href="https://github.com/crimeacs/foresyn-hackernews" target="_blank" rel="noopener noreferrer">
              the GitHub repo
            </a>
            . Edit history on every submission is retained, so you can
            paste a permalink and the exact draft and score is reproducible.
          </p>

          <h2>What this is not</h2>
          <ul>
            <li>Not a clickbait optimizer. Rewrites are bounded by URL/body content.</li>
            <li>Not a YC product. The Foresyn-F logo and footer are explicit.</li>
            <li>Not live HN. Corpus is a snapshot; <a href="/predictions">/predictions</a> is the only live surface.</li>
          </ul>

          <h2>Privacy</h2>
          <p>
            Submissions are public. We hash your IP for rate limiting (peppered
            sha256, 32 hex chars), nothing else. Edit history is retained on
            your submission so you can compare versions.
          </p>

          {/* Closing CTA — readers who made it through the methodology are
              the highest-trust audience; give them somewhere to go. */}
          <div
            style={{
              marginTop: 22,
              padding: "12px 14px",
              background: "#fff7ec",
              border: "1px solid #ff6600",
              fontSize: "10pt",
              lineHeight: 1.7,
            }}
          >
            <strong>OK, you read the methodology. Now:</strong>
            <div style={{ marginTop: 4 }}>
              → <a href="/" style={{ color: "#ff6600", fontWeight: 700, textDecoration: "underline" }}>score a draft on the front page</a><br />
              → <a href="/news" style={{ color: "#ff6600", fontWeight: 700, textDecoration: "underline" }}>see what other people scored on /news</a><br />
              → <a href="/predictions" style={{ color: "#ff6600", fontWeight: 700, textDecoration: "underline" }}>see live calibration on /predictions</a>
            </div>
          </div>
          <KeepInTouch />
        </div>
      </Chrome>
    </>
  );
}

AboutPage.requireAuth = false;
AboutPage.useLayout = false;
export default AboutPage;
