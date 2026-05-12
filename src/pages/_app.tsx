import type { AppProps } from "next/app";

// Minimal _app for the standalone OSS build. No global providers; each page
// is self-contained. If you wire in PostHog, do it here.
export default function App({ Component, pageProps }: AppProps) {
  return <Component {...pageProps} />;
}
