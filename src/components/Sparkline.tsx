interface Props {
  data: number[];
  baseline?: number | null;
  width?: number;
  height?: number;
}

/** Tiny inline-SVG trend line, colored by direction vs. the baseline (prev close). */
export default function Sparkline({ data, baseline, width = 110, height = 30 }: Props) {
  if (data.length < 2) return <span className="spark-empty">—</span>;

  const min = Math.min(...data, baseline ?? Infinity);
  const max = Math.max(...data, baseline ?? -Infinity);
  const span = max - min || 1;
  const px = (i: number) => (i / (data.length - 1)) * (width - 2) + 1;
  const py = (v: number) => height - 3 - ((v - min) / span) * (height - 6);

  const points = data.map((v, i) => `${px(i).toFixed(1)},${py(v).toFixed(1)}`).join(" ");
  const up = data[data.length - 1] >= (baseline ?? data[0]);
  const color = up ? "var(--up)" : "var(--down)";

  return (
    <svg width={width} height={height} className="sparkline" aria-hidden="true">
      {baseline != null && baseline >= min && baseline <= max && (
        <line
          x1={1}
          x2={width - 1}
          y1={py(baseline)}
          y2={py(baseline)}
          stroke="var(--border-strong)"
          strokeDasharray="3 3"
          strokeWidth={1}
        />
      )}
      <polyline
        points={points}
        fill="none"
        stroke={color}
        strokeWidth={1.6}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}
