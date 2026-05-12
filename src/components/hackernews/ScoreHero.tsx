import { useCallback, useState } from "react";
import styles from "@/styles/hackernews.module.css";
import { buildTextCard, copyText, copyImage, tweetIntentUrl } from "@/lib/hackernews/client/share";
import { track, HN_EVENTS } from "@/lib/hackernews/client/analytics";

type Props = {
  predictedScore: number;
  predictedP10: number;
  predictedP90: number;
  predictedPFrontpage: number;
  virality: { score: number; label: string; band: string };
  flash?: boolean;
  onEditClick?: () => void;
  // Optional — when present, hero renders inline share buttons. Skipped on
  // pages where the primary surface isn't a share-able submission.
  share?: {
    submissionId: string;
    title: string;
  };
};

const BAND_COLORS: Record<string, string> = {
  dead: "#a85537",
  low: "#c47532",
  bubbling: "#d49b1f",
  frontpage: "#ff6600",
  strong: "#2c7a2c",
  viral: "#1a5236",
};

// Horizontal whisker showing p10 — predicted — p90 on a log scale (raw HN
// scores span 0 → 5,000+; linear would crush low end). Caller anchors the
// scale at 1 and the larger of (p90, 200) so the typical-draft case still
// gets a readable bar.
function whiskerPositions(p10: number, predicted: number, p90: number) {
  const lo = 1;
  const hi = Math.max(200, p90, predicted);
  const log = (v: number) => Math.log(Math.max(lo, v) + 1);
  const range = log(hi) - log(lo);
  if (range <= 0) return { p10x: 0, predX: 50, p90x: 100 };
  const pct = (v: number) => Math.max(0, Math.min(100, ((log(v) - log(lo)) / range) * 100));
  return { p10x: pct(p10), predX: pct(predicted), p90x: pct(p90) };
}

export function ScoreHero({
  predictedScore,
  predictedP10,
  predictedP90,
  predictedPFrontpage,
  virality,
  flash,
  onEditClick,
  share,
}: Props) {
  const fpPct = Math.round(predictedPFrontpage * 100);
  const color = BAND_COLORS[virality.band] ?? "#ff6600";
  const { p10x, predX, p90x } = whiskerPositions(predictedP10, predictedScore, predictedP90);
  const [shareFlash, setShareFlash] = useState<string | null>(null);

  const onCopyCard = useCallback(async () => {
    if (!share) return;
    const ok = await copyText(
      buildTextCard({
        submissionId: share.submissionId,
        title: share.title,
        viralityScore: virality.score,
        viralityLabel: virality.label,
        predictedScore,
        pFrontpage: predictedPFrontpage,
      }),
    );
    track(HN_EVENTS.SHARE_COPY_CARD, { submission_id: share.submissionId, virality_score: virality.score, ok, surface: "score_hero" });
    setShareFlash(ok ? "scorecard copied — paste anywhere" : "copy failed");
    setTimeout(() => setShareFlash(null), 2500);
  }, [share, virality.score, virality.label, predictedScore, predictedPFrontpage]);

  const onCopyImage = useCallback(async () => {
    if (!share) return;
    const ok = await copyImage(share.submissionId);
    track(HN_EVENTS.SHARE_COPY_IMAGE, { submission_id: share.submissionId, virality_score: virality.score, ok, surface: "score_hero" });
    setShareFlash(
      ok
        ? "image copied — paste in Telegram / Slack / Twitter"
        : "image copy not supported here — try Copy scorecard",
    );
    setTimeout(() => setShareFlash(null), 3500);
  }, [share, virality.score]);

  const onTweet = useCallback(() => {
    if (!share) return;
    track(HN_EVENTS.SHARE_TWEET, { submission_id: share.submissionId, virality_score: virality.score, surface: "score_hero" });
    window.open(
      tweetIntentUrl(virality.score, share.submissionId),
      "_blank",
      "noopener,noreferrer",
    );
  }, [share, virality.score]);
  return (
    <div
      className={flash ? styles.scoreFlash : undefined}
      style={{
        margin: "10px 0 0 22px",
        padding: "12px 14px",
        background: "#fff",
        border: "1px solid #d6d2c0",
        borderLeft: `4px solid ${color}`,
      }}
    >
      <div style={{ display: "flex", alignItems: "baseline", gap: 12, flexWrap: "wrap" }}>
        <span style={{ fontSize: "30pt", fontWeight: "bold", color, lineHeight: 1 }}>
          {virality.score}
        </span>
        <span style={{ fontSize: "11pt", color: "#828282" }}>/ 99 virality</span>
        <span
          style={{
            display: "inline-block",
            padding: "3px 10px",
            background: color,
            color: "#fff",
            fontSize: "9pt",
            fontWeight: "bold",
            verticalAlign: "middle",
          }}
        >
          {virality.label}
        </span>
        <div
          style={{
            marginLeft: "auto",
            display: "flex",
            alignItems: "center",
            gap: 8,
            flexWrap: "wrap",
          }}
        >
          {/* Share trio is only the right action when the score is worth
              bragging about. For dead/low bands, sharing is hostile to the
              user (they'd be posting a bad number); the PrimaryCta below
              owns the "what should I actually do" call instead. */}
          {share && (virality.band === "bubbling" || virality.band === "frontpage" || virality.band === "strong" || virality.band === "viral") ? (
            <>
              <button type="button" className={styles.shareBtnGhost} onClick={onCopyCard}>
                Copy
              </button>
              <button type="button" className={styles.shareBtnGhost} onClick={onCopyImage}>
                Copy image
              </button>
              <button type="button" className={styles.shareBtn} onClick={onTweet}>
                Post to X
              </button>
            </>
          ) : null}
          {onEditClick ? (
            <a
              href="#edit"
              onClick={(e) => { e.preventDefault(); onEditClick(); }}
              style={{
                fontSize: "9pt",
                color: "#828282",
                textDecoration: "underline",
              }}
            >
              edit & rescore →
            </a>
          ) : null}
        </div>
      </div>
      {shareFlash ? (
        <div style={{ fontSize: "8pt", color: "#828282", marginTop: 6 }}>{shareFlash}</div>
      ) : null}

      <div style={{ marginTop: 12 }}>
        <div style={{ fontSize: "9pt", color: "#444", marginBottom: 4 }}>
          ≈ <strong style={{ color: "#000" }}>{predictedScore} HN points</strong>{" "}
          · front-page probability <strong style={{ color: "#000" }}>{fpPct}%</strong>
        </div>
        {/* p10–p90 whisker. The marker is the prediction; the band is the
            calibrated 80% interval. Wide bar = the model knows it's uncertain;
            tight bar = high confidence. */}
        <div
          style={{
            position: "relative",
            height: 14,
            maxWidth: "70ex",
            marginTop: 4,
          }}
        >
          <div
            style={{
              position: "absolute",
              top: 6,
              left: 0,
              right: 0,
              height: 2,
              background: "#eaefe6",
            }}
          />
          <div
            style={{
              position: "absolute",
              top: 5,
              left: `${p10x}%`,
              width: `${Math.max(0.5, p90x - p10x)}%`,
              height: 4,
              background: color,
              opacity: 0.5,
            }}
          />
          <div
            style={{
              position: "absolute",
              top: 1,
              left: `calc(${predX}% - 5px)`,
              width: 10,
              height: 12,
              background: color,
              borderRadius: 1,
            }}
            title={`predicted ${predictedScore} pts`}
          />
        </div>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            maxWidth: "70ex",
            fontSize: "8pt",
            color: "#828282",
            marginTop: 2,
          }}
        >
          <span>p10 · {predictedP10}</span>
          <span>p90 · {predictedP90}</span>
        </div>
        {/* Band legend — gives the reader the conceptual model for what
            "11 / 99 virality" means vs "65 / 99 virality" at a glance. The
            current band is highlighted; the rest are dimmed. */}
        <div
          style={{
            display: "flex",
            maxWidth: "70ex",
            marginTop: 10,
            fontSize: "7.5pt",
            fontFamily: "ui-monospace, monospace",
            borderTop: "1px solid #eaefe6",
            paddingTop: 6,
          }}
        >
          {[
            { band: "dead", range: "0–10" },
            { band: "low", range: "11–20" },
            { band: "bubbling", range: "21–55" },
            { band: "frontpage", range: "56–80" },
            { band: "strong", range: "81–94" },
            { band: "viral", range: "95–99" },
          ].map((b) => {
            const active = b.band === virality.band;
            return (
              <div
                key={b.band}
                style={{
                  flex: 1,
                  textAlign: "center",
                  padding: "2px 0",
                  color: active ? "#fff" : BAND_COLORS[b.band] ?? "#828282",
                  background: active ? BAND_COLORS[b.band] : "transparent",
                  fontWeight: active ? 700 : 400,
                  borderRight: "1px solid #eaefe6",
                }}
              >
                <div>{b.band}</div>
                <div style={{ fontSize: "7pt", opacity: active ? 0.9 : 0.7 }}>{b.range}</div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
