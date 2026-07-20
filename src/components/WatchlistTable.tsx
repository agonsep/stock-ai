import { Fragment } from "react";
import { changePct, fmtChange, fmtPrice } from "../api";
import type { Quote, StockRating } from "../types";
import Sparkline from "./Sparkline";

interface Props {
  symbols: string[];
  quotes: Record<string, Quote>;
  /** Symbols currently held (from the cached holdings) — shown under "Owned". */
  owned: Set<string>;
  /** AI ratings keyed by uppercase symbol, or null before the first scoring. */
  ratings: Record<string, StockRating> | null;
  selected: string | null;
  onSelect: (symbol: string) => void;
  onRemove: (symbol: string) => void;
}

const STANCE_LABEL = { bullish: "▲ Bullish", bearish: "▼ Bearish", neutral: "– Neutral" };

export default function WatchlistTable({
  symbols,
  quotes,
  owned,
  ratings,
  selected,
  onSelect,
  onRemove,
}: Props) {
  const groups = [
    { label: "Owned", syms: symbols.filter((s) => owned.has(s.toUpperCase())) },
    { label: "Watching", syms: symbols.filter((s) => !owned.has(s.toUpperCase())) },
  ].filter((g) => g.syms.length > 0);
  // Without holdings data everything is "Watching" — skip the lone header.
  const showHeaders = groups.some((g) => g.label === "Owned");

  const row = (sym: string) => {
    const q = quotes[sym];
    const pct = q ? changePct(q.price, q.prev_close) : null;
    const abs = q && q.price != null && q.prev_close != null ? q.price - q.prev_close : null;
    const dir = pct == null ? "" : pct >= 0 ? "up" : "down";
    const rating = ratings?.[sym.toUpperCase()];
    return (
      <tr key={sym} className={selected === sym ? "selected" : ""} onClick={() => onSelect(sym)}>
        <td>
          <div className="sym">{sym}</div>
          <div className="sym-name">{q?.name ?? ""}</div>
        </td>
        <td className="num price">{q ? fmtPrice(q.price, q.currency ?? "USD") : "…"}</td>
        <td className={`num ${dir}`}>{fmtChange(abs)}</td>
        <td className={`num ${dir}`}>
          {pct != null && (
            <span className="dir-arrow" aria-hidden="true">
              {pct >= 0 ? "▲" : "▼"}
            </span>
          )}
          {fmtChange(pct, "%")}
        </td>
        <td>
          <Sparkline data={q?.sparkline ?? []} baseline={q?.prev_close} />
        </td>
        <td>
          {rating ? (
            <span
              className={`stance ${rating.stance}`}
              title={`${rating.confidence} confidence · ${rating.rationale} (AI read, ~1–2 week horizon — not advice)`}
            >
              {STANCE_LABEL[rating.stance]}
              {rating.confidence === "low" && <span className="stance-conf">?</span>}
            </span>
          ) : (
            <span className="stance none">—</span>
          )}
        </td>
        <td className="row-actions">
          <button
            className="icon-btn"
            title={`Remove ${sym}`}
            onClick={(e) => {
              e.stopPropagation();
              onRemove(sym);
            }}
          >
            ✕
          </button>
        </td>
      </tr>
    );
  };

  return (
    <table className="watchlist">
      <thead>
        <tr>
          <th>Symbol</th>
          <th className="num">Price</th>
          <th className="num">Change</th>
          <th className="num">% Change</th>
          <th>Today</th>
          <th>AI view</th>
          <th aria-label="actions" />
        </tr>
      </thead>
      <tbody>
        {groups.map((g) => (
          <Fragment key={g.label}>
            {showHeaders && (
              <tr className="group-row">
                <td colSpan={7}>
                  {g.label} <span className="group-count">{g.syms.length}</span>
                </td>
              </tr>
            )}
            {g.syms.map(row)}
          </Fragment>
        ))}
        {symbols.length === 0 && (
          <tr>
            <td colSpan={7} className="empty">
              Watchlist is empty — search above to add a stock.
            </td>
          </tr>
        )}
      </tbody>
    </table>
  );
}
