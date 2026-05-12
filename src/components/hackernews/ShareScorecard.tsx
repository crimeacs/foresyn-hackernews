// Wordle-grid-equivalent share artifact for a scored draft. The research
// found that the actual viral primitive across breakout cases (Wordle,
// Github contributions, Stronger.fyi) is a *pasteable artifact* — not the
// URL. HN Simulator (538 pts) and HN Wrapped (313) both stalled at
// share-the-link; we ship a text card (universal paste) PLUS an
// image-copy fallback (modern browsers) PLUS a download for laggards.

import { useCallback, useState } from "react";
import styles from "@/styles/hackernews.module.css";
import { buildTextCard, copyText, copyImage, tweetIntentUrl, type ScoreCardInput } from "@/lib/hackernews/client/share";
import { track, HN_EVENTS } from "@/lib/hackernews/client/analytics";

type Props = ScoreCardInput;

export function ShareScorecard(p: Props) {
  const [flash, setFlash] = useState<string | null>(null);

  const onCopyCard = useCallback(async () => {
    const ok = await copyText(buildTextCard(p));
    track(HN_EVENTS.SHARE_COPY_CARD, { submission_id: p.submissionId, virality_score: p.viralityScore, ok, surface: "scorecard" });
    setFlash(ok ? "scorecard copied — paste anywhere" : "copy failed");
    setTimeout(() => setFlash(null), 2500);
  }, [p]);

  const onCopyImage = useCallback(async () => {
    const ok = await copyImage(p.submissionId);
    track(HN_EVENTS.SHARE_COPY_IMAGE, { submission_id: p.submissionId, virality_score: p.viralityScore, ok, surface: "scorecard" });
    setFlash(ok ? "image copied — paste in Telegram / Slack / Twitter" : "image copy not supported here — try Copy scorecard");
    setTimeout(() => setFlash(null), 3500);
  }, [p.submissionId, p.viralityScore]);

  const onTweet = useCallback(() => {
    track(HN_EVENTS.SHARE_TWEET, { submission_id: p.submissionId, virality_score: p.viralityScore, surface: "scorecard" });
    window.open(tweetIntentUrl(p.viralityScore, p.submissionId), "_blank", "noopener,noreferrer");
  }, [p.viralityScore, p.submissionId]);

  return (
    <div className={styles.shareCard}>
      <div className={styles.shareTitle}>Share your scorecard</div>
      <pre className={styles.sharePreview}>
        {buildTextCard(p)}
      </pre>
      <div className={styles.shareButtons}>
        <button type="button" className={styles.shareBtn} onClick={onCopyCard}>
          Copy scorecard
        </button>
        <button type="button" className={styles.shareBtnGhost} onClick={onCopyImage}>
          Copy as image
        </button>
        <button type="button" className={styles.shareBtnGhost} onClick={onTweet}>
          Post to X
        </button>
      </div>
      {flash ? <div className={styles.shareFlash}>{flash}</div> : null}
    </div>
  );
}
