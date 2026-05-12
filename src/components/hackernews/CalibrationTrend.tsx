import { useCallback, useEffect, useMemo, useRef, useState } from "react";

// Inline-SVG calibration time series. Two metrics, two lines, native
// HN/Verdana aesthetic. Interactive: mousemove the chart and a vertical
// crosshair locks to the nearest snapshot, with both metrics' exact values
// + timestamp floating in a small tooltip. No deps.

type Point = {
  captured_at: string;
  spearman: number | null;
  top10_hit_rate: number | null;
  n: number;
};

type Props = {
  points: Point[];
};

const W = 760;
const H = 280;
const PAD_L = 50;
const PAD_R = 14;
const PAD_T = 14;
const PAD_B = 30;
const INNER_W = W - PAD_L - PAD_R;
const INNER_H = H - PAD_T - PAD_B;

const COLOR_SPEARMAN = "#ff6600";
const COLOR_TOP10 = "#2c7a2c";
const COLOR_ZERO = "#a85537";
const COLOR_GRID = "#eaefe6";
const COLOR_AXIS = "#c8c2a8";
const COLOR_GOOD_BAND = "#f2f8ee";
const COLOR_BAD_BAND = "#fbeee8";

function fmtAbs(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}Z`;
}

function fmtAxis(d: Date, totalMin: number): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  if (totalMin < 120) return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  if (totalMin < 60 * 36) return `${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:00`;
  return `${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export function CalibrationTrend({ points }: Props) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const sorted = useMemo(
    () => [...points].sort((a, b) => +new Date(a.captured_at) - +new Date(b.captured_at)),
    [points],
  );

  // Hooks above any early return so React's hook order is stable.
  const onMouseMove = useCallback(
    (ev: React.MouseEvent<SVGSVGElement>) => {
      if (sorted.length < 2 || !svgRef.current) return;
      const rect = svgRef.current.getBoundingClientRect();
      // Convert client x → viewBox x
      const xView = ((ev.clientX - rect.left) / rect.width) * W;
      if (xView < PAD_L - 8 || xView > W - PAD_R + 8) {
        setHoverIdx(null);
        return;
      }
      const t0 = +new Date(sorted[0].captured_at);
      const t1 = +new Date(sorted[sorted.length - 1].captured_at);
      // Map xView back to time, then find nearest sample by time.
      const tRange = t1 - t0;
      const tAtCursor = tRange === 0 ? t0 : t0 + ((xView - PAD_L) / INNER_W) * tRange;
      let bestI = 0;
      let bestD = Infinity;
      for (let i = 0; i < sorted.length; i++) {
        const d = Math.abs(+new Date(sorted[i].captured_at) - tAtCursor);
        if (d < bestD) {
          bestD = d;
          bestI = i;
        }
      }
      setHoverIdx(bestI);
    },
    [sorted],
  );

  const onMouseLeave = useCallback(() => setHoverIdx(null), []);

  const onTouchMove = useCallback(
    (ev: React.TouchEvent<SVGSVGElement>) => {
      if (sorted.length < 2 || !svgRef.current) return;
      const touch = ev.touches[0];
      if (!touch) return;
      const rect = svgRef.current.getBoundingClientRect();
      const xView = ((touch.clientX - rect.left) / rect.width) * W;
      if (xView < PAD_L - 8 || xView > W - PAD_R + 8) return;
      const t0 = +new Date(sorted[0].captured_at);
      const t1 = +new Date(sorted[sorted.length - 1].captured_at);
      const tRange = t1 - t0;
      const tAtCursor = tRange === 0 ? t0 : t0 + ((xView - PAD_L) / INNER_W) * tRange;
      let bestI = 0;
      let bestD = Infinity;
      for (let i = 0; i < sorted.length; i++) {
        const d = Math.abs(+new Date(sorted[i].captured_at) - tAtCursor);
        if (d < bestD) { bestD = d; bestI = i; }
      }
      setHoverIdx(bestI);
    },
    [sorted],
  );

  // Pre-position the crosshair on the latest snapshot on first paint so the
  // user sees what the interaction looks like without having to discover it.
  useEffect(() => {
    if (sorted.length >= 2 && hoverIdx == null) {
      setHoverIdx(sorted.length - 1);
    }
    // Only on first render — subsequent navigations preserve the user's
    // hover state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (sorted.length < 2) {
    return (
      <div
        style={{
          padding: "16px 14px",
          background: "#fff",
          border: "1px dashed #d6d2c0",
          fontSize: "10pt",
          color: "#444",
        }}
      >
        Building the trend — need ≥2 snapshots before the chart renders.
        Foresyn fires every 10 minutes, so this populates within ~20 minutes
        of first run.
      </div>
    );
  }

  const t0 = +new Date(sorted[0].captured_at);
  const t1 = +new Date(sorted[sorted.length - 1].captured_at);
  const totalMin = Math.max(1, Math.round((t1 - t0) / 60_000));
  const totalLabel =
    totalMin > 60 * 24 ? `${(totalMin / 60 / 24).toFixed(1)} d` :
    totalMin > 120 ? `${(totalMin / 60).toFixed(1)} h` :
    `${totalMin} min`;

  // Smart y-range
  const vals: number[] = [];
  for (const p of sorted) {
    if (p.spearman != null) vals.push(p.spearman);
    if (p.top10_hit_rate != null) vals.push(p.top10_hit_rate);
  }
  const dataMax = vals.length ? Math.max(...vals) : 1;
  const dataMin = vals.length ? Math.min(...vals) : 0;
  const yMax = Math.min(1.0, Math.max(0.5, Math.ceil((dataMax + 0.1) * 4) / 4));
  const yMin = Math.max(-0.5, Math.min(0, Math.floor((dataMin - 0.05) * 4) / 4));

  const projectX = (t: number) => {
    if (t1 === t0) return PAD_L + INNER_W / 2;
    return PAD_L + ((t - t0) / (t1 - t0)) * INNER_W;
  };
  const projectY = (v: number) => {
    const clamped = Math.max(yMin, Math.min(yMax, v));
    return PAD_T + INNER_H - ((clamped - yMin) / (yMax - yMin)) * INNER_H;
  };

  type Marker = { x: number; y: number; v: number; t: string };
  function buildLine(key: "spearman" | "top10_hit_rate"): { path: string; markers: Marker[] } {
    const cmds: string[] = [];
    const markers: Marker[] = [];
    let started = false;
    for (const p of sorted) {
      const v = p[key];
      if (v == null) { started = false; continue; }
      const x = projectX(new Date(p.captured_at).getTime());
      const y = projectY(v);
      cmds.push(`${started ? "L" : "M"} ${x.toFixed(1)} ${y.toFixed(1)}`);
      markers.push({ x, y, v, t: p.captured_at });
      started = true;
    }
    return { path: cmds.join(" "), markers };
  }
  const spearman = buildLine("spearman");
  const top10 = buildLine("top10_hit_rate");

  // X-axis: evenly time-spaced ticks (NOT index-spaced) so labels never bunch
  const xTickCount = 5;
  const xTicks: { t: number; label: string }[] = [];
  for (let i = 0; i < xTickCount; i++) {
    const t = t0 + (i * (t1 - t0)) / (xTickCount - 1);
    xTicks.push({ t, label: fmtAxis(new Date(t), totalMin) });
  }

  const yTickCandidates = [-0.5, -0.25, 0, 0.25, 0.5, 0.75, 1.0];
  const yTicks = yTickCandidates.filter((v) => v >= yMin - 1e-6 && v <= yMax + 1e-6);

  const lastSpearman = spearman.markers[spearman.markers.length - 1];
  const lastTop10 = top10.markers[top10.markers.length - 1];
  const firstSpearman = spearman.markers[0];
  const firstTop10 = top10.markers[0];
  const dSp = firstSpearman && lastSpearman ? lastSpearman.v - firstSpearman.v : 0;
  const dT10 = firstTop10 && lastTop10 ? lastTop10.v - firstTop10.v : 0;

  const zeroY = projectY(0);
  const goodCutY = projectY(0.3);

  // Hover state
  const hover = hoverIdx != null ? sorted[hoverIdx] : null;
  const hoverX = hover ? projectX(new Date(hover.captured_at).getTime()) : null;
  const hoverSpY = hover && hover.spearman != null ? projectY(hover.spearman) : null;
  const hoverT10Y = hover && hover.top10_hit_rate != null ? projectY(hover.top10_hit_rate) : null;

  // Tooltip position: clamp inside plot area so it doesn't get cut off at edges
  const TOOLTIP_W = 200;
  const TOOLTIP_H = 76;
  let tooltipX = hoverX != null ? hoverX + 10 : 0;
  if (hoverX != null && hoverX + 10 + TOOLTIP_W > W - PAD_R) {
    tooltipX = hoverX - 10 - TOOLTIP_W;
  }
  const tooltipY = PAD_T + 8;

  return (
    <div style={{ marginTop: 6 }}>
      {/* Header — current ρ + delta + window. Top-10 hit rate dropped:
          it's a different concept (does our top-10 match HN's top-10 on
          a live snapshot) and the green band in the chart conflicted
          visually with the green data line. The "drafts that reached
          HN top-10" metric lives in its own block below. */}
      <div style={{ display: "flex", alignItems: "baseline", gap: 16, flexWrap: "wrap", marginBottom: 6, fontSize: "9pt" }}>
        <span style={{ color: "#444" }}>
          <span style={{ display: "inline-block", width: 10, height: 10, background: COLOR_SPEARMAN, borderRadius: "50%", verticalAlign: "middle", marginRight: 5 }} />
          <strong>Spearman ρ</strong>{lastSpearman ? (
            <>
              {" "}<strong style={{ color: COLOR_SPEARMAN, fontFamily: "ui-monospace, monospace" }}>{lastSpearman.v.toFixed(2)}</strong>
              <span style={{ color: dSp > 0 ? "#2c7a2c" : dSp < 0 ? "#a85537" : "#828282", marginLeft: 4 }}>
                ({dSp >= 0 ? "↑" : "↓"} {dSp >= 0 ? "+" : ""}{dSp.toFixed(2)})
              </span>
            </>
          ) : null}
        </span>
        <span style={{ color: "#828282", marginLeft: "auto", fontSize: "8pt", fontFamily: "ui-monospace, monospace" }}>
          {sorted.length} snapshots · {totalLabel} · last {fmtAbs(new Date(t1))}
        </span>
      </div>

      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        style={{ background: "#fff", border: "1px solid #d6d2c0", display: "block", cursor: "crosshair", userSelect: "none", touchAction: "none" }}
        role="img"
        aria-label="Spearman ρ over time — interactive chart"
        onMouseMove={onMouseMove}
        onMouseLeave={onMouseLeave}
        onTouchMove={onTouchMove}
        onTouchStart={onTouchMove}
      >
        {/* Plot background */}
        <rect x={PAD_L} y={PAD_T} width={INNER_W} height={INNER_H} fill="#fafaf6" />

        {/* Zone bands */}
        {goodCutY > PAD_T ? (
          <rect x={PAD_L} y={PAD_T} width={INNER_W} height={goodCutY - PAD_T} fill={COLOR_GOOD_BAND} opacity={0.6} />
        ) : null}
        {zeroY < PAD_T + INNER_H ? (
          <rect x={PAD_L} y={zeroY} width={INNER_W} height={PAD_T + INNER_H - zeroY} fill={COLOR_BAD_BAND} opacity={0.5} />
        ) : null}

        {/* Y gridlines + labels */}
        {yTicks.map((v, i) => {
          const y = projectY(v);
          return (
            <g key={`yg-${i}`}>
              <line x1={PAD_L} x2={W - PAD_R} y1={y} y2={y} stroke={COLOR_GRID} />
              <text x={PAD_L - 6} y={y + 4} fontSize="10" fill="#828282" textAnchor="end" fontFamily="ui-monospace, monospace">
                {v.toFixed(2)}
              </text>
            </g>
          );
        })}

        {/* Zero baseline accent */}
        <line x1={PAD_L} x2={W - PAD_R} y1={zeroY} y2={zeroY} stroke={COLOR_ZERO} strokeWidth={1} strokeDasharray="4,4" opacity={0.7} />

        {/* Axes */}
        <line x1={PAD_L} x2={PAD_L} y1={PAD_T} y2={PAD_T + INNER_H} stroke={COLOR_AXIS} />
        <line x1={PAD_L} x2={W - PAD_R} y1={PAD_T + INNER_H} y2={PAD_T + INNER_H} stroke={COLOR_AXIS} />

        {/* X-axis ticks */}
        {xTicks.map((t, i) => {
          const x = projectX(t.t);
          return (
            <g key={`xt-${i}`}>
              <line x1={x} x2={x} y1={PAD_T + INNER_H} y2={PAD_T + INNER_H + 4} stroke={COLOR_AXIS} />
              <text x={x} y={H - 12} fontSize="10" fill="#444" textAnchor="middle" fontFamily="ui-monospace, monospace">
                {t.label}
              </text>
            </g>
          );
        })}
        <text x={W - PAD_R} y={H - 2} fontSize="8" fill="#828282" textAnchor="end">time (UTC)</text>

        {/* Spearman ρ line */}
        <path d={spearman.path} fill="none" stroke={COLOR_SPEARMAN} strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" />

        {/* Sample dots */}
        {spearman.markers.map((m, i) => (
          <circle key={`sp-${i}`} cx={m.x} cy={m.y} r={3.5} fill={COLOR_SPEARMAN} stroke="#fff" strokeWidth={1.4} pointerEvents="none" />
        ))}

        {/* Hover crosshair */}
        {hover && hoverX != null ? (
          <g pointerEvents="none">
            <line x1={hoverX} x2={hoverX} y1={PAD_T} y2={PAD_T + INNER_H} stroke="#444" strokeDasharray="2,3" strokeWidth={1} opacity={0.5} />
            {hoverSpY != null ? (
              <circle cx={hoverX} cy={hoverSpY} r={5} fill={COLOR_SPEARMAN} stroke="#fff" strokeWidth={2} />
            ) : null}
            {/* Tooltip box */}
            <g>
              <rect x={tooltipX} y={tooltipY} width={TOOLTIP_W} height={60} rx={3} fill="#0f1a13" opacity={0.92} />
              <text x={tooltipX + 10} y={tooltipY + 18} fontSize="10" fill="#fff" fontFamily="ui-monospace, monospace" fontWeight={700}>
                {fmtAbs(new Date(hover.captured_at))}
              </text>
              <text x={tooltipX + 10} y={tooltipY + 36} fontSize="11" fill="#fff">
                <tspan fill={COLOR_SPEARMAN} fontWeight={700}>● ρ </tspan>
                <tspan fontFamily="ui-monospace, monospace">{hover.spearman != null ? hover.spearman.toFixed(3) : "—"}</tspan>
              </text>
              <text x={tooltipX + 10} y={tooltipY + 52} fontSize="9" fill="#b8c6bb">
                n={hover.n} stories in snapshot
              </text>
            </g>
          </g>
        ) : null}

        {/* Hover/tap affordance — top-right of plot */}
        <text
          x={W - PAD_R - 6}
          y={PAD_T + 12}
          fontSize="9"
          fill="#828282"
          textAnchor="end"
          pointerEvents="none"
          opacity={0.85}
        >
          ↺ hover or tap a dot for details
        </text>

        {/* Inline zone labels inside the plot, low priority — placed at left edge */}
        <text x={PAD_L + 4} y={PAD_T + 12} fontSize="9" fill="#2c7a2c" opacity={0.7}>
          useful (ρ ≥ 0.3)
        </text>
        <text x={PAD_L + 4} y={zeroY + 12} fontSize="9" fill={COLOR_ZERO} opacity={0.7}>
          worse than chance ↓
        </text>
        <text x={PAD_L + 4} y={zeroY - 4} fontSize="9" fill={COLOR_ZERO} opacity={0.7}>
          zero (random)
        </text>
      </svg>

      <div style={{ fontSize: "8pt", color: "#828282", marginTop: 6, lineHeight: 1.5 }}>
        Hover the chart for a crosshair on the nearest snapshot with exact
        Spearman ρ and snapshot size. Green band = useful zone (ρ ≥ 0.3);
        pink band = worse than chance. Each dot is one 10-minute snapshot
        scored against HN&apos;s live front page.
      </div>
    </div>
  );
}
