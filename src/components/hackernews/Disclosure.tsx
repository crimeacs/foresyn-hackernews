import { useEffect, useState, type ReactNode } from "react";
import styles from "@/styles/hackernews.module.css";
import { track, HN_EVENTS } from "@/lib/hackernews/client/analytics";

type Props = {
  // Stable id for analytics (e.g. "comments", "rewrites", "why", "autoimprove").
  id: string;
  title: string;
  badge?: string; // small right-side label e.g. "5", "3 winning", "neighbors + features"
  defaultOpen?: boolean;
  // Externally-controlled open state — when provided, takes over from internal.
  // The PrimaryCta uses this to programmatically open the accordion the CTA
  // points at.
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
};

export function Disclosure({ id, title, badge, defaultOpen = false, open, onOpenChange, children }: Props) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const isControlled = open !== undefined;
  const isOpen = isControlled ? open : internalOpen;

  // Sync controlled→uncontrolled when caller stops driving it, so once a
  // CTA opens us we don't snap shut on the next render.
  useEffect(() => {
    if (isControlled && open !== undefined) {
      setInternalOpen(open);
    }
  }, [isControlled, open]);

  const toggle = () => {
    const next = !isOpen;
    if (!isControlled) setInternalOpen(next);
    onOpenChange?.(next);
    track(
      next ? HN_EVENTS.DISCLOSURE_EXPANDED : HN_EVENTS.DISCLOSURE_COLLAPSED,
      { id },
    );
  };

  return (
    <div className={styles.viralityPanel} style={{ marginLeft: 22, marginTop: 12 }}>
      <button
        type="button"
        onClick={toggle}
        style={{
          all: "unset",
          cursor: "pointer",
          display: "flex",
          alignItems: "baseline",
          gap: 8,
          width: "100%",
          fontSize: "10pt",
        }}
        aria-expanded={isOpen}
      >
        <span style={{ width: "1.2em", color: "#828282", flexShrink: 0 }}>
          {isOpen ? "▾" : "▸"}
        </span>
        <span className={styles.metaTag}>Foresyn</span>
        <span style={{ fontWeight: 600 }}>{title}</span>
        {badge ? (
          <span style={{ marginLeft: "auto", fontSize: "8pt", color: "#828282" }}>
            {badge}
          </span>
        ) : null}
      </button>
      {isOpen ? <div style={{ marginTop: 10 }}>{children}</div> : null}
    </div>
  );
}
