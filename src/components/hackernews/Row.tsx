import Link from "next/link";
import styles from "@/styles/hackernews.module.css";
import { TimeAgo } from "@/components/hackernews/TimeAgo";
import { virality } from "@/lib/hackernews/server/virality";

export type StoryRow = {
  id: string | number;
  title: string;
  url?: string | null;
  domain?: string | null;
  by?: string | null;
  score?: number | null;
  predicted_score?: number | null;
  descendants?: number | null;
  posted_at?: string | null;
  mode: "corpus" | "submission";
};

// Band color for the predicted-score cell. Keeps Row scannable: a wall of
// orange ratings reads as homogeneous; banded coloring telegraphs which
// drafts are dead vs frontpage-likely at a glance.
const BAND_COLOR: Record<string, string> = {
  dead: "#a85537",
  low: "#c47532",
  bubbling: "#d49b1f",
  frontpage: "#ff6600",
  strong: "#2c7a2c",
  viral: "#1a5236",
};

type Props = {
  row: StoryRow;
  rank?: number;
};

function hostnameFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

export function Row({ row, rank }: Props) {
  const externalHost = row.domain ?? hostnameFromUrl(row.url ?? null);
  const titleHref =
    row.mode === "submission" || !row.url ? `/item/${encodeURIComponent(String(row.id))}` : row.url;
  const isExternal = row.mode !== "submission" && !!row.url;
  const score = row.predicted_score ?? row.score ?? 0;
  const isPredicted = row.predicted_score != null;
  const author = row.by ?? "anon";
  const predictedColor = isPredicted ? BAND_COLOR[virality(score).band] ?? "#ff6600" : undefined;
  // For user submissions we don't have a comment system — `descendants` is
  // undefined, not 0. Showing "0 comments" on every submission row reads as
  // a dead site; we hide it entirely when there's no comment count.
  const showComments = row.descendants != null;

  return (
    <>
      <tr className={styles.item}>
        {rank != null ? <td className={styles.rank}>{rank}.</td> : <td className={styles.rank} />}
        <td className={styles.voteCell} aria-hidden="true">
          <span className={styles.voteArrow} />
        </td>
        <td>
          <span className={styles.titleLine}>
            <a
              href={titleHref}
              {...(isExternal
                ? { target: "_blank", rel: "noopener noreferrer" }
                : {})}
            >
              {row.title}
            </a>
            {externalHost && (
              <span className={styles.sourceHost}>
                {" "}
                ({externalHost})
              </span>
            )}
          </span>
        </td>
      </tr>
      <tr>
        <td className={styles.rank} />
        <td className={styles.voteCell} />
        <td className={styles.subtext}>
          <span
            className={isPredicted ? styles.predicted : ""}
            style={predictedColor ? { color: predictedColor, fontWeight: 600 } : undefined}
          >
            {isPredicted ? "predicted " : ""}
            {score} point{score === 1 ? "" : "s"}
          </span>
          {" "}by{" "}
          <span>{author}</span>
          {row.posted_at ? <> <TimeAgo iso={row.posted_at} /></> : null}
          {showComments ? (
            <>
              {" | "}
              <Link href={`/item/${encodeURIComponent(String(row.id))}`}>
                {row.descendants} comment{row.descendants === 1 ? "" : "s"}
              </Link>
            </>
          ) : null}
        </td>
      </tr>
      <tr className={styles.spacer}>
        <td colSpan={3} />
      </tr>
    </>
  );
}
