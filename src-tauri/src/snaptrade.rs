//! Minimal SnapTrade REST client (https://docs.snaptrade.com).
//! SnapTrade is the aggregator that provides the authenticated connection to
//! Fidelity (and other brokerages). Every request is signed with an
//! HMAC-SHA256 signature over {content, path, query} using the consumer key.

use base64::Engine;
use hmac::{Hmac, Mac};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::Sha256;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::storage;

const BASE: &str = "https://api.snaptrade.com";

type HmacSha256 = Hmac<Sha256>;

fn timestamp() -> String {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs().to_string())
        .unwrap_or_default()
}

/// Build the signed request. `query` pairs must be in the exact order they are
/// appended to the URL; SnapTrade signs the literal query string.
async fn request(
    method: reqwest::Method,
    path: &str,
    consumer_key: &str,
    query: Vec<(String, String)>,
    body: Option<Value>,
) -> Result<Value, String> {
    let query_string = query
        .iter()
        .map(|(k, v)| format!("{}={}", k, urlencoding::encode(v)))
        .collect::<Vec<_>>()
        .join("&");

    // serde_json's default Map is sorted (BTreeMap) and to_string is compact,
    // which matches SnapTrade's `json.dumps(..., separators=(",",":"), sort_keys=True)`.
    let sig_object = json!({
        "content": body.clone().unwrap_or(Value::Null),
        "path": path,
        "query": query_string,
    });
    let sig_content = serde_json::to_string(&sig_object).map_err(|e| e.to_string())?;
    let mut mac = HmacSha256::new_from_slice(consumer_key.as_bytes())
        .map_err(|e| e.to_string())?;
    mac.update(sig_content.as_bytes());
    let signature = base64::engine::general_purpose::STANDARD.encode(mac.finalize().into_bytes());

    let url = format!("{BASE}{path}?{query_string}");
    let client = reqwest::Client::new();
    let mut req = client
        .request(method, &url)
        .header("Signature", signature)
        .header("Accept", "application/json");
    if let Some(b) = &body {
        req = req.json(b);
    }
    let resp = req.send().await.map_err(|e| format!("network error: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| e.to_string())?;
    let parsed: Value = serde_json::from_str(&text).unwrap_or(Value::String(text.clone()));
    if !status.is_success() {
        let mut detail = parsed
            .get("detail")
            .and_then(|v| v.as_str())
            .map(String::from)
            .unwrap_or(text);
        if status.as_u16() == 410 || status.as_u16() == 400 {
            detail.push_str(
                " — note: personal SnapTrade accounts cannot use the signed-key API; use \"Sign in with SnapTrade\" in the Portfolio tab instead.",
            );
        }
        return Err(format!("SnapTrade HTTP {status}: {detail}"));
    }
    Ok(parsed)
}

fn base_query(client_id: &str) -> Vec<(String, String)> {
    vec![
        ("clientId".into(), client_id.to_string()),
        ("timestamp".into(), timestamp()),
    ]
}

/// Personal API keys (the default for individual signups) resolve the user
/// from the key itself — userId/userSecret must be OMITTED. Commercial keys
/// pass both. We include them only when both are present.
fn user_query(client_id: &str, user_id: &str, user_secret: &str) -> Vec<(String, String)> {
    let mut q = base_query(client_id);
    if !user_id.trim().is_empty() && !user_secret.trim().is_empty() {
        q.push(("userId".into(), user_id.trim().to_string()));
        q.push(("userSecret".into(), user_secret.trim().to_string()));
    }
    q
}

/// Register this app user with SnapTrade. Returns { userId, userSecret } —
/// the userSecret must be stored and reused for all later calls.
#[tauri::command]
pub async fn snaptrade_register(
    client_id: String,
    consumer_key: String,
    user_id: String,
) -> Result<Value, String> {
    request(
        reqwest::Method::POST,
        "/api/v1/snapTrade/registerUser",
        &consumer_key,
        base_query(&client_id),
        Some(json!({ "userId": user_id })),
    )
    .await
}

/// Get a one-time Connection Portal URL where the user logs in to Fidelity.
#[tauri::command]
pub async fn snaptrade_login_url(
    client_id: String,
    consumer_key: String,
    user_id: String,
    user_secret: String,
    broker: Option<String>,
) -> Result<Value, String> {
    let mut body = json!({ "immediateRedirect": false, "connectionType": "read" });
    if let Some(b) = broker.filter(|b| !b.is_empty()) {
        body["broker"] = Value::String(b);
    }
    request(
        reqwest::Method::POST,
        "/api/v1/snapTrade/login",
        &consumer_key,
        user_query(&client_id, &user_id, &user_secret),
        Some(body),
    )
    .await
}

/// Data commands read credentials from settings and pick the auth mode:
/// OAuth bearer (personal accounts) when a token is stored, otherwise the
/// signed-request flow (commercial keys).
async fn get_data(app: &tauri::AppHandle, path: &str) -> Result<Value, String> {
    let s = storage::read_settings(app)?;
    if !s.snaptrade.oauth_access_token.trim().is_empty() {
        return bearer_get(app, path).await;
    }
    if s.snaptrade.consumer_key.trim().is_empty() {
        return Err("Not connected to SnapTrade — use \"Sign in with SnapTrade\" in the Portfolio tab.".into());
    }
    request(
        reqwest::Method::GET,
        path,
        &s.snaptrade.consumer_key,
        user_query(&s.snaptrade.client_id, &s.snaptrade.user_id, &s.snaptrade.user_secret),
        None,
    )
    .await
}

#[tauri::command]
pub async fn snaptrade_accounts(app: tauri::AppHandle) -> Result<Value, String> {
    get_data(&app, "/api/v1/accounts").await
}

#[tauri::command]
pub async fn snaptrade_holdings(
    app: tauri::AppHandle,
    account_id: String,
) -> Result<Value, String> {
    let s = storage::read_settings(&app)?;
    if s.snaptrade.oauth_access_token.trim().is_empty() {
        // Commercial signed-key mode: the umbrella holdings endpoint still exists.
        return get_data(&app, &format!("/api/v1/accounts/{account_id}/holdings")).await;
    }
    // Personal OAuth mode: /holdings returns 410 Gone — compose the same shape
    // from the endpoints that replaced it.
    let account = bearer_get(&app, &format!("/api/v1/accounts/{account_id}")).await?;
    let balances = bearer_get(&app, &format!("/api/v1/accounts/{account_id}/balances")).await?;
    let positions = bearer_get(&app, &format!("/api/v1/accounts/{account_id}/positions")).await?;
    let total_value = account
        .pointer("/balance/total")
        .map(|t| {
            json!({
                "value": t.get("amount").cloned().unwrap_or(Value::Null),
                "currency": t.get("currency").cloned().unwrap_or(Value::Null),
            })
        })
        .unwrap_or(Value::Null);
    Ok(json!({
        "account": account,
        "balances": balances,
        "positions": positions,
        "total_value": total_value,
    }))
}

// ---------------------------------------------------------------------------
// OAuth device flow (personal accounts).
//
// SnapTrade's authorization server (discovered via
// /.well-known/oauth-authorization-server) supports dynamic client
// registration and the device-code grant, so no pre-provisioned keys are
// needed: register a public client once, show the user a code, they approve
// in the SnapTrade dashboard, and we poll for tokens.
// ---------------------------------------------------------------------------

async fn oauth_post_form(url: &str, params: &[(&str, &str)]) -> Result<(u16, Value), String> {
    let client = reqwest::Client::new();
    let resp = client
        .post(url)
        .form(params)
        .send()
        .await
        .map_err(|e| format!("network error: {e}"))?;
    let status = resp.status().as_u16();
    let text = resp.text().await.map_err(|e| e.to_string())?;
    let body = serde_json::from_str(&text).unwrap_or(Value::String(text));
    Ok((status, body))
}

/// Ensure we have a registered OAuth client id, creating one via dynamic
/// client registration if needed.
async fn ensure_oauth_client(app: &tauri::AppHandle) -> Result<String, String> {
    let mut settings = storage::read_settings(app)?;
    if !settings.snaptrade.oauth_client_id.trim().is_empty() {
        return Ok(settings.snaptrade.oauth_client_id.clone());
    }
    let client = reqwest::Client::new();
    let resp = client
        .post(format!("{BASE}/oauth/register/"))
        .json(&json!({
            "client_name": "Stock AI",
            "grant_types": ["urn:ietf:params:oauth:grant-type:device_code", "refresh_token"],
            "response_types": [],
            "token_endpoint_auth_method": "none",
            "scope": "read",
        }))
        .send()
        .await
        .map_err(|e| format!("network error: {e}"))?;
    let body: Value = resp.json().await.map_err(|e| e.to_string())?;
    let client_id = body
        .get("client_id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| format!("client registration failed: {body}"))?
        .to_string();
    settings.snaptrade.oauth_client_id = client_id.clone();
    storage::write_settings(app, &settings)?;
    Ok(client_id)
}

#[derive(Debug, Serialize)]
pub struct DeviceAuth {
    pub verification_uri_complete: String,
    pub user_code: String,
    pub device_code: String,
    pub interval: u64,
    pub expires_in: u64,
}

#[tauri::command]
pub async fn snaptrade_oauth_start(app: tauri::AppHandle) -> Result<DeviceAuth, String> {
    let client_id = ensure_oauth_client(&app).await?;
    let (status, body) = oauth_post_form(
        &format!("{BASE}/oauth/device_authorization/"),
        &[("client_id", client_id.as_str()), ("scope", "read")],
    )
    .await?;
    if status >= 300 {
        return Err(format!("device authorization failed (HTTP {status}): {body}"));
    }
    let s = |k: &str| body.get(k).and_then(|v| v.as_str()).map(String::from);
    let n = |k: &str| body.get(k).and_then(|v| v.as_u64());
    Ok(DeviceAuth {
        verification_uri_complete: s("verification_uri_complete")
            .or_else(|| s("verification_uri"))
            .ok_or("no verification URI in response")?,
        user_code: s("user_code").unwrap_or_default(),
        device_code: s("device_code").ok_or("no device_code in response")?,
        interval: n("interval").unwrap_or(5),
        expires_in: n("expires_in").unwrap_or(1800),
    })
}

fn save_tokens(app: &tauri::AppHandle, body: &Value) -> Result<(), String> {
    let access = body
        .get("access_token")
        .and_then(|v| v.as_str())
        .ok_or_else(|| format!("no access_token in token response: {body}"))?;
    let mut settings = storage::read_settings(app)?;
    settings.snaptrade.oauth_access_token = access.to_string();
    if let Some(rt) = body.get("refresh_token").and_then(|v| v.as_str()) {
        settings.snaptrade.oauth_refresh_token = rt.to_string();
    }
    storage::write_settings(app, &settings)
}

/// One poll attempt of the token endpoint. Returns "pending", "slow_down",
/// or "ok" (tokens saved). The frontend drives the polling loop.
#[tauri::command]
pub async fn snaptrade_oauth_poll(
    app: tauri::AppHandle,
    device_code: String,
) -> Result<String, String> {
    let client_id = ensure_oauth_client(&app).await?;
    let (status, body) = oauth_post_form(
        &format!("{BASE}/oauth/token/"),
        &[
            ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
            ("device_code", device_code.as_str()),
            ("client_id", client_id.as_str()),
        ],
    )
    .await?;
    if status < 300 {
        save_tokens(&app, &body)?;
        return Ok("ok".into());
    }
    match body.get("error").and_then(|v| v.as_str()) {
        Some("authorization_pending") => Ok("pending".into()),
        Some("slow_down") => Ok("slow_down".into()),
        Some(e) => Err(format!("sign-in failed: {e}")),
        None => Err(format!("sign-in failed (HTTP {status}): {body}")),
    }
}

#[tauri::command]
pub fn snaptrade_oauth_signout(app: tauri::AppHandle) -> Result<(), String> {
    let mut settings = storage::read_settings(&app)?;
    settings.snaptrade.oauth_access_token = String::new();
    settings.snaptrade.oauth_refresh_token = String::new();
    storage::write_settings(&app, &settings)
}

async fn refresh_tokens(app: &tauri::AppHandle) -> Result<String, String> {
    let settings = storage::read_settings(app)?;
    let rt = settings.snaptrade.oauth_refresh_token.clone();
    if rt.trim().is_empty() {
        return Err("SnapTrade session expired — sign in again from the Portfolio tab.".into());
    }
    let client_id = ensure_oauth_client(app).await?;
    let (status, body) = oauth_post_form(
        &format!("{BASE}/oauth/token/"),
        &[
            ("grant_type", "refresh_token"),
            ("refresh_token", rt.as_str()),
            ("client_id", client_id.as_str()),
        ],
    )
    .await?;
    if status >= 300 {
        return Err("SnapTrade session expired — sign in again from the Portfolio tab.".into());
    }
    save_tokens(app, &body)?;
    Ok(storage::read_settings(app)?.snaptrade.oauth_access_token)
}

/// Bearer-authenticated GET with a single refresh-and-retry on 401.
async fn bearer_get(app: &tauri::AppHandle, path: &str) -> Result<Value, String> {
    let mut token = storage::read_settings(app)?.snaptrade.oauth_access_token;
    for attempt in 0..2 {
        let client = reqwest::Client::new();
        let resp = client
            .get(format!("{BASE}{path}"))
            .header("Authorization", format!("Bearer {}", token.trim()))
            .header("Accept", "application/json")
            .send()
            .await
            .map_err(|e| format!("network error: {e}"))?;
        let status = resp.status();
        let text = resp.text().await.map_err(|e| e.to_string())?;
        if status.as_u16() == 401 && attempt == 0 {
            token = refresh_tokens(app).await?;
            continue;
        }
        let parsed: Value = serde_json::from_str(&text).unwrap_or(Value::String(text.clone()));
        if !status.is_success() {
            let detail = parsed
                .get("detail")
                .and_then(|v| v.as_str())
                .map(String::from)
                .unwrap_or(text);
            return Err(format!("SnapTrade HTTP {status}: {detail}"));
        }
        return Ok(parsed);
    }
    unreachable!()
}
