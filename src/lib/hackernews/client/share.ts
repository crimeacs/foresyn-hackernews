// Share-artifact builders + clipboard fallbacks shared by ShareScorecard
// (the full panel) and ScoreHero (the inline buttons).

export type ScoreCardInput = {
  submissionId: string;
  title: string;
  viralityScore: number;
  viralityLabel: string;
  predictedScore: number;
  pFrontpage: number;
};

const TOTAL_BLOCKS = 10;

export function permalink(submissionId: string): string {
  return `https://hackernews.foresyn.ai/item/${encodeURIComponent(submissionId)}`;
}

export function buildBar(score: number): string {
  const filled = Math.max(0, Math.min(TOTAL_BLOCKS, Math.round(score / 10)));
  return "🟧".repeat(filled) + "⬜".repeat(TOTAL_BLOCKS - filled);
}

export function buildTextCard(p: ScoreCardInput): string {
  const fp = Math.round(p.pFrontpage * 100);
  const bar = buildBar(p.viralityScore);
  return [
    `Foresyn HN — virality ${p.viralityScore}/99 (${p.viralityLabel})`,
    bar,
    `"${p.title.slice(0, 110)}"`,
    `≈ ${p.predictedScore} pts · front-page ${fp}%`,
    `score yours → ${permalink(p.submissionId)}`,
  ].join("\n");
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }
}

export async function copyImage(submissionId: string): Promise<boolean> {
  try {
    const ClipboardItemCtor =
      typeof window !== "undefined"
        ? (window as unknown as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem
        : undefined;
    if (!navigator.clipboard?.write || !ClipboardItemCtor) return false;
    const r = await fetch(`/api/hackernews/og?id=${encodeURIComponent(submissionId)}`);
    if (!r.ok) return false;
    const blob = await r.blob();
    await navigator.clipboard.write([new ClipboardItemCtor({ "image/png": blob })]);
    return true;
  } catch {
    return false;
  }
}

export function tweetIntentUrl(viralityScore: number, submissionId: string): string {
  const text = `I scored ${viralityScore}/99 on Foresyn HN — beat me`;
  return `https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(
    permalink(submissionId),
  )}`;
}
