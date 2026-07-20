export interface Quote {
  symbol: string;
  name: string | null;
  price: number | null;
  prev_close: number | null;
  currency: string | null;
  market_state: string | null;
  sparkline: number[];
}

export interface Candle {
  time: number;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  volume: number | null;
}

export interface History {
  symbol: string;
  prev_close: number | null;
  candles: Candle[];
}

export interface SearchResult {
  symbol: string;
  name: string;
  exchange: string;
  kind: string;
}

export interface SnapTradeSettings {
  client_id: string;
  consumer_key: string;
  user_id: string;
  user_secret: string;
  oauth_client_id: string;
  oauth_access_token: string;
  oauth_refresh_token: string;
}

export interface DeviceAuth {
  verification_uri_complete: string;
  user_code: string;
  device_code: string;
  interval: number;
  expires_in: number;
}

export interface AlpacaSettings {
  api_key: string;
  api_secret: string;
  paper: boolean;
}

export interface AgentSettings {
  anthropic_api_key: string;
  model: string;
  max_order_usd: number;
  auto_interval_mins: number;
  auto_max_trades_per_day: number;
  auto_max_daily_notional_usd: number;
  auto_max_position_pct: number;
  auto_max_daily_loss_pct: number;
}

export interface Settings {
  watchlist: string[];
  refresh_secs: number;
  snaptrade: SnapTradeSettings;
  alpaca: AlpacaSettings;
  agent: AgentSettings;
}

// ---- Trading ----

export interface OrderRequest {
  symbol: string;
  side: "buy" | "sell";
  order_type: "market" | "limit";
  qty?: number;
  notional?: number;
  limit_price?: number;
}

export interface TradeProposal extends OrderRequest {
  id: string;
  reasoning: string;
  status: "pending" | "submitted" | "rejected" | "error";
  result?: string;
}

export interface AlpacaAccount {
  equity: string;
  cash: string;
  buying_power: string;
  portfolio_value: string;
  status: string;
}

export interface AlpacaPosition {
  symbol: string;
  qty: string;
  avg_entry_price: string;
  current_price: string;
  market_value: string;
  unrealized_pl: string;
  unrealized_plpc: string;
  side: string;
}

export interface AlpacaOrder {
  id: string;
  symbol: string;
  side: string;
  type: string;
  qty: string | null;
  notional: string | null;
  limit_price: string | null;
  status: string;
  submitted_at: string;
}

// ---- Autopilot ----

export interface NewsItem {
  headline: string;
  summary: string;
  symbols: string[] | null;
  source: string;
  created_at: string;
  url: string;
}

export type JournalEntry =
  | {
      kind: "cycle";
      ts: string;
      day: string;
      summary: string;
      trades_submitted: number;
      error: string | null;
    }
  | {
      kind: "trade";
      ts: string;
      day: string;
      symbol: string;
      side: string;
      order_type: string;
      qty: number | null;
      notional: number | null;
      limit_price: number | null;
      est_value: number;
      reasoning: string;
      order_id: string;
      order_status: string;
    };

export interface AutoStatus {
  paper: boolean;
  market_open: boolean;
  next_open: string | null;
  next_close: string | null;
  equity: number | null;
  last_equity: number | null;
  drawdown_pct: number;
  trades_today: number;
  notional_today: number;
  halt_reason: string | null;
}

/** Loosely-typed SnapTrade holdings — the API returns a rich nested object. */
export interface Holding {
  symbol: string;
  description: string;
  units: number;
  price: number | null;
  value: number | null;
  openPnl: number | null;
  currency: string;
}

export interface AccountHoldings {
  accountId: string;
  accountName: string;
  accountNumber: string;
  totalValue: number | null;
  currency: string;
  cash: number | null;
  holdings: Holding[];
}

/** Last fetched holdings, persisted locally so the Portfolio view (and the
 *  Owned/Watching split) work without hitting SnapTrade on every launch. */
export interface HoldingsCache {
  fetched_at: string;
  accounts: AccountHoldings[];
}

/** One AI directional read on a stock (short horizon, ~1–2 weeks). */
export interface StockRating {
  symbol: string;
  stance: "bullish" | "bearish" | "neutral";
  confidence: "low" | "medium" | "high";
  rationale: string;
}

/** AI watchlist ratings, persisted locally; refreshed only on demand. */
export interface RatingsCache {
  generated_at: string;
  ratings: Record<string, StockRating>;
}
