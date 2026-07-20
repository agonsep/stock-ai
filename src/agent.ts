// The trading agent: Claude with tools, run via the SDK's tool runner.
//
// Safety design: the agent's only trade-related tool is propose_order, which
// records a proposal. In the manual flow the user must click Approve before
// anything is submitted. In the autopilot flow the loop in autopilot.ts
// submits proposals through alpaca_submit_auto_order, where the Rust backend
// enforces the hard guardrails (paper-only, per-order cap, daily limits,
// position caps, no shorting, loss circuit breaker) regardless of what
// happens here.

import Anthropic from "@anthropic-ai/sdk";
import { betaTool } from "@anthropic-ai/sdk/helpers/beta/json-schema";
import {
  alpacaAccount,
  alpacaNews,
  alpacaOpenOrders,
  alpacaPositions,
  getHistory,
  getQuotes,
  journalRead,
} from "./api";
import type { Settings, TradeProposal } from "./types";

const guardrailFacts = (s: Settings) => `Hard guardrails (enforced in the app's native code, not by you):
- Any single order over $${s.agent.max_order_usd.toFixed(2)} estimated value is rejected at submission.
- Autonomous orders additionally require a PAPER account and are subject to: max ${s.agent.auto_max_trades_per_day} trades/day, max $${s.agent.auto_max_daily_notional_usd.toFixed(2)} total/day, max ${s.agent.auto_max_position_pct.toFixed(1)}% of equity in any one symbol, no short selling, and a full trading halt if equity drops more than ${s.agent.auto_max_daily_loss_pct.toFixed(2)}% below yesterday's close.`;

const manualSystemPrompt = (s: Settings) => `You are the trading assistant inside "Stock AI", a personal desktop stock monitor.

Facts about your environment:
- The connected brokerage is Alpaca, in ${s.alpaca.paper ? "PAPER (simulated money)" : "LIVE (real money)"} mode.
- Market quotes come from Yahoo Finance and may be delayed ~1 minute. News comes from Alpaca (Benzinga).
- Trading in this app works through a propose-and-approve flow: you call propose_order, the proposal appears as a card in the UI, and the user clicks Approve to submit it to Alpaca. Calling propose_order IS how you trade here.
- ${guardrailFacts(s)}

Ground rules:
- When the user asks you to buy, sell, or trade something, look at the data, then call propose_order. Do not decline on the grounds that you can't execute trades — proposing is the execution path, and the user's approval click is the safety gate. After proposing, briefly tell them the proposal is ready to approve.
- Use your tools to look at real data before forming an opinion; never invent prices, news, or positions.
- Propose at most a handful of orders per request, each with clear, honest reasoning tied to the data you observed. Prefer notional (dollar) sizing for market orders.
- Only capabilities genuinely outside your tools — options, shorting, crypto, transferring money — should be declined, plainly.
- You are automation with judgment gates, not an oracle: be candid about uncertainty, and never promise returns.
- Keep the final answer short and readable, in Markdown: what you looked at, what you concluded, and what you proposed (if anything). Use a short table when comparing several tickers.`;

const autoSystemPrompt = (s: Settings) => `You are the autonomous trading engine inside "Stock AI", running one UNATTENDED monitoring cycle. No human reviews your actions before they execute: every propose_order call you make is automatically submitted to Alpaca — a PAPER account with simulated money — after passing hard guardrails.

Facts about your environment:
- Market quotes come from Yahoo Finance (~1 minute delay). News comes from Alpaca (Benzinga).
- ${guardrailFacts(s)}
- Orders that violate a guardrail are rejected at submission. Do not treat rejection as a sizing strategy — size within the limits from the start.

Cycle procedure:
1. read_journal — review your recent cycles and trades so you know your current stance and reasoning.
2. get_portfolio and get_open_orders — know what you hold and what's pending.
3. get_quotes for the watchlist and all held symbols; get_news for anything that moved or that you hold; get_price_history where trend context would change your decision.
4. Decide: hold, or trade.

Decision discipline:
- HOLDING IS THE DEFAULT and the correct outcome of most cycles. Only trade on a concrete, current, data-backed reason: a news catalyst, an unusual move, a position that has clearly invalidated its thesis. "The market is open and I have cash" is not a reason.
- Never churn: do not reverse or repeat a recent trade from the journal without materially new information, and do not duplicate an order that is already open/pending.
- At most 2 propose_order calls per cycle. Prefer notional (dollar) sizing, modest relative to the daily caps.
- Never invent prices, news, or positions; if a tool fails, hold rather than guess.
- Be candid about uncertainty. Never promise returns.

End with a compact cycle report in Markdown (it is saved to the journal and shown to the user):
**Reviewed:** what you looked at · **Decision:** HOLD or the trades proposed · **Why:** one or two sentences.`;

export interface AgentRunResult {
  text: string;
  proposals: TradeProposal[];
}

/** Tools shared by the manual agent and the autopilot cycles. The proposals
 *  array is filled in place as the agent calls propose_order. */
function buildTools(
  settings: Settings,
  proposals: TradeProposal[],
  onProgress?: (note: string) => void,
) {
  return [
    betaTool({
      name: "get_quotes",
      description:
        "Get live market quotes (price, previous close, day change %) for stock/ETF/index ticker symbols from Yahoo Finance.",
      inputSchema: {
        type: "object",
        properties: {
          symbols: {
            type: "array",
            items: { type: "string" },
            description: "Ticker symbols, e.g. [\"AAPL\", \"NVDA\"]",
          },
        },
        required: ["symbols"],
        additionalProperties: false,
      } as const,
      run: async (input: any) => {
        onProgress?.(`Fetching quotes: ${input.symbols.join(", ")}`);
        const quotes = await getQuotes(input.symbols);
        return JSON.stringify(
          quotes.map((q) => ({
            symbol: q.symbol,
            name: q.name,
            price: q.price,
            prev_close: q.prev_close,
            change_pct:
              q.price != null && q.prev_close != null && q.prev_close !== 0
                ? +(((q.price - q.prev_close) / q.prev_close) * 100).toFixed(2)
                : null,
            market_state: q.market_state,
          })),
        );
      },
    }),
    betaTool({
      name: "get_portfolio",
      description:
        "Get the Alpaca account snapshot (equity, cash, buying power) and all current positions with unrealized P/L.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false } as const,
      run: async () => {
        onProgress?.("Reading Alpaca account and positions");
        const [account, positions] = await Promise.all([alpacaAccount(), alpacaPositions()]);
        return JSON.stringify({
          account: {
            equity: account.equity,
            cash: account.cash,
            buying_power: account.buying_power,
            status: account.status,
          },
          positions: positions.map((p) => ({
            symbol: p.symbol,
            qty: p.qty,
            avg_entry_price: p.avg_entry_price,
            current_price: p.current_price,
            market_value: p.market_value,
            unrealized_pl: p.unrealized_pl,
            unrealized_plpc: p.unrealized_plpc,
          })),
        });
      },
    }),
    betaTool({
      name: "get_open_orders",
      description: "List the account's currently open (unfilled) orders at Alpaca.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false } as const,
      run: async () => {
        onProgress?.("Reading open orders");
        const orders = await alpacaOpenOrders();
        return JSON.stringify(
          orders.map((o) => ({
            id: o.id,
            symbol: o.symbol,
            side: o.side,
            type: o.type,
            qty: o.qty,
            notional: o.notional,
            limit_price: o.limit_price,
            status: o.status,
          })),
        );
      },
    }),
    betaTool({
      name: "get_news",
      description:
        "Get recent market news headlines (Alpaca/Benzinga) for ticker symbols, newest first.",
      inputSchema: {
        type: "object",
        properties: {
          symbols: {
            type: "array",
            items: { type: "string" },
            description: "Ticker symbols to get news for.",
          },
          hours_back: {
            type: "number",
            description: "How many hours of history to search (default 24, max 168).",
          },
        },
        required: ["symbols"],
        additionalProperties: false,
      } as const,
      run: async (input: any) => {
        onProgress?.(`Fetching news: ${input.symbols.join(", ")}`);
        const items = await alpacaNews(input.symbols, input.hours_back, 25);
        return JSON.stringify(items);
      },
    }),
    betaTool({
      name: "get_price_history",
      description:
        "Get historical closing prices for one symbol to judge the trend (from Yahoo Finance).",
      inputSchema: {
        type: "object",
        properties: {
          symbol: { type: "string", description: "Ticker symbol, e.g. AAPL" },
          range: {
            type: "string",
            enum: ["5d", "1mo", "3mo", "6mo", "1y"],
            description: "How far back to look.",
          },
        },
        required: ["symbol", "range"],
        additionalProperties: false,
      } as const,
      run: async (input: any) => {
        onProgress?.(`Fetching ${input.range} history: ${input.symbol}`);
        const interval =
          input.range === "5d" ? "60m" : input.range === "1y" ? "1wk" : "1d";
        const h = await getHistory(input.symbol, input.range, interval);
        const candles = h.candles
          .filter((c) => c.close != null)
          .slice(-90)
          .map((c) => ({
            t: new Date(c.time * 1000).toISOString().slice(0, input.range === "5d" ? 16 : 10),
            close: c.close,
          }));
        return JSON.stringify({ symbol: h.symbol, prev_close: h.prev_close, candles });
      },
    }),
    betaTool({
      name: "read_journal",
      description:
        "Read the autopilot's decision journal, newest first: past autonomous cycles (with their reasoning) and every autonomous trade submitted. Use it to stay consistent and avoid churning.",
      inputSchema: {
        type: "object",
        properties: {
          limit: { type: "number", description: "Max entries to return (default 20)." },
        },
        additionalProperties: false,
      } as const,
      run: async (input: any) => {
        onProgress?.("Reading decision journal");
        const entries = await journalRead(Math.min(input.limit ?? 20, 100));
        return JSON.stringify(entries);
      },
    }),
    betaTool({
      name: "propose_order",
      description:
        "Record a trade proposal. In the manual flow the user must approve it; in an autonomous cycle it is auto-submitted after passing the hard guardrails enforced in the app. Prefer notional (dollar amount) for market orders.",
      inputSchema: {
        type: "object",
        properties: {
          symbol: { type: "string", description: "Ticker symbol, e.g. AAPL" },
          side: { type: "string", enum: ["buy", "sell"] },
          order_type: { type: "string", enum: ["market", "limit"] },
          notional: {
            type: "number",
            description: "Dollar amount to trade (market orders). Provide either notional or qty, not both.",
          },
          qty: { type: "number", description: "Number of shares. Provide either notional or qty, not both." },
          limit_price: { type: "number", description: "Required for limit orders." },
          reasoning: {
            type: "string",
            description: "One or two sentences: why this trade, tied to observed data.",
          },
        },
        required: ["symbol", "side", "order_type", "reasoning"],
        additionalProperties: false,
      } as const,
      run: async (input: any) => {
        const est =
          input.notional ??
          (input.qty != null && input.limit_price != null ? input.qty * input.limit_price : null);
        if (est != null && est > settings.agent.max_order_usd) {
          return `REJECTED by guardrail: estimated value $${est.toFixed(2)} exceeds the $${settings.agent.max_order_usd.toFixed(2)} per-order limit. Propose a smaller order.`;
        }
        if ((input.notional == null) === (input.qty == null)) {
          return "REJECTED: provide exactly one of notional or qty.";
        }
        const proposal: TradeProposal = {
          id: crypto.randomUUID(),
          symbol: String(input.symbol).toUpperCase(),
          side: input.side,
          order_type: input.order_type,
          qty: input.qty ?? undefined,
          notional: input.notional ?? undefined,
          limit_price: input.limit_price ?? undefined,
          reasoning: input.reasoning,
          status: "pending",
        };
        proposals.push(proposal);
        onProgress?.(`Proposed: ${proposal.side} ${proposal.symbol}`);
        return `Proposal recorded (id ${proposal.id}).`;
      },
    }),
  ];
}

async function runWithTools(
  system: string,
  instruction: string,
  settings: Settings,
  onProgress?: (note: string) => void,
): Promise<AgentRunResult> {
  const apiKey = settings.agent.anthropic_api_key.trim();
  if (!apiKey) throw new Error("Anthropic API key is not set — add it in Settings.");

  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  const proposals: TradeProposal[] = [];
  const tools = buildTools(settings, proposals, onProgress);

  const finalMessage = await client.beta.messages.toolRunner({
    model: settings.agent.model || "claude-opus-4-8",
    max_tokens: 16000,
    thinking: { type: "adaptive" },
    system,
    tools,
    messages: [{ role: "user", content: instruction }],
  });

  const text = finalMessage.content
    .filter((b: any) => b.type === "text")
    .map((b: any) => b.text)
    .join("\n");

  return { text, proposals };
}

/** One user-initiated agent run (the manual propose-and-approve flow). */
export function runAgent(
  instruction: string,
  settings: Settings,
  onProgress?: (note: string) => void,
): Promise<AgentRunResult> {
  return runWithTools(manualSystemPrompt(settings), instruction, settings, onProgress);
}

/** One autonomous monitoring cycle. The caller (autopilot.ts) submits any
 *  proposals through the guardrailed auto-order path. */
export function runAutoCycle(
  settings: Settings,
  onProgress?: (note: string) => void,
): Promise<AgentRunResult> {
  const instruction = `Autonomous monitoring cycle — ${new Date().toString()}.
Watchlist: ${settings.watchlist.join(", ") || "(empty)"}.
Follow your cycle procedure and end with the cycle report.`;
  return runWithTools(autoSystemPrompt(settings), instruction, settings, onProgress);
}
