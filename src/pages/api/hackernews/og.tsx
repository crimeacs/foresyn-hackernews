// OG card renderer for hackernews.foresyn.ai.
// Edge runtime + next/og ImageResponse → 1200×630 PNG that mirrors HN chrome
// (orange bar, "F" logo, white card, 3 neighbor rows) and prominently shows
// the virality score so a Telegram/Twitter/Slack preview reads as the joke.

import { ImageResponse } from "next/og";
import type { NextRequest } from "next/server";

export const config = { runtime: "edge" };

const SUPA_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
const SUPA_KEY = process.env.SUPABASE_SERVICE_KEY;

const BAND_COLOR: Record<string, string> = {
  dead: "#a85537",
  low: "#c47532",
  bubbling: "#d49b1f",
  frontpage: "#ff6600",
  strong: "#2c7a2c",
  viral: "#1a5236",
};

type Submission = {
  id: string;
  title: string;
  url: string | null;
  predicted_score: number | null;
  predicted_p_frontpage: number | null;
  top_neighbors: Array<{ title: string; score: number | null; domain?: string | null }>;
};

type CorpusItem = {
  id: number;
  title: string;
  domain: string | null;
  score: number | null;
  descendants: number | null;
};

function virality(predictedScore: number) {
  const s = Math.max(0, predictedScore);
  let v: number;
  let band: keyof typeof BAND_COLOR;
  let label: string;
  if (s < 5) { v = (s / 5) * 18; band = "dead"; label = "Dead in /newest"; }
  else if (s < 20) { v = 18 + ((s - 5) / 15) * 17; band = "low"; label = "Niche, low traction"; }
  else if (s < 50) { v = 35 + ((s - 20) / 30) * 20; band = "bubbling"; label = "Bubbling"; }
  else if (s < 100) { v = 55 + ((s - 50) / 50) * 15; band = "frontpage"; label = "Borderline frontpage"; }
  else if (s < 250) { v = 70 + ((s - 100) / 150) * 12; band = "frontpage"; label = "Solid frontpage day"; }
  else if (s < 500) { v = 82 + ((s - 250) / 250) * 8; band = "strong"; label = "Strong frontpage"; }
  else if (s < 1000) { v = 90 + ((s - 500) / 500) * 5; band = "strong"; label = "Top of HN"; }
  else { v = Math.min(99, 95 + Math.log10(s / 1000) * 2); band = "viral"; label = "Viral"; }
  return { score: Math.round(v), label, band };
}

async function fetchSubmission(id: string): Promise<Submission | null> {
  if (!SUPA_URL || !SUPA_KEY) return null;
  const u = `${SUPA_URL}/rest/v1/hn_user_submissions?id=eq.${encodeURIComponent(id)}&select=id,title,url,predicted_score,predicted_p_frontpage,top_neighbors&limit=1`;
  const r = await fetch(u, {
    headers: { apikey: SUPA_KEY, Authorization: `Bearer ${SUPA_KEY}` },
    cache: "no-store",
  });
  if (!r.ok) return null;
  const arr = (await r.json()) as Submission[];
  return arr[0] ?? null;
}

async function fetchCorpus(id: number): Promise<CorpusItem | null> {
  if (!SUPA_URL || !SUPA_KEY) return null;
  const u = `${SUPA_URL}/rest/v1/hn_items?id=eq.${id}&select=id,title,domain,score,descendants&limit=1`;
  const r = await fetch(u, {
    headers: { apikey: SUPA_KEY, Authorization: `Bearer ${SUPA_KEY}` },
    cache: "no-store",
  });
  if (!r.ok) return null;
  const arr = (await r.json()) as CorpusItem[];
  return arr[0] ?? null;
}

function corpusAsSubmission(c: CorpusItem): Submission {
  return {
    id: String(c.id),
    title: c.title,
    url: null,
    predicted_score: c.score ?? 0,
    predicted_p_frontpage: (c.score ?? 0) >= 100 ? 1 : 0,
    top_neighbors: [],
  };
}

function defaultCard() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          background: "#f6f6ef",
          fontFamily: "Verdana, Geneva, sans-serif",
        }}
      >
        <div
          style={{
            background: "#ff6600",
            padding: "14px 28px",
            display: "flex",
            alignItems: "center",
            gap: 14,
          }}
        >
          <div
            style={{
              width: 40,
              height: 40,
              border: "2px solid #fff",
              color: "#fff",
              fontSize: 28,
              fontWeight: 800,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontFamily: "Verdana, sans-serif",
            }}
          >
            F
          </div>
          <div style={{ color: "#000", fontSize: 22, fontWeight: 700 }}>Foresyn Hacker News</div>
          <div style={{ color: "#fff", fontSize: 16, marginLeft: 8 }}>
            new | about | submit
          </div>
        </div>
        <div
          style={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            justifyContent: "center",
            padding: "0 64px",
          }}
        >
          <div style={{ fontSize: 64, color: "#000", fontWeight: 700, lineHeight: 1.05 }}>
            See the comments before you post.
          </div>
          <div style={{ fontSize: 30, color: "#444", marginTop: 28, lineHeight: 1.3 }}>
            Score your HN draft against 39K real posts. The neighbors,
            the rewrites, the takedowns — before you submit.
          </div>
          <div
            style={{
              marginTop: 36,
              display: "flex",
              alignSelf: "flex-start",
              background: "#ff6600",
              color: "#fff",
              padding: "10px 22px",
              fontSize: 24,
              fontWeight: 700,
            }}
          >
            hackernews.foresyn.ai
          </div>
        </div>
      </div>
    ),
    { width: 1200, height: 630 },
  );
}

function renderCard(sub: Submission) {
  const score = sub.predicted_score ?? 0;
  const v = virality(score);
  const fp = Math.round((sub.predicted_p_frontpage ?? 0) * 100);
  const neighbors = (sub.top_neighbors ?? []).slice(0, 3);
  const bandColor = BAND_COLOR[v.band] ?? "#ff6600";
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          background: "#f6f6ef",
          fontFamily: "Verdana, Geneva, sans-serif",
        }}
      >
        <div
          style={{
            background: "#ff6600",
            padding: "14px 28px",
            display: "flex",
            alignItems: "center",
            gap: 14,
          }}
        >
          <div
            style={{
              width: 36,
              height: 36,
              border: "2px solid #fff",
              color: "#fff",
              fontSize: 24,
              fontWeight: 800,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            F
          </div>
          <div style={{ color: "#000", fontSize: 20, fontWeight: 700 }}>Foresyn Hacker News</div>
          <div style={{ color: "#fff", fontSize: 14, marginLeft: 8 }}>
            new | about | submit
          </div>
          <div style={{ flex: 1 }} />
          <div style={{ color: "#fff", fontSize: 14 }}>predicted by Foresyn</div>
        </div>

        <div
          style={{
            display: "flex",
            padding: "32px 48px 0",
            gap: 14,
            alignItems: "flex-start",
          }}
        >
          <div
            style={{
              width: 36,
              height: 36,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            <svg width="22" height="20" viewBox="0 0 22 20">
              <polygon points="11,2 21,18 1,18" fill="#828282" />
            </svg>
          </div>
          <div
            style={{
              fontSize: 44,
              color: "#000",
              fontWeight: 600,
              lineHeight: 1.15,
              flex: 1,
              display: "flex",
            }}
          >
            {sub.title}
          </div>
        </div>

        <div
          style={{
            padding: "14px 48px 0 98px",
            display: "flex",
            alignItems: "center",
            gap: 14,
            color: "#828282",
            fontSize: 22,
          }}
        >
          <span
            style={{
              color: bandColor,
              fontWeight: 700,
              fontSize: 30,
            }}
          >
            virality {v.score}/99
          </span>
          <span
            style={{
              padding: "4px 12px",
              background: bandColor,
              color: "#fff",
              fontSize: 18,
              fontWeight: 700,
            }}
          >
            {v.label}
          </span>
          <span style={{ marginLeft: 8 }}>
            ~{score} pts · front-page {fp}%
          </span>
        </div>

        {neighbors.length > 0 ? (
          <div
            style={{
              margin: "28px 48px 0",
              padding: "14px 18px",
              background: "#fff",
              border: "1px solid #d6d2c0",
              display: "flex",
              flexDirection: "column",
              gap: 10,
            }}
          >
            <div style={{ fontSize: 16, color: "#828282", textTransform: "uppercase", letterSpacing: 1 }}>
              Closest historical neighbors
            </div>
            {neighbors.map((n, i) => (
              <div key={i} style={{ display: "flex", alignItems: "center", gap: 12, fontSize: 20 }}>
                <span style={{ color: "#ff6600", fontWeight: 700, width: 90 }}>
                  {n.score ?? 0} pts
                </span>
                <span
                  style={{
                    color: "#000",
                    flex: 1,
                    overflow: "hidden",
                    display: "-webkit-box",
                    // eslint-disable-next-line
                    ...({ WebkitLineClamp: 1, WebkitBoxOrient: "vertical" } as React.CSSProperties),
                  }}
                >
                  {n.title}
                </span>
                {n.domain ? (
                  <span style={{ color: "#828282", fontSize: 16 }}>({n.domain})</span>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}

        <div style={{ flex: 1 }} />

        <div
          style={{
            padding: "14px 48px",
            background: "#f6f6ef",
            borderTop: "1px solid #d6d2c0",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            fontSize: 18,
            color: "#828282",
          }}
        >
          <span>hackernews.foresyn.ai · paste a draft, see the prediction</span>
          <span>not affiliated with Hacker News or Y Combinator</span>
        </div>
      </div>
    ),
    { width: 1200, height: 630 },
  );
}

export default async function handler(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");
    if (!id) return defaultCard();
    if (/^\d+$/.test(id)) {
      const corpus = await fetchCorpus(Number(id));
      if (corpus) return renderCard(corpusAsSubmission(corpus));
    }
    const sub = await fetchSubmission(id);
    if (!sub) return defaultCard();
    return renderCard(sub);
  } catch (e) {
    console.error("[og] render failed:", (e as Error).message);
    return defaultCard();
  }
}
