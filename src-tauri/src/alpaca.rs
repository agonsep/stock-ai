//! Alpaca brokerage client (paper trading by default).
//!
//! SECURITY MODEL: every command here reads credentials and guardrail limits
//! from the settings file itself — nothing security-relevant is accepted from
//! the caller. The AI agent in the frontend can only *propose* orders; the
//! only path to `alpaca_submit_order` is the user clicking Approve in the UI,
//! and even then the notional guardrail below is re-checked in this process.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::storage;

fn base_url(paper: bool) -> &'static str {
    if paper {
        "https://paper-api.alpaca.markets"
    } else {
        "https://api.alpaca.markets"
    }
}

async fn request(
    app: &tauri::AppHandle,
    method: reqwest::Method,
    path: &str,
    body: Option<Value>,
) -> Result<Value, String> {
    let settings = storage::read_settings(app)?;
    let a = &settings.alpaca;
    if a.api_key.trim().is_empty() || a.api_secret.trim().is_empty() {
        return Err("Alpaca API keys are not set — add them in Settings.".into());
    }
    let url = format!("{}{}", base_url(a.paper), path);
    let client = reqwest::Client::new();
    let mut req = client
        .request(method, &url)
        .header("APCA-API-KEY-ID", a.api_key.trim())
        .header("APCA-API-SECRET-KEY", a.api_secret.trim())
        .header("Accept", "application/json");
    if let Some(b) = &body {
        req = req.json(b);
    }
    let resp = req.send().await.map_err(|e| format!("network error: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| e.to_string())?;
    if !status.is_success() {
        let detail = serde_json::from_str::<Value>(&text)
            .ok()
            .and_then(|v| v.get("message").and_then(|m| m.as_str()).map(String::from))
            .unwrap_or(text);
        return Err(format!("Alpaca HTTP {status}: {detail}"));
    }
    if text.trim().is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_str(&text).map_err(|e| e.to_string())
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
pub async fn alpaca_cancel_order(app: tauri::AppHandle, order_id: String) -> Result<Value, String> {
    request(
        &app,
        reqwest::Method::DELETE,
        &format!("/v2/orders/{order_id}"),
        None,
    )
    .await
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

/// Estimate the dollar value of the order for the guardrail check.
async fn estimate_cost(order: &OrderRequest) -> Result<f64, String> {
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

/// Submit an order to Alpaca. Guardrails are enforced HERE, in code:
/// side/type whitelists, positive size, and the max-order-dollar cap from
/// settings. This function must only ever be called from the user-approval UI.
#[tauri::command]
pub async fn alpaca_submit_order(
    app: tauri::AppHandle,
    order: OrderRequest,
) -> Result<Value, String> {
    let settings = storage::read_settings(&app)?;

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
    let est = estimate_cost(&order).await?;
    if est > max {
        return Err(format!(
            "GUARDRAIL: estimated order value ${est:.2} exceeds the ${max:.2} per-order limit set in Settings"
        ));
    }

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
    request(&app, reqwest::Method::POST, "/v2/orders", Some(body)).await
}
