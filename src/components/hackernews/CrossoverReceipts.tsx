import styles from "@/styles/hackernews.module.css";
import { TimeAgo } from "@/components/hackernews/TimeAgo";
import type { Crossover } from "@/lib/hackernews/server/data";

type Props = { crossovers: Crossover[] };

function fmtLead(leadMin: number | null): { text: string; color: string; weight: number } {
  if (leadMin == null) return { text: "—", color: "#828282", weight: 400 };
  const abs = Math.abs(leadMin);
  const big =
    abs >= 1440 ? `${(abs / 1440).toFixed(1)} d` :
    abs >= 60 ? `${(abs / 60).toFixed(1)} h` :
    `${abs} min`;
  if (leadMin > 30) return { text: `${big} before HN`, color: "#2c7a2c", weight: 600 };
  if (leadMin < -30) return { text: `${big} after HN`, color: "#828282", weight: 400 };
  return { text: "concurrent (±30 min)", color: "#c47532", weight: 600 };
}

function CrossoverRow({ c }: { c: Crossover }) {
  const lead = fmtLead(c.lead_minutes);
  const peak = c.peak_actual ?? 0;
  const ratio = c.predicted_score > 0 ? peak / c.predicted_score : null;
  const ratioText =
    ratio == null ? "—" :
    ratio >= 1.5 ? `we under by ${ratio.toFixed(1)}×` :
    ratio <= 0.67 ? `we over by ${(1 / ratio).toFixed(1)}×` :
    `within ±50%`;
  const ratioColor = ratio == null ? "#828282" : Math.abs(Math.log(ratio)) < 0.4 ? "#2c7a2c" : "#a85537";
  return (
    <tr>
      <td>
        <a href={`/item/${encodeURIComponent(c.sub_id)}`} style={{ color: "#000", fontWeight: 600 }}>
          {c.user_title.length > 110 ? c.user_title.slice(0, 110) + "…" : c.user_title}
        </a>
        <div style={{ fontSize: "8pt", color: "#828282", marginTop: 2 }}>
          matched HN/{c.hn_item_id} ·{" "}
          <a
            href={`https://news.ycombinator.com/item?id=${c.hn_item_id}`}
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: "#828282" }}
          >
            {c.hn_title.length > 90 ? c.hn_title.slice(0, 90) + "…" : c.hn_title}
          </a>
          {" "}· sim {c.similarity.toFixed(2)} ·{" "}
          <a href={`/predictions/story/${c.hn_item_id}`} style={{ color: "#444" }}>
            timeline ↗
          </a>
        </div>
      </td>
      <td style={{ whiteSpace: "nowrap" }}>
        <strong style={{ color: "#ff6600" }}>{c.predicted_score}</strong> pts
        <div style={{ fontSize: "8pt", color: "#828282" }}>p(FP) {Math.round(c.predicted_p_frontpage * 100)}%</div>
      </td>
      <td style={{ whiteSpace: "nowrap" }}>
        <strong style={{ color: "#000" }}>{peak}</strong> pts
        <div style={{ fontSize: "8pt", color: ratioColor }}>{ratioText}</div>
      </td>
      <td className={styles.colMobileHide} style={{ fontSize: "8pt", color: "#444", whiteSpace: "nowrap" }}>
        <TimeAgo iso={c.scored_at} />
      </td>
      <td className={styles.colMobileHide} style={{ fontSize: "8pt", color: "#444", whiteSpace: "nowrap" }}>
        {c.hn_posted_at ? <TimeAgo iso={c.hn_posted_at} /> : "—"}
      </td>
      <td
        style={{
          fontSize: "9pt",
          whiteSpace: "nowrap",
          color: lead.color,
          fontWeight: lead.weight,
        }}
      >
        {lead.text}
      </td>
    </tr>
  );
}

function Section({
  title,
  subtitle,
  rows,
  accent,
  background,
  border,
}: {
  title: string;
  subtitle: string;
  rows: Crossover[];
  accent: string;
  background: string;
  border: string;
}) {
  if (rows.length === 0) {
    return (
      <div
        style={{
          marginTop: 10,
          padding: "10px 12px",
          background,
          border: `1px dashed ${border}`,
        }}
      >
        <div className={styles.viralityHead} style={{ marginBottom: 4, color: accent }}>
          {title} <span style={{ fontWeight: 400, color: "#828282" }}>(0)</span>
        </div>
        <div style={{ fontSize: "9pt", color: "#444" }}>{subtitle}</div>
      </div>
    );
  }
  return (
    <div style={{ marginTop: 10, padding: "10px 12px", background, border: `1px solid ${border}` }}>
      <div className={styles.viralityHead} style={{ marginBottom: 4, color: accent }}>
        {title} <span style={{ fontWeight: 400, color: "#828282" }}>({rows.length})</span>
      </div>
      <div style={{ fontSize: "9pt", color: "#444", marginBottom: 8, lineHeight: 1.5 }}>{subtitle}</div>
      <table className={styles.crossoverTable}>
        <colgroup>
          <col className={styles.title} />
          <col className={styles.pred} />
          <col className={styles.peak} />
          <col className={`${styles.scored} ${styles.colMobileHide}`} />
          <col className={`${styles.posted} ${styles.colMobileHide}`} />
          <col className={styles.lead} />
        </colgroup>
        <thead>
          <tr style={{ fontSize: "8pt", color: "#828282", textAlign: "left" }}>
            <th>Foresyn draft → matched HN story</th>
            <th style={{ whiteSpace: "nowrap" }}>predicted</th>
            <th style={{ whiteSpace: "nowrap" }}>HN peak</th>
            <th className={styles.colMobileHide} style={{ whiteSpace: "nowrap" }}>scored on Foresyn</th>
            <th className={styles.colMobileHide} style={{ whiteSpace: "nowrap" }}>posted on HN</th>
            <th style={{ whiteSpace: "nowrap" }}>lead vs HN</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((c) => <CrossoverRow key={c.sub_id} c={c} />)}
        </tbody>
      </table>
    </div>
  );
}

export function CrossoverReceipts({ crossovers }: Props) {
  const forecasts = crossovers.filter((c) => c.causality === "forecast");
  const concurrent = crossovers.filter((c) => c.causality === "concurrent");
  const replays = crossovers.filter((c) => c.causality === "replay");
  const total = crossovers.length;
  if (total === 0) return null;

  const nonPredictive = concurrent.length + replays.length;
  return (
    <div style={{ marginTop: 14 }}>
      <div className={styles.viralityHead} style={{ marginBottom: 4 }}>
        <span className={styles.metaTag}>Foresyn</span>
        Receipts — drafts scored on Foresyn that later hit HN&apos;s front page
      </div>
      <div style={{ fontSize: "9pt", color: "#444", marginBottom: 6, lineHeight: 1.5 }}>
        Title-similarity match (≥0.45 trigram) between drafts on{" "}
        <a href="/news">/news</a> and stories that subsequently appeared on
        HN&apos;s real front page. Only counts as a receipt when{" "}
        <em>scored_at</em> on Foresyn is strictly{" "}
        <strong>before</strong> the HN story&apos;s{" "}
        <em>posted_at</em> — anything else is not a predictive call.
      </div>

      <Section
        title="Forecast — scored BEFORE the HN story existed"
        subtitle="User scored a title on Foresyn HN, then a similar title was posted to HN later and reached the front page. Lead time is positive."
        rows={forecasts}
        accent="#2c7a2c"
        background="#f2f8ee"
        border="#2c7a2c"
      />

      {nonPredictive > 0 ? (
        <details style={{ marginTop: 10, fontSize: "9pt", color: "#828282" }}>
          <summary style={{ cursor: "pointer", padding: "4px 0" }}>
            + {nonPredictive} non-predictive match{nonPredictive === 1 ? "" : "es"} disclosed for transparency
            ({concurrent.length} concurrent, {replays.length} replay) →
          </summary>
          <div style={{ marginTop: 6, lineHeight: 1.5 }}>
            <strong>Concurrent</strong> ({concurrent.length}) — scored within
            ±30 min of HN&apos;s submission. Possibly the same person posting
            in both places at the same moment, or a parallel discovery. Not
            evidence of predictive lead.
            <br />
            <strong>Replay</strong> ({replays.length}) — scored AFTER the HN
            story already existed. Not a predictive call; user was scoring an
            already-published title.
          </div>
          <Section
            title="Concurrent — scored within ±30 min of the HN submission"
            subtitle="Suggestive but not proof of predictive lead."
            rows={concurrent}
            accent="#c47532"
            background="#fff5e6"
            border="#c47532"
          />
          <Section
            title="Replay — user pasted an already-on-HN title for fun"
            subtitle="Not a predictive call. Listed for transparency."
            rows={replays}
            accent="#828282"
            background="#f5f5ef"
            border="#cbcbc1"
          />
        </details>
      ) : null}
    </div>
  );
}
