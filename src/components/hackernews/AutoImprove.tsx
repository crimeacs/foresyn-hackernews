import { useCallback, useEffect, useRef, useState } from "react";
import styles from "@/styles/hackernews.module.css";
import { track, HN_EVENTS } from "@/lib/hackernews/client/analytics";

type Scored = {
  title: string;
  predicted_score: number;
  predicted_p10: number;
  predicted_p90: number;
  predicted_p_frontpage: number;
  virality: { score: number; label: string; band: string };
  delta: number;
};

type ChainNode = {
  title: string;
  predicted_score: number;
  predicted_p_frontpage: number;
  virality: { score: number; label: string; band: string };
};

type Iteration = { iter: number; parent: ChainNode; candidates: Scored[] };

type Props = {
  baseTitle: string;
  baseUrl: string | null;
  baseBody: string | null;
  baseScore: number;
  applying?: boolean;
  onApply: (newTitle: string) => void;
};

export function AutoImprove({ baseTitle, baseUrl, baseBody, baseScore, applying, onApply }: Props) {
  const [running, setRunning] = useState(false);
  const [base, setBase] = useState<ChainNode | null>(null);
  const [iterations, setIterations] = useState<Iteration[]>([]);
  const [top, setTop] = useState<Scored[]>([]);
  const [stopReason, setStopReason] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retryAfter, setRetryAfter] = useState<number | null>(null);
  const [expandedIter, setExpandedIter] = useState<Set<number>>(new Set());
  const abortRef = useRef<AbortController | null>(null);

  // Decrement the rate-limit countdown once a second so the user sees the
  // exact wait time instead of guessing.
  useEffect(() => {
    if (retryAfter == null || retryAfter <= 0) return;
    const id = setInterval(() => {
      setRetryAfter((s) => (s == null || s <= 1 ? null : s - 1));
    }, 1000);
    return () => clearInterval(id);
  }, [retryAfter]);

  // Auto-restart when base draft changes (mirrors RewriteSuggestions). Reset
  // state but don't auto-fire — user opts into the auto-improve loop with
  // an explicit click since it's a paid Gemini call.
  useEffect(() => {
    setBase(null);
    setIterations([]);
    setTop([]);
    setStopReason(null);
    setError(null);
    setExpandedIter(new Set());
    setRunning(false);
    return () => {
      abortRef.current?.abort();
    };
  }, [baseTitle, baseUrl, baseBody]);

  const start = useCallback(async () => {
    if (running) return;
    setRunning(true);
    setError(null);
    setIterations([]);
    setTop([]);
    setStopReason(null);
    setExpandedIter(new Set());
    track(HN_EVENTS.AUTOIMPROVE_STARTED, { base_title_len: baseTitle.length, base_score: baseScore });

    const ctl = new AbortController();
    abortRef.current = ctl;
    try {
      const res = await fetch("/api/hackernews/auto-improve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: baseTitle, url: baseUrl, body: baseBody }),
        signal: ctl.signal,
      });
      if (!res.ok || !res.body) {
        const err = (await res.json().catch(() => ({}))) as { message?: string; error?: string; retry_after_sec?: number };
        setError(err.message ?? err.error ?? `error ${res.status}`);
        if (typeof err.retry_after_sec === "number" && err.retry_after_sec > 0) {
          setRetryAfter(err.retry_after_sec);
        }
        setRunning(false);
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buf = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        // Parse SSE: \n\n delimited records, each with "event: X\ndata: Y" lines.
        let sep: number;
        // eslint-disable-next-line no-cond-assign
        while ((sep = buf.indexOf("\n\n")) !== -1) {
          const block = buf.slice(0, sep);
          buf = buf.slice(sep + 2);
          let event = "message";
          let data = "";
          for (const line of block.split("\n")) {
            if (line.startsWith("event:")) event = line.slice(6).trim();
            else if (line.startsWith("data:")) data += line.slice(5).trim();
          }
          if (!data) continue;
          let payload: unknown;
          try { payload = JSON.parse(data); } catch { continue; }
          if (event === "start") {
            const p = payload as { base: ChainNode };
            setBase(p.base);
          } else if (event === "iteration") {
            const p = payload as Iteration;
            setIterations((prev) => [...prev, p]);
            const winner = p.candidates[0];
            track(HN_EVENTS.AUTOIMPROVE_ITERATION, {
              iter: p.iter,
              winner_title: winner?.title,
              winner_score: winner?.predicted_score,
              winner_delta: winner?.delta,
              candidates_count: p.candidates.length,
            });
          } else if (event === "final") {
            const p = payload as { top: Scored[]; stopReason: string };
            setTop(p.top);
            setStopReason(p.stopReason);
            track(HN_EVENTS.AUTOIMPROVE_COMPLETED, {
              stop_reason: p.stopReason,
              top1_score: p.top[0]?.predicted_score,
              top1_delta: p.top[0]?.delta,
              base_score: baseScore,
            });
          } else if (event === "cached") {
            const p = payload as { iterations: Iteration[]; top: Scored[]; stopReason: string; base: ChainNode };
            setBase(p.base);
            setIterations(p.iterations ?? []);
            setTop(p.top ?? []);
            setStopReason(p.stopReason);
          } else if (event === "error") {
            const p = payload as { message?: string };
            setError(p.message ?? "stream error");
          } else if (event === "done") {
            // SSE complete
          }
        }
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") setError((e as Error).message || "Network error.");
    } finally {
      setRunning(false);
    }
  }, [baseTitle, baseUrl, baseBody, baseScore, running]);

  const toggleIter = (n: number) => {
    setExpandedIter((prev) => {
      const next = new Set(prev);
      if (next.has(n)) next.delete(n);
      else next.add(n);
      return next;
    });
  };

  // Cumulative top-3 across everything seen so far (updates live as
  // iterations stream in). De-dupe by lower-cased title so the same
  // candidate doesn't get double-counted across iterations.
  const liveTop: Scored[] = (() => {
    const seen = new Set<string>();
    const merged: Scored[] = [];
    for (const it of iterations) {
      for (const c of it.candidates) {
        const k = c.title.trim().toLowerCase();
        if (seen.has(k)) continue;
        seen.add(k);
        merged.push(c);
      }
    }
    merged.sort((a, b) => b.predicted_score - a.predicted_score);
    return (top.length > 0 ? top : merged).slice(0, 3);
  })();

  const final = liveTop[0] ?? null;
  const stopBlurb = stopReason === "plateau"
    ? "Stopped: no candidate beat the current best. We've found the local peak the rewriter can reach for this draft."
    : stopReason === "max_iterations"
      ? "Stopped at max iterations (5). Click \"continue\" if you want to push further from the current best."
      : null;

  return (
    <div style={{ marginTop: 14, width: "100%" }}>
      <div className={styles.viralityHead} style={{ marginBottom: 4 }}>
        <span className={styles.metaTag}>Foresyn</span>
        Auto-improve — branch out, keep climbing, stop on plateau
      </div>
      {!running && iterations.length === 0 && !error ? (
        <div className={styles.viralityPanel} style={{ marginLeft: 0, marginTop: 4 }}>
          <div style={{ fontSize: "9pt", color: "#444", marginBottom: 8 }}>
            Greedy hill-climb: each iteration generates 8 rewrites, picks the
            highest-scoring one, then rewrites from THAT. Stops on plateau or
            after 5 iterations. Free, ~30–60 sec, rate-limited to 3 runs per minute.
          </div>
          <button
            className={styles.shareBtn}
            disabled={running || applying || (retryAfter != null && retryAfter > 0)}
            onClick={start}
          >
            {retryAfter != null && retryAfter > 0
              ? `Auto-improve available again in ${retryAfter}s`
              : `Auto-improve from “${baseTitle.length > 50 ? baseTitle.slice(0, 50) + "…" : baseTitle}”`}
          </button>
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

      {(running || iterations.length > 0) ? (
        <div className={styles.viralityPanel} style={{ marginLeft: 0, marginTop: 4 }}>
          {/* Best floating on top — updates live as iterations stream in */}
          <div style={{ marginBottom: 8 }}>
            <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: 4 }}>
              <div style={{ fontSize: "9pt", fontWeight: 600 }}>
                {running ? "Best so far" : "Top-3 across the search tree"}
                {base ? <span style={{ fontWeight: 400, color: "#828282" }}> · base {base.predicted_score} pts</span> : null}
              </div>
              {running ? (
                <span style={{ fontSize: "8pt", color: "#828282" }}>
                  iter {iterations.length}/5 · scoring…
                </span>
              ) : null}
            </div>
            {liveTop.length > 0 ? (
              <table className={styles.neighborTable}>
                <tbody>
                  {liveTop.map((c, i) => (
                    <tr key={`top-${i}-${c.title}`}>
                      <td style={{ width: "8ex", verticalAlign: "top" }}>
                        <strong style={{ color: "#ff6600" }}>{c.virality?.score ?? c.predicted_score}/99</strong>
                        <br />
                        <span style={{ fontSize: "8pt", color: c.delta > 0 ? "#2c7a2c" : c.delta < 0 ? "#a00" : "#828282" }}>
                          {c.delta > 0 ? "+" : ""}{c.delta} pts
                        </span>
                      </td>
                      <td>
                        <a
                          href="#"
                          onClick={(e) => { e.preventDefault(); if (!applying) onApply(c.title); }}
                          style={{ color: "#000", fontWeight: i === 0 ? 600 : 500, opacity: applying ? 0.5 : 1, pointerEvents: applying ? "none" : "auto" }}
                        >
                          {i === 0 ? "★ " : ""}{c.title}
                        </a>
                        <br />
                        <span style={{ color: "#828282", fontSize: "8pt" }}>
                          ≈ {c.predicted_score} pts · front-page {Math.round(c.predicted_p_frontpage * 100)}%
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div style={{ fontSize: "9pt", color: "#828282", padding: "6px 0" }}>
                Generating first batch of candidates…
              </div>
            )}
            <div style={{ marginTop: 8, display: "flex", alignItems: "center", gap: 8 }}>
              {final ? (
                <button
                  className={styles.shareBtn}
                  disabled={applying}
                  onClick={() => onApply(final.title)}
                >
                  Apply best (★ {final.predicted_score} pts)
                </button>
              ) : null}
              {!running && stopBlurb ? (
                <span style={{ fontSize: "8pt", color: "#828282" }}>{stopBlurb}</span>
              ) : null}
            </div>
          </div>

          {/* Search log — fixed-height scrollable, secondary surface */}
          <div style={{ borderTop: "1px solid #d4d4d4", paddingTop: 8 }}>
            <div style={{ fontSize: "8pt", color: "#828282", marginBottom: 6 }}>
              Search log — {iterations.length} {iterations.length === 1 ? "iteration" : "iterations"}{base ? `, base ${base.predicted_score} pts` : ""}{running ? " (running)" : ""}
            </div>
            <div style={{ maxHeight: 360, overflowY: "auto", paddingRight: 4 }}>
              {base ? (
                <div style={{ borderLeft: "3px solid #828282", paddingLeft: 8, marginBottom: 8 }}>
                  <div style={{ fontSize: "8pt", color: "#828282" }}>iter 0 · base</div>
                  <div style={{ fontSize: "9pt" }}>
                    {base.title} <span style={{ color: "#828282" }}>· {base.predicted_score} pts</span>
                  </div>
                </div>
              ) : null}
              {iterations.map((it) => {
                const winner = it.candidates[0];
                const beats = winner ? winner.delta > 0 : false;
                const expanded = expandedIter.has(it.iter);
                return (
                  <div
                    key={it.iter}
                    style={{
                      borderLeft: `3px solid ${beats ? "#2c7a2c" : "#a00"}`,
                      paddingLeft: 8,
                      marginBottom: 8,
                    }}
                  >
                    <div
                      onClick={() => toggleIter(it.iter)}
                      style={{ cursor: "pointer", display: "flex", alignItems: "baseline", gap: 6 }}
                    >
                      <span style={{ fontSize: "8pt", color: "#828282", width: "5ex" }}>
                        iter {it.iter}
                      </span>
                      <span style={{ fontSize: "9pt", flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {winner ? (
                          <>
                            <span style={{ color: beats ? "#2c7a2c" : "#a00", fontWeight: 600 }}>
                              {beats ? "★" : "·"} {winner.predicted_score} pts ({winner.delta > 0 ? "+" : ""}{winner.delta})
                            </span>
                            {" — "}
                            <span style={{ color: "#000" }}>{winner.title}</span>
                          </>
                        ) : (
                          <span style={{ color: "#828282" }}>no candidates</span>
                        )}
                      </span>
                      <span style={{ fontSize: "8pt", color: "#828282" }}>
                        {expanded ? "▾" : "▸"} {it.candidates.length}
                      </span>
                    </div>
                    {expanded && it.candidates.length > 0 ? (
                      <table className={styles.neighborTable} style={{ marginTop: 4 }}>
                        <tbody>
                          {it.candidates.map((c, i) => {
                            const isWinner = i === 0 && beats;
                            return (
                              <tr key={i}>
                                <td style={{ width: "8ex", verticalAlign: "top" }}>
                                  <strong style={{ color: isWinner ? "#2c7a2c" : "#828282" }}>
                                    {isWinner ? "★" : "·"} {c.virality?.score ?? c.predicted_score}/99
                                  </strong>
                                  <br />
                                  <span
                                    style={{
                                      fontSize: "8pt",
                                      color: c.delta > 0 ? "#2c7a2c" : c.delta < 0 ? "#a00" : "#828282",
                                    }}
                                  >
                                    {c.delta > 0 ? "+" : ""}
                                    {c.delta} pts
                                  </span>
                                </td>
                                <td>
                                  <a
                                    href="#"
                                    onClick={(e) => {
                                      e.preventDefault();
                                      if (applying) return;
                                      onApply(c.title);
                                    }}
                                    style={{
                                      color: "#000",
                                      fontWeight: isWinner ? 600 : 400,
                                      opacity: applying ? 0.5 : 1,
                                      pointerEvents: applying ? "none" : "auto",
                                    }}
                                  >
                                    {c.title}
                                  </a>
                                  <br />
                                  <span style={{ color: "#828282", fontSize: "8pt" }}>
                                    ≈ {c.predicted_score} pts (p10 {c.predicted_p10} — p90 {c.predicted_p90}) · front-page {Math.round(c.predicted_p_frontpage * 100)}%
                                  </span>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    ) : null}
                  </div>
                );
              })}
              {running ? (
                <div className={styles.loadingPredict} style={{ marginTop: 4, fontSize: "8pt" }}>
                  {iterations.length === 0
                    ? "Starting auto-improve — first iteration in ~5 sec."
                    : "Working on the next iteration…"}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
