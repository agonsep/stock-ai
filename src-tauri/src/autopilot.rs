//! Autonomous trading ("autopilot") support: the decision journal, status
//! checks, and the auto-order submission path.
//!
//! SECURITY MODEL: `alpaca_submit_auto_order` is the ONLY way an order
//! reaches Alpaca without a user click, and it enforces — in this process,
//! regardless of anything the frontend or the AI agent claims:
//!   1. paper account only (hard gate; live mode is refused outright);
//!   2. the same per-order validation as manual orders (side/type/size and
//!      the max-dollar-per-order cap);
//!   3. market must be open;
//!   4. daily-loss circuit breaker vs. the previous trading day's close;
//!   5. max trades per day and max total notional per day (from the journal);
//!   6. per-symbol position cap as a percent of equity (buys);
//!   7. no short selling — sells must fit inside the existing position.
//! Every submitted order is appended to the journal for auditability.

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::PathBuf;
use tauri::Manager;

use crate::alpaca::{self, OrderRequest};
use crate::storage;

/// Oldest entries are dropped past this count.
const JOURNAL_MAX_ENTRIES: usize = 2000;

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum JournalEntry {
    /// One autonomous monitoring cycle (whether or not it traded).
    Cycle {
        ts: String,
        day: String,
        summary: String,
        trades_submitted: u32,
        error: Option<String>,
    },
    /// One autonomous order that was actually submitted to Alpaca.
    Trade {
        ts: String,
        day: String,
        symbol: String,
        side: String,
        order_type: String,
        qty: Option<f64>,
        notional: Option<f64>,
        limit_price: Option<f64>,
        est_value: f64,
        reasoning: String,
        order_id: String,
        order_status: String,
    },
}

fn journal_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("journal.json"))
}

fn read_all(app: &tauri::AppHandle) -> Result<Vec<JournalEntry>, String> {
    let path = journal_path(app)?;
    if !path.exists() {
        return Ok(Vec::new());
    }
    let text = fs::read_to_string(&path).map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map_err(|e| format!("journal is corrupt: {e}"))
}

fn append(app: &tauri::AppHandle, entry: JournalEntry) -> Result<(), String> {
    let mut entries = read_all(app)?;
    entries.push(entry);
    if entries.len() > JOURNAL_MAX_ENTRIES {
        let excess = entries.len() - JOURNAL_MAX_ENTRIES;
        entries.drain(..excess);
    }
    let text = serde_json::to_string_pretty(&entries).map_err(|e| e.to_string())?;
    fs::write(journal_path(app)?, text).map_err(|e| e.to_string())
}

fn now_ts_day() -> (String, String) {
    let now = Utc::now();
    (now.to_rfc3339(), now.format("%Y-%m-%d").to_string())
}

/// (auto trades today, total estimated notional today)
fn day_stats(entries: &[JournalEntry], day: &str) -> (u32, f64) {
    let mut count = 0u32;
    let mut notional = 0.0f64;
    for e in entries {
        if let JournalEntry::Trade { day: d, est_value, .. } = e {
            if d == day {
                count += 1;
                notional += est_value;
            }
        }
    }
    (count, notional)
}

fn truncate(s: String, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        s
    } else {
        s.chars().take(max_chars).collect::<String>() + "…"
    }
}

/// Newest-first slice of the journal.
#[tauri::command]
pub fn journal_read(
    app: tauri::AppHandle,
    limit: Option<usize>,
) -> Result<Vec<JournalEntry>, String> {
    let entries = read_all(&app)?;
    let n = limit.unwrap_or(50).min(500);
    Ok(entries.into_iter().rev().take(n).collect())
}

/// Record the outcome of one autonomous cycle (called by the frontend loop).
#[tauri::command]
pub fn journal_append_cycle(
    app: tauri::AppHandle,
    summary: String,
    trades_submitted: u32,
    error: Option<String>,
) -> Result<(), String> {
    let (ts, day) = now_ts_day();
    append(
        &app,
        JournalEntry::Cycle {
            ts,
            day,
            summary: truncate(summary, 2000),
            trades_submitted,
            error: error.map(|e| truncate(e, 500)),
        },
    )
}

fn num_field(v: &Value, key: &str) -> Option<f64> {
    match v.get(key) {
        Some(Value::String(s)) => s.parse().ok(),
        Some(Value::Number(n)) => n.as_f64(),
        _ => None,
    }
}

#[derive(Debug, Serialize)]
pub struct AutoStatus {
    pub paper: bool,
    pub market_open: bool,
    pub next_open: Option<String>,
    pub next_close: Option<String>,
    pub equity: Option<f64>,
    pub last_equity: Option<f64>,
    /// Percent below the previous trading day's close (0 when flat or up).
    pub drawdown_pct: f64,
    pub trades_today: u32,
    pub notional_today: f64,
    /// Set when autonomous trading must stop entirely (live account or the
    /// daily-loss circuit breaker); None means trading may proceed within
    /// the daily limits.
    pub halt_reason: Option<String>,
}

/// One consolidated status check for the autopilot loop and the UI.
#[tauri::command]
pub async fn auto_status(app: tauri::AppHandle) -> Result<AutoStatus, String> {
    let settings = storage::read_settings(&app)?;
    let (clock, account) = futures::future::try_join(
        alpaca::request(&app, reqwest::Method::GET, "/v2/clock", None),
        alpaca::request(&app, reqwest::Method::GET, "/v2/account", None),
    )
    .await?;

    let equity = num_field(&account, "equity");
    let last_equity = num_field(&account, "last_equity");
    let drawdown_pct = match (equity, last_equity) {
        (Some(eq), Some(last)) if last > 0.0 => ((last - eq) / last * 100.0).max(0.0),
        _ => 0.0,
    };

    let (_, day) = now_ts_day();
    let entries = read_all(&app)?;
    let (trades_today, notional_today) = day_stats(&entries, &day);

    let halt_reason = if !settings.alpaca.paper {
        Some("Autopilot is only available on a PAPER account — the app refuses autonomous orders in live mode.".to_string())
    } else if drawdown_pct > settings.agent.auto_max_daily_loss_pct {
        Some(format!(
            "Daily-loss circuit breaker: equity is down {drawdown_pct:.2}% from yesterday's close (limit {:.2}%).",
            settings.agent.auto_max_daily_loss_pct
        ))
    } else {
        None
    };

    Ok(AutoStatus {
        paper: settings.alpaca.paper,
        market_open: clock.get("is_open").and_then(|v| v.as_bool()).unwrap_or(false),
        next_open: clock.get("next_open").and_then(|v| v.as_str()).map(String::from),
        next_close: clock.get("next_close").and_then(|v| v.as_str()).map(String::from),
        equity,
        last_equity,
        drawdown_pct,
        trades_today,
        notional_today,
        halt_reason,
    })
}

/// Submit an order WITHOUT user approval — the autopilot path.
/// See the module header for the full list of guardrails enforced here.
#[tauri::command]
pub async fn alpaca_submit_auto_order(
    app: tauri::AppHandle,
    order: OrderRequest,
    reasoning: String,
) -> Result<Value, String> {
    let settings = storage::read_settings(&app)?;

    // 1. Hard gate: never autonomous in live mode. This is intentionally the
    //    first check and has no override switch.
    if !settings.alpaca.paper {
        return Err(
            "AUTOPILOT BLOCKED: autonomous orders are only permitted on a paper-trading \
             account. This is enforced in the app and has no override."
                .into(),
        );
    }

    // 2. Same per-order validation as the manual path.
    let (symbol, est) = alpaca::validate_order(&order, &settings).await?;

    // 3. Market must be open.
    let clock = alpaca::request(&app, reqwest::Method::GET, "/v2/clock", None).await?;
    if !clock.get("is_open").and_then(|v| v.as_bool()).unwrap_or(false) {
        return Err("AUTOPILOT BLOCKED: the market is closed.".into());
    }

    // 4. Daily-loss circuit breaker.
    let account = alpaca::request(&app, reqwest::Method::GET, "/v2/account", None).await?;
    let equity = num_field(&account, "equity");
    let last_equity = num_field(&account, "last_equity");
    if let (Some(eq), Some(last)) = (equity, last_equity) {
        if last > 0.0 {
            let drawdown = (last - eq) / last * 100.0;
            if drawdown > settings.agent.auto_max_daily_loss_pct {
                return Err(format!(
                    "AUTOPILOT BLOCKED: daily-loss circuit breaker — equity is down {drawdown:.2}% \
                     from yesterday's close (limit {:.2}%).",
                    settings.agent.auto_max_daily_loss_pct
                ));
            }
        }
    }

    // 5. Daily trade-count and notional limits (from the journal).
    let (ts, day) = now_ts_day();
    let entries = read_all(&app)?;
    let (trades_today, notional_today) = day_stats(&entries, &day);
    if trades_today >= settings.agent.auto_max_trades_per_day {
        return Err(format!(
            "AUTOPILOT BLOCKED: daily limit of {} autonomous trades reached.",
            settings.agent.auto_max_trades_per_day
        ));
    }
    if notional_today + est > settings.agent.auto_max_daily_notional_usd {
        return Err(format!(
            "AUTOPILOT BLOCKED: this ${est:.2} order would push today's autonomous total past \
             the ${:.2} daily cap (${notional_today:.2} used).",
            settings.agent.auto_max_daily_notional_usd
        ));
    }

    // 6 & 7. Position checks.
    let position = alpaca::get_position(&app, &symbol).await?;
    match order.side.as_str() {
        "buy" => {
            let held = position
                .as_ref()
                .and_then(|p| num_field(p, "market_value"))
                .unwrap_or(0.0);
            if let Some(eq) = equity {
                let cap = eq * settings.agent.auto_max_position_pct / 100.0;
                if held + est > cap {
                    return Err(format!(
                        "AUTOPILOT BLOCKED: buying ${est:.2} of {symbol} would make the position \
                         ${:.2}, above the {:.1}%-of-equity cap (${cap:.2}).",
                        held + est,
                        settings.agent.auto_max_position_pct
                    ));
                }
            }
        }
        "sell" => {
            let Some(pos) = position.as_ref() else {
                return Err(format!(
                    "AUTOPILOT BLOCKED: no open position in {symbol} — short selling is not \
                     permitted autonomously."
                ));
            };
            let held_qty = num_field(pos, "qty_available")
                .or_else(|| num_field(pos, "qty"))
                .unwrap_or(0.0);
            let held_value = num_field(pos, "market_value").unwrap_or(0.0).abs();
            if let Some(q) = order.qty {
                if q > held_qty + 1e-9 {
                    return Err(format!(
                        "AUTOPILOT BLOCKED: selling {q} shares of {symbol} exceeds the {held_qty} \
                         available — short selling is not permitted autonomously."
                    ));
                }
            } else if est > held_value {
                return Err(format!(
                    "AUTOPILOT BLOCKED: selling ${est:.2} of {symbol} exceeds the position value \
                     ${held_value:.2} — short selling is not permitted autonomously."
                ));
            }
        }
        _ => unreachable!("validated above"),
    }

    // Submit, then journal the trade.
    let body = alpaca::order_body(&order, &symbol);
    let resp = alpaca::request(&app, reqwest::Method::POST, "/v2/orders", Some(body)).await?;

    append(
        &app,
        JournalEntry::Trade {
            ts,
            day,
            symbol: symbol.clone(),
            side: order.side.clone(),
            order_type: order.order_type.clone(),
            qty: order.qty,
            notional: order.notional,
            limit_price: order.limit_price,
            est_value: est,
            reasoning: truncate(reasoning, 500),
            order_id: resp
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            order_status: resp
                .get("status")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
        },
    )?;

    Ok(resp)
}
