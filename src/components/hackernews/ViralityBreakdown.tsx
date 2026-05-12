import { useState } from "react";
import styles from "@/styles/hackernews.module.css";
import { TimeAgo } from "@/components/hackernews/TimeAgo";

type Neighbor = {
  id: number;
  title: string;
  score: number | null;
  descendants: number | null;
  domain: string | null;
  cosine: number;
  posted_at: string | null;
};

type FeatureContribution = { name: string; delta: number };

type DiagnosticItem = {
  feature: string;
  label: string;
  value: string;
  signal: "helps" | "hurts" | "neutral";
  weight: number;
  note: string;
  fix: string | null;
};

type DiagnosticGroup = { name: string; items: DiagnosticItem[] };

type Props = {
  predicted_score: number;
  predicted_p10: number;
  predicted_p90: number;
  predicted_p_frontpage: number;
  virality: { score: number; label: string; band: string };
  neighbors: Neighbor[];
  feature_contributions: FeatureContribution[];
  diagnostic?: { groups: DiagnosticGroup[]; weaknesses: string[] } | null;
  rewrites?: string[];
  onChooseRewrite?: (text: string) => void;
};

const SIGNAL_COLOR: Record<string, string> = {
  helps: "#2c7a2c",
  hurts: "#a85537",
  neutral: "#828282",
};

const SIGNAL_GLYPH: Record<string, string> = {
  helps: "▲",
  hurts: "▼",
  neutral: "●",
};

const HN_BASE = "https://news.ycombinator.com/item?id=";

function fmtFeature(name: string): string {
  return name
    .replace(/_/g, " ")
    .replace(/\b(p\d+)\b/g, (m) => m.replace("p", "p"))
    .trim();
}

export function ViralityBreakdown(props: Props) {
  // Default open — the neighbors and feature contributions are the most
  // compelling part of the page; collapsed-by-default hid the moat.
  const [open, setOpen] = useState(true);
  const [showFullDiagnostic, setShowFullDiagnostic] = useState(false);

  const diagCounts = (() => {
    if (!props.diagnostic) return { helps: 0, hurts: 0, neutral: 0, fixes: 0 };
    let helps = 0, hurts = 0, neutral = 0, fixes = 0;
    for (const g of props.diagnostic.groups) {
      for (const it of g.items) {
        if (it.signal === "helps") helps++;
        else if (it.signal === "hurts") hurts++;
        else neutral++;
        if (it.fix) fixes++;
      }
    }
    return { helps, hurts, neutral, fixes };
  })();
  return (
    <div className={styles.viralityPanel}>
      <div className={styles.viralityHead}>
        <span className={styles.metaTag}>Foresyn</span>
        Virality breakdown — neighbors and features that shaped the score{" "}
        {open ? (
          <a href="#" onClick={(e) => { e.preventDefault(); setOpen(false); }}>(collapse)</a>
        ) : (
          <a href="#" onClick={(e) => { e.preventDefault(); setOpen(true); }}>(expand)</a>
        )}
      </div>
      {open ? (
        <>
          <div className={styles.viralityRow}>
            <strong>Top {props.neighbors.length} cosine neighbors in the corpus</strong>
            <table className={styles.neighborTable}>
              <tbody>
                {props.neighbors.map((n) => (
                  <tr key={n.id}>
                    <td style={{ width: "8ex" }}>{n.score ?? 0} pts</td>
                    <td>
                      <a href={`${HN_BASE}${n.id}`} target="_blank" rel="noopener noreferrer">
                        {n.title}
                      </a>
                      {n.domain ? <span className={styles.sourceHost}> ({n.domain})</span> : null}
                    </td>
                    <td style={{ width: "12ex", color: "#828282" }}>
                      cos {n.cosine.toFixed(3)}
                    </td>
                    <td style={{ width: "10ex", color: "#828282" }}>
                      {n.posted_at ? <TimeAgo iso={n.posted_at} /> : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {props.diagnostic ? (
            <div className={styles.viralityRow}>
              <strong>What pushed your score</strong>
              {props.diagnostic.weaknesses.length > 0 ? (
                <div
                  style={{
                    margin: "8px 0 10px",
                    padding: "8px 12px",
                    background: "#fff5e6",
                    borderLeft: "3px solid #ff6600",
                    fontSize: "9pt",
                    lineHeight: 1.5,
                  }}
                >
                  <div style={{ color: "#a85537", fontWeight: "bold", marginBottom: 4 }}>
                    {props.diagnostic.weaknesses.length} weakness
                    {props.diagnostic.weaknesses.length === 1 ? "" : "es"} the rewriter will target →
                  </div>
                  {props.diagnostic.weaknesses.map((w, i) => (
                    <div key={i} style={{ marginTop: 2, color: "#000" }}>• {w}</div>
                  ))}
                </div>
              ) : null}
              <div
                style={{
                  fontSize: "9pt",
                  color: "#828282",
                  margin: "4px 0 6px",
                }}
              >
                <span style={{ color: "#2c7a2c" }}>{diagCounts.helps} help</span>
                {" · "}
                <span style={{ color: "#a85537" }}>{diagCounts.hurts} hurt</span>
                {" · "}
                <span>{diagCounts.neutral} neutral</span>
                {diagCounts.fixes > 0 ? <> · <span>{diagCounts.fixes} suggested fix{diagCounts.fixes === 1 ? "" : "es"}</span></> : null}
                {" — "}
                <a
                  href="#"
                  onClick={(e) => { e.preventDefault(); setShowFullDiagnostic((v) => !v); }}
                  style={{ color: "#828282", textDecoration: "underline" }}
                >
                  {showFullDiagnostic ? "hide full breakdown" : "show full breakdown"}
                </a>
              </div>
              {showFullDiagnostic ? props.diagnostic.groups.map((g) => (
                <div key={g.name} style={{ marginTop: 14 }}>
                  <div
                    style={{
                      fontSize: "9pt",
                      color: "#828282",
                      textTransform: "uppercase",
                      letterSpacing: "0.06em",
                      borderBottom: "1px solid #d6d2c0",
                      paddingBottom: 2,
                      marginBottom: 6,
                    }}
                  >
                    {g.name}
                  </div>
                  {g.items.map((it) => (
                    <div
                      key={it.feature}
                      style={{
                        display: "grid",
                        gridTemplateColumns: "auto 1fr auto",
                        gap: "0 10px",
                        alignItems: "baseline",
                        padding: "5px 0",
                        borderBottom: "1px dotted #eaefe6",
                      }}
                    >
                      <span
                        style={{
                          color: SIGNAL_COLOR[it.signal],
                          fontSize: "10pt",
                          minWidth: "1.4em",
                          textAlign: "center",
                        }}
                      >
                        {SIGNAL_GLYPH[it.signal]}
                      </span>
                      <span style={{ fontSize: "10pt", color: "#000", fontWeight: 500 }}>
                        {it.label}
                      </span>
                      <span
                        style={{
                          fontSize: "9pt",
                          color: "#444",
                          fontFamily: "monospace",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {it.value}
                      </span>
                      <span />
                      <span
                        style={{
                          fontSize: "9pt",
                          color: "#444",
                          gridColumn: "2 / span 2",
                          marginTop: 1,
                          lineHeight: 1.45,
                        }}
                      >
                        {it.note}
                      </span>
                      {it.fix ? (
                        <>
                          <span />
                          <span
                            style={{
                              fontSize: "9pt",
                              color: "#a85537",
                              gridColumn: "2 / span 2",
                              marginTop: 4,
                              padding: "3px 8px",
                              background: "#fff5e6",
                              borderLeft: "2px solid #ff6600",
                              lineHeight: 1.45,
                            }}
                          >
                            <strong>Fix:</strong> {it.fix}
                          </span>
                        </>
                      ) : null}
                    </div>
                  ))}
                </div>
              )) : null}
            </div>
          ) : props.feature_contributions.length > 0 ? (
            <div className={styles.viralityRow}>
              <strong>What pushed your score</strong>
              <table className={styles.neighborTable}>
                <tbody>
                  {props.feature_contributions.map((c) => (
                    <tr key={c.name}>
                      <td style={{ width: "20ex" }}>{fmtFeature(c.name)}</td>
                      <td style={{ color: c.delta >= 0 ? "#2c7a2c" : "#a00" }}>
                        {c.delta >= 0 ? "+" : ""}
                        {c.delta.toFixed(3)} log-points
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          {props.rewrites && props.rewrites.length > 0 ? (
            <div className={styles.viralityRow}>
              <strong>Rewrites worth trying</strong>
              <ul style={{ margin: "4px 0 0 1em", padding: 0 }}>
                {props.rewrites.map((r, i) => (
                  <li key={i} style={{ margin: "2px 0" }}>
                    {props.onChooseRewrite ? (
                      <a
                        href="#"
                        onClick={(e) => {
                          e.preventDefault();
                          props.onChooseRewrite?.(r);
                        }}
                      >
                        {r}
                      </a>
                    ) : (
                      r
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
