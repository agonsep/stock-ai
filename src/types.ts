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
