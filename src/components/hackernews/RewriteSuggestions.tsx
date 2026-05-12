import { useCallback, useEffect, useState } from "react";
import styles from "@/styles/hackernews.module.css";
import { track, HN_EVENTS } from "@/lib/hackernews/client/analytics";


type ScoredRewrite = {
  title: string;
  predicted_score: number;
  predicted_p10: number;
  predicted_p90: number;
  predicted_p_frontpage: number;
  virality: { score: number; label: string; band: string };
  delta: number;
};

type Props = {
  baseTitle: string;
  baseUrl: string | null;
  baseBody: string | null;
  baseScore: number;
  applying?: boolean;
  onApply: (newTitle: string) => void;
};

export function RewriteSuggestions({ baseTitle, baseUrl, baseBody, baseScore, applying, onApply }: Props) {
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryAfter, setRetryAfter] = useState<number | null>(null);
  const [rewrites, setRewrites] = useState<ScoredRewrite[] | null>(null);
  const [candidatesScored, setCandidatesScored] = useState<number>(0);
  const [roundsRun, setRoundsRun] = useState<number>(0);

  useEffect(() => {
    if (retryAfter == null || retryAfter <= 0) return;
    const id = setInterval(() => {
      setRetryAfter((s) => (s == null || s <= 1 ? null : s - 1));
    }, 1000);
    return () => clearInterval(id);
  }, [retryAfter]);

  const fetchRewrites = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/hackernews/rewrites", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: baseTitle, url: baseUrl, body: baseBody }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string; message?: string; retry_after_sec?: number };
        setError(err.message ?? err.error ?? `error ${res.status}`);
        if (typeof err.retry_after_sec === "number" && err.retry_after_sec > 0) {
          setRetryAfter(err.retry_after_sec);
        }
        setBusy(false);
        return;
      }
      const data = (await res.json()) as { rewrites: ScoredRewrite[]; candidates_scored?: number; rounds_run?: number };
      setRewrites(data.rewrites ?? []);
      setCandidatesScored(data.candidates_scored ?? 0);
      setRoundsRun(data.rounds_run ?? 1);
      setBusy(false);
      track(HN_EVENTS.REWRITE_FETCHED, {
        base_score: baseScore,
        rewrites_count: (data.rewrites ?? []).length,
        candidates_scored: data.candidates_scored ?? 0,
        rounds_run: data.rounds_run ?? 1,
        positive_count: (data.rewrites ?? []).filter((r) => r.delta > 0).length,
      });
    } catch (e) {
      setError((e as Error).message || "Network error.");
      setBusy(false);
    }
  }, [baseTitle, baseUrl, baseBody]);

  // Refetch when the draft changes — applying a rewrite updates baseTitle,
  // and we want a fresh top-3-of-8 round against the new title so the user
  // can keep iterating up.
  useEffect(() => {
    fetchRewrites();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseTitle, baseUrl, baseBody]);

  const positiveCount = (rewrites ?? []).filter((r) => r.delta > 0).length;
  const heading = positiveCount > 0
    ? `Rewrites that beat your draft (${baseScore} pts) — ${positiveCount} winning, ${(rewrites ?? []).length - positiveCount} runner-up`
    : `Closest the rewriter got vs your draft (${baseScore} pts) — none beat it; here's what was tried`;
  return (
    <div style={{ marginTop: 14, width: "100%" }}>
      <div className={styles.viralityHead} style={{ marginBottom: 4 }}>
        <span className={styles.metaTag}>Foresyn</span>
        {heading}
      </div>
      {busy ? (
        <div className={styles.loadingPredict}>
          {applying
            ? "Applied. Re-scoring and searching for rewrites that beat the new title — up to ~20 seconds."
            : "Generating 8 candidates across strategies, scoring each, then a 2nd round if fewer than 3 beat your draft — up to ~20 seconds."}
        </div>
      ) : null}
      {error ? (
        <div className={styles.errorBox}>
          {error}
          {retryAfter != null && retryAfter > 0 ? (
            <> · available again in <strong>{retryAfter}s</strong></>
          ) : null}
        </div>
      ) : null}
      {rewrites && rewrites.length > 0 ? (
        <div className={styles.viralityPanel} style={{ marginLeft: 0, marginTop: 4 }}>
          <table className={styles.neighborTable}>
            <tbody>
              {rewrites.map((r, i) => {
                const sign = r.delta > 0 ? "+" : "";
                const color = r.delta > 0 ? "#2c7a2c" : r.delta < 0 ? "#a00" : "#828282";
                return (
                  <tr key={i}>
                    <td style={{ width: "10ex", verticalAlign: "top" }}>
                      <strong style={{ color: "#ff6600" }}>
                        {r.virality?.score ?? r.predicted_score}/99
                      </strong>
                      <br />
                      <span style={{ color, fontSize: "8pt" }}>
                        {sign}
                        {r.delta} pts
                      </span>
                    </td>
                    <td>
                      <a
                        href="#"
                        onClick={(e) => {
                          e.preventDefault();
                          if (applying) return;
                          onApply(r.title);
                        }}
                        style={{
                          color: "#000",
                          fontWeight: 500,
                          opacity: applying ? 0.5 : 1,
                          pointerEvents: applying ? "none" : "auto",
                        }}
                      >
                        {r.title}
                      </a>
                      <br />
                      <span style={{ color: "#828282", fontSize: "8pt" }}>
                        ≈ {r.predicted_score} pts (p10 {r.predicted_p10} —
                        p90 {r.predicted_p90}), front-page prob{" "}
                        {Math.round(r.predicted_p_frontpage * 100)}%
                        {r.virality?.label ? ` · ${r.virality.label}` : ""}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div style={{ fontSize: "8pt", color: "#828282", marginTop: 6 }}>
            {positiveCount > 0
              ? `${positiveCount} ${positiveCount === 1 ? "rewrite" : "rewrites"} beat your draft (out of ${candidatesScored} scored across ${roundsRun} ${roundsRun === 1 ? "round" : "rounds"}). Click any — applied immediately, score re-runs, and we search again for rewrites that beat the new title.`
              : `Out of ${candidatesScored} candidates across ${roundsRun} ${roundsRun === 1 ? "round" : "rounds"}, none beat ${baseScore} pts. The model thinks your draft is already well-positioned for its topic neighborhood (or the genre is saturated). Try editing the body to give the rewriter a fresh hook, then rescore. Click any alt anyway to try a different angle.`}
          </div>
        </div>
      ) : null}
      {rewrites && rewrites.length === 0 && !busy ? (
        <div className={styles.errorBox} style={{ marginTop: 6 }}>
          The rewriter returned no candidates — the LLM call may have
          failed or all candidates dedupe-collapsed to the original. Try
          editing the title and rescoring.
        </div>
      ) : null}
    </div>
  );
}
