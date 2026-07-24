import type { StockRating } from "../types";

const STANCE_LABEL = { bullish: "▲ Bullish", bearish: "▼ Bearish", neutral: "– Neutral" };

/** AI stance pill shown in the watchlist and portfolio tables. */
export default function StanceBadge({ rating }: { rating: StockRating | null | undefined }) {
  if (!rating) {
    return (
      <span className="stance none" title="Not scored yet — run ⟳ AI ratings on the Watchlist tab">
        —
      </span>
    );
  }
  return (
    <span
      className={`stance ${rating.stance}`}
      title={`${rating.confidence} confidence · ${rating.rationale} (AI read, ~1–2 week horizon — not advice)`}
    >
      {STANCE_LABEL[rating.stance]}
      {rating.confidence === "low" && <span className="stance-conf">?</span>}
    </span>
  );
}
