/* eslint-disable @next/next/no-html-link-for-pages */
import { Fragment } from "react";
import type { GetServerSideProps } from "next";
import { Chrome } from "@/components/hackernews/Chrome";
import styles from "@/styles/hackernews.module.css";
import { client, listHnCrossovers, type Crossover } from "@/lib/hackernews/server/data";
import { TimeAgo } from "@/components/hackernews/TimeAgo";
import { CalibrationTrend } from "@/components/hackernews/CalibrationTrend";
import { CrossoverReceipts } from "@/components/hackernews/CrossoverReceipts";
import { PageHead } from "@/components/hackernews/PageHead";
import { KeepInTouch } from "@/components/hackernews/KeepInTouch";

type SnapshotRow = {
  id: string;
  snapshot_id: string;
  captured_at: string;
  rank: number;
  item_id: number;
  title: string;
  url: string | null;
  domain: string | null;
  by_handle: string | null;
  posted_at: string | null;
  actual_score: number | null;
  actual_descendants: number | null;
  predicted_score: number;
  predicted_p10: number;
  predicted_p90: number;
  predicted_p_frontpage: number;
  virality_score: number;
  virality_label: string;
  virality_band: string;
  hours_old: number | null;
  log_score_err: number | null;
  neighbors_summary: Array<{ id: number; title: string; score: number; domain: string | null }> | null;
};

type Calibration = {
  spearman_rank: number | null;
  mae_log: number | null;
  mean_signed_log_err: number | null;
  top10_hit_rate: number | null;
  // The actual top-10 stories on HN's front page right now (by HN's score)
  top10_actual: { item_id: number; title: string; rank_actual: number; rank_predicted: number | null }[];
  // Our top-10 by predicted_score with HN's actual rank for context
  top10_predicted: { item_id: number; title: string; rank_predicted: number; rank_actual: number | null }[];
  // The intersection — stories we got right
  top10_overlap_ids: number[];
  best_call: SnapshotRow | null;
  biggest_underestimate: SnapshotRow | null;
  biggest_overestimate: SnapshotRow | null;
};

type TrendPoint = {
  captured_at: string;
  spearman: number | null;
  top10_hit_rate: number | null;
  n: number;
};

type Props =
  | { kind: "ok"; rows: SnapshotRow[]; capturedAt: string; calibration: Calibration; trend: TrendPoint[]; crossovers: Crossover[] }
  | { kind: "empty" };

const HN_BASE = "https://news.ycombinator.com/item?id=";

function spearman(xs: number[], ys: number[]): number | null {
  if (xs.length !== ys.length || xs.length < 2) return null;
  const rank = (arr: number[]): number[] => {
    const idx = arr.map((v, i) => ({ v, i })).sort((a, b) => b.v - a.v);
    const r = new Array(arr.length).fill(0);
    let i = 0;
    while (i < idx.length) {
      let j = i;
      while (j + 1 < idx.length && idx[j + 1].v === idx[i].v) j++;
      const tied = (i + j) / 2 + 1;
      for (let k = i; k <= j; k++) r[idx[k].i] = tied;
      i = j + 1;
    }
    return r;
  };
  const rx = rank(xs);
  const ry = rank(ys);
  const n = xs.length;
  const meanX = rx.reduce((a, b) => a + b, 0) / n;
  const meanY = ry.reduce((a, b) => a + b, 0) / n;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    const ax = rx[i] - meanX;
    const ay = ry[i] - meanY;
    num += ax * ay;
    dx += ax * ax;
    dy += ay * ay;
  }
  if (dx === 0 || dy === 0) return null;
  return num / Math.sqrt(dx * dy);
}

function calibrate(rows: SnapshotRow[]): Calibration {
  const scored = rows.filter((r) => r.actual_score != null && r.actual_score >= 0);
  const empty: Calibration = {
    spearman_rank: null,
    mae_log: null,
    mean_signed_log_err: null,
    top10_hit_rate: null,
    top10_actual: [],
    top10_predicted: [],
    top10_overlap_ids: [],
    best_call: null,
    biggest_underestimate: null,
    biggest_overestimate: null,
  };
  if (scored.length === 0) return empty;
  const predScores = scored.map((r) => r.predicted_score);
  const actualScores = scored.map((r) => r.actual_score ?? 0);
  const sp = spearman(predScores, actualScores);

  const errs = scored.map((r) => r.log_score_err ?? 0);
  const absErrs = errs.map((e) => Math.abs(e));
  const mae = absErrs.reduce((a, b) => a + b, 0) / errs.length;
  const meanSigned = errs.reduce((a, b) => a + b, 0) / errs.length;

  // Build full ranking maps so we can show both top-10s side-by-side
  const sortedByPred = [...scored].sort((a, b) => b.predicted_score - a.predicted_score);
  const sortedByActual = [...scored].sort((a, b) => (b.actual_score ?? 0) - (a.actual_score ?? 0));
  const predRank = new Map<number, number>(sortedByPred.map((r, i) => [r.item_id, i + 1]));
  const actualRank = new Map<number, number>(sortedByActual.map((r, i) => [r.item_id, i + 1]));

  const top10Pred = sortedByPred.slice(0, 10);
  const top10Actual = sortedByActual.slice(0, 10);
  const top10PredIds = new Set(top10Pred.map((r) => r.item_id));
  const top10ActualIds = new Set(top10Actual.map((r) => r.item_id));
  const overlap = top10Pred.filter((r) => top10ActualIds.has(r.item_id));
  const hitRate = top10Pred.length > 0 ? overlap.length / top10Pred.length : null;

  const sortedByAbsErr = [...scored].sort((a, b) => Math.abs(a.log_score_err ?? 0) - Math.abs(b.log_score_err ?? 0));
  // Threshold: only treat a miss as an "underestimate" / "overestimate"
  // when it's at least ~50% off in raw points (|log_err| > 0.5). Below
  // that the model was effectively right; calling it a "biggest miss" is
  // silly and the same row would otherwise also be the "best call".
  const ERR_THRESHOLD = 0.5;
  const overestimates = scored.filter((r) => (r.log_score_err ?? 0) < -ERR_THRESHOLD);
  const underestimates = scored.filter((r) => (r.log_score_err ?? 0) > ERR_THRESHOLD);
  overestimates.sort((a, b) => (a.log_score_err ?? 0) - (b.log_score_err ?? 0));
  underestimates.sort((a, b) => (b.log_score_err ?? 0) - (a.log_score_err ?? 0));

  return {
    spearman_rank: sp,
    mae_log: mae,
    mean_signed_log_err: meanSigned,
    top10_hit_rate: hitRate,
    top10_actual: top10Actual.map((r) => ({
      item_id: r.item_id,
      title: r.title,
      rank_actual: actualRank.get(r.item_id) ?? 0,
      rank_predicted: predRank.get(r.item_id) ?? null,
    })),
    top10_predicted: top10Pred.map((r) => ({
      item_id: r.item_id,
      title: r.title,
      rank_predicted: predRank.get(r.item_id) ?? 0,
      rank_actual: actualRank.get(r.item_id) ?? null,
    })),
    top10_overlap_ids: [...top10PredIds].filter((id) => top10ActualIds.has(id)),
    best_call: sortedByAbsErr[0] ?? null,
    biggest_underestimate: underestimates[0] ?? null,
    biggest_overestimate: overestimates[0] ?? null,
  };
}

function trendFromAll(allRows: Array<Pick<SnapshotRow, "snapshot_id" | "captured_at" | "predicted_score" | "actual_score" | "item_id">>): TrendPoint[] {
  // Group rows by snapshot_id, compute per-snapshot Spearman + top-10 hit rate.
  const bySnap = new Map<string, typeof allRows>();
  for (const r of allRows) {
    if (!bySnap.has(r.snapshot_id)) bySnap.set(r.snapshot_id, []);
    bySnap.get(r.snapshot_id)!.push(r);
  }
  const out: TrendPoint[] = [];
  for (const [, rows] of bySnap) {
    if (rows.length === 0) continue;
    const captured_at = rows[0].captured_at;
    const scored = rows.filter((r) => r.actual_score != null);
    const sp = scored.length >= 5
      ? spearman(scored.map((r) => r.predicted_score), scored.map((r) => r.actual_score ?? 0))
      : null;
    const byPred = [...scored].sort((a, b) => b.predicted_score - a.predicted_score).slice(0, 10).map((r) => r.item_id);
    const byActual = new Set([...scored].sort((a, b) => (b.actual_score ?? 0) - (a.actual_score ?? 0)).slice(0, 10).map((r) => r.item_id));
    const hits = byPred.filter((id) => byActual.has(id)).length;
    const hitRate = byPred.length > 0 ? hits / byPred.length : null;
    out.push({ captured_at, spearman: sp, top10_hit_rate: hitRate, n: rows.length });
  }
  return out;
}

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  // 10-min cron writes a fresh snapshot, so cache shorter than the cadence.
  // 60s edge cache + SWR keeps the page snappy for HN-spike traffic while
  // staying live-feeling.
  ctx.res?.setHeader(
    "Cache-Control",
    "public, s-maxage=60, stale-while-revalidate=600",
  );
  try {
    const c = client();
    const { data: latest, error: latestErr } = await c
      .from("hn_frontpage_snapshots")
      .select("snapshot_id, captured_at")
      .order("captured_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (latestErr) throw new Error(latestErr.message);
    if (!latest) return { props: { kind: "empty" } };
    const { data, error } = await c
      .from("hn_frontpage_snapshots")
      .select("*")
      .eq("snapshot_id", latest.snapshot_id)
      .order("rank", { ascending: true });
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as SnapshotRow[];
    if (rows.length === 0) return { props: { kind: "empty" } };

    // Pull lightweight columns across the last ~7 days of snapshots so we
    // can render the calibration trend without shipping 30K full rows.
    let trend: TrendPoint[] = [];
    try {
      const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60_000).toISOString();
      const { data: trendData } = await c
        .from("hn_frontpage_snapshots")
        .select("snapshot_id, captured_at, predicted_score, actual_score, item_id")
        .gte("captured_at", cutoff)
        .order("captured_at", { ascending: false })
        .limit(6000); // 7d × 144 snaps/day × 30 items ≈ 30K cap; 6K covers ~6 days
      if (trendData) {
        trend = trendFromAll(trendData as Array<Pick<SnapshotRow, "snapshot_id" | "captured_at" | "predicted_score" | "actual_score" | "item_id">>);
      }
    } catch (e) {
      console.warn("[predictions] trend fetch failed (non-fatal):", (e as Error).message);
    }

    let crossovers: Crossover[] = [];
    try {
      crossovers = await listHnCrossovers(30);
    } catch (e) {
      console.warn("[predictions] crossovers fetch failed (non-fatal):", (e as Error).message);
    }

    return {
      props: {
        kind: "ok",
        rows,
        capturedAt: latest.captured_at,
        calibration: calibrate(rows),
        trend,
        crossovers,
      },
    };
  } catch (e) {
    console.error("[predictions] fetch failed:", (e as Error).message);
    return { props: { kind: "empty" } };
  }
};

function fmt(n: number | null, digits = 2): string {
  if (n == null) return "—";
  return n.toFixed(digits);
}

function pct(n: number | null): string {
  if (n == null) return "—";
  return `${Math.round(n * 100)}%`;
}

function ratioLabel(predicted: number, actual: number): { text: string; cls: string } {
  if (predicted <= 0 && actual <= 0) return { text: "both ~0", cls: "" };
  if (predicted <= 0) return { text: `we said 0`, cls: "predDeltaUnder" };
  if (actual <= 0) return { text: `actual still ~0`, cls: "" };
  const ratio = actual / predicted;
  if (ratio >= 1.1) return { text: `HN ${ratio.toFixed(1)}× higher`, cls: "predDeltaUnder" };
  if (ratio <= 0.9) return { text: `we ${(1 / ratio).toFixed(1)}× higher`, cls: "predDeltaOver" };
  return { text: `within ±10%`, cls: "" };
}

function PredictionsPage(props: Props) {
  if (props.kind === "empty") {
    return (
      <>
        <PageHead
          title="Predictions vs HN reality — Foresyn Hacker News"
          description="Live ledger of Foresyn HN's predictions on the actual Hacker News front page. Predicted vs actual score, Spearman rank correlation, biggest misses both directions. Refreshed every 10 minutes."
          path="/predictions"
        />
        <Chrome active="predictions" wide>
          <div className={styles.predictionsBody}>
            <h1 className={styles.predictionsHero}>No snapshot yet.</h1>
            <div className={styles.predictionsSub}>
              Foresyn scores the live HN front page every 10 minutes — first
              row should land within the hour. Check back shortly.
            </div>
          </div>
        </Chrome>
      </>
    );
  }
  const { rows, capturedAt, calibration, trend, crossovers } = props;

  const spClass = calibration.spearman_rank == null ? "" : calibration.spearman_rank > 0.3 ? styles.calibValueGood : calibration.spearman_rank < -0.1 ? styles.calibValueBad : "";

  return (
    <>
      <PageHead
        title="We scored the HN front page. Here's how wrong we are."
        description={`Live ledger of Foresyn HN's predictions on the actual Hacker News front page. ${rows.length} stories scored right now. Spearman ρ ${fmt(calibration.spearman_rank)}, MAE on log-score ${fmt(calibration.mae_log)}. Refreshed every 10 minutes.`}
        path="/predictions"
        socialTitle="We scored the HN front page. Here's how wrong we are."
      />
      <Chrome active="predictions" wide>
        <div className={styles.predictionsBody}>
          <h1 className={styles.predictionsHero}>
            We scored the HN front page. Here&apos;s how wrong we are.
          </h1>
          <div className={styles.predictionsSub}>
            Every 10 minutes Foresyn pulls the live{" "}
            <a href="https://news.ycombinator.com/" target="_blank" rel="noopener noreferrer">
              news.ycombinator.com
            </a>{" "}
            front page and runs every story through the same model that scores
            user drafts. The numbers below are model output vs HN reality —
            not curated. Last snapshot <TimeAgo iso={capturedAt} /> · {rows.length} stories.
          </div>

          {/* Calibration trend over time — Spearman + top-10 hit rate per snapshot.
              Chart leads because the receipt buckets below can be empty, and
              an empty bucket is a weak opening to a credibility page. */}
          <div className={styles.viralityHead} style={{ marginTop: 14, marginBottom: 4 }}>
            <span className={styles.metaTag}>Foresyn</span>
            Calibration over time — last 7 days of 10-min snapshots
          </div>
          <CalibrationTrend points={trend} />

          {/* Calibration strip with baseline-anchor translations
              under each metric so a reader doesn't have to remember what
              "ρ 0.07" means in plain English. */}
          <div className={styles.calibStrip}>
            <div className={styles.calibCell}>
              <div className={styles.calibLabel}>Spearman ρ</div>
              <div className={`${styles.calibValue} ${spClass}`}>{fmt(calibration.spearman_rank)}</div>
              <div className={styles.calibAnchor}>
                {calibration.spearman_rank == null
                  ? "—"
                  : `live 30-story sample; training-holdout ρ 0.33 (see `}
                {calibration.spearman_rank == null ? null : <a href="/about">/about</a>}
                {calibration.spearman_rank == null ? null : ")"}
              </div>
            </div>
            <div className={styles.calibCell}>
              <div className={styles.calibLabel}>MAE log-score</div>
              <div className={styles.calibValue}>{fmt(calibration.mae_log)}</div>
              <div className={styles.calibAnchor}>
                {calibration.mae_log == null
                  ? "—"
                  : `~${Math.exp(calibration.mae_log).toFixed(1)}× off on raw points (live, in-flight)`}
              </div>
            </div>
            <div className={styles.calibCell}>
              <div className={styles.calibLabel}>Bias direction</div>
              <div className={styles.calibValue} style={{ fontSize: "10pt" }}>
                {calibration.mean_signed_log_err == null
                  ? "—"
                  : calibration.mean_signed_log_err > 0.1
                    ? `under by ${calibration.mean_signed_log_err.toFixed(2)} log`
                    : calibration.mean_signed_log_err < -0.1
                      ? `over by ${Math.abs(calibration.mean_signed_log_err).toFixed(2)} log`
                      : "balanced"}
              </div>
              <div className={styles.calibAnchor}>
                {calibration.mean_signed_log_err == null
                  ? "—"
                  : Math.abs(calibration.mean_signed_log_err) < 0.1
                    ? "no systematic skew"
                    : calibration.mean_signed_log_err > 0
                      ? "model tends to predict low"
                      : "model tends to predict high"}
              </div>
            </div>
          </div>
          <div className={styles.calibFootnote}>
            We&apos;re scoring the same 30 stories that are on HN&apos;s
            front page right now — these aren&apos;t user-submitted drafts,
            they&apos;re live HN stories run blind through our model so the
            ranking can be checked against HN&apos;s. For receipts on
            user-submitted drafts that crossed over to real HN, see below.
          </div>

          {/* Predicted → HN top-10 receipts. Of forecast crossovers
              (user scored on Foresyn BEFORE HN posted), how many later
              reached HN's actual top-10 rank? This is the real
              predictive-value metric — distinct from the calibration
              ranking-skill numbers above. */}
          {(() => {
            const forecasts = crossovers.filter((c) => c.causality === "forecast");
            const reachedTop10 = forecasts.filter((c) => c.hn_first_rank != null && c.hn_first_rank <= 10);
            return (
              <div style={{ marginTop: 14 }}>
                <div className={styles.viralityHead} style={{ marginBottom: 6 }}>
                  <span className={styles.metaTag}>Foresyn</span>
                  Drafts you scored on Foresyn that later reached HN&apos;s top-10
                </div>
                {reachedTop10.length === 0 ? (
                  <div style={{
                    fontSize: "9pt",
                    color: "#828282",
                    padding: "10px 12px",
                    background: "#f5f5ef",
                    border: "1px dashed #cbcbc1",
                    lineHeight: 1.55,
                  }}>
                    <strong style={{ color: "#444" }}>0 so far.</strong>{" "}
                    A draft has to be scored on Foresyn HN <em>before</em> a
                    matching title appears on HN&apos;s real front page, and
                    that title has to reach HN&apos;s top-10. We&apos;ve been
                    live since 2026-05-08, so this is a very fresh tally —
                    score a draft on{" "}
                    <a href="/" style={{ color: "#ff6600" }}>the front page</a>{" "}
                    and you could be the first.{" "}
                    {forecasts.length > 0 ? (
                      <>({forecasts.length} forecast{forecasts.length === 1 ? "" : "s"} so
                      far, none in HN top-10 yet — see the full receipts
                      block below.)</>
                    ) : (
                      <>(No forecast crossovers at all yet — every match so
                      far has been a replay or concurrent post; full receipts
                      below.)</>
                    )}
                  </div>
                ) : (
                  <table className={styles.top10Compare}>
                    <thead>
                      <tr style={{ fontSize: "8pt", color: "#828282", textAlign: "left" }}>
                        <th style={{ width: "10%" }}>HN rank</th>
                        <th>Your draft → HN story</th>
                        <th style={{ width: "16%" }}>predicted</th>
                        <th style={{ width: "16%" }}>HN peak</th>
                        <th style={{ width: "18%" }}>lead vs HN</th>
                      </tr>
                    </thead>
                    <tbody>
                      {reachedTop10.map((c) => (
                        <tr key={c.sub_id}>
                          <td style={{ fontFamily: "ui-monospace, monospace", color: "#2c7a2c", fontWeight: 700 }}>
                            #{c.hn_first_rank}
                          </td>
                          <td>
                            <a href={`/item/${c.sub_id}`} style={{ color: "#000", fontWeight: 600 }}>
                              {c.user_title.length > 80 ? c.user_title.slice(0, 80) + "…" : c.user_title}
                            </a>
                            <div style={{ fontSize: "8pt", color: "#828282", marginTop: 2 }}>
                              matched{" "}
                              <a
                                href={`https://news.ycombinator.com/item?id=${c.hn_item_id}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                style={{ color: "#828282" }}
                              >
                                HN/{c.hn_item_id}
                              </a>
                              {" · "}
                              <a href={`/predictions/story/${c.hn_item_id}`} style={{ color: "#444" }}>
                                timeline ↗
                              </a>
                            </div>
                          </td>
                          <td><strong style={{ color: "#ff6600" }}>{c.predicted_score}</strong> pts</td>
                          <td><strong>{c.peak_actual ?? "—"}</strong> pts</td>
                          <td style={{ fontSize: "9pt", color: "#2c7a2c", fontWeight: 600 }}>
                            {c.lead_minutes != null
                              ? c.lead_minutes >= 1440
                                ? `${(c.lead_minutes / 1440).toFixed(1)} d before`
                                : c.lead_minutes >= 60
                                  ? `${(c.lead_minutes / 60).toFixed(1)} h before`
                                  : `${c.lead_minutes} min before`
                              : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            );
          })()}

          {/* Crossovers split by causality so the receipts are honest.
              Comparing scored_at against HN's actual posted_at, not our
              snapshot capture time — that's the only way a "we predicted
              first" claim isn't optical illusion from polling lag. */}
          <CrossoverReceipts crossovers={crossovers} />

          {/* 3 highlight callouts */}
          {(calibration.best_call || calibration.biggest_underestimate || calibration.biggest_overestimate) ? (
            <div className={styles.callouts}>
              {calibration.best_call ? (
                <div className={styles.calloutCard}>
                  <div className={`${styles.calloutLabel} ${styles.calloutLabelGood}`}>Best call</div>
                  <div className={styles.calloutTitle}>{calibration.best_call.title}</div>
                  <div className={styles.calloutMeta}>
                    predicted {calibration.best_call.predicted_score} · actual {calibration.best_call.actual_score} · {Math.abs(calibration.best_call.log_score_err ?? 0).toFixed(2)} log off
                  </div>
                </div>
              ) : null}
              {calibration.biggest_underestimate ? (
                <div className={styles.calloutCard}>
                  <div className={`${styles.calloutLabel} ${styles.calloutLabelBad}`}>Biggest underestimate</div>
                  <div className={styles.calloutTitle}>{calibration.biggest_underestimate.title}</div>
                  <div className={styles.calloutMeta}>
                    we said {calibration.biggest_underestimate.predicted_score} · HN says {calibration.biggest_underestimate.actual_score} · missed by +{(calibration.biggest_underestimate.log_score_err ?? 0).toFixed(2)} log
                  </div>
                </div>
              ) : null}
              {calibration.biggest_overestimate ? (
                <div className={styles.calloutCard}>
                  <div className={`${styles.calloutLabel} ${styles.calloutLabelBad}`}>Biggest overestimate</div>
                  <div className={styles.calloutTitle}>{calibration.biggest_overestimate.title}</div>
                  <div className={styles.calloutMeta}>
                    we said {calibration.biggest_overestimate.predicted_score} · HN says {calibration.biggest_overestimate.actual_score} · we overshot by {Math.abs(calibration.biggest_overestimate.log_score_err ?? 0).toFixed(2)} log
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* Live front page · HN-faithful row layout. First 10 always
              visible; the remaining 20 hide behind a "see all" disclosure
              so the page tail isn't a 30-row wall scrolling past the
              honesty block. */}
          <div className={styles.viralityHead} style={{ marginTop: 18, marginBottom: 6 }}>
            <span className={styles.metaTag}>Foresyn</span>
            Live front page · predicted vs actual
          </div>
          <table className={styles.itemList}>
            <tbody>
              {rows.slice(0, 10).map((r) => {
                const ratio = ratioLabel(r.predicted_score, r.actual_score ?? 0);
                const ratioCls = ratio.cls === "predDeltaUnder" ? styles.predDeltaUnder : ratio.cls === "predDeltaOver" ? styles.predDeltaOver : "";
                const externalHref = r.url ?? `${HN_BASE}${r.item_id}`;
                const isExternal = !!r.url;
                return (
                  <Fragment key={r.id}>
                    <tr className={styles.item}>
                      <td className={styles.rank}>{r.rank}.</td>
                      <td className={styles.voteCell} aria-hidden="true">
                        <span className={styles.voteArrow} />
                      </td>
                      <td>
                        <span className={styles.titleLine}>
                          <a
                            href={externalHref}
                            {...(isExternal ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                          >
                            {r.title}
                          </a>
                          {r.domain ? <span className={styles.sourceHost}> ({r.domain})</span> : null}
                        </span>
                      </td>
                    </tr>
                    <tr>
                      <td className={styles.rank} />
                      <td className={styles.voteCell} />
                      <td className={styles.subtext}>
                        <span className={styles.predicted}>predicted {r.predicted_score}</span>
                        {" · "}
                        <strong style={{ color: "#000" }}>actual {r.actual_score ?? "—"}</strong>
                        {" "}
                        <span className={ratioCls}>({ratio.text})</span>
                        {" by "}
                        {r.by_handle ?? "?"}
                        {r.posted_at ? <> <TimeAgo iso={r.posted_at} /></> : null}
                        {" | "}
                        <a href={`${HN_BASE}${r.item_id}`} target="_blank" rel="noopener noreferrer">
                          {r.actual_descendants ?? 0} comments
                        </a>
                      </td>
                    </tr>
                    <tr className={styles.spacer}>
                      <td colSpan={3} />
                    </tr>
                  </Fragment>
                );
              })}
            </tbody>
          </table>
          {rows.length > 10 ? (
            <details className={styles.frontpageMore}>
              <summary>see remaining {rows.length - 10} stories →</summary>
              <table className={styles.itemList} style={{ marginTop: 6 }}>
                <tbody>
                  {rows.slice(10).map((r) => {
                    const ratio = ratioLabel(r.predicted_score, r.actual_score ?? 0);
                    const ratioCls = ratio.cls === "predDeltaUnder" ? styles.predDeltaUnder : ratio.cls === "predDeltaOver" ? styles.predDeltaOver : "";
                    const externalHref = r.url ?? `${HN_BASE}${r.item_id}`;
                    const isExternal = !!r.url;
                    return (
                      <Fragment key={r.id}>
                        <tr className={styles.item}>
                          <td className={styles.rank}>{r.rank}.</td>
                          <td className={styles.voteCell} aria-hidden="true">
                            <span className={styles.voteArrow} />
                          </td>
                          <td>
                            <span className={styles.titleLine}>
                              <a
                                href={externalHref}
                                {...(isExternal ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                              >
                                {r.title}
                              </a>
                              {r.domain ? <span className={styles.sourceHost}> ({r.domain})</span> : null}
                            </span>
                          </td>
                        </tr>
                        <tr>
                          <td className={styles.rank} />
                          <td className={styles.voteCell} />
                          <td className={styles.subtext}>
                            <span className={styles.predicted}>predicted {r.predicted_score}</span>
                            {" · "}
                            <strong style={{ color: "#000" }}>actual {r.actual_score ?? "—"}</strong>
                            {" "}
                            <span className={ratioCls}>({ratio.text})</span>
                            {" by "}
                            {r.by_handle ?? "?"}
                            {r.posted_at ? <> <TimeAgo iso={r.posted_at} /></> : null}
                            {" | "}
                            <a href={`${HN_BASE}${r.item_id}`} target="_blank" rel="noopener noreferrer">
                              {r.actual_descendants ?? 0} comments
                            </a>
                          </td>
                        </tr>
                        <tr className={styles.spacer}>
                          <td colSpan={3} />
                        </tr>
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </details>
          ) : null}

          {/* Honest disclosure */}
          <div className={styles.honestyBlock}>
            <strong>What this measures, what it doesn&apos;t.</strong>{" "}
            We score every story on the live front page through our 39K-post HN
            corpus. Actual scores are still in flight — a story 1h old at 80 pts
            may end at 400; this snapshot freezes the moment of capture. Stories
            posted after our corpus ingest could in principle leak into their
            own kNN neighbors, but front-page items are usually hours old
            against a months-old corpus, so leak risk is small. Snapshots
            refresh every 10 minutes.
          </div>
          <KeepInTouch />
        </div>
      </Chrome>
    </>
  );
}

PredictionsPage.requireAuth = false;
PredictionsPage.useLayout = false;
export default PredictionsPage;
