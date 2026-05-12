import Head from "next/head";
import Link from "next/link";
import type { GetServerSideProps } from "next";
import { useState, useCallback, useEffect } from "react";
import { Chrome } from "@/components/hackernews/Chrome";
import { ScoreHero } from "@/components/hackernews/ScoreHero";
import { ViralityBreakdown } from "@/components/hackernews/ViralityBreakdown";
import { RewriteSuggestions } from "@/components/hackernews/RewriteSuggestions";
import { AutoImprove } from "@/components/hackernews/AutoImprove";
import { CommentsSimulator } from "@/components/hackernews/CommentsSimulator";
import { EditAndRescore } from "@/components/hackernews/EditAndRescore";
import { ShareScorecard } from "@/components/hackernews/ShareScorecard";
import { KeepInTouch } from "@/components/hackernews/KeepInTouch";
import { PrimaryCta, type CtaTarget } from "@/components/hackernews/PrimaryCta";
import { Disclosure } from "@/components/hackernews/Disclosure";
import { TimeAgo } from "@/components/hackernews/TimeAgo";
import { track, HN_EVENTS } from "@/lib/hackernews/client/analytics";
import styles from "@/styles/hackernews.module.css";
import { getItem, type CorpusItem, type UserSubmission } from "@/lib/hackernews/server/data";
import { virality as computeVirality } from "@/lib/hackernews/server/virality";
import { diagnoseFromSavedSubmission } from "@/lib/hackernews/server/diagnose";
import { client as supabaseClient } from "@/lib/hackernews/server/data";

type CorpusProps = {
  kind: "corpus";
  item: {
    id: number;
    title: string;
    url: string | null;
    domain: string | null;
    by: string | null;
    score: number;
    descendants: number;
    posted_at: string;
    body: string | null;
  };
};

type SubmissionProps = {
  kind: "submission";
  item: {
    id: string;
    title: string;
    url: string | null;
    body: string | null;
    by_handle: string;
    predicted_score: number;
    predicted_p10: number;
    predicted_p90: number;
    predicted_p_frontpage: number;
    virality: { score: number; label: string; band: string };
    neighbors: Array<{
      id: number;
      title: string;
      score: number | null;
      descendants: number | null;
      domain: string | null;
      cosine: number;
      posted_at: string | null;
    }>;
    feature_contributions: Array<{ name: string; delta: number }>;
    diagnostic: { groups: Array<{ name: string; items: Array<{ feature: string; label: string; value: string; signal: "helps" | "hurts" | "neutral"; weight: number; note: string; fix: string | null }> }>; weaknesses: string[] } | null;
    posted_at: string;
  };
};

type NotFoundProps = { kind: "missing" };

type Props = CorpusProps | SubmissionProps | NotFoundProps;

function neighborsFromSubmission(s: UserSubmission): SubmissionProps["item"]["neighbors"] {
  const arr = (s.top_neighbors as unknown as Array<Record<string, unknown>>) ?? [];
  return arr.map((n) => ({
    id: Number(n.id ?? 0),
    title: String(n.title ?? ""),
    score: typeof n.score === "number" ? n.score : null,
    descendants: typeof n.descendants === "number" ? n.descendants : null,
    domain: typeof n.domain === "string" ? n.domain : null,
    cosine: typeof n.cosine === "number" ? n.cosine : 0,
    posted_at: typeof n.posted_at === "string" ? n.posted_at : null,
  }));
}

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const id = (ctx.params?.id ?? "").toString();
  if (!id) return { notFound: true };
  try {
    const r = await getItem(id);
    if (!r) return { notFound: true };
    if (r.kind === "corpus") {
      const i = r.item as CorpusItem;
      return {
        props: {
          kind: "corpus",
          item: {
            id: i.id,
            title: i.title ?? "(untitled)",
            url: i.url ?? null,
            domain: i.domain ?? null,
            by: i.by ?? null,
            score: i.score ?? 0,
            descendants: i.descendants ?? 0,
            posted_at: i.time,
            body: i.body ?? null,
          },
        },
      };
    }
    const s = r.item as UserSubmission;
    const v = computeVirality(s.predicted_score ?? 0);
    let diagnostic = (s.diagnostic as SubmissionProps["item"]["diagnostic"]) ?? null;
    // Hydrate missing diagnostics for legacy submissions — rebuild from saved
    // top_neighbors + the title so the rich panel works for every old item
    // page. Persist back so the work happens at most once per row.
    if (!diagnostic) {
      try {
        const arr = (s.top_neighbors as unknown as Array<{
          id: number; title: string; score: number | null; descendants: number | null;
          domain: string | null; cosine: number; posted_at: string | null;
        }>) ?? [];
        if (arr.length > 0) {
          const fresh = diagnoseFromSavedSubmission({
            title: s.title,
            url: s.url ?? null,
            body: s.body ?? null,
            topNeighbors: arr,
            postedAt: s.created_at,
          });
          diagnostic = fresh as SubmissionProps["item"]["diagnostic"];
          // fire-and-forget persist
          supabaseClient()
            .from("hn_user_submissions")
            .update({ diagnostic: fresh })
            .eq("id", s.id)
            .then(() => {})
            .then(undefined, () => {});
        }
      } catch (e) {
        console.warn("[item] diagnostic hydrate failed:", (e as Error).message);
      }
    }
    return {
      props: {
        kind: "submission",
        item: {
          id: s.id,
          title: s.title,
          url: s.url ?? null,
          body: s.body ?? null,
          by_handle: s.by_handle ?? "anon",
          predicted_score: s.predicted_score ?? 0,
          predicted_p10: s.predicted_p10 ?? 0,
          predicted_p90: s.predicted_p90 ?? 0,
          predicted_p_frontpage: s.predicted_p_frontpage ?? 0,
          virality: { score: v.score, label: v.label, band: v.band },
          neighbors: neighborsFromSubmission(s),
          feature_contributions: (s.feature_contributions as unknown as Array<{ name: string; delta: number }>) ?? [],
          diagnostic,
          posted_at: s.created_at,
        },
      },
    };
  } catch (e) {
    console.error("[hackernews/item] fetch failed:", (e as Error).message);
    return { notFound: true };
  }
};

function CorpusItemPage({ item }: CorpusProps) {
  const externalHost = item.domain;
  return (
    <div className={styles.itemPage}>
      <table style={{ width: "100%" }}>
        <tbody>
          <tr>
            <td className={styles.voteCell} aria-hidden="true">
              <span className={styles.voteArrow} />
            </td>
            <td>
              <span className={styles.itemTitle}>
                <a href={item.url ?? `#`} target={item.url ? "_blank" : undefined} rel="noopener noreferrer">
                  {item.title}
                </a>
                {externalHost ? <span className={styles.sourceHost}> ({externalHost})</span> : null}
              </span>
            </td>
          </tr>
        </tbody>
      </table>
      <div className={styles.itemMeta}>
        {item.score} points by {item.by ?? "anon"} <TimeAgo iso={item.posted_at} />{" | "}
        <a
          href={`https://news.ycombinator.com/item?id=${item.id}`}
          target="_blank"
          rel="noopener noreferrer"
        >
          {item.descendants} comment{item.descendants === 1 ? "" : "s"}
        </a>
      </div>
      {item.body ? <div className={styles.itemBodyText}>{item.body}</div> : null}
      <div className={styles.viralityPanel}>
        <div className={styles.viralityHead}>
          <span className={styles.metaTag}>Foresyn</span>
          This is a real corpus item.{" "}
          <Link href="/submit">Submit your own draft &rarr;</Link>
        </div>
      </div>
    </div>
  );
}

function SubmissionItemPage({ item }: SubmissionProps) {
  const [state, setState] = useState({
    title: item.title,
    url: item.url,
    body: item.body,
    predicted_score: item.predicted_score,
    predicted_p10: item.predicted_p10,
    predicted_p90: item.predicted_p90,
    predicted_p_frontpage: item.predicted_p_frontpage,
    virality: item.virality,
    neighbors: item.neighbors,
    feature_contributions: item.feature_contributions,
    diagnostic: item.diagnostic,
    flash: false,
  });
  const [applyingRewrite, setApplyingRewrite] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  // Progressive disclosure — each accordion's open state. The PrimaryCta
  // can flip these. Default-closed so the page leads with the score; the
  // user gets one clear next-action, not a wall of surfaces.
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({
    comments: false,
    rewrites: false,
    why: false,
    autoimprove: false,
    share: false,
  });
  const setOpen = (id: string, value: boolean) =>
    setOpenSections((prev) => ({ ...prev, [id]: value }));
  const onPrimaryCtaTarget = (target: CtaTarget) => {
    setOpen(target, true);
    if (typeof window === "undefined") return;
    // Smooth-scroll the freshly-opened panel into view after the render flushes.
    setTimeout(() => {
      const el = document.getElementById(`disclosure-${target}`);
      if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 50);
  };

  // Capture the initial score-view exactly once per page mount so PostHog
  // can build a 'submit → score → next-action' funnel. Re-scores fire
  // their own RESCORE event, not SCORE_VIEWED.
  useEffect(() => {
    track(HN_EVENTS.SCORE_VIEWED, {
      submission_id: item.id,
      virality_score: item.virality.score,
      virality_band: item.virality.band,
      predicted_score: item.predicted_score,
      predicted_p10: item.predicted_p10,
      predicted_p90: item.predicted_p90,
      predicted_p_frontpage: item.predicted_p_frontpage,
      title_len: item.title.length,
      has_url: !!item.url,
      has_body: !!item.body,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id]);

  const onUpdated = useCallback((next: {
    title: string;
    url: string | null;
    body: string | null;
    predicted_score: number;
    predicted_p10: number;
    predicted_p90: number;
    predicted_p_frontpage: number;
    neighbors: SubmissionProps["item"]["neighbors"];
    feature_contributions: SubmissionProps["item"]["feature_contributions"];
    diagnostic?: SubmissionProps["item"]["diagnostic"];
  }) => {
    const v = computeVirality(next.predicted_score);
    setState((s) => ({
      ...s,
      ...next,
      diagnostic: next.diagnostic ?? s.diagnostic,
      virality: { score: v.score, label: v.label, band: v.band },
      flash: true,
    }));
    setTimeout(() => setState((s) => ({ ...s, flash: false })), 800);
  }, []);

  const onApplyRewrite = useCallback(async (newTitle: string) => {
    if (applyingRewrite) return;
    setApplyingRewrite(true);
    setApplyError(null);
    track(HN_EVENTS.REWRITE_APPLIED, {
      submission_id: item.id,
      from_title: state.title,
      to_title: newTitle,
      from_predicted_score: state.predicted_score,
    });
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
    try {
      const res = await fetch(`/api/hackernews/submissions/${encodeURIComponent(item.id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: newTitle, url: state.url, body: state.body }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
        setApplyError(err.message ?? err.error ?? `error ${res.status}`);
        setApplyingRewrite(false);
        return;
      }
      const data = (await res.json()) as {
        prediction: {
          predicted_score: number;
          predicted_p10: number;
          predicted_p90: number;
          predicted_p_frontpage: number;
          feature_contributions: Array<{ name: string; delta: number }>;
          diagnostic?: SubmissionProps["item"]["diagnostic"];
        };
        neighbors: Array<{
          item_id?: number;
          id?: number;
          title: string;
          hn_score?: number | null;
          score?: number | null;
          descendants: number | null;
          domain: string | null;
          cosine: number;
          posted_at: string | null;
        }>;
      };
      onUpdated({
        title: newTitle,
        url: state.url,
        body: state.body,
        predicted_score: data.prediction.predicted_score,
        predicted_p10: data.prediction.predicted_p10,
        predicted_p90: data.prediction.predicted_p90,
        predicted_p_frontpage: data.prediction.predicted_p_frontpage,
        neighbors: data.neighbors.map((n) => ({
          id: n.item_id ?? n.id ?? 0,
          title: n.title,
          score: n.hn_score ?? n.score ?? 0,
          descendants: n.descendants,
          domain: n.domain,
          cosine: n.cosine,
          posted_at: n.posted_at,
        })),
        feature_contributions: data.prediction.feature_contributions,
        diagnostic: data.prediction.diagnostic ?? null,
      });
      setApplyingRewrite(false);
    } catch (e) {
      setApplyError((e as Error).message || "Network error.");
      setApplyingRewrite(false);
    }
  }, [applyingRewrite, item.id, state.url, state.body, onUpdated]);

  return (
    <div className={styles.itemPage}>
      <table style={{ width: "100%" }}>
        <tbody>
          <tr>
            <td className={styles.voteCell} aria-hidden="true">
              <span className={styles.voteArrow} />
            </td>
            <td>
              <span className={styles.itemTitle}>
                <a href={state.url ?? "#"} target={state.url ? "_blank" : undefined} rel="noopener noreferrer">
                  {state.title}
                </a>
                {state.url ? (
                  <span className={styles.sourceHost}>
                    {" "}
                    ({(() => {
                      try { return new URL(state.url).hostname.replace(/^www\./, ""); }
                      catch { return ""; }
                    })()})
                  </span>
                ) : null}
              </span>
            </td>
          </tr>
        </tbody>
      </table>
      <div className={styles.itemMeta}>
        by {item.by_handle} <TimeAgo iso={item.posted_at} />{" | "}
        <a href={`/item/${encodeURIComponent(item.id)}`}>permalink</a>
      </div>
      {/* Score hero — the artifact users came for, with band-driven
          primary CTA. Everything else is collapsed below; the CTA
          auto-opens the relevant panel. */}
      <ScoreHero
        predictedScore={state.predicted_score}
        predictedP10={state.predicted_p10}
        predictedP90={state.predicted_p90}
        predictedPFrontpage={state.predicted_p_frontpage}
        virality={state.virality}
        flash={state.flash}
        share={{ submissionId: item.id, title: state.title }}
        onEditClick={() => {
          if (typeof window === "undefined") return;
          const el = document.getElementById("edit-and-rescore");
          if (el) {
            el.scrollIntoView({ behavior: "smooth", block: "start" });
            const titleInput = el.querySelector<HTMLInputElement>('input[aria-label="title"]');
            if (titleInput) titleInput.focus();
          }
        }}
      />
      <div style={{ marginLeft: 22 }}>
        <PrimaryCta
          band={state.virality.band}
          viralityScore={state.virality.score}
          predictedScore={state.predicted_score}
          onTarget={onPrimaryCtaTarget}
        />
      </div>
      {state.body ? <div className={styles.itemBodyText}>{state.body}</div> : null}
      {applyError ? (
        <div style={{ color: "#a00", fontSize: "9pt", marginLeft: 22, marginTop: 8 }}>
          {applyError}
        </div>
      ) : null}

      {/* Edit & re-score lives ABOVE the disclosure panels so the most
          natural next action ("change my title and try again") is one
          scroll away, not buried at the page bottom. */}
      <div id="edit-and-rescore">
        <EditAndRescore
          key={state.title}
          submissionId={item.id}
          initial={{
            title: state.title,
            url: state.url,
            body: state.body,
          }}
          onUpdated={onUpdated}
        />
      </div>

      {/* Four collapsed-by-default surfaces. PrimaryCta opens whichever
          matches the band; users can also expand any of them manually. */}
      <div id="disclosure-rewrites">
        <Disclosure
          id="rewrites"
          title="Rewrites that beat your draft"
          badge="3 alts"
          open={openSections.rewrites}
          onOpenChange={(v) => setOpen("rewrites", v)}
        >
          <RewriteSuggestions
            baseTitle={state.title}
            baseUrl={state.url}
            baseBody={state.body}
            baseScore={state.predicted_score}
            applying={applyingRewrite}
            onApply={onApplyRewrite}
          />
        </Disclosure>
      </div>

      <div id="disclosure-autoimprove">
        <Disclosure
          id="autoimprove"
          title="Auto-improve — branch out, keep climbing, stop on plateau"
          badge="hill-climb"
          open={openSections.autoimprove}
          onOpenChange={(v) => setOpen("autoimprove", v)}
        >
          <AutoImprove
            baseTitle={state.title}
            baseUrl={state.url}
            baseBody={state.body}
            baseScore={state.predicted_score}
            applying={applyingRewrite}
            onApply={onApplyRewrite}
          />
        </Disclosure>
      </div>

      <div id="disclosure-comments">
        <Disclosure
          id="comments"
          title="Comments your draft would attract — including the takedowns"
          badge="5 simulated"
          open={openSections.comments}
          onOpenChange={(v) => setOpen("comments", v)}
        >
          <CommentsSimulator
            baseTitle={state.title}
            baseUrl={state.url}
            baseBody={state.body}
          />
        </Disclosure>
      </div>

      <div id="disclosure-why">
        <Disclosure
          id="why"
          title="Why this score — top 8 neighbors + feature contributions"
          badge="moat"
          open={openSections.why}
          onOpenChange={(v) => setOpen("why", v)}
        >
          <ViralityBreakdown
            predicted_score={state.predicted_score}
            predicted_p10={state.predicted_p10}
            predicted_p90={state.predicted_p90}
            predicted_p_frontpage={state.predicted_p_frontpage}
            virality={state.virality}
            neighbors={state.neighbors}
            feature_contributions={state.feature_contributions}
            diagnostic={state.diagnostic}
          />
        </Disclosure>
      </div>

      <div id="disclosure-share">
        <Disclosure
          id="share"
          title="Share scorecard"
          badge="copy · image · X"
          open={openSections.share}
          onOpenChange={(v) => setOpen("share", v)}
        >
          <ShareScorecard
            submissionId={item.id}
            title={state.title}
            viralityScore={state.virality.score}
            viralityLabel={state.virality.label}
            predictedScore={state.predicted_score}
            pFrontpage={state.predicted_p_frontpage}
          />
        </Disclosure>
      </div>

      <KeepInTouch />
    </div>
  );
}

function ItemPage(props: Props) {
  if (props.kind === "missing") {
    return (
      <Chrome>
        <div style={{ padding: 24 }}>
          <h2 style={{ fontSize: "11pt" }}>No such item.</h2>
          <p>
            <Link href="/">&larr; back to front page</Link>
          </p>
        </div>
      </Chrome>
    );
  }
  const title = props.item.title;
  const ogScore = props.kind === "submission" ? props.item.predicted_score : props.item.score;
  const ogId = props.kind === "submission" ? props.item.id : String(props.item.id);
  const ogImage = `https://hackernews.foresyn.ai/api/hackernews/og?id=${encodeURIComponent(ogId)}`;
  const permalink = `https://hackernews.foresyn.ai/item/${encodeURIComponent(ogId)}`;
  return (
    <>
      <Head>
        <title>{title} | Foresyn Hacker News</title>
        <meta property="og:title" content={`${title} (${ogScore} points)`} />
        <meta
          property="og:description"
          content={
            props.kind === "submission"
              ? `Predicted ${ogScore} points by Foresyn HN. See neighbors and rewrite suggestions.`
              : `${ogScore} points on Foresyn HN — pixel-faithful HN clone with virality predictions.`
          }
        />
        <meta property="og:url" content={permalink} />
        <meta property="og:type" content="article" />
        <meta property="og:image" content={ogImage} />
        <meta property="og:image:width" content="1200" />
        <meta property="og:image:height" content="630" />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:title" content={`${title} (${ogScore} points)`} />
        <meta name="twitter:image" content={ogImage} />
        {props.kind === "submission" ? <meta name="robots" content="noindex" /> : null}
      </Head>
      <Chrome active="item">
        {props.kind === "corpus" ? (
          <CorpusItemPage item={props.item} kind="corpus" />
        ) : (
          <SubmissionItemPage item={props.item} kind="submission" />
        )}
      </Chrome>
    </>
  );
}

ItemPage.requireAuth = false;
ItemPage.useLayout = false;
export default ItemPage;
