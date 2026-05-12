import { useCallback, useState } from "react";
import styles from "@/styles/hackernews.module.css";
import { track, HN_EVENTS } from "@/lib/hackernews/client/analytics";

type Props = {
  submissionId: string;
  initial: { title: string; url: string | null; body: string | null };
  onUpdated: (next: {
    title: string;
    url: string | null;
    body: string | null;
    predicted_score: number;
    predicted_p10: number;
    predicted_p90: number;
    predicted_p_frontpage: number;
    neighbors: Array<{
      id: number;
      title: string;
      score: number | null;
      descendants: number | null;
      domain: string | null;
      cosine: number;
      posted_at: string | null;
    }>;
    feature_contributions: Array<{ name: string; delta: number }>;
    diagnostic?: { groups: Array<{ name: string; items: Array<{ feature: string; label: string; value: string; signal: "helps" | "hurts" | "neutral"; weight: number; note: string; fix: string | null }> }>; weaknesses: string[] } | null;
  }) => void;
};

export function EditAndRescore({ submissionId, initial, onUpdated }: Props) {
  const [title, setTitle] = useState(initial.title);
  const [url, setUrl] = useState(initial.url ?? "");
  const [body, setBody] = useState(initial.body ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onRescore = useCallback(async () => {
    setBusy(true);
    setError(null);
    track(HN_EVENTS.RESCORE, { submission_id: submissionId, title_len: title.length });
    try {
      const res = await fetch(`/api/hackernews/submissions/${encodeURIComponent(submissionId)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title, url: url || null, body: body || null }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
        setError(err.message ?? err.error ?? `error ${res.status}`);
        setBusy(false);
        return;
      }
      const data = (await res.json()) as {
        prediction: {
          predicted_score: number;
          predicted_p10: number;
          predicted_p90: number;
          predicted_p_frontpage: number;
          feature_contributions: Array<{ name: string; delta: number }>;
          diagnostic?: { groups: Array<{ name: string; items: Array<{ feature: string; label: string; value: string; signal: "helps" | "hurts" | "neutral"; weight: number; note: string; fix: string | null }> }>; weaknesses: string[] } | null;
        };
        neighbors: Array<{
          item_id?: number;
          id?: number;
          title: string;
          hn_score?: number | null;
          score?: number | null;
          descendants: number | null;
          domain: string | null;
          cosine: number;
          posted_at: string | null;
        }>;
      };
      onUpdated({
        title,
        url: url || null,
        body: body || null,
        predicted_score: data.prediction.predicted_score,
        predicted_p10: data.prediction.predicted_p10,
        predicted_p90: data.prediction.predicted_p90,
        predicted_p_frontpage: data.prediction.predicted_p_frontpage,
        neighbors: data.neighbors.map((n) => ({
          id: n.item_id ?? n.id ?? 0,
          title: n.title,
          score: n.hn_score ?? n.score ?? 0,
          descendants: n.descendants,
          domain: n.domain,
          cosine: n.cosine,
          posted_at: n.posted_at,
        })),
        feature_contributions: data.prediction.feature_contributions,
        diagnostic: data.prediction.diagnostic ?? null,
      });
      setBusy(false);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }, [submissionId, title, url, body, onUpdated]);

  return (
    <div className={styles.editPanel}>
      <strong>Edit & re-score</strong>
      <div style={{ marginTop: 6 }}>
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={200}
          aria-label="title"
        />
      </div>
      <div style={{ marginTop: 4 }}>
        <input
          type="text"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="url (optional)"
          aria-label="url"
        />
      </div>
      <div style={{ marginTop: 4 }}>
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="text (optional)"
          aria-label="body"
        />
      </div>
      {error ? <div className={styles.errorBox}>{error}</div> : null}
      <div style={{ marginTop: 6 }}>
        <button
          type="button"
          className={styles.submitButton}
          onClick={onRescore}
          disabled={busy}
        >
          {busy ? "rescoring..." : "rescore"}
        </button>
      </div>
    </div>
  );
}
