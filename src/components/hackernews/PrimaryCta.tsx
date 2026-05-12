import styles from "@/styles/hackernews.module.css";
import { track, HN_EVENTS } from "@/lib/hackernews/client/analytics";

type Band = "dead" | "low" | "niche" | "bubbling" | "frontpage" | "strong" | "viral";

export type CtaTarget =
  | "rewrites"
  | "autoimprove"
  | "why"
  | "comments"
  | "share";

type Props = {
  band: string; // virality.band — narrowed at runtime
  viralityScore: number;
  predictedScore: number;
  rewriteCountAvailable?: number; // optional preflight count for copy
  onTarget: (target: CtaTarget) => void;
};

// Map score band → primary call-to-action. One thing for the user to do
// next, instead of five competing surfaces all asking for the same click.
// Bands come from frontend/src/lib/hackernews/server/virality.ts.
function ctaFor(band: string, rewriteCount?: number): {
  target: CtaTarget;
  label: string;
  hint: string;
} {
  const b = band as Band;
  switch (b) {
    case "viral":
    case "strong":
    case "frontpage":
      return {
        target: "share",
        label: "🚀 Copy scorecard & ship on HN",
        hint: "The model thinks this is ready. Grab the scorecard and post.",
      };
    case "bubbling":
      return {
        target: "why",
        label: "📝 See what would push it to the front page",
        hint: "Close to viable. The breakdown shows the levers worth pulling.",
      };
    case "niche":
      return {
        target: "autoimprove",
        label: "✨ Auto-improve this draft",
        hint: "Greedy hill-climb — generates 8 rewrites per round, keeps the best, repeats up to 5 rounds.",
      };
    case "low":
    case "dead":
    default: {
      const count = rewriteCount && rewriteCount > 0 ? `${rewriteCount} ` : "";
      return {
        target: "rewrites",
        label: `🔄 See ${count}rewrites that beat this draft`,
        hint: "The model already found titles that score higher. Try one.",
      };
    }
  }
}

const BAND_COLORS: Record<string, string> = {
  dead: "#a85537",
  low: "#c47532",
  bubbling: "#d49b1f",
  niche: "#c47532",
  frontpage: "#ff6600",
  strong: "#2c7a2c",
  viral: "#1a5236",
};

export function PrimaryCta({ band, viralityScore, predictedScore, rewriteCountAvailable, onTarget }: Props) {
  const cta = ctaFor(band, rewriteCountAvailable);
  const color = BAND_COLORS[band] ?? "#ff6600";
  return (
    <div style={{ marginTop: 12 }}>
      <button
        type="button"
        onClick={() => {
          track(HN_EVENTS.PRIMARY_CTA_CLICKED, {
            band,
            target: cta.target,
            virality_score: viralityScore,
            predicted_score: predictedScore,
          });
          onTarget(cta.target);
        }}
        className={styles.shareBtn}
        style={{
          background: color,
          borderColor: color,
          color: "#fff",
          fontSize: "10pt",
          fontWeight: 700,
          padding: "8px 14px",
        }}
      >
        {cta.label}
      </button>
      <div style={{ fontSize: "8pt", color: "#828282", marginTop: 6, lineHeight: 1.4 }}>
        {cta.hint}
      </div>
    </div>
  );
}
