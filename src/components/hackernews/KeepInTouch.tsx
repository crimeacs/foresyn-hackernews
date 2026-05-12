import styles from "@/styles/hackernews.module.css";
import { track, HN_EVENTS } from "@/lib/hackernews/client/analytics";

// Soft-launch CTA. Placed at warm moments in the funnel — below a
// successful submit on the item page, and at the bottom of the front
// page where curious readers land but might not paste a draft. Lives
// on every page through the about banner; this is the version that
// goes inline with content, smaller and more conversational.
export function KeepInTouch() {
  const onChannel = (channel: "linkedin" | "github" | "x") => () => {
    track(HN_EVENTS.KEEPINTOUCH_CLICK, { channel });
  };
  const linkStyle: React.CSSProperties = {
    fontWeight: 700,
    color: "#ff6600",
    textDecoration: "underline",
  };
  return (
    <div
      className={styles.viralityPanel}
      style={{
        marginTop: 18,
        background: "#fff7ec",
        borderColor: "#ff6600",
      }}
    >
      <div className={styles.viralityHead} style={{ marginBottom: 6 }}>
        <span className={styles.metaTag}>Foresyn</span>
        Wanna keep in touch?
      </div>
      <div style={{ fontSize: "10pt", color: "#000", lineHeight: 1.55 }}>
        Built this solo over a weekend. Soft-launching before the HN post
        on Monday. If you scored a draft and the prediction either nailed
        it or whiffed, I want to know.
      </div>
      <div style={{ fontSize: "10pt", color: "#000", marginTop: 8, lineHeight: 1.7 }}>
        →{" "}
        <a
          href="https://www.linkedin.com/in/artemii-novoselov/"
          target="_blank"
          rel="noopener noreferrer"
          onClick={onChannel("linkedin")}
          style={linkStyle}
        >
          Connect on LinkedIn
        </a>{" "}
        — Artemii Novoselov<br />
        →{" "}
        <a
          href="https://github.com/crimeacs"
          target="_blank"
          rel="noopener noreferrer"
          onClick={onChannel("github")}
          style={linkStyle}
        >
          github.com/crimeacs
        </a>{" "}
        — code I&apos;m shipping<br />
        →{" "}
        <a
          href="https://x.com/earthml1"
          target="_blank"
          rel="noopener noreferrer"
          onClick={onChannel("x")}
          style={linkStyle}
        >
          x.com/earthml1
        </a>{" "}
        — live posts as I build
      </div>
    </div>
  );
}
