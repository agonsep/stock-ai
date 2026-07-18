// The trading agent: Claude with tools, run via the SDK's tool runner.
//
// Safety design: the agent's only trade-related tool is propose_order, which
// records a proposal for the user to review. Order submission happens in the
// Rust backend, only when the user clicks Approve, and Rust re-validates the
// order against the guardrails in settings regardless of what happens here.

import Anthropic from "@anthropic-ai/sdk";
import { betaTool } from "@anthropic-ai/sdk/helpers/beta/json-schema";
import { alpacaAccount, alpacaOpenOrders, alpacaPositions, getQuotes } from "./api";
import type { Settings, TradeProposal } from "./types";

const systemPrompt = (s: Settings) => `You are the trading assistant inside "Stock AI", a personal desktop stock monitor.

Facts about your environment:
- The connected brokerage is Alpaca, in ${s.alpaca.paper ? "PAPER (simulated money)" : "LIVE (real money)"} mode.
- Market quotes come from Yahoo Finance and may be delayed ~1 minute.
- Trading in this app works through a propose-and-approve flow: you call propose_order, the proposal appears as a card in the UI, and the user clicks Approve to submit it to Alpaca. Calling propose_order IS how you trade here.
- Hard guardrail (enforced in code, not by you): any single order over $${s.agent.max_order_usd.toFixed(2)} estimated value will be rejected at submission.

Ground rules:
- When the user asks you to buy, sell, or trade something, look at the data, then call propose_order. Do not decline on the grounds that you can't execute trades — proposing is the execution path, and the user's approval click is the safety gate. After proposing, briefly tell them the proposal is ready to approve.
- Use your tools to look at real data before forming an opinion; never invent prices or positions.
- Propose at most a handful of orders per request, each with clear, honest reasoning tied to the data you observed. Prefer notional (dollar) sizing for market orders.
- Only capabilities genuinely outside your tools — options, shorting, crypto, transferring money — should be declined, plainly.
- You are automation with judgment gates, not an oracle: be candid about uncertainty, and never promise returns.
- Keep the final answer short and readable, in Markdown: what you looked at, what you concluded, and what you proposed (if anything). Use a short table when comparing several tickers.`;

export interface AgentRunResult {
  text: string;
  proposals: TradeProposal[];
}

export async function runAgent(
  instruction: string,
  settings: Settings,
  onProgress?: (note: string) => void,
): Promise<AgentRunResult> {
  const apiKey = settings.agent.anthropic_api_key.trim();
  if (!apiKey) throw new Error("Anthropic API key is not set — add it in Settings.");

  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  const proposals: TradeProposal[] = [];

  const tools = [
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
      name: "propose_order",
      description:
        "Record a trade proposal for the user to review. This does NOT place an order — the user must manually approve it, and orders over the per-order dollar limit are rejected at submission. Prefer notional (dollar amount) for market orders.",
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
        return `Proposal recorded (id ${proposal.id}). It is now awaiting the user's manual approval in the app.`;
      },
    }),
  ];

  const finalMessage = await client.beta.messages.toolRunner({
    model: settings.agent.model || "claude-opus-4-8",
    max_tokens: 16000,
    thinking: { type: "adaptive" },
    system: systemPrompt(settings),
    tools,
    messages: [{ role: "user", content: instruction }],
  });

  const text = finalMessage.content
    .filter((b: any) => b.type === "text")
    .map((b: any) => b.text)
    .join("\n");

  return { text, proposals };
}
