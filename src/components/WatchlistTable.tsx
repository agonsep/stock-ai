import { changePct, fmtChange, fmtPrice } from "../api";
import type { Quote } from "../types";
import Sparkline from "./Sparkline";

interface Props {
  symbols: string[];
  quotes: Record<string, Quote>;
  selected: string | null;
  onSelect: (symbol: string) => void;
  onRemove: (symbol: string) => void;
}

export default function WatchlistTable({ symbols, quotes, selected, onSelect, onRemove }: Props) {
  return (
    <table className="watchlist">
      <thead>
        <tr>
          <th>Symbol</th>
          <th className="num">Price</th>
          <th className="num">Change</th>
          <th className="num">% Change</th>
          <th>Today</th>
          <th aria-label="actions" />
        </tr>
      </thead>
      <tbody>
        {symbols.map((sym) => {
          const q = quotes[sym];
          const pct = q ? changePct(q.price, q.prev_close) : null;
          const abs =
            q && q.price != null && q.prev_close != null ? q.price - q.prev_close : null;
          const dir = pct == null ? "" : pct >= 0 ? "up" : "down";
          return (
            <tr
              key={sym}
              className={selected === sym ? "selected" : ""}
              onClick={() => onSelect(sym)}
            >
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
        })}
        {symbols.length === 0 && (
          <tr>
            <td colSpan={6} className="empty">
              Watchlist is empty — search above to add a stock.
            </td>
          </tr>
        )}
      </tbody>
    </table>
  );
}
