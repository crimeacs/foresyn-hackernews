// Thin wrapper over the global PostHog client (loaded in _app.tsx via
// PostHogAnalytics). Two responsibilities:
//   1. registerHackernewsSurface() — overrides the default
//      site_surface='marketing' tag with site_surface='hackernews' so
//      events from this subdomain are filterable in PostHog.
//   2. track() — captures named funnel events with structured props.
// Use the const TRACK identifiers so we don't typo event names across
// callsites.

type Capture = (event: string, props?: Record<string, unknown>) => void;

type PostHogLike = {
  capture: Capture;
  register: (props: Record<string, unknown>) => void;
};

function ph(): PostHogLike | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { posthog?: PostHogLike };
  return w.posthog ?? null;
}

export function registerHackernewsSurface() {
  const client = ph();
  if (!client) return;
  client.register({
    site_surface: "hackernews",
    subdomain: "hackernews.foresyn.ai",
  });
}

export function track(event: string, props?: Record<string, unknown>) {
  const client = ph();
  if (!client) return;
  try {
    client.capture(event, props);
  } catch {
    // capture failures are non-fatal — never let analytics break the UI
  }
}

export const HN_EVENTS = {
  // Funnel
  SUBMIT_STARTED: "hn_submit_started",
  SUBMIT_SUCCESS: "hn_submit_success",
  SUBMIT_FAILED: "hn_submit_failed",
  SCORE_VIEWED: "hn_score_viewed",
  RESCORE: "hn_rescore",
  // Iteration
  REWRITE_FETCHED: "hn_rewrite_fetched",
  REWRITE_APPLIED: "hn_rewrite_applied",
  AUTOIMPROVE_STARTED: "hn_autoimprove_started",
  AUTOIMPROVE_ITERATION: "hn_autoimprove_iteration",
  AUTOIMPROVE_COMPLETED: "hn_autoimprove_completed",
  // Share + outbound
  SHARE_COPY_CARD: "hn_share_copy_card",
  SHARE_COPY_IMAGE: "hn_share_copy_image",
  SHARE_TWEET: "hn_share_tweet",
  KEEPINTOUCH_CLICK: "hn_keepintouch_click",
  YC_ASK_CLICK: "hn_yc_ask_click",
  // Comments
  COMMENTS_FETCHED: "hn_comments_fetched",
  COMMENTS_SOURCE_CLICK: "hn_comments_source_click",
  // Progressive disclosure
  PRIMARY_CTA_CLICKED: "hn_primary_cta_clicked",
  DISCLOSURE_EXPANDED: "hn_disclosure_expanded",
  DISCLOSURE_COLLAPSED: "hn_disclosure_collapsed",
} as const;
