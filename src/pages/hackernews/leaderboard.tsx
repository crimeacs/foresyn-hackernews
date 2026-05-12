/* eslint-disable @next/next/no-html-link-for-pages */
import type { GetServerSideProps } from "next";
import { Chrome } from "@/components/hackernews/Chrome";
import { Row } from "@/components/hackernews/Row";
import { KeepInTouch } from "@/components/hackernews/KeepInTouch";
import { PageHead } from "@/components/hackernews/PageHead";
import styles from "@/styles/hackernews.module.css";
import { listTopSubmissions, userSubmissionCount } from "@/lib/hackernews/server/data";

type RowProps = {
  id: string;
  title: string;
  url: string | null;
  by: string | null;
  predicted_score: number;
  virality_score: number | null;
  posted_at: string;
};

type WindowKey = "24h" | "7d" | "all";

const WINDOW_HOURS: Record<WindowKey, number | null> = {
  "24h": 24,
  "7d": 24 * 7,
  all: null,
};

const WINDOW_LABEL: Record<WindowKey, string> = {
  "24h": "Last 24 hours",
  "7d": "Last 7 days",
  all: "All time",
};

type Props = { rows: RowProps[]; window: WindowKey; totalCount: number };

// Light derived virality score for display when the saved row didn't carry
// one (older submissions). Mirrors lib/hackernews/server/virality.ts
// without importing it server-side here.
function viralityFromRaw(predicted: number): number {
  if (predicted <= 0) return 0;
  // log scale, calibrated against HN's typical range (1–600 pts)
  const v = Math.round((Math.log1p(predicted) / Math.log1p(600)) * 99);
  return Math.max(0, Math.min(99, v));
}

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  // Cache at the edge — leaderboard changes only when new submissions land
  // and we tolerate a minute of staleness on the order.
  ctx.res?.setHeader("Cache-Control", "public, s-maxage=60, stale-while-revalidate=300");
  const w = (ctx.query.w as WindowKey | undefined) ?? "all";
  const windowKey: WindowKey = w === "24h" || w === "7d" || w === "all" ? w : "all";
  const hours = WINDOW_HOURS[windowKey];
  let rows: RowProps[] = [];
  let totalCount = 0;
  try {
    const [items, count] = await Promise.all([
      listTopSubmissions(100, hours),
      userSubmissionCount(),
    ]);
    rows = items.map((s) => ({
      id: s.id,
      title: s.title,
      url: s.url ?? null,
      by: s.by_handle ?? "anon",
      predicted_score: s.predicted_score ?? 0,
      virality_score: viralityFromRaw(s.predicted_score ?? 0),
      posted_at: s.created_at,
    }));
    totalCount = count;
  } catch (e) {
    console.error("[hackernews/leaderboard] failed:", (e as Error).message);
  }
  return { props: { rows, window: windowKey, totalCount } };
};

function LeaderboardPage({ rows, window: windowKey, totalCount }: Props) {
  const tabs: WindowKey[] = ["24h", "7d", "all"];
  return (
    <>
      <PageHead
        title="Leaderboard — Foresyn Hacker News"
        description="Top user drafts by predicted virality on Foresyn HN. The model's call on what would go viral on real HN. Beat them — score yours and climb."
        path="/leaderboard"
        socialTitle="Leaderboard — top drafts by predicted virality"
      />
      <Chrome active="leaderboard" wide>
        <div className={styles.predictionsBody}>
          <h1 className={styles.predictionsHero}>Leaderboard — top drafts by predicted virality</h1>
          <div className={styles.predictionsSub}>
            Every draft scored on Foresyn HN, ranked by what the model thinks it
            would do on real Hacker News. Bigger predicted-score = stronger
            position. Beat the number — paste a fresh draft on{" "}
            <a href="/">the front page</a> and try.{" "}
            <em style={{ color: "#828282" }}>
              Scale: HN median ~3 pts · front-page threshold ~50 · viral 500+.
            </em>
          </div>
          {/* Above-the-fold honesty disclaimer — the long version lives at
              the bottom of the page, but readers who scan the top 10 form
              their mental model before they reach it. */}
          <div
            style={{
              marginTop: 10,
              padding: "6px 10px",
              background: "#fff5e6",
              borderLeft: "3px solid #c47532",
              fontSize: "9pt",
              color: "#444",
              lineHeight: 1.45,
            }}
          >
            <strong>Model output, not real HN votes.</strong> These ranks reflect
            what our model predicts — not what HN actually upvoted. See{" "}
            <a href="/predictions" style={{ color: "#444", textDecoration: "underline" }}>
              /predictions
            </a>{" "}
            for live HN-vs-Foresyn calibration.
          </div>

          {/* Window tabs */}
          <div style={{ display: "flex", alignItems: "center", gap: 8, margin: "12px 0 4px" }}>
            {tabs.map((t) => {
              const active = t === windowKey;
              return (
                <a
                  key={t}
                  href={`/leaderboard?w=${t}`}
                  style={{
                    fontSize: "9pt",
                    padding: "3px 10px",
                    background: active ? "#ff6600" : "#fff",
                    color: active ? "#fff" : "#444",
                    border: `1px solid ${active ? "#ff6600" : "#d6d2c0"}`,
                    fontWeight: active ? 700 : 400,
                    textDecoration: "none",
                  }}
                >
                  {WINDOW_LABEL[t]}
                </a>
              );
            })}
            <span style={{ marginLeft: "auto", fontSize: "8pt", color: "#828282" }}>
              {windowKey === "all" && totalCount > rows.length
                ? <>top {rows.length} of {totalCount} drafts · <a href="/news" style={{ color: "#828282", textDecoration: "underline" }}>see all on /news</a></>
                : <>{rows.length} {rows.length === 1 ? "draft" : "drafts"}</>}
            </span>
          </div>

          {rows.length === 0 ? (
            <div className={styles.errorBox} style={{ marginTop: 8 }}>
              No drafts in this window yet. Try{" "}
              <a href="/leaderboard?w=all">all time</a> or be the first —{" "}
              <a href="/">score a draft</a>.
            </div>
          ) : (
            <table className={styles.itemList} style={{ marginTop: 6 }}>
              <tbody>
                {rows.map((r, i) => (
                  <Row
                    key={r.id}
                    rank={i + 1}
                    row={{
                      id: r.id,
                      title: r.title,
                      url: r.url,
                      by: r.by,
                      predicted_score: r.predicted_score,
                      posted_at: r.posted_at,
                      mode: "submission",
                    }}
                  />
                ))}
              </tbody>
            </table>
          )}

          {/* Honest disclosure */}
          <div className={styles.honestyBlock}>
            <strong>What this ranks.</strong> Predicted score from our virality
            model over a 39K-post HN corpus — model output, not real HN votes.
            Filters: drafts with predicted score ≥ 1 and title ≥ 12 chars (cuts
            empty-test pokes). Sorted by predicted score desc, tie-break newest
            first. Want to see how the model does on the real HN front page?{" "}
            <a href="/predictions">/predictions</a> updates every 10 min.
          </div>

          <KeepInTouch />
        </div>
      </Chrome>
    </>
  );
}

LeaderboardPage.requireAuth = false;
LeaderboardPage.useLayout = false;
export default LeaderboardPage;
