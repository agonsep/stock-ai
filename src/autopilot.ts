// The autopilot loop: while running, it periodically checks status (market
// hours, circuit breakers), runs one agent cycle, and submits any proposals
// through the Rust-guardrailed auto-order path.
//
// This lives at module level — not inside a React component — so switching
// views never kills a running loop. App.tsx feeds it the latest settings;
// TradingView subscribes to render its state.
//
// Safety: every order goes through alpaca_submit_auto_order in Rust, which
// re-enforces paper-only + all limits. The checks in this file are UX (stop
// early, explain why), not the security boundary.

import { alpacaSubmitAutoOrder, autoStatus, journalAppendCycle } from "./api";
import { runAutoCycle } from "./agent";
import type { AutoStatus, Settings } from "./types";

export interface FeedItem {
  ts: string;
  kind: "info" | "trade" | "error";
  text: string;
}

export interface AutopilotState {
  running: boolean;
  phase: "off" | "checking" | "cycle" | "waiting";
  detail: string | null;
  stopReason: string | null;
  cyclesRun: number;
  lastCycleAt: string | null;
  nextCycleAt: string | null;
  status: AutoStatus | null;
  feed: FeedItem[];
}

const MAX_FEED = 200;
const MAX_CONSECUTIVE_ERRORS = 3;
const CLOSED_MARKET_CHECK_MS = 15 * 60_000;
const LIMITS_EXHAUSTED_CHECK_MS = 30 * 60_000;

let state: AutopilotState = {
  running: false,
  phase: "off",
  detail: null,
  stopReason: null,
  cyclesRun: 0,
  lastCycleAt: null,
  nextCycleAt: null,
  status: null,
  feed: [],
};

let latestSettings: Settings | null = null;
let wake: (() => void) | null = null;
const listeners = new Set<(s: AutopilotState) => void>();

function emit(patch: Partial<AutopilotState>) {
  state = { ...state, ...patch };
  for (const l of listeners) l(state);
}

function feed(kind: FeedItem["kind"], text: string) {
  emit({ feed: [{ ts: new Date().toISOString(), kind, text }, ...state.feed].slice(0, MAX_FEED) });
}

/** Abortable sleep: stopAutopilot() wakes it immediately. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const id = window.setTimeout(() => {
      wake = null;
      resolve();
    }, ms);
    wake = () => {
      window.clearTimeout(id);
      wake = null;
      resolve();
    };
  });
}

export const getAutopilotState = () => state;

export function subscribeAutopilot(cb: (s: AutopilotState) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Called by App.tsx whenever settings change, so a running loop always uses
 *  the current guardrail values without holding a stale component closure. */
export function setAutopilotSettings(s: Settings) {
  latestSettings = s;
}

export function stopAutopilot(reason = "Stopped by user.") {
  if (!state.running) return;
  emit({ running: false, stopReason: reason });
  feed("info", `Autopilot stopped: ${reason}`);
  wake?.();
}

export function startAutopilot() {
  if (state.running) return;
  if (!latestSettings) return;
  if (!latestSettings.alpaca.paper) {
    emit({ stopReason: "Autopilot is only available on a PAPER account." });
    return;
  }
  emit({ running: true, phase: "checking", stopReason: null, detail: null });
  feed("info", "Autopilot started (paper account).");
  void loop();
}

async function loop() {
  let consecutiveErrors = 0;

  while (state.running) {
    const settings = latestSettings;
    if (!settings) {
      stopAutopilot("Settings are unavailable.");
      break;
    }
    // UX pre-checks (Rust re-enforces all of these at submission).
    if (!settings.alpaca.paper) {
      stopAutopilot("The account was switched to LIVE mode — autopilot refuses to run.");
      break;
    }

    try {
      emit({ phase: "checking", detail: "Checking market and guardrails…" });
      const status = await autoStatus();
      emit({ status });

      if (status.halt_reason) {
        stopAutopilot(status.halt_reason);
        break;
      }

      if (!status.market_open) {
        const until = status.next_open ? ` (next open ${new Date(status.next_open).toLocaleString()})` : "";
        const ms = waitMs(status.next_open, CLOSED_MARKET_CHECK_MS);
        emit({ phase: "waiting", detail: `Market closed${until}`, nextCycleAt: inMs(ms) });
        await sleep(ms);
        continue;
      }

      if (
        status.trades_today >= settings.agent.auto_max_trades_per_day ||
        status.notional_today >= settings.agent.auto_max_daily_notional_usd
      ) {
        emit({
          phase: "waiting",
          detail: "Daily trade limits reached — monitoring paused until they reset.",
          nextCycleAt: inMs(LIMITS_EXHAUSTED_CHECK_MS),
        });
        await sleep(LIMITS_EXHAUSTED_CHECK_MS);
        continue;
      }

      // One agent cycle.
      emit({ phase: "cycle", detail: "Running agent cycle…" });
      const result = await runAutoCycle(settings, (note) => emit({ detail: note }));

      let submitted = 0;
      const errors: string[] = [];
      for (const p of result.proposals) {
        emit({ detail: `Submitting: ${p.side} ${p.symbol}` });
        try {
          const order = await alpacaSubmitAutoOrder(
            {
              symbol: p.symbol,
              side: p.side,
              order_type: p.order_type,
              qty: p.qty,
              notional: p.notional,
              limit_price: p.limit_price,
            },
            p.reasoning,
          );
          submitted++;
          feed(
            "trade",
            `${p.side.toUpperCase()} ${p.symbol} ${p.notional != null ? `$${p.notional.toFixed(2)}` : `${p.qty} sh`} — ${order.status}. ${p.reasoning}`,
          );
        } catch (e) {
          errors.push(String(e));
          feed("error", `Order blocked (${p.side} ${p.symbol}): ${e}`);
        }
      }

      const summary = result.text.trim() || "(no report)";
      feed("info", summary);
      await journalAppendCycle(summary, submitted, errors.length ? errors.join(" | ") : undefined).catch(
        console.error,
      );

      consecutiveErrors = 0;
      const intervalMs = Math.max(5, settings.agent.auto_interval_mins) * 60_000;
      emit({
        phase: "waiting",
        detail: null,
        cyclesRun: state.cyclesRun + 1,
        lastCycleAt: new Date().toISOString(),
        nextCycleAt: inMs(intervalMs),
      });
      await sleep(intervalMs);
    } catch (e) {
      consecutiveErrors++;
      feed("error", `Cycle failed: ${e}`);
      await journalAppendCycle("(cycle failed)", 0, String(e)).catch(console.error);
      if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
        stopAutopilot(`${MAX_CONSECUTIVE_ERRORS} consecutive cycle errors — check API keys and connectivity.`);
        break;
      }
      emit({ phase: "waiting", detail: "Retrying after error…", nextCycleAt: inMs(60_000) });
      await sleep(60_000);
    }
  }

  emit({ phase: "off", detail: null, nextCycleAt: null });
}

function inMs(ms: number): string {
  return new Date(Date.now() + ms).toISOString();
}

/** Time until `iso` (capped by `fallback`), for market-open waits. */
function waitMs(iso: string | null, fallback: number): number {
  if (!iso) return fallback;
  const dt = new Date(iso).getTime() - Date.now();
  if (Number.isNaN(dt) || dt <= 0) return Math.min(60_000, fallback);
  return Math.min(dt + 30_000, fallback);
}
