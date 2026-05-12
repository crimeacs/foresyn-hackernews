/* eslint-disable @next/next/no-html-link-for-pages */
import type { GetServerSideProps } from "next";
import { Chrome } from "@/components/hackernews/Chrome";
import { Row } from "@/components/hackernews/Row";
import { PageHead } from "@/components/hackernews/PageHead";
import { KeepInTouch } from "@/components/hackernews/KeepInTouch";
import styles from "@/styles/hackernews.module.css";
import { listSubmissions } from "@/lib/hackernews/server/data";

type RowProps = {
  id: string;
  title: string;
  url: string | null;
  by: string | null;
  predicted_score: number;
  posted_at: string;
};

type Props = { rows: RowProps[]; page: number };

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const pageRaw = (ctx.params?.page ?? "1") as string;
  const page = Math.max(1, parseInt(pageRaw, 10) || 1);
  const PER_PAGE = 30;
  let rows: RowProps[] = [];
  try {
    const items = await listSubmissions(PER_PAGE, (page - 1) * PER_PAGE);
    rows = items.map((s) => ({
      id: s.id,
      title: s.title,
      url: s.url ?? null,
      by: s.by_handle ?? "anon",
      predicted_score: s.predicted_score ?? 0,
      posted_at: s.created_at,
    }));
  } catch (e) {
    console.error("[hackernews/news] list failed:", (e as Error).message);
  }
  return { props: { rows, page } };
};

function NewsPage({ rows, page }: Props) {
  return (
    <>
      <PageHead
        title={page === 1 ? "New drafts — Foresyn Hacker News" : `New drafts (page ${page}) — Foresyn Hacker News`}
        description="The newest user-submitted Hacker News drafts on Foresyn HN, scored by our virality model. Predicted points, not real HN votes — see what the model thinks before posting."
        path={page === 1 ? "/news" : `/news/${page}`}
        noindex
      />
      <Chrome active="new">
        <h1 style={{ fontSize: "11pt", margin: "10px 4px 4px", fontWeight: 700 }}>
          New drafts — newest first
        </h1>
        <div style={{ padding: "0 4px 8px", fontSize: "10pt", color: "#222" }}>
          Drafts other people scored. The “predicted N points” is the model’s
          best guess for how that post would have done if published right now —
          not a real HN vote count.{" "}
          <em style={{ color: "#828282" }}>
            Scale: HN median ~3 pts · front-page ~50 · viral 500+.
          </em>
        </div>
        {rows.length === 0 ? (
          <div className={styles.errorBox}>
            No submissions yet. Be the first to{" "}
            <a href="/">score a draft on the front page</a>.
          </div>
        ) : (
          <table className={styles.itemList}>
            <tbody>
              {rows.map((r, i) => (
                <Row
                  key={r.id}
                  rank={(page - 1) * 30 + i + 1}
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
        <div className={styles.morelink}>
          {page > 1 ? <a href={`/news/${page - 1}`}>&larr; newer</a> : null}
          {rows.length === 30 ? (
            <>
              {" "}
              <a href={`/news/${page + 1}`}>older &rarr;</a>
            </>
          ) : null}
        </div>
        {/* Conversion CTA — readers who scrolled this far are the warmest
            audience for "now score yours." */}
        <div
          style={{
            marginTop: 14,
            padding: "10px 14px",
            background: "#fff7ec",
            border: "1px solid #ff6600",
            fontSize: "10pt",
            lineHeight: 1.55,
          }}
        >
          <strong>Liked what you saw?</strong>{" "}
          <a href="/" style={{ color: "#ff6600", fontWeight: 700, textDecoration: "underline" }}>
            Score your own draft →
          </a>{" "}
          Paste a headline + URL, see the predicted score in ~3 seconds.
        </div>
        <KeepInTouch />
      </Chrome>
    </>
  );
}

NewsPage.requireAuth = false;
NewsPage.useLayout = false;
export default NewsPage;
