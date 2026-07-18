import { useCallback, useEffect, useRef, useState } from "react";
import { getQuotes, loadSettings, saveSettings, searchSymbols } from "./api";
import type { Quote, SearchResult, Settings } from "./types";
import WatchlistTable from "./components/WatchlistTable";
import DetailChart from "./components/DetailChart";
import PortfolioView from "./components/PortfolioView";
import TradingView from "./components/TradingView";
import SettingsView from "./components/SettingsView";
import "./App.css";

type View = "watchlist" | "portfolio" | "trading" | "settings";

export default function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [quotes, setQuotes] = useState<Record<string, Quote>>({});
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState<View>("watchlist");
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

  // search box state
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const searchTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    loadSettings().then((s) => {
      setSettings(s);
      if (s.watchlist.length > 0) setSelected(s.watchlist[0]);
    });
  }, []);

  const persist = useCallback((s: Settings) => {
    setSettings(s);
    saveSettings(s).catch(console.error);
  }, []);

  const refreshQuotes = useCallback(async (symbols: string[]) => {
    if (symbols.length === 0) return;
    try {
      const qs = await getQuotes(symbols);
      setQuotes((prev) => {
        const next = { ...prev };
        for (const q of qs) next[q.symbol] = q;
        return next;
      });
      setLastUpdated(new Date());
    } catch (e) {
      console.error(e);
    }
  }, []);

  // Poll quotes for the watchlist.
  const watchlistKey = settings?.watchlist.join(",") ?? "";
  useEffect(() => {
    if (!settings) return;
    const symbols = settings.watchlist;
    refreshQuotes(symbols);
    const id = window.setInterval(
      () => refreshQuotes(symbols),
      Math.max(5, settings.refresh_secs) * 1000
    );
    return () => window.clearInterval(id);
  }, [watchlistKey, settings?.refresh_secs, refreshQuotes]);

  // Debounced symbol search.
  useEffect(() => {
    window.clearTimeout(searchTimer.current);
    if (query.trim().length < 1) {
      setResults([]);
      return;
    }
    searchTimer.current = window.setTimeout(() => {
      searchSymbols(query.trim()).then(setResults).catch(console.error);
    }, 250);
    return () => window.clearTimeout(searchTimer.current);
  }, [query]);

  if (!settings) return <div className="loading">Loading…</div>;

  const addSymbol = (symbol: string) => {
    const sym = symbol.toUpperCase();
    if (!settings.watchlist.includes(sym)) {
      persist({ ...settings, watchlist: [...settings.watchlist, sym] });
    }
    setSelected(sym);
    setQuery("");
    setResults([]);
    setView("watchlist");
  };

  const removeSymbol = (symbol: string) => {
    const watchlist = settings.watchlist.filter((s) => s !== symbol);
    persist({ ...settings, watchlist });
    if (selected === symbol) setSelected(watchlist[0] ?? null);
  };

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="logo">
          <span className="logo-mark">◭</span> Stock AI
        </div>
        <nav>
          <button
            className={view === "watchlist" ? "active" : ""}
            onClick={() => setView("watchlist")}
          >
            Watchlist
          </button>
          <button
            className={view === "portfolio" ? "active" : ""}
            onClick={() => setView("portfolio")}
          >
            Portfolio
          </button>
          <button
            className={view === "trading" ? "active" : ""}
            onClick={() => setView("trading")}
          >
            Trading
          </button>
          <button
            className={view === "settings" ? "active" : ""}
            onClick={() => setView("settings")}
          >
            Settings
          </button>
        </nav>
        <div className="sidebar-footer">
          {lastUpdated && (
            <span>
              Updated{" "}
              {lastUpdated.toLocaleTimeString(undefined, {
                hour: "2-digit",
                minute: "2-digit",
                second: "2-digit",
              })}
            </span>
          )}
        </div>
      </aside>

      <main className="main">
        {view === "watchlist" && (
          <>
            <div className="search-wrap">
              <input
                className="search"
                placeholder="Search stocks, ETFs, indexes… (e.g. AAPL, S&P 500)"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && query.trim()) {
                    addSymbol(results[0]?.symbol ?? query.trim());
                  }
                  if (e.key === "Escape") {
                    setQuery("");
                    setResults([]);
                  }
                }}
              />
              {results.length > 0 && (
                <ul className="search-results">
                  {results.map((r) => (
                    <li key={r.symbol}>
                      <button onClick={() => addSymbol(r.symbol)}>
                        <span className="sym">{r.symbol}</span>
                        <span className="search-name">{r.name}</span>
                        <span className="search-exch">
                          {r.exchange} · {r.kind}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="watchlist-layout">
              <div className="panel list-panel">
                <WatchlistTable
                  symbols={settings.watchlist}
                  quotes={quotes}
                  selected={selected}
                  onSelect={setSelected}
                  onRemove={removeSymbol}
                />
              </div>
              <div className="panel chart-panel">
                {selected ? (
                  <DetailChart symbol={selected} quote={quotes[selected]} />
                ) : (
                  <div className="empty">Select a stock to see its chart.</div>
                )}
              </div>
            </div>
          </>
        )}

        {view === "portfolio" && (
          <PortfolioView
            settings={settings}
            onSettingsChange={persist}
            onAddToWatchlist={addSymbol}
            onGoToSettings={() => setView("settings")}
          />
        )}

        {view === "trading" && (
          <TradingView settings={settings} onGoToSettings={() => setView("settings")} />
        )}

        {view === "settings" && <SettingsView settings={settings} onSave={persist} />}
      </main>
    </div>
  );
}
