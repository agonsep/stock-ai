# Stock AI

A Windows desktop app (Tauri 2 + React + TypeScript) for monitoring the stock
market — a live watchlist with trend sparklines and interactive charts, plus an
optional connection to your Fidelity account via SnapTrade.

## Features

- **Watchlist** — searchable (stocks, ETFs, indexes), with live price, change,
  % change, and an intraday sparkline per row. Quotes auto-refresh (interval
  configurable in Settings, default 20 s).
- **Charts** — TradingView-style interactive chart (lightweight-charts) with
  1D / 5D / 1M / 6M / YTD / 1Y / 5Y / Max ranges, crosshair, and a
  previous-close reference line on intraday views.
- **Portfolio** — link your Fidelity account through SnapTrade and view
  per-account holdings, values, and open P/L. One click adds a holding to the
  watchlist.
- **Trading agent** — a Claude-powered agent (Anthropic SDK tool runner) that
  reads your watchlist quotes and Alpaca account, and *proposes* trades. Every
  order requires manual approval in the UI, and a per-order dollar cap is
  enforced in the Rust backend regardless of what the agent or UI does.
  Fidelity cannot execute third-party orders, so trading goes through Alpaca
  (paper mode by default).

Market data comes from Yahoo Finance's public chart API (unofficial, slightly
delayed — fine for personal monitoring, not for trading decisions).

## Running

```powershell
npm install
npm run tauri dev      # development
npm run tauri build    # produce an installer (src-tauri/target/release/bundle)
```

Requires Rust (MSVC toolchain), Node 18+, and WebView2 (preinstalled on Win 11).

## Connecting Fidelity (SnapTrade)

Fidelity has no public API, so the app uses [SnapTrade](https://snaptrade.com)
as the brokerage-connection layer. Your Fidelity credentials are entered only on
SnapTrade's hosted portal — never in this app.

1. Sign up at snaptrade.com and get a **Client ID** and **Consumer Key**.
2. Paste them into **Settings** in the app (stored locally in
   `%APPDATA%\com.agonsep.stockai\settings.json`).
3. Go to **Portfolio** → *Register with SnapTrade* (one time) → *Link Fidelity*
   (opens the SnapTrade portal in your browser).
4. Back in the app, click *Refresh holdings*.

## Trading agent setup

1. Create a free [Alpaca](https://alpaca.markets) account and generate **paper
   trading** API keys.
2. Get an Anthropic API key from [platform.claude.com](https://platform.claude.com).
3. Paste both in **Settings**, set the per-order dollar cap, then use the
   **Trading** tab: ask the agent for analysis, review its proposals, and
   approve or reject each one.

Safety model: the agent's only trade tool is `propose_order` (records a
proposal). Submission happens in `src-tauri/src/alpaca.rs`, which reads
credentials and the dollar cap from disk itself and re-validates every order —
the model has no code path to place an order.

## Layout

- `src-tauri/src/yahoo.rs` — Yahoo Finance quotes / history / symbol search
- `src-tauri/src/snaptrade.rs` — signed SnapTrade REST client
- `src-tauri/src/alpaca.rs` — Alpaca trading client + in-code guardrails
- `src-tauri/src/storage.rs` — settings persistence (app-data JSON)
- `src/agent.ts` — Claude tool-runner agent (quotes/portfolio tools, propose-only)
- `src/App.tsx` — shell, watchlist state, quote polling
- `src/components/` — watchlist, sparkline, chart, portfolio, trading, settings
