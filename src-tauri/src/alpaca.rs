//! Alpaca brokerage client (paper trading by default).
//!
//! SECURITY MODEL: every command here reads credentials and guardrail limits
//! from the settings file itself — nothing security-relevant is accepted from
//! the caller. The AI agent in the frontend can only *propose* orders. Orders
//! reach Alpaca through exactly two commands:
//!   - `alpaca_submit_order` — called only from the user-approval UI;
//!   - `alpaca_submit_auto_order` (in `autopilot.rs`) — the autonomous path,
//!     which is hard-gated to paper accounts and layers daily/position limits
//!     on top of the per-order validation below.
//! Both re-validate in this process regardless of what the frontend claims.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::storage::{self, AlpacaSettings, Settings};

fn base_url(paper: bool) -> &'static str {
    if paper {
        "https://paper-api.alpaca.markets"
    } else {
        "https://api.alpaca.markets"
    }
}

/// Market-data host (same for paper and live accounts).
const DATA_URL: &str = "https://data.alpaca.markets";

/// Low-level request against an absolute Alpaca URL. When `allow_404` is set,
/// a 404 response becomes `Ok(None)` (used for "no position in this symbol").
async fn do_request(
    a: &AlpacaSettings,
    method: reqwest::Method,
    url: &str,
    body: Option<Value>,
    allow_404: bool,
) -> Result<Option<Value>, String> {
    if a.api_key.trim().is_empty() || a.api_secret.trim().is_empty() {
        return Err("Alpaca API keys are not set — add them in Settings.".into());
    }
    let client = reqwest::Client::new();
    let mut req = client
        .request(method, url)
        .header("APCA-API-KEY-ID", a.api_key.trim())
        .header("APCA-API-SECRET-KEY", a.api_secret.trim())
        .header("Accept", "application/json");
    if let Some(b) = &body {
        req = req.json(b);
    }
    let resp = req.send().await.map_err(|e| format!("network error: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| e.to_string())?;
    if status == reqwest::StatusCode::NOT_FOUND && allow_404 {
        return Ok(None);
    }
    if !status.is_success() {
        let detail = serde_json::from_str::<Value>(&text)
            .ok()
            .and_then(|v| v.get("message").and_then(|m| m.as_str()).map(String::from))
            .unwrap_or(text);
        return Err(format!("Alpaca HTTP {status}: {detail}"));
    }
    if text.trim().is_empty() {
        return Ok(Some(Value::Null));
    }
    serde_json::from_str(&text).map(Some).map_err(|e| e.to_string())
}

/// Request against the trading API (paper/live host chosen by settings).
pub(crate) async fn request(
    app: &tauri::AppHandle,
    method: reqwest::Method,
    path: &str,
    body: Option<Value>,
) -> Result<Value, String> {
    let settings = storage::read_settings(app)?;
    let url = format!("{}{}", base_url(settings.alpaca.paper), path);
    Ok(do_request(&settings.alpaca, method, &url, body, false)
        .await?
        .unwrap_or(Value::Null))
}

/// The position held in `symbol`, or None if there is no open position.
pub(crate) async fn get_position(
    app: &tauri::AppHandle,
    symbol: &str,
) -> Result<Option<Value>, String> {
    let settings = storage::read_settings(app)?;
    let url = format!(
        "{}/v2/positions/{}",
        base_url(settings.alpaca.paper),
        urlencoding::encode(symbol)
    );
    do_request(&settings.alpaca, reqwest::Method::GET, &url, None, true).await
}

#[tauri::command]
pub async fn alpaca_account(app: tauri::AppHandle) -> Result<Value, String> {
    request(&app, reqwest::Method::GET, "/v2/account", None).await
}

#[tauri::command]
pub async fn alpaca_positions(app: tauri::AppHandle) -> Result<Value, String> {
    request(&app, reqwest::Method::GET, "/v2/positions", None).await
}

#[tauri::command]
pub async fn alpaca_open_orders(app: tauri::AppHandle) -> Result<Value, String> {
    request(&app, reqwest::Method::GET, "/v2/orders?status=open&limit=100", None).await
}

#[tauri::command]
pub async fn alpaca_clock(app: tauri::AppHandle) -> Result<Value, String> {
    request(&app, reqwest::Method::GET, "/v2/clock", None).await
}

#[tauri::command]
pub async fn alpaca_cancel_order(app: tauri::AppHandle, order_id: String) -> Result<Value, String> {
    request(
        &app,
        reqwest::Method::DELETE,
        &format!("/v2/orders/{order_id}"),
        None,
    )
    .await
}

/// Recent market news (Alpaca/Benzinga), trimmed to the fields the agent
/// needs so we don't burn tokens on full article HTML.
#[tauri::command]
pub async fn alpaca_news(
    app: tauri::AppHandle,
    symbols: Vec<String>,
    hours_back: Option<i64>,
    limit: Option<u32>,
) -> Result<Value, String> {
    let settings = storage::read_settings(&app)?;
    let start = chrono::Utc::now() - chrono::Duration::hours(hours_back.unwrap_or(24).clamp(1, 24 * 7));
    let url = format!(
        "{DATA_URL}/v1beta1/news?symbols={}&start={}&limit={}&sort=desc",
        urlencoding::encode(&symbols.join(",")),
        urlencoding::encode(&start.to_rfc3339()),
        limit.unwrap_or(25).clamp(1, 50),
    );
    let resp = do_request(&settings.alpaca, reqwest::Method::GET, &url, None, false)
        .await?
        .unwrap_or(Value::Null);
    let items: Vec<Value> = resp
        .get("news")
        .and_then(|n| n.as_array())
        .map(|arr| {
            arr.iter()
                .map(|n| {
                    let summary = n
                        .get("summary")
                        .and_then(|s| s.as_str())
                        .unwrap_or("")
                        .chars()
                        .take(300)
                        .collect::<String>();
                    serde_json::json!({
                        "headline": n.get("headline").and_then(|s| s.as_str()).unwrap_or(""),
                        "summary": summary,
                        "symbols": n.get("symbols").cloned().unwrap_or(Value::Null),
                        "source": n.get("source").and_then(|s| s.as_str()).unwrap_or(""),
                        "created_at": n.get("created_at").and_then(|s| s.as_str()).unwrap_or(""),
                        "url": n.get("url").and_then(|s| s.as_str()).unwrap_or(""),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(Value::Array(items))
}

#[derive(Debug, Serialize, Deserialize)]
pub struct OrderRequest {
    pub symbol: String,
    /// "buy" | "sell"
    pub side: String,
    /// "market" | "limit"
    pub order_type: String,
    pub qty: Option<f64>,
    pub notional: Option<f64>,
    pub limit_price: Option<f64>,
}

/// Estimate the dollar value of the order for the guardrail checks.
pub(crate) async fn estimate_cost(order: &OrderRequest) -> Result<f64, String> {
    if let Some(n) = order.notional {
        return Ok(n);
    }
    let qty = order
        .qty
        .ok_or("order must specify qty or notional")?;
    if let Some(lp) = order.limit_price {
        return Ok(qty * lp);
    }
    // Market order by qty: estimate with the live Yahoo quote.
    let quotes = crate::yahoo::get_quotes(vec![order.symbol.clone()]).await?;
    let price = quotes
        .first()
        .and_then(|q| q.price)
        .ok_or_else(|| format!("could not get a price for {} to check guardrails", order.symbol))?;
    Ok(qty * price)
}

/// Per-order validation shared by the manual (user-approved) and autonomous
/// submission paths: side/type whitelists, positive size, sane symbol, and
/// the max-order-dollar cap from settings.
/// Returns the normalized symbol and estimated dollar value.
pub(crate) async fn validate_order(
    order: &OrderRequest,
    settings: &Settings,
) -> Result<(String, f64), String> {
    let symbol = order.symbol.trim().to_uppercase();
    if symbol.is_empty() || symbol.len() > 10 || !symbol.chars().all(|c| c.is_ascii_alphanumeric() || c == '.') {
        return Err(format!("invalid symbol: {symbol:?}"));
    }
    if !matches!(order.side.as_str(), "buy" | "sell") {
        return Err(format!("invalid side: {:?}", order.side));
    }
    if !matches!(order.order_type.as_str(), "market" | "limit") {
        return Err(format!("invalid order type: {:?}", order.order_type));
    }
    if order.order_type == "limit" && order.limit_price.unwrap_or(0.0) <= 0.0 {
        return Err("limit orders require a positive limit_price".into());
    }
    match (order.qty, order.notional) {
        (Some(q), None) if q > 0.0 => {}
        (None, Some(n)) if n > 0.0 => {}
        _ => return Err("order must specify exactly one of qty or notional, > 0".into()),
    }

    let max = settings.agent.max_order_usd;
    let est = estimate_cost(order).await?;
    if est > max {
        return Err(format!(
            "GUARDRAIL: estimated order value ${est:.2} exceeds the ${max:.2} per-order limit set in Settings"
        ));
    }
    Ok((symbol, est))
}

/// Build the Alpaca order body from a validated request.
pub(crate) fn order_body(order: &OrderRequest, symbol: &str) -> Value {
    let mut body = serde_json::json!({
        "symbol": symbol,
        "side": order.side,
        "type": order.order_type,
        "time_in_force": "day",
    });
    if let Some(q) = order.qty {
        body["qty"] = Value::String(q.to_string());
    }
    if let Some(n) = order.notional {
        body["notional"] = Value::String(format!("{n:.2}"));
    }
    if let Some(lp) = order.limit_price {
        body["limit_price"] = Value::String(lp.to_string());
    }
    body
}

/// Submit a user-approved order to Alpaca. Guardrails are enforced HERE, in
/// code. This function must only ever be called from the user-approval UI.
#[tauri::command]
pub async fn alpaca_submit_order(
    app: tauri::AppHandle,
    order: OrderRequest,
) -> Result<Value, String> {
    let settings = storage::read_settings(&app)?;
    let (symbol, _est) = validate_order(&order, &settings).await?;
    let body = order_body(&order, &symbol);
    request(&app, reqwest::Method::POST, "/v2/orders", Some(body)).await
}
