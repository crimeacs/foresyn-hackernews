/* eslint-disable @next/next/no-html-link-for-pages */
import type { GetServerSideProps } from "next";
import { Chrome } from "@/components/hackernews/Chrome";
import { PageHead } from "@/components/hackernews/PageHead";
import { KeepInTouch } from "@/components/hackernews/KeepInTouch";
import { TimeAgo } from "@/components/hackernews/TimeAgo";
import styles from "@/styles/hackernews.module.css";
import { client } from "@/lib/hackernews/server/data";

type Snap = {
  snapshot_id: string;
  captured_at: string;
  rank: number;
  predicted_score: number;
  actual_score: number | null;
  predicted_p_frontpage: number;
  virality_score: number;
  virality_label: string;
  virality_band: string;
  hours_old: number | null;
};

type StoryProps = {
  kind: "ok";
  item_id: number;
  title: string;
  url: string | null;
  domain: string | null;
  by_handle: string | null;
  posted_at: string | null;
  first_seen_at: string;
  last_seen_at: string;
  snaps: Snap[];
  // Did this story ever appear in HN's actual top-10 in any of our snapshots?
  reached_hn_top10_at: string | null;
  reached_hn_top3_at: string | null;
  peak_actual_score: number | null;
  peak_predicted_score: number;
  predicted_above_100_first_at: string | null; // first time our model said ≥100 pts
  hn_above_100_first_at: string | null;        // first time HN actually showed ≥100 pts
};

type Props = StoryProps | { kind: "missing" };

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const idRaw = (ctx.params?.item_id ?? "").toString();
  const id = Number(idRaw);
  if (!Number.isFinite(id) || id <= 0) return { props: { kind: "missing" } };
  ctx.res?.setHeader("Cache-Control", "public, s-maxage=60, stale-while-revalidate=600");
  try {
    const c = client();
    // Snapshots per story: pull every row for this item_id across snapshots,
    // ascending so the timeline reads left→right.
    const { data, error } = await c
      .from("hn_frontpage_snapshots")
      .select("*")
      .eq("item_id", id)
      .order("captured_at", { ascending: true })
      .limit(2000);
    if (error) throw new Error(error.message);
    const rows = data ?? [];
    if (rows.length === 0) return { props: { kind: "missing" } };

    const head = rows[0];
    const tail = rows[rows.length - 1];

    // For each snapshot this row is in, we also need to know whether the
    // story was in HN's actual top-10 at that time. Pull every story from
    // the same snapshots and compute rank-on-HN per snapshot.
    const snapIds = Array.from(new Set(rows.map((r) => r.snapshot_id)));
    const { data: cohort } = await c
      .from("hn_frontpage_snapshots")
      .select("snapshot_id, item_id, actual_score")
      .in("snapshot_id", snapIds);
    const actualTopK = new Map<string, number[]>();
    for (const r of cohort ?? []) {
      const sid = r.snapshot_id as string;
      if (!actualTopK.has(sid)) actualTopK.set(sid, []);
      actualTopK.get(sid)!.push(r.actual_score ?? 0);
    }
    // Pre-sort each snapshot's actual scores DESC for rank lookup.
    const sortedActuals = new Map<string, number[]>(
      [...actualTopK.entries()].map(([k, v]) => [k, [...v].sort((a, b) => b - a)]),
    );

    const snaps: Snap[] = rows.map((r) => ({
      snapshot_id: r.snapshot_id,
      captured_at: r.captured_at,
      rank: r.rank,
      predicted_score: r.predicted_score,
      actual_score: r.actual_score ?? null,
      predicted_p_frontpage: r.predicted_p_frontpage,
      virality_score: r.virality_score,
      virality_label: r.virality_label,
      virality_band: r.virality_band,
      hours_old: r.hours_old,
    }));

    // Find the first snapshot where this story was in HN's actual top-10/top-3
    let reachedTop10: string | null = null;
    let reachedTop3: string | null = null;
    for (const r of rows) {
      const arr = sortedActuals.get(r.snapshot_id) ?? [];
      if (arr.length < 1) continue;
      const tenth = arr[Math.min(9, arr.length - 1)];
      const third = arr[Math.min(2, arr.length - 1)];
      const my = r.actual_score ?? 0;
      if (!reachedTop10 && my >= tenth && tenth > 0) reachedTop10 = r.captured_at;
      if (!reachedTop3 && my >= third && third > 0) reachedTop3 = r.captured_at;
      if (reachedTop10 && reachedTop3) break;
    }

    const predOver100 = rows.find((r) => (r.predicted_score ?? 0) >= 100)?.captured_at ?? null;
    const hnOver100 = rows.find((r) => (r.actual_score ?? 0) >= 100)?.captured_at ?? null;
    const peakActual = rows.reduce<number | null>((m, r) => {
      const v = r.actual_score ?? null;
      if (v == null) return m;
      return m == null || v > m ? v : m;
    }, null);
    const peakPred = rows.reduce((m, r) => Math.max(m, r.predicted_score ?? 0), 0);

    return {
      props: {
        kind: "ok",
        item_id: id,
        title: head.title,
        url: head.url ?? null,
        domain: head.domain ?? null,
        by_handle: head.by_handle ?? null,
        posted_at: head.posted_at ?? null,
        first_seen_at: head.captured_at,
        last_seen_at: tail.captured_at,
        snaps,
        reached_hn_top10_at: reachedTop10,
        reached_hn_top3_at: reachedTop3,
        peak_actual_score: peakActual,
        peak_predicted_score: peakPred,
        predicted_above_100_first_at: predOver100,
        hn_above_100_first_at: hnOver100,
      },
    };
  } catch (e) {
    console.error("[predictions/story] failed:", (e as Error).message);
    return { props: { kind: "missing" } };
  }
};

const W = 720;
const H = 200;
const PAD_L = 48;
const PAD_R = 56;
const PAD_T = 14;
const PAD_B = 30;
const INNER_W = W - PAD_L - PAD_R;
const INNER_H = H - PAD_T - PAD_B;

function projectXIndex(i: number, n: number) {
  if (n <= 1) return PAD_L + INNER_W / 2;
  return PAD_L + (i / (n - 1)) * INNER_W;
}

function fmtAbs(d: string) {
  const dd = new Date(d);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(dd.getUTCMonth() + 1)}-${pad(dd.getUTCDate())} ${pad(dd.getUTCHours())}:${pad(dd.getUTCMinutes())}Z`;
}

function StoryPage(props: Props) {
  if (props.kind === "missing") {
    return (
      <>
        <PageHead
          title="Story not tracked — Foresyn Hacker News"
          description="We don't have any prediction snapshots for this HN story."
          path="/predictions"
          noindex
        />
        <Chrome active="predictions" wide>
          <div className={styles.predictionsBody}>
            <h1 className={styles.predictionsHero}>Story not tracked.</h1>
            <div className={styles.predictionsSub}>
              We don&apos;t have any snapshot rows for this HN item id. It may
              never have been on the front page during one of our 10-minute
              snapshots, or we started tracking after it dropped. Back to{" "}
              <a href="/predictions">/predictions</a>.
            </div>
          </div>
        </Chrome>
      </>
    );
  }
  const {
    item_id,
    title,
    url,
    domain,
    by_handle,
    posted_at,
    snaps,
    reached_hn_top10_at,
    reached_hn_top3_at,
    peak_actual_score,
    peak_predicted_score,
    predicted_above_100_first_at,
    hn_above_100_first_at,
  } = props;
  const n = snaps.length;
  const allValues = snaps.flatMap((s) => [s.predicted_score, s.actual_score ?? 0]);
  const yMax = Math.max(50, ...allValues, peak_predicted_score, peak_actual_score ?? 0) * 1.1;
  const projectY = (v: number) => PAD_T + INNER_H - Math.min(1, v / yMax) * INNER_H;

  function pathFor(key: "predicted_score" | "actual_score"): {
    path: string;
    points: { x: number; y: number; v: number; t: string; rank: number }[];
  } {
    const cmds: string[] = [];
    const points: { x: number; y: number; v: number; t: string; rank: number }[] = [];
    let started = false;
    snaps.forEach((s, i) => {
      const v = key === "predicted_score" ? s.predicted_score : s.actual_score;
      if (v == null) { started = false; return; }
      const x = projectXIndex(i, n);
      const y = projectY(v);
      cmds.push(`${started ? "L" : "M"} ${x.toFixed(1)} ${y.toFixed(1)}`);
      points.push({ x, y, v, t: s.captured_at, rank: s.rank });
      started = true;
    });
    return { path: cmds.join(" "), points };
  }
  const pred = pathFor("predicted_score");
  const actual = pathFor("actual_score");

  const firstPred = snaps[0]?.predicted_score ?? 0;
  const lastActual = peak_actual_score ?? snaps[snaps.length - 1]?.actual_score ?? 0;

  return (
    <>
      <PageHead
        title={`${title} — predicted vs actual timeline`}
        description={`Foresyn HN's prediction history for HN story ${item_id}: when first scored, predicted score over time, when it reached HN's top-10, peak actual score.`}
        path={`/predictions/story/${item_id}`}
      />
      <Chrome active="predictions" wide>
        <div className={styles.predictionsBody}>
          <div style={{ fontSize: "9pt", color: "#828282" }}>
            <a href="/predictions">← /predictions</a>
          </div>
          <h1 style={{ fontSize: "14pt", margin: "8px 0 4px", fontWeight: 700, lineHeight: 1.3 }}>
            {title}
          </h1>
          <div style={{ fontSize: "9pt", color: "#828282", marginBottom: 6 }}>
            Foresyn-predicted vs HN-actual across {n} 10-min snapshots
            {posted_at ? <> · HN posted <TimeAgo iso={posted_at} /></> : null}
            {" · "}
            <a href={`https://news.ycombinator.com/item?id=${item_id}`} target="_blank" rel="noopener noreferrer">
              HN/{item_id}
            </a>
            {url ? <> · <a href={url} target="_blank" rel="noopener noreferrer">source</a></> : null}
            {domain ? <> · ({domain})</> : null}
            {" · posted by "}{by_handle ?? "?"}
          </div>
          {/* Verdict line — the reader's primary question is "was the model
              right on this story". One sentence pulled from peak_predicted,
              peak_actual, and the early-call timing facts. */}
          {(() => {
            const peakPred = peak_predicted_score;
            const peakAct = peak_actual_score;
            let ratioText = "—";
            let ratioColor = "#828282";
            if (peakAct != null && peakPred > 0) {
              const ratio = peakAct / peakPred;
              if (ratio >= 1.5) {
                ratioText = `under-called by ${ratio.toFixed(1)}×`;
                ratioColor = "#a85537";
              } else if (ratio <= 0.67) {
                ratioText = `over-called by ${(1 / ratio).toFixed(1)}×`;
                ratioColor = "#a85537";
              } else {
                ratioText = `within ±50%`;
                ratioColor = "#2c7a2c";
              }
            }
            let leadText: React.ReactNode = null;
            if (predicted_above_100_first_at && hn_above_100_first_at) {
              const dMin = Math.round(
                (+new Date(hn_above_100_first_at) - +new Date(predicted_above_100_first_at)) / 60_000,
              );
              if (Math.abs(dMin) < 5) {
                leadText = <span style={{ color: "#828282" }}> · ≥100-pt call within ±5 min of HN crossing 100</span>;
              } else if (dMin > 0) {
                leadText = <span style={{ color: "#2c7a2c" }}> · we called ≥100 pts {dMin >= 60 ? `${(dMin / 60).toFixed(1)} h` : `${dMin} min`} before HN crossed 100</span>;
              } else {
                leadText = <span style={{ color: "#a85537" }}> · we called ≥100 pts {Math.abs(dMin) >= 60 ? `${(Math.abs(dMin) / 60).toFixed(1)} h` : `${Math.abs(dMin)} min`} after HN already crossed 100</span>;
              }
            }
            return (
              <div
                style={{
                  marginBottom: 14,
                  padding: "8px 10px",
                  background: "#fff",
                  border: "1px solid #d6d2c0",
                  borderLeft: `3px solid ${ratioColor}`,
                  fontSize: "10pt",
                  lineHeight: 1.45,
                }}
              >
                <strong style={{ color: ratioColor }}>{ratioText}</strong>
                {" — predicted peak "}<strong style={{ color: "#ff6600" }}>{peakPred} pts</strong>
                {" · HN peak "}<strong>{peakAct ?? "—"} pts</strong>
                {leadText}
              </div>
            );
          })()}

          {/* Headline facts */}
          <div className={styles.storyFacts}>
            <div>
              <strong>First scored by Foresyn:</strong>{" "}
              <TimeAgo iso={props.first_seen_at} /> · predicted <strong>{firstPred} pts</strong>
              <br />
              <span style={{ color: "#828282" }}>{fmtAbs(props.first_seen_at)}</span>
            </div>
            <div>
              <strong>Last seen on HN front page:</strong>{" "}
              <TimeAgo iso={props.last_seen_at} /> · actual <strong>{lastActual} pts</strong>
              <br />
              <span style={{ color: "#828282" }}>{fmtAbs(props.last_seen_at)}</span>
            </div>
            <div>
              <strong>Predicted ≥ 100 pts first:</strong>{" "}
              {predicted_above_100_first_at
                ? <>{fmtAbs(predicted_above_100_first_at)}</>
                : <span style={{ color: "#828282" }}>—</span>}
            </div>
            <div>
              <strong>HN actually crossed 100 pts:</strong>{" "}
              {hn_above_100_first_at
                ? <>{fmtAbs(hn_above_100_first_at)}</>
                : <span style={{ color: "#828282" }}>—</span>}
              {hn_above_100_first_at && predicted_above_100_first_at ? (
                (() => {
                  const dMin = Math.round(
                    (+new Date(hn_above_100_first_at) - +new Date(predicted_above_100_first_at)) / 60_000,
                  );
                  if (Math.abs(dMin) < 5) return <span style={{ color: "#828282" }}> · same snapshot</span>;
                  return (
                    <span style={{ color: dMin > 0 ? "#2c7a2c" : "#a85537" }}>
                      {" "}· we were {dMin > 0 ? `${dMin} min early` : `${-dMin} min late`}
                    </span>
                  );
                })()
              ) : null}
            </div>
            <div>
              <strong>Reached HN top-10:</strong>{" "}
              {reached_hn_top10_at
                ? <>{fmtAbs(reached_hn_top10_at)}</>
                : <span style={{ color: "#828282" }}>didn&apos;t reach top-10 while we watched</span>}
            </div>
            <div>
              <strong>Reached HN top-3:</strong>{" "}
              {reached_hn_top3_at
                ? <>{fmtAbs(reached_hn_top3_at)}</>
                : <span style={{ color: "#828282" }}>didn&apos;t reach top-3</span>}
            </div>
            <div>
              <strong>Peak predicted:</strong> {peak_predicted_score} pts
            </div>
            <div>
              <strong>Peak actual on HN:</strong>{" "}
              {peak_actual_score ?? "—"} pts
            </div>
          </div>

          {/* Predicted vs actual chart */}
          <div className={styles.viralityHead} style={{ marginBottom: 6 }}>
            <span className={styles.metaTag}>Foresyn</span>
            Predicted vs actual across {n} snapshots
          </div>
          <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ background: "#fff", border: "1px solid #d6d2c0", display: "block" }}>
            <rect x={PAD_L} y={PAD_T} width={INNER_W} height={INNER_H} fill="#fafaf6" />
            {/* y gridlines */}
            {(() => {
              const ticks = [0, Math.round(yMax * 0.25), Math.round(yMax * 0.5), Math.round(yMax * 0.75), Math.round(yMax)];
              return ticks.map((v, i) => (
                <g key={i}>
                  <line x1={PAD_L} x2={W - PAD_R} y1={projectY(v)} y2={projectY(v)} stroke="#eaefe6" />
                  <text x={PAD_L - 6} y={projectY(v) + 3} fontSize="9" fill="#828282" textAnchor="end" fontFamily="ui-monospace, monospace">
                    {v}
                  </text>
                </g>
              ));
            })()}
            {/* 100-pt baseline */}
            <line x1={PAD_L} x2={W - PAD_R} y1={projectY(100)} y2={projectY(100)} stroke="#ff6600" strokeDasharray="3,3" strokeWidth={1} opacity={yMax > 80 ? 0.7 : 0} />
            <text x={W - PAD_R - 4} y={projectY(100) - 4} fontSize="9" fill="#ff6600" textAnchor="end" opacity={yMax > 80 ? 0.7 : 0}>100 pts (FP)</text>
            {/* Lines */}
            <path d={actual.path} fill="none" stroke="#2c7a2c" strokeWidth={2.5} />
            <path d={pred.path} fill="none" stroke="#ff6600" strokeWidth={2} strokeDasharray="4,3" />
            {/* Markers */}
            {actual.points.map((p, i) => (
              <circle key={`a-${i}`} cx={p.x} cy={p.y} r={3.5} fill="#2c7a2c" stroke="#fff" strokeWidth={1.2}>
                <title>{fmtAbs(p.t)} · actual {p.v} pts · rank #{p.rank}</title>
              </circle>
            ))}
            {pred.points.map((p, i) => (
              <circle key={`p-${i}`} cx={p.x} cy={p.y} r={3} fill="#fff" stroke="#ff6600" strokeWidth={1.5}>
                <title>{fmtAbs(p.t)} · predicted {p.v} pts</title>
              </circle>
            ))}
            {/* X axis: first and last labels */}
            {n > 0 ? (
              <>
                <text x={PAD_L} y={H - 10} fontSize="9" fill="#444" textAnchor="start" fontFamily="ui-monospace, monospace">
                  {fmtAbs(snaps[0].captured_at)}
                </text>
                <text x={W - PAD_R} y={H - 10} fontSize="9" fill="#444" textAnchor="end" fontFamily="ui-monospace, monospace">
                  {fmtAbs(snaps[n - 1].captured_at)}
                </text>
              </>
            ) : null}
          </svg>
          <div style={{ fontSize: "8pt", color: "#828282", marginTop: 4 }}>
            <span style={{ display: "inline-block", width: 14, borderTop: "2px dashed #ff6600", verticalAlign: "middle", marginRight: 4 }} />
            predicted (Foresyn) ·{" "}
            <span style={{ display: "inline-block", width: 14, borderTop: "2px solid #2c7a2c", verticalAlign: "middle", marginRight: 4 }} />
            actual (HN). Dashed orange = our model output; solid green = HN&apos;s real score as captured at each 10-min snapshot.
          </div>

          {/* Snapshot-by-snapshot table */}
          <div className={styles.viralityHead} style={{ marginTop: 18, marginBottom: 6 }}>
            <span className={styles.metaTag}>Foresyn</span>
            Snapshot-by-snapshot record
          </div>
          <table className={`${styles.neighborTable} ${styles.snapshotTable}`}>
            <thead>
              <tr style={{ fontSize: "8pt", color: "#828282", textAlign: "left" }}>
                <th>captured</th>
                <th>predicted</th>
                <th>actual</th>
                <th className={styles.colMobileHide}>HN rank</th>
                <th className={styles.colMobileHide}>front-page prob</th>
                <th>hours old</th>
              </tr>
            </thead>
            <tbody>
              {snaps.map((s) => (
                <tr key={s.snapshot_id}>
                  <td style={{ fontFamily: "ui-monospace, monospace", fontSize: "8pt" }}>{fmtAbs(s.captured_at)}</td>
                  <td><strong style={{ color: "#ff6600" }}>{s.predicted_score}</strong> pts</td>
                  <td>{s.actual_score ?? "—"} pts</td>
                  <td className={styles.colMobileHide} style={{ color: "#828282" }}>#{s.rank}</td>
                  <td className={styles.colMobileHide} style={{ color: "#828282" }}>{Math.round(s.predicted_p_frontpage * 100)}%</td>
                  <td style={{ color: "#828282" }}>{s.hours_old != null ? s.hours_old.toFixed(1) : "—"} h</td>
                </tr>
              ))}
            </tbody>
          </table>

          <KeepInTouch />
        </div>
      </Chrome>
    </>
  );
}

(StoryPage as { requireAuth?: boolean; useLayout?: boolean }).requireAuth = false;
(StoryPage as { requireAuth?: boolean; useLayout?: boolean }).useLayout = false;
export default StoryPage;
