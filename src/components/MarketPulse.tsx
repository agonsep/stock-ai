import { useEffect, useState } from "react";
import { changePct, fmtChange, fmtNum, getQuotes } from "../api";
import type { Quote } from "../types";

const INDEXES = [
  { sym: "^GSPC", label: "S&P 500" },
  { sym: "^IXIC", label: "Nasdaq" },
  { sym: "^DJI", label: "Dow" },
];
const VIX = "^VIX";
const ALL = [...INDEXES.map((i) => i.sym), VIX];

/** Sentiment derived locally from index breadth + VIX level — a rough
 *  regime read, not a prediction. */
function mood(avgPct: number, vix: number): { label: string; cls: string } {
  if (vix >= 28 || avgPct <= -1.5) return { label: "Fearful", cls: "down" };
  if (vix >= 22 || avgPct <= -0.4) return { label: "Cautious", cls: "warn" };
  if (vix < 17 && avgPct >= 0.4) return { label: "Bullish", cls: "up" };
  return { label: "Neutral", cls: "" };
}

export default function MarketPulse({ refreshSecs }: { refreshSecs: number }) {
  const [quotes, setQuotes] = useState<Record<string, Quote>>({});

  useEffect(() => {
    let alive = true;
    const load = () =>
      getQuotes(ALL)
        .then((qs) => {
          if (alive) setQuotes(Object.fromEntries(qs.map((q) => [q.symbol, q])));
        })
        .catch(console.error);
    load();
    const id = window.setInterval(load, Math.max(15, refreshSecs) * 1000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [refreshSecs]);

  const pcts = INDEXES.map(({ sym }) => {
    const q = quotes[sym];
    return q ? changePct(q.price, q.prev_close) : null;
  });
  const known = pcts.filter((v): v is number => v != null);
  const avg = known.length ? known.reduce((a, b) => a + b, 0) / known.length : null;
  const vix = quotes[VIX]?.price ?? null;
  const m = avg != null && vix != null ? mood(avg, vix) : null;

  return (
    <div className="panel market-pulse">
      <div
        className="pulse-item"
        title="Derived locally from today's index moves and the VIX level — a rough regime read, not advice."
      >
        <span className="stat-label">Sentiment</span>
        <span className={`pulse-value mood ${m?.cls ?? ""}`}>{m?.label ?? "…"}</span>
      </div>
      {INDEXES.map(({ sym, label }, i) => {
        const pct = pcts[i];
        const dir = pct == null ? "" : pct >= 0 ? "up" : "down";
        return (
          <div className="pulse-item" key={sym}>
            <span className="stat-label">{label}</span>
            <span className={`pulse-value ${dir}`}>{fmtChange(pct, "%")}</span>
          </div>
        );
      })}
      <div className="pulse-item" title="CBOE volatility index — roughly: under 17 calm, over 25 stressed.">
        <span className="stat-label">VIX</span>
        <span className="pulse-value">{vix != null ? fmtNum(vix, 1) : "…"}</span>
      </div>
    </div>
  );
}
