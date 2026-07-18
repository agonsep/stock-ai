import { useCallback, useEffect, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  alpacaAccount,
  alpacaCancelOrder,
  alpacaOpenOrders,
  alpacaPositions,
  alpacaSubmitOrder,
  fmtChange,
  fmtNum,
  fmtPrice,
} from "../api";
import { runAgent } from "../agent";
import type {
  AlpacaAccount,
  AlpacaOrder,
  AlpacaPosition,
  Settings,
  TradeProposal,
} from "../types";

interface Props {
  settings: Settings;
  onGoToSettings: () => void;
}

const num = (s: string | null | undefined) => (s == null ? null : parseFloat(s));

export default function TradingView({ settings, onGoToSettings }: Props) {
  const hasAlpaca =
    settings.alpaca.api_key.trim() !== "" && settings.alpaca.api_secret.trim() !== "";
  const hasAnthropic = settings.agent.anthropic_api_key.trim() !== "";

  const [account, setAccount] = useState<AlpacaAccount | null>(null);
  const [positions, setPositions] = useState<AlpacaPosition[]>([]);
  const [orders, setOrders] = useState<AlpacaOrder[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [instruction, setInstruction] = useState("");
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [agentText, setAgentText] = useState<string | null>(null);
  const [agentError, setAgentError] = useState<string | null>(null);
  const [proposals, setProposals] = useState<TradeProposal[]>([]);

  const refresh = useCallback(async () => {
    if (!hasAlpaca) return;
    try {
      setLoadError(null);
      const [a, p, o] = await Promise.all([
        alpacaAccount(),
        alpacaPositions(),
        alpacaOpenOrders(),
      ]);
      setAccount(a);
      setPositions(p);
      setOrders(o);
    } catch (e) {
      setLoadError(String(e));
    }
  }, [hasAlpaca]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const run = async () => {
    if (!instruction.trim() || running) return;
    setRunning(true);
    setAgentText(null);
    setAgentError(null);
    setProgress("Thinking…");
    try {
      const result = await runAgent(instruction.trim(), settings, setProgress);
      setAgentText(result.text);
      setProposals((prev) => [...result.proposals, ...prev.filter((p) => p.status !== "pending")]);
    } catch (e) {
      setAgentError(String(e));
    } finally {
      setRunning(false);
      setProgress(null);
    }
  };

  const decide = async (id: string, approve: boolean) => {
    const p = proposals.find((x) => x.id === id);
    if (!p || p.status !== "pending") return;
    if (!approve) {
      setProposals((prev) =>
        prev.map((x) => (x.id === id ? { ...x, status: "rejected" } : x)),
      );
      return;
    }
    try {
      const order = await alpacaSubmitOrder({
        symbol: p.symbol,
        side: p.side,
        order_type: p.order_type,
        qty: p.qty,
        notional: p.notional,
        limit_price: p.limit_price,
      });
      setProposals((prev) =>
        prev.map((x) =>
          x.id === id
            ? { ...x, status: "submitted", result: `Order ${order.status} (${order.id.slice(0, 8)}…)` }
            : x,
        ),
      );
      refresh();
    } catch (e) {
      setProposals((prev) =>
        prev.map((x) => (x.id === id ? { ...x, status: "error", result: String(e) } : x)),
      );
    }
  };

  if (!hasAlpaca || !hasAnthropic) {
    return (
      <div className="panel setup-panel">
        <h2>Set up the trading agent</h2>
        <p>
          The agent watches your watchlist and Alpaca portfolio, and <em>proposes</em> trades
          that you approve or reject — it can never place an order on its own, and a hard
          per-order dollar cap is enforced in the app itself.
        </p>
        <ol>
          {!hasAlpaca && (
            <li>
              Create a free{" "}
              <a
                href="#"
                onClick={(e) => {
                  e.preventDefault();
                  openUrl("https://alpaca.markets");
                }}
              >
                Alpaca
              </a>{" "}
              account and generate <strong>paper trading</strong> API keys.
            </li>
          )}
          {!hasAnthropic && (
            <li>
              Get an Anthropic API key from{" "}
              <a
                href="#"
                onClick={(e) => {
                  e.preventDefault();
                  openUrl("https://platform.claude.com");
                }}
              >
                platform.claude.com
              </a>
              .
            </li>
          )}
          <li>Paste the keys in Settings, then come back here.</li>
        </ol>
        <button className="primary" onClick={onGoToSettings}>
          Open Settings
        </button>
      </div>
    );
  }

  const eq = num(account?.equity);
  const cash = num(account?.cash);
  const bp = num(account?.buying_power);

  return (
    <div className="trading">
      <div className="panel account-bar">
        <div className="account-stat">
          <span className="stat-label">
            Alpaca {settings.alpaca.paper ? "· PAPER" : "· LIVE"}
          </span>
          <span className="stat-value">{account ? account.status : "…"}</span>
        </div>
        <div className="account-stat">
          <span className="stat-label">Equity</span>
          <span className="stat-value">{fmtPrice(eq)}</span>
        </div>
        <div className="account-stat">
          <span className="stat-label">Cash</span>
          <span className="stat-value">{fmtPrice(cash)}</span>
        </div>
        <div className="account-stat">
          <span className="stat-label">Buying power</span>
          <span className="stat-value">{fmtPrice(bp)}</span>
        </div>
        <button onClick={refresh}>Refresh</button>
      </div>
      {loadError && <div className="error-banner">{loadError}</div>}

      <div className="panel agent-panel">
        <h3>Agent</h3>
        <p className="hint">
          Ask for analysis or trade ideas. Every proposed order requires your approval, and
          orders over {fmtPrice(settings.agent.max_order_usd)} are blocked by the app.
        </p>
        <textarea
          rows={3}
          placeholder='e.g. "Look at my watchlist and positions. Anything worth trimming or adding? Propose small orders."'
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          disabled={running}
        />
        <div className="toolbar">
          <button className="primary" onClick={run} disabled={running || !instruction.trim()}>
            {running ? "Running…" : "Run agent"}
          </button>
          {progress && <span className="hint">{progress}</span>}
        </div>
        {agentError && <div className="error-banner">{agentError}</div>}
        {agentText && (
          <div className="agent-answer">
            <Markdown remarkPlugins={[remarkGfm]}>{agentText}</Markdown>
          </div>
        )}
      </div>

      {proposals.length > 0 && (
        <div className="panel">
          <h3>Trade proposals</h3>
          {proposals.map((p) => (
            <div key={p.id} className={`proposal ${p.status}`}>
              <div className="proposal-main">
                <span className={`side-badge ${p.side}`}>{p.side.toUpperCase()}</span>
                <span className="sym">{p.symbol}</span>
                <span>
                  {p.notional != null
                    ? fmtPrice(p.notional)
                    : `${fmtNum(p.qty, 4)} sh`}{" "}
                  · {p.order_type}
                  {p.limit_price != null ? ` @ ${fmtPrice(p.limit_price)}` : ""}
                </span>
                <span className={`proposal-status ${p.status}`}>{p.status}</span>
              </div>
              <div className="proposal-reason">{p.reasoning}</div>
              {p.result && <div className="proposal-result">{p.result}</div>}
              {p.status === "pending" && (
                <div className="toolbar">
                  <button className="primary" onClick={() => decide(p.id, true)}>
                    Approve
                  </button>
                  <button onClick={() => decide(p.id, false)}>Reject</button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="panel">
        <h3>Positions</h3>
        <table className="watchlist">
          <thead>
            <tr>
              <th>Symbol</th>
              <th className="num">Qty</th>
              <th className="num">Avg entry</th>
              <th className="num">Price</th>
              <th className="num">Value</th>
              <th className="num">Unrealized P/L</th>
            </tr>
          </thead>
          <tbody>
            {positions.map((p) => {
              const pl = num(p.unrealized_pl);
              const plpc = num(p.unrealized_plpc);
              const dir = pl == null ? "" : pl >= 0 ? "up" : "down";
              return (
                <tr key={p.symbol}>
                  <td className="sym">{p.symbol}</td>
                  <td className="num">{fmtNum(num(p.qty), 4)}</td>
                  <td className="num">{fmtPrice(num(p.avg_entry_price))}</td>
                  <td className="num">{fmtPrice(num(p.current_price))}</td>
                  <td className="num price">{fmtPrice(num(p.market_value))}</td>
                  <td className={`num ${dir}`}>
                    {fmtChange(pl)} ({fmtChange(plpc != null ? plpc * 100 : null, "%")})
                  </td>
                </tr>
              );
            })}
            {positions.length === 0 && (
              <tr>
                <td colSpan={6} className="empty">
                  No positions yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {orders.length > 0 && (
        <div className="panel">
          <h3>Open orders</h3>
          <table className="watchlist">
            <thead>
              <tr>
                <th>Symbol</th>
                <th>Side</th>
                <th>Type</th>
                <th className="num">Size</th>
                <th>Status</th>
                <th aria-label="actions" />
              </tr>
            </thead>
            <tbody>
              {orders.map((o) => (
                <tr key={o.id}>
                  <td className="sym">{o.symbol}</td>
                  <td>{o.side}</td>
                  <td>
                    {o.type}
                    {o.limit_price ? ` @ ${fmtPrice(num(o.limit_price))}` : ""}
                  </td>
                  <td className="num">
                    {o.notional ? fmtPrice(num(o.notional)) : `${o.qty} sh`}
                  </td>
                  <td>{o.status}</td>
                  <td className="row-actions">
                    <button
                      className="icon-btn"
                      title="Cancel order"
                      onClick={() => alpacaCancelOrder(o.id).then(refresh)}
                    >
                      ✕
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
