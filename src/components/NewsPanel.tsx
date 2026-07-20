import { useEffect, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { alpacaNews } from "../api";
import type { NewsItem } from "../types";

function timeAgo(iso: string): string {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (!Number.isFinite(mins) || mins < 0) return "";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

export default function NewsPanel({ symbol }: { symbol: string }) {
  const [items, setItems] = useState<NewsItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setItems(null);
    setError(null);
    // Index tickers (^GSPC…) aren't equities — Alpaca news has nothing for them.
    if (symbol.startsWith("^")) {
      setItems([]);
      return;
    }
    let alive = true;
    alpacaNews([symbol], 96, 10)
      .then((n) => {
        if (alive) setItems(n);
      })
      .catch((e) => {
        if (alive) setError(String(e));
      });
    return () => {
      alive = false;
    };
  }, [symbol]);

  return (
    <div className="news-panel">
      <h4>News · {symbol}</h4>
      {error &&
        (error.includes("keys are not set") ? (
          <p className="hint">Add your Alpaca API keys in Settings to see news here.</p>
        ) : (
          <p className="hint">News unavailable: {error}</p>
        ))}
      {items == null && !error && <p className="hint">Loading news…</p>}
      {items?.length === 0 && (
        <p className="hint">
          {symbol.startsWith("^")
            ? "News is available for individual stocks, not indexes."
            : "No recent headlines for this symbol."}
        </p>
      )}
      {items && items.length > 0 && (
        <ul className="news-list">
          {items.map((n, i) => (
            <li key={`${n.created_at}-${i}`}>
              <button
                className="news-headline"
                title={n.summary || n.headline}
                onClick={() => n.url && openUrl(n.url)}
              >
                {n.headline}
              </button>
              <span className="news-meta">
                {timeAgo(n.created_at)}
                {n.source ? ` · ${n.source}` : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
