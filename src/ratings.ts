// AI watchlist ratings: one batched Claude call that scores every watchlist
// symbol bullish/bearish/neutral from its quote, one-month trend, and recent
// headlines. Data gathering is deterministic TS; the model only interprets.
// Results are cached to disk (ratings.json) and refreshed on demand — this
// costs API tokens, so it never runs automatically.

import Anthropic from "@anthropic-ai/sdk";
import { alpacaNews, getHistory, getQuotes } from "./api";
import type { RatingsCache, Settings, StockRating } from "./types";

const MAX_SYMBOLS = 40;
const HEADLINES_PER_SYMBOL = 5;

const SYSTEM = `You are the analyst feature inside "Stock AI", a personal desktop stock monitor. For each symbol section in the message, produce a short-horizon (1–2 weeks) directional read.

Rules:
- Ground every rationale ONLY in the supplied prices, trend, and headlines. Never invent data.
- These are heuristic dashboard reads, not investment advice and not price targets.
- When the data is thin, mixed, or contradictory, say "neutral" with "low" confidence — do not force a direction.
- Rationale: one plain sentence naming the specific evidence (e.g. the trend shape or a headline), understandable at a glance.
- Rate every symbol you were given, exactly once, including indexes.`;

const RATING_TOOL = {
  name: "submit_ratings",
  description: "Submit exactly one rating per symbol provided.",
  input_schema: {
    type: "object" as const,
    properties: {
      ratings: {
        type: "array",
        items: {
          type: "object",
          properties: {
            symbol: { type: "string" },
            stance: { type: "string", enum: ["bullish", "bearish", "neutral"] },
            confidence: { type: "string", enum: ["low", "medium", "high"] },
            rationale: { type: "string", description: "One sentence, grounded in the supplied data." },
          },
          required: ["symbol", "stance", "confidence", "rationale"],
        },
      },
    },
    required: ["ratings"],
  },
};

export async function scoreWatchlist(
  settings: Settings,
  symbols: string[],
  onProgress?: (note: string) => void,
): Promise<RatingsCache> {
  const apiKey = settings.agent.anthropic_api_key.trim();
  if (!apiKey) throw new Error("Anthropic API key is not set — add it in Settings.");
  const syms = symbols.slice(0, MAX_SYMBOLS);
  if (syms.length === 0) throw new Error("The watchlist is empty — nothing to score.");

  onProgress?.("Fetching quotes and history…");
  const [quotes, histories] = await Promise.all([
    getQuotes(syms),
    Promise.all(
      syms.map((s) =>
        getHistory(s, "1mo", "1d")
          .then((h) =>
            h.candles
              .filter((c) => c.close != null)
              .map((c) => +(c.close as number).toFixed(2)),
          )
          .catch(() => [] as number[]),
      ),
    ),
  ]);

  onProgress?.("Fetching news…");
  const equities = syms.filter((s) => !s.startsWith("^"));
  const news = equities.length ? await alpacaNews(equities, 96, 50).catch(() => []) : [];
  const newsBySym: Record<string, string[]> = {};
  for (const n of news) {
    for (const s of n.symbols ?? []) {
      const u = s.toUpperCase();
      newsBySym[u] ??= [];
      if (newsBySym[u].length < HEADLINES_PER_SYMBOL) {
        newsBySym[u].push(`${n.headline} (${n.source}, ${n.created_at.slice(0, 10)})`);
      }
    }
  }

  const packets = syms.map((s, i) => {
    const q = quotes.find((x) => x.symbol === s);
    const pct =
      q && q.price != null && q.prev_close
        ? `${(((q.price - q.prev_close) / q.prev_close) * 100).toFixed(2)}% today`
        : "change unknown";
    const headlines = (newsBySym[s.toUpperCase()] ?? []).map((h) => `- ${h}`).join("\n");
    return [
      `## ${s}${q?.name ? ` (${q.name})` : ""}`,
      `Price: ${q?.price ?? "unknown"} (${pct})`,
      `Daily closes, oldest→newest (1 month): ${histories[i].join(", ") || "unavailable"}`,
      `Headlines (last 4 days):\n${headlines || "- none found"}`,
    ].join("\n");
  });

  onProgress?.(`Scoring ${syms.length} symbols with Claude…`);
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  const resp = await client.messages.create({
    model: settings.agent.model || "claude-opus-4-8",
    max_tokens: 4000,
    system: SYSTEM,
    tools: [RATING_TOOL],
    tool_choice: { type: "tool", name: "submit_ratings" },
    messages: [{ role: "user", content: packets.join("\n\n") }],
  });

  const block = resp.content.find((b) => b.type === "tool_use");
  if (!block || block.type !== "tool_use") throw new Error("The model returned no ratings.");
  const raw = (block.input as any)?.ratings;
  if (!Array.isArray(raw)) throw new Error("The model returned malformed ratings.");

  const wanted = new Set(syms.map((s) => s.toUpperCase()));
  const ratings: Record<string, StockRating> = {};
  for (const r of raw) {
    const symbol = String(r?.symbol ?? "").toUpperCase();
    if (!wanted.has(symbol)) continue;
    if (!["bullish", "bearish", "neutral"].includes(r?.stance)) continue;
    ratings[symbol] = {
      symbol,
      stance: r.stance,
      confidence: ["low", "medium", "high"].includes(r?.confidence) ? r.confidence : "low",
      rationale: String(r?.rationale ?? "").slice(0, 300),
    };
  }
  if (Object.keys(ratings).length === 0) throw new Error("The model returned no usable ratings.");

  return { generated_at: new Date().toISOString(), ratings };
}
