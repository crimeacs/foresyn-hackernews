/* The hackernews subdomain rewrites apex paths (/news, /submit, /about) to
 * /hackernews/* via middleware. Plain <a> tags ensure full-page navigation
 * keeps the user-visible URL clean (no /hackernews prefix in the address bar)
 * and makes the rewrite the source of truth.
 */
/* eslint-disable @next/next/no-html-link-for-pages */
import { useEffect, type ReactNode } from "react";
import styles from "@/styles/hackernews.module.css";
import { registerHackernewsSurface, track } from "@/lib/hackernews/client/analytics";

type ChromeProps = {
  children: ReactNode;
  active?: "front" | "new" | "submit" | "item" | "about" | "predictions" | "leaderboard" | null;
  /** Wider frame for data-heavy pages (predictions, leaderboard). */
  wide?: boolean;
};

export function Chrome({ children, active = null, wide = false }: ChromeProps) {
  // Tag this session as 'hackernews' surface so events filter cleanly in
  // PostHog (default site_surface from PostHogAnalytics is 'marketing').
  // Polls briefly because the global PostHog script loads
  // afterInteractive — it may not exist on first render.
  useEffect(() => {
    registerHackernewsSurface();
    const id = setInterval(registerHackernewsSurface, 500);
    const stop = setTimeout(() => clearInterval(id), 5000);
    track("hn_page_view", { active });
    return () => {
      clearInterval(id);
      clearTimeout(stop);
    };
  }, [active]);
  return (
    <div className={styles.root}>
      <div className={wide ? styles.frameWide : styles.frame}>
        <div className={styles.topbar}>
          <table className={styles.topbarTable}>
            <tbody>
              <tr>
                <td className={styles.logoCell}>
                  <a href="/" aria-label="Foresyn Hacker News home">
                    <span className={styles.logoBox}>F</span>
                  </a>
                </td>
                <td className={styles.titleCell}>
                  <a href="/">Foresyn Hacker News</a>
                </td>
                <td className={styles.navCell}>
                  <a href="/news">new</a>
                  {" | "}
                  <a href="/leaderboard">leaderboard</a>
                  {" | "}
                  <a href="/predictions">predictions</a>
                  {" | "}
                  <a href="/submit">submit</a>
                  {" | "}
                  <a href="/about">about</a>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div className={styles.pageBody}>{children}</div>

        <div className={styles.footer}>
          <div>
            <a href="/about">What is this?</a> ·{" "}
            <a href="https://foresyn.ai" target="_blank" rel="noopener noreferrer">
              foresyn.ai
            </a>
          </div>
          <div className={styles.footerNote}>
            Not affiliated with Hacker News or Y Combinator. A Foresyn project. Predicted scores
            are model output, not real votes.
          </div>
        </div>
      </div>
    </div>
  );
}
