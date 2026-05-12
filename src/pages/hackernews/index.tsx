/* eslint-disable @next/next/no-html-link-for-pages */
import Head from "next/head";
import type { GetServerSideProps } from "next";
import { Chrome } from "@/components/hackernews/Chrome";
import { Row } from "@/components/hackernews/Row";
import { SubmitForm } from "@/components/hackernews/SubmitForm";
import { KeepInTouch } from "@/components/hackernews/KeepInTouch";
import styles from "@/styles/hackernews.module.css";
import { listSubmissions, userSubmissionCount } from "@/lib/hackernews/server/data";

type RecentSubmission = {
  id: string;
  title: string;
  url: string | null;
  by: string | null;
  predicted_score: number;
  posted_at: string;
};

type Props = { recent: RecentSubmission[]; totalCount: number };

export const getServerSideProps: GetServerSideProps<Props> = async () => {
  let recent: RecentSubmission[] = [];
  let totalCount = 0;
  try {
    const [items, count] = await Promise.all([listSubmissions(5), userSubmissionCount()]);
    recent = items.map((s) => ({
      id: s.id,
      title: s.title,
      url: s.url ?? null,
      by: s.by_handle ?? "anon",
      predicted_score: s.predicted_score ?? 0,
      posted_at: s.created_at,
    }));
    totalCount = count;
  } catch (e) {
    console.error("[hackernews/index] recent submissions fetch failed:", (e as Error).message);
  }
  return { props: { recent, totalCount } };
};

function FrontPage({ recent, totalCount }: Props) {
  return (
    <>
      <Head>
        <title>We predict your HN virality. Before you post.</title>
        <meta
          name="description"
          content="Paste a draft. We score it against 39K real HN posts, simulate the comments you'd attract — including the takedowns — and rewrite the title until something actually beats your score. Iterate before you submit."
        />
        <link rel="canonical" href="https://hackernews.foresyn.ai/" />
        <meta property="og:title" content="We predict your HN virality. Before you post." />
        <meta
          property="og:description"
          content="Score your draft against 39K real HN posts. See the comments — including the takedowns — and the rewrites that actually beat your score, before you submit."
        />
        <meta property="og:url" content="https://hackernews.foresyn.ai/" />
        <meta property="og:type" content="website" />
        <meta property="og:image" content="https://hackernews.foresyn.ai/api/hackernews/og" />
        <meta property="og:image:width" content="1200" />
        <meta property="og:image:height" content="630" />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:title" content="We predict your HN virality. Before you post." />
        <meta name="twitter:image" content="https://hackernews.foresyn.ai/api/hackernews/og" />
      </Head>
      <Chrome active="front">
        <div className={styles.heroBlock}>
          <h1 className={styles.heroTitle}>We predict your HN virality. Before you post.</h1>
          <p className={styles.heroSubtitle}>
            Paste a draft. We score it against 39K real HN posts, simulate the
            top comments you&apos;d attract — including the takedowns — and
            rewrite the title until something actually beats the base.
            Iterate before you submit.{" "}
            <a href="/predictions">live accuracy ledger</a>
            {" · "}<a href="/about">how it works ›</a>
          </p>
        </div>
        <SubmitForm />
        {/* Evidence strip — placed AFTER the form so the primary CTA
            (write a title and submit) isn't pushed below the fold by the
            live stats. Skeptical readers who skip the form still see proof
            on their way down to the recent-drafts feed. */}
        {totalCount > 0 ? (
          <div
            style={{
              padding: "8px 10px",
              marginTop: 12,
              background: "#fff5e6",
              borderLeft: "3px solid #ff6600",
              fontSize: "9.5pt",
              color: "#222",
              lineHeight: 1.55,
            }}
          >
            <strong>{totalCount.toLocaleString()} drafts scored so far.</strong>{" "}
            Scale: HN median ~3 pts · front-page threshold ~50 · viral 500+.{" "}
            <a href="/predictions" style={{ color: "#ff6600" }}>see how often we&apos;re right →</a>
          </div>
        ) : null}

        {recent.length > 0 ? (
          <>
            <div
              style={{
                marginTop: 16,
                paddingTop: 8,
                borderTop: "1px solid #d6d2c0",
                fontSize: "9pt",
                color: "#828282",
              }}
            >
              Recent drafts other people scored:
            </div>
            <table className={styles.itemList} style={{ marginTop: 4 }}>
              <tbody>
                {recent.map((r, i) => (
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
            <div className={styles.morelink}>
              <a href="/news">More — what people are submitting now &rsaquo;</a>
              {" · "}
              <a href="/leaderboard">Top by predicted virality &rsaquo;</a>
            </div>
          </>
        ) : null}
        <KeepInTouch />
      </Chrome>
    </>
  );
}

FrontPage.requireAuth = false;
FrontPage.useLayout = false;
export default FrontPage;
