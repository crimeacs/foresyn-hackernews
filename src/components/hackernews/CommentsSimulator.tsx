import { useCallback, useEffect, useState } from "react";
import styles from "@/styles/hackernews.module.css";

type SimulatedComment = {
  archetype: string;
  text: string;
  motivated_by_neighbor_idx: number;
};

type SimulatorNeighbor = {
  id: number;
  title: string;
  score: number | null;
  posted_at: string | null;
  sample_comment: string | null;
};

type Props = {
  baseTitle: string;
  baseUrl: string | null;
  baseBody: string | null;
};

const HN_BASE = "https://news.ycombinator.com/item?id=";

const ARCHETYPE_LABEL: Record<string, string> = {
  "the-skeptic": "skeptic",
  "the-pedant": "pedant",
  "the-anecdote": "anecdote",
  "the-historical-precedent": "historical precedent",
  "the-correction": "correction",
  "the-supportive": "supportive",
  "the-tangent": "tangent",
};

function archetypeLabel(a: string): string {
  return ARCHETYPE_LABEL[a] ?? a.replace(/^the-/, "").replace(/-/g, " ");
}

export function CommentsSimulator({ baseTitle, baseUrl, baseBody }: Props) {
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [comments, setComments] = useState<SimulatedComment[] | null>(null);
  const [neighbors, setNeighbors] = useState<SimulatorNeighbor[]>([]);
  const [openSource, setOpenSource] = useState<number | null>(null);

  const onSimulate = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/hackernews/comments-simulator", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: baseTitle, url: baseUrl, body: baseBody }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
        setError(err.message ?? err.error ?? `error ${res.status}`);
        setBusy(false);
        return;
      }
      const data = (await res.json()) as { comments: SimulatedComment[]; neighbors: SimulatorNeighbor[] };
      setComments(data.comments ?? []);
      setNeighbors(data.neighbors ?? []);
      setBusy(false);
    } catch (e) {
      setError((e as Error).message || "Network error.");
      setBusy(false);
    }
  }, [baseTitle, baseUrl, baseBody]);

  // Auto-run on mount and whenever the draft changes (e.g. after a rewrite
  // is applied). The page promises "see the comments before you post" — we
  // can't make the user click a button to honor that promise.
  useEffect(() => {
    onSimulate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseTitle, baseUrl, baseBody]);

  const ago = (i: number) => {
    const minutes = i + 1; // staggered "5 min ago", "12 min ago" etc.
    const dist = [5, 12, 23, 41, 67, 95];
    const m = dist[i] ?? minutes;
    return m < 60 ? `${m} minutes ago` : `${Math.floor(m / 60)} hours ago`;
  };

  return (
    <div style={{ marginTop: 14 }}>
      <div className={styles.viralityHead} style={{ marginBottom: 4 }}>
        <span className={styles.metaTag}>Foresyn</span>
        Comments your draft would attract — including the takedowns
      </div>
      {busy && !comments ? (
        <div className={styles.loadingPredict} style={{ marginTop: 6 }}>
          Pulling top comments from 5 nearest past posts and asking the model to mirror their style — about 8 seconds.
        </div>
      ) : null}
      {error ? <div className={styles.errorBox}>{error}</div> : null}
      {comments && comments.length > 0 ? (
        <div className={styles.simComments}>
          <div className={styles.simHead}>
            {comments.length}{" "}
            simulated comments grounded in real top comments on similar past posts.{" "}
            <em>Not real votes; click [src] on any comment to see the past
            comment that anchored it.</em>
          </div>
          {comments.map((c, i) => {
            // Visual threading: render comments 4 and 5 as one-level replies
            // to comment 1, mimicking how a real HN thread spawns sub-replies
            // off the top comment.
            const isReply = i >= 3;
            const ne = neighbors[c.motivated_by_neighbor_idx - 1];
            const isOpen = openSource === i;
            return (
              <div
                key={i}
                className={
                  styles.simComment + (isReply ? " " + styles.simCommentL1 : "")
                }
              >
                <div className={styles.simVoteCol} aria-hidden="true">
                  <span className={styles.simVoteArrow} />
                </div>
                <div className={styles.simInner}>
                  <div className={styles.simMeta}>
                    sim_user_{i + 1} {ago(i)}
                    {isReply ? " | parent" : ""}
                    {" | "}
                    <span className={styles.simArchetype}>
                      [{archetypeLabel(c.archetype)}]
                    </span>
                    {ne ? (
                      <a
                        href="#"
                        onClick={(e) => {
                          e.preventDefault();
                          setOpenSource(isOpen ? null : i);
                        }}
                      >
                        [src]
                      </a>
                    ) : null}
                  </div>
                  <div className={styles.simBody}>{c.text}</div>
                  <div className={styles.simReply}>
                    <a href="#" onClick={(e) => e.preventDefault()}>
                      reply
                    </a>
                  </div>
                  {isOpen && ne ? (
                    <div className={styles.simSource}>
                      <em>
                        Anchored on a real top comment from{" "}
                        <a
                          href={`${HN_BASE}${ne.id}`}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          “{ne.title}”
                        </a>{" "}
                        ({ne.score ?? 0} pts)
                      </em>
                      {"\n\n"}
                      {ne.sample_comment ?? "(no comment cached)"}
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
      {comments && comments.length === 0 ? (
        <div className={styles.errorBox} style={{ marginTop: 6 }}>
          Couldn’t pull enough comments from the neighborhood. Either the kNN
          neighbors are too low-scoring (no comments cached), or Algolia
          throttled. Try a sharper title.
        </div>
      ) : null}
    </div>
  );
}
