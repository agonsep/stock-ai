import { useEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  changePct,
  fetchAllHoldings,
  fmtChange,
  fmtNum,
  fmtPrice,
  loadSettings,
  snaptradeLoginUrl,
  snaptradeOauthPoll,
  snaptradeOauthSignout,
  snaptradeOauthStart,
  snaptradeRegister,
} from "../api";
import type {
  AccountHoldings,
  DeviceAuth,
  HoldingsCache,
  Quote,
  Settings,
  StockRating,
} from "../types";
import Sparkline from "./Sparkline";
import StanceBadge from "./StanceBadge";

interface Props {
  settings: Settings;
  holdings: HoldingsCache | null;
  /** Live quotes keyed by uppercase symbol (watchlist + held symbols). */
  quotes: Record<string, Quote>;
  /** AI ratings keyed by uppercase symbol, or null before the first scoring. */
  ratings: Record<string, StockRating> | null;
  onHoldingsChange: (accounts: AccountHoldings[] | null) => void;
  onSettingsChange: (s: Settings) => void;
  onAddToWatchlist: (symbol: string) => void;
  onGoToSettings?: () => void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export default function PortfolioView({
  settings,
  holdings,
  quotes,
  ratings,
  onHoldingsChange,
  onSettingsChange,
  onAddToWatchlist,
}: Props) {
  const st = settings.snaptrade;
  const signedIn = st.oauth_access_token.trim() !== "";
  const hasCommercialKeys = st.consumer_key.trim() !== "";
  const registered = st.user_secret.trim() !== "";

  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const accounts = holdings?.accounts ?? null;
  const [device, setDevice] = useState<DeviceAuth | null>(null);
  const cancelled = useRef(false);

  useEffect(() => {
    cancelled.current = false;
    return () => {
      cancelled.current = true;
    };
  }, []);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  };

  const refresh = () =>
    run("refresh", async () => {
      onHoldingsChange(await fetchAllHoldings());
    });

  const signIn = () =>
    run("signin", async () => {
      const d = await snaptradeOauthStart();
      setDevice(d);
      await openUrl(d.verification_uri_complete);
      const deadline = Date.now() + d.expires_in * 1000;
      let interval = Math.max(3, d.interval);
      while (Date.now() < deadline && !cancelled.current) {
        await sleep(interval * 1000);
        const status = await snaptradeOauthPoll(d.device_code);
        if (status === "ok") {
          setDevice(null);
          const fresh = await loadSettings();
          onSettingsChange(fresh);
          onHoldingsChange(await fetchAllHoldings());
          return;
        }
        if (status === "slow_down") interval += 5;
      }
      setDevice(null);
      if (!cancelled.current) throw new Error("Sign-in timed out — try again.");
    });

  const signOut = () =>
    run("signout", async () => {
      await snaptradeOauthSignout();
      onHoldingsChange(null);
      onSettingsChange(await loadSettings());
    });

  // Legacy commercial-key actions
  const register = () =>
    run("register", async () => {
      const userId = st.user_id.trim() || `stock-ai-${crypto.randomUUID()}`;
      const res = await snaptradeRegister({ ...st, user_id: userId });
      onSettingsChange({
        ...settings,
        snaptrade: { ...st, user_id: res.userId ?? userId, user_secret: res.userSecret },
      });
    });

  const connect = () =>
    run("connect", async () => {
      const res = await snaptradeLoginUrl(st, "FIDELITY");
      const url = res.redirectURI;
      if (!url) throw new Error("SnapTrade did not return a portal URL");
      await openUrl(url);
    });

  if (!signedIn && accounts == null) {
    return (
      <div className="panel setup-panel">
        <h2>Connect your Fidelity account</h2>
        <p>
          Holdings come through <strong>SnapTrade</strong>, which provides the secure,
          read-only connection to Fidelity. Sign in below — your Fidelity login happens on
          SnapTrade's pages, never in this app, and no API keys need to be copied around.
        </p>
        {device ? (
          <div className="device-wait">
            <p>
              A browser window opened. If it asks for a code, enter:{" "}
              <span className="device-code">{device.user_code}</span>
            </p>
            <p className="hint">Waiting for you to approve in the browser…</p>
          </div>
        ) : (
          <div className="toolbar">
            <button className="primary" onClick={signIn} disabled={busy !== null}>
              {busy === "signin" ? "Waiting…" : "Sign in with SnapTrade"}
            </button>
          </div>
        )}
        {error && <div className="error-banner">{error}</div>}
        <p className="hint">
          No SnapTrade account yet? Create a free one at{" "}
          <a
            href="#"
            onClick={(e) => {
              e.preventDefault();
              openUrl("https://snaptrade.com");
            }}
          >
            snaptrade.com
          </a>{" "}
          and connect Fidelity there first.
        </p>
        {hasCommercialKeys && (
          <details className="commercial-tools">
            <summary className="hint">
              Using commercial (multi-user) API keys instead? Personal keys from an
              individual signup do NOT work here — sign in above instead.
            </summary>
            <div className="toolbar">
              <button onClick={refresh} disabled={busy !== null}>
                {busy === "refresh" ? "Loading…" : "Refresh via signed keys"}
              </button>
              <button onClick={connect} disabled={busy !== null}>
                {busy === "connect" ? "Opening portal…" : "Link Fidelity (commercial)"}
              </button>
              {!registered && (
                <button onClick={register} disabled={busy !== null}>
                  {busy === "register" ? "Registering…" : "Register user"}
                </button>
              )}
            </div>
          </details>
        )}
      </div>
    );
  }

  return (
    <div className="portfolio">
      <div className="toolbar">
        <button className="primary" onClick={refresh} disabled={busy !== null}>
          {busy === "refresh" ? "Loading…" : "Refresh holdings"}
        </button>
        <button
          onClick={() => openUrl("https://dashboard.snaptrade.com")}
          title="Connect or manage brokerages in your SnapTrade dashboard"
        >
          Manage connections
        </button>
        <button onClick={signOut} disabled={busy !== null}>
          Sign out of SnapTrade
        </button>
        {holdings && (
          <span className="hint">As of {new Date(holdings.fetched_at).toLocaleString()}</span>
        )}
      </div>
      {error && <div className="error-banner">{error}</div>}
      {accounts == null && !error && (
        <p className="hint">
          Click <em>Refresh holdings</em> to load your accounts. If Fidelity isn't connected
          yet, use <em>Manage connections</em> to link it in your SnapTrade dashboard first.
        </p>
      )}
      {accounts?.length === 0 && (
        <p className="hint">
          No linked accounts found — connect Fidelity via <em>Manage connections</em>, then
          refresh.
        </p>
      )}
      {accounts?.map((a) => {
        const dayTotal = a.holdings.reduce<number | null>((sum, h) => {
          const q = quotes[h.symbol.toUpperCase()];
          if (!q || q.price == null || q.prev_close == null) return sum;
          return (sum ?? 0) + (q.price - q.prev_close) * h.units;
        }, null);
        return (
          <div key={a.accountId} className="panel account-panel">
            <div className="account-header">
              <div>
                <div className="account-name">{a.accountName}</div>
                <div className="account-number">{a.accountNumber}</div>
              </div>
              <div className="account-total">
                <div className="big-price">{fmtPrice(a.totalValue, a.currency)}</div>
                {dayTotal != null && (
                  <div className={`day-total ${dayTotal >= 0 ? "up" : "down"}`}>
                    {fmtChange(dayTotal)} today
                  </div>
                )}
                {a.cash != null && <div className="hint">Cash: {fmtPrice(a.cash, a.currency)}</div>}
              </div>
            </div>
            <table className="watchlist holdings">
              <colgroup>
                <col />
                <col className="col-units" />
                <col className="col-price" />
                <col className="col-day" />
                <col className="col-open" />
                <col className="col-value" />
                <col className="col-spark" />
                <col className="col-ai" />
                <col className="col-act" />
              </colgroup>
              <thead>
                <tr>
                  <th>Symbol</th>
                  <th className="num">Units</th>
                  <th className="num">Price</th>
                  <th className="num">Day P/L</th>
                  <th className="num">Open P/L</th>
                  <th className="num">Value</th>
                  <th>Today</th>
                  <th>AI view</th>
                  <th aria-label="actions" />
                </tr>
              </thead>
              <tbody>
                {a.holdings.map((h, i) => {
                  const q = quotes[h.symbol.toUpperCase()];
                  const dayPct = q ? changePct(q.price, q.prev_close) : null;
                  const dayPnl =
                    q && q.price != null && q.prev_close != null
                      ? (q.price - q.prev_close) * h.units
                      : null;
                  const dayDir = dayPnl == null ? "" : dayPnl >= 0 ? "up" : "down";
                  return (
                    <tr key={`${h.symbol}-${i}`}>
                      <td>
                        <div className="sym">{h.symbol}</div>
                        <div className="sym-name">{h.description}</div>
                      </td>
                      <td className="num">{fmtNum(h.units, 4)}</td>
                      <td className="num">{fmtPrice(q?.price ?? h.price, h.currency)}</td>
                      <td className={`num ${dayDir}`}>
                        {fmtChange(dayPnl)}
                        {dayPct != null && <div className="sub-pct">{fmtChange(dayPct, "%")}</div>}
                      </td>
                      <td
                        className={`num ${h.openPnl == null ? "" : h.openPnl >= 0 ? "up" : "down"}`}
                      >
                        {h.openPnl != null ? fmtChange(h.openPnl) : "—"}
                      </td>
                      <td className="num price">{fmtPrice(h.value, h.currency)}</td>
                      <td className="spark-cell">
                        <Sparkline data={q?.sparkline ?? []} baseline={q?.prev_close} width={96} height={26} />
                      </td>
                      <td>
                        <StanceBadge rating={ratings?.[h.symbol.toUpperCase()]} />
                      </td>
                      <td className="row-actions">
                        {!settings.watchlist.includes(h.symbol.toUpperCase()) && (
                          <button
                            className="icon-btn"
                            title={`Add ${h.symbol} to watchlist`}
                            onClick={() => onAddToWatchlist(h.symbol)}
                          >
                            ＋
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {a.holdings.length === 0 && (
                  <tr>
                    <td colSpan={9} className="empty">
                      No positions in this account.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        );
      })}
    </div>
  );
}
