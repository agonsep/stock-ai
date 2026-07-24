import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  getQuotes,
  loadHoldingsCache,
  loadRatingsCache,
  loadSettings,
  saveHoldingsCache,
  saveRatingsCache,
  saveSettings,
  searchSymbols,
} from "./api";
import { setAutopilotSettings } from "./autopilot";
import { scoreWatchlist } from "./ratings";
import type {
  AccountHoldings,
  HoldingsCache,
  Quote,
  RatingsCache,
  SearchResult,
  Settings,
} from "./types";
import WatchlistTable from "./components/WatchlistTable";
import DetailChart from "./components/DetailChart";
import MarketPulse from "./components/MarketPulse";
import NewsPanel from "./components/NewsPanel";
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

  // Keep the (view-independent) autopilot loop supplied with fresh settings.
  useEffect(() => {
    if (settings) setAutopilotSettings(settings);
  }, [settings]);

  // Holdings cache: loaded from disk at startup so Portfolio and the
  // Owned/Watching split work immediately; refreshed only on demand.
  const [holdings, setHoldings] = useState<HoldingsCache | null>(null);
  useEffect(() => {
    loadHoldingsCache().then(setHoldings).catch(console.error);
  }, []);

  const updateHoldings = useCallback((accounts: AccountHoldings[] | null) => {
    const cache = accounts ? { fetched_at: new Date().toISOString(), accounts } : null;
    setHoldings(cache);
    saveHoldingsCache(cache).catch(console.error);
  }, []);

  const ownedSymbols = useMemo(() => {
    const owned = new Set<string>();
    for (const account of holdings?.accounts ?? []) {
      for (const h of account.holdings) {
        if (h.units > 0) owned.add(h.symbol.toUpperCase());
      }
    }
    return owned;
  }, [holdings]);

  // AI ratings: cached on disk, refreshed only via the button (costs tokens).
  const [ratings, setRatings] = useState<RatingsCache | null>(null);
  const [scoring, setScoring] = useState<string | null>(null);
  const [ratingsError, setRatingsError] = useState<string | null>(null);
  useEffect(() => {
    loadRatingsCache().then(setRatings).catch(console.error);
  }, []);

  const scoreNow = async () => {
    if (!settings || scoring) return;
    setScoring("Starting…");
    setRatingsError(null);
    try {
      // Score the watchlist plus anything held, so the Portfolio tab is covered too.
      const symbols = Array.from(new Set([...settings.watchlist, ...ownedSymbols]));
      const cache = await scoreWatchlist(settings, symbols, setScoring);
      setRatings(cache);
      saveRatingsCache(cache).catch(console.error);
    } catch (e) {
      setRatingsError(String(e));
    } finally {
      setScoring(null);
    }
  };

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

  // Poll quotes for the watchlist plus held symbols (day change / sparkline on Portfolio).
  const watchlistKey = settings?.watchlist.join(",") ?? "";
  const ownedKey = useMemo(() => Array.from(ownedSymbols).sort().join(","), [ownedSymbols]);
  useEffect(() => {
    if (!settings) return;
    const symbols = Array.from(new Set([...settings.watchlist, ...ownedSymbols]));
    refreshQuotes(symbols);
    const id = window.setInterval(
      () => refreshQuotes(symbols),
      Math.max(5, settings.refresh_secs) * 1000
    );
    return () => window.clearInterval(id);
  }, [watchlistKey, ownedKey, settings?.refresh_secs, refreshQuotes]);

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
            <MarketPulse refreshSecs={settings.refresh_secs} />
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
                <div className="ratings-bar">
                  <button
                    onClick={scoreNow}
                    disabled={scoring !== null || !settings.agent.anthropic_api_key.trim()}
                    title={
                      settings.agent.anthropic_api_key.trim()
                        ? "Score each symbol bullish/bearish with Claude (one API call)"
                        : "Add an Anthropic API key in Settings first"
                    }
                  >
                    {scoring !== null ? "Scoring…" : "⟳ AI ratings"}
                  </button>
                  <span className="hint">
                    {scoring ??
                      (ratings
                        ? `As of ${new Date(ratings.generated_at).toLocaleString()}`
                        : "Not scored yet")}
                  </span>
                </div>
                {ratingsError && <div className="error-banner">{ratingsError}</div>}
                <WatchlistTable
                  symbols={settings.watchlist}
                  quotes={quotes}
                  owned={ownedSymbols}
                  ratings={ratings?.ratings ?? null}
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
            {selected && (
              <div className="panel">
                <NewsPanel symbol={selected} />
              </div>
            )}
          </>
        )}

        {view === "portfolio" && (
          <PortfolioView
            settings={settings}
            holdings={holdings}
            quotes={quotes}
            ratings={ratings?.ratings ?? null}
            onHoldingsChange={updateHoldings}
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
