import { invoke } from "@tauri-apps/api/core";
import type {
  AccountHoldings,
  History,
  Holding,
  Quote,
  SearchResult,
  Settings,
  SnapTradeSettings,
} from "./types";

export const getQuotes = (symbols: string[]) =>
  invoke<Quote[]>("get_quotes", { symbols });

export const getHistory = (symbol: string, range: string, interval: string) =>
  invoke<History>("get_history", { symbol, range, interval });

export const searchSymbols = (query: string) =>
  invoke<SearchResult[]>("search_symbols", { query });

export const loadSettings = () => invoke<Settings>("load_settings");

export const saveSettings = (settings: Settings) =>
  invoke<void>("save_settings", { settings });

export const loadHoldingsCache = () =>
  invoke<import("./types").HoldingsCache | null>("load_holdings_cache");

export const saveHoldingsCache = (cache: import("./types").HoldingsCache | null) =>
  invoke<void>("save_holdings_cache", { cache });

export const loadRatingsCache = () =>
  invoke<import("./types").RatingsCache | null>("load_ratings_cache");

export const saveRatingsCache = (cache: import("./types").RatingsCache | null) =>
  invoke<void>("save_ratings_cache", { cache });

// ---- Alpaca (credentials + guardrails are read from settings inside Rust) ----

export const alpacaAccount = () =>
  invoke<import("./types").AlpacaAccount>("alpaca_account");

export const alpacaPositions = () =>
  invoke<import("./types").AlpacaPosition[]>("alpaca_positions");

export const alpacaOpenOrders = () =>
  invoke<import("./types").AlpacaOrder[]>("alpaca_open_orders");

export const alpacaSubmitOrder = (order: import("./types").OrderRequest) =>
  invoke<import("./types").AlpacaOrder>("alpaca_submit_order", { order });

export const alpacaCancelOrder = (orderId: string) =>
  invoke<void>("alpaca_cancel_order", { orderId });

export const alpacaClock = () => invoke<{ is_open: boolean }>("alpaca_clock");

export const alpacaNews = (symbols: string[], hoursBack?: number, limit?: number) =>
  invoke<import("./types").NewsItem[]>("alpaca_news", {
    symbols,
    hoursBack: hoursBack ?? null,
    limit: limit ?? null,
  });

// ---- Autopilot (all guardrails enforced inside Rust) ----

export const autoStatus = () => invoke<import("./types").AutoStatus>("auto_status");

export const journalRead = (limit?: number) =>
  invoke<import("./types").JournalEntry[]>("journal_read", { limit: limit ?? null });

export const journalAppendCycle = (
  summary: string,
  tradesSubmitted: number,
  error?: string,
) =>
  invoke<void>("journal_append_cycle", {
    summary,
    tradesSubmitted,
    error: error ?? null,
  });

export const alpacaSubmitAutoOrder = (
  order: import("./types").OrderRequest,
  reasoning: string,
) => invoke<import("./types").AlpacaOrder>("alpaca_submit_auto_order", { order, reasoning });

// ---- SnapTrade ----

const creds = (s: SnapTradeSettings) => ({
  clientId: s.client_id,
  consumerKey: s.consumer_key,
  userId: s.user_id,
  userSecret: s.user_secret,
});

export const snaptradeRegister = (s: SnapTradeSettings) =>
  invoke<{ userId: string; userSecret: string }>("snaptrade_register", {
    clientId: s.client_id,
    consumerKey: s.consumer_key,
    userId: s.user_id,
  });

export const snaptradeLoginUrl = (s: SnapTradeSettings, broker?: string) =>
  invoke<{ redirectURI?: string }>("snaptrade_login_url", {
    ...creds(s),
    broker: broker ?? null,
  });

// OAuth device flow (personal accounts — no manual keys needed)
export const snaptradeOauthStart = () =>
  invoke<import("./types").DeviceAuth>("snaptrade_oauth_start");

export const snaptradeOauthPoll = (deviceCode: string) =>
  invoke<"ok" | "pending" | "slow_down">("snaptrade_oauth_poll", { deviceCode });

export const snaptradeOauthSignout = () => invoke<void>("snaptrade_oauth_signout");

interface RawAccount {
  id: string;
  name?: string;
  number?: string;
  institution_name?: string;
}

/** Fetch all accounts, then holdings for each, flattened into a friendly shape.
 *  Auth (OAuth bearer or signed) is resolved inside the Rust backend. */
export async function fetchAllHoldings(): Promise<AccountHoldings[]> {
  const accounts = await invoke<RawAccount[]>("snaptrade_accounts");
  const out: AccountHoldings[] = [];
  for (const acct of accounts) {
    const h = await invoke<any>("snaptrade_holdings", {
      accountId: acct.id,
    });
    const positions: any[] = h?.positions ?? [];
    const holdings: Holding[] = positions.map((p) => {
      const sym = p?.symbol?.symbol ?? {};
      const ticker: string = sym?.symbol ?? sym?.raw_symbol ?? "?";
      const price: number | null = p?.price ?? null;
      const units: number = p?.units ?? p?.fractional_units ?? 0;
      return {
        symbol: ticker,
        description: sym?.description ?? "",
        units,
        price,
        value: price != null ? price * units : null,
        openPnl: p?.open_pnl ?? null,
        currency: sym?.currency?.code ?? "USD",
      };
    });
    out.push({
      accountId: acct.id,
      accountName:
        h?.account?.name ?? acct.name ?? acct.institution_name ?? "Account",
      accountNumber: h?.account?.number ?? acct.number ?? "",
      totalValue: h?.total_value?.value ?? null,
      currency: h?.total_value?.currency ?? "USD",
      cash: h?.balances?.[0]?.cash ?? null,
      holdings,
    });
  }
  return out;
}

// ---- formatting helpers ----

export const fmtPrice = (v: number | null | undefined, currency = "USD") => {
  if (v == null || Number.isNaN(v)) return "—";
  const digits = Math.abs(v) >= 1000 ? 2 : Math.abs(v) >= 1 ? 2 : 4;
  try {
    return v.toLocaleString(undefined, {
      style: "currency",
      currency,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
  } catch {
    return v.toFixed(digits);
  }
};

export const fmtNum = (v: number | null | undefined, digits = 2) =>
  v == null || Number.isNaN(v) ? "—" : v.toLocaleString(undefined, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });

export const changePct = (price: number | null, prev: number | null): number | null =>
  price != null && prev != null && prev !== 0 ? ((price - prev) / prev) * 100 : null;

export const fmtChange = (v: number | null, suffix = "") =>
  v == null ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(2)}${suffix}`;
