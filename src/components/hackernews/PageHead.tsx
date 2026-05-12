import Head from "next/head";

const SITE_BASE = "https://hackernews.foresyn.ai";
const DEFAULT_OG = `${SITE_BASE}/api/hackernews/og`;
const SITE_NAME = "Foresyn Hacker News";

type Props = {
  title: string;
  description: string;
  path: string; // e.g. "/leaderboard" or "/item/abc"
  ogImage?: string;
  ogType?: "website" | "article";
  noindex?: boolean;
  // Optional override for the social title — if omitted, uses the
  // browser-tab title verbatim. Some pages benefit from a punchier
  // social title that's longer than the tab title would tolerate.
  socialTitle?: string;
};

// Single source of truth for the per-page <Head>. Guarantees every
// shareable hackernews page emits og:site_name, og:locale, og:url,
// canonical, and twitter:card — these were missing on /submit, /news,
// /about, and partially on /leaderboard, /predictions per the
// 2026-05-10 conversion audit.
export function PageHead({
  title,
  description,
  path,
  ogImage = DEFAULT_OG,
  ogType = "website",
  noindex = false,
  socialTitle,
}: Props) {
  const url = `${SITE_BASE}${path}`;
  const social = socialTitle ?? title;
  return (
    <Head>
      <title>{title}</title>
      <meta name="description" content={description} />
      <link rel="canonical" href={url} />
      {noindex ? <meta name="robots" content="noindex" /> : null}

      <meta property="og:title" content={social} />
      <meta property="og:description" content={description} />
      <meta property="og:url" content={url} />
      <meta property="og:type" content={ogType} />
      <meta property="og:site_name" content={SITE_NAME} />
      <meta property="og:locale" content="en_US" />
      <meta property="og:image" content={ogImage} />
      <meta property="og:image:width" content="1200" />
      <meta property="og:image:height" content="630" />

      <meta name="twitter:card" content="summary_large_image" />
      <meta name="twitter:title" content={social} />
      <meta name="twitter:description" content={description} />
      <meta name="twitter:image" content={ogImage} />
    </Head>
  );
}
