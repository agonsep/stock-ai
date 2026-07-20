//! Settings persistence: a single JSON file in the OS app-data directory.
//! Also holds the local holdings cache (last fetched SnapTrade holdings).

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::PathBuf;
use tauri::Manager;

#[derive(Debug, Serialize, Deserialize, Default, Clone)]
#[serde(default)]
pub struct SnapTradeSettings {
    pub client_id: String,
    pub consumer_key: String,
    pub user_id: String,
    pub user_secret: String,
    /// OAuth device-flow credentials (personal accounts). When an access
    /// token is present it takes precedence over the signature flow above.
    pub oauth_client_id: String,
    pub oauth_access_token: String,
    pub oauth_refresh_token: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(default)]
pub struct AlpacaSettings {
    pub api_key: String,
    pub api_secret: String,
    /// true = paper-trading endpoint. Live trading must be opted into explicitly.
    pub paper: bool,
}

impl Default for AlpacaSettings {
    fn default() -> Self {
        AlpacaSettings {
            api_key: String::new(),
            api_secret: String::new(),
            paper: true,
        }
    }
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(default)]
pub struct AgentSettings {
    pub anthropic_api_key: String,
    pub model: String,
    /// Hard cap on the estimated dollar value of any single order.
    pub max_order_usd: f64,
    /// Minutes between autonomous trading cycles.
    pub auto_interval_mins: u64,
    /// Max autonomous orders per (UTC) day.
    pub auto_max_trades_per_day: u32,
    /// Max total estimated dollars across autonomous orders per day.
    pub auto_max_daily_notional_usd: f64,
    /// Max value of a single symbol's position as a percent of account equity
    /// (checked when the autopilot buys).
    pub auto_max_position_pct: f64,
    /// Circuit breaker: autonomous trading halts if equity has dropped more
    /// than this percent from the previous trading day's close.
    pub auto_max_daily_loss_pct: f64,
}

impl Default for AgentSettings {
    fn default() -> Self {
        AgentSettings {
            anthropic_api_key: String::new(),
            model: "claude-opus-4-8".into(),
            max_order_usd: 100.0,
            auto_interval_mins: 15,
            auto_max_trades_per_day: 5,
            auto_max_daily_notional_usd: 300.0,
            auto_max_position_pct: 20.0,
            auto_max_daily_loss_pct: 2.0,
        }
    }
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(default)]
pub struct Settings {
    pub watchlist: Vec<String>,
    pub refresh_secs: u64,
    pub snaptrade: SnapTradeSettings,
    pub alpaca: AlpacaSettings,
    pub agent: AgentSettings,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            watchlist: vec![
                "AAPL".into(),
                "MSFT".into(),
                "GOOGL".into(),
                "AMZN".into(),
                "NVDA".into(),
                "^GSPC".into(),
            ],
            refresh_secs: 20,
            snaptrade: SnapTradeSettings::default(),
            alpaca: AlpacaSettings::default(),
            agent: AgentSettings::default(),
        }
    }
}

fn settings_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("settings.json"))
}

/// Internal settings read used by other modules (e.g. the Alpaca guardrails).
pub fn read_settings(app: &tauri::AppHandle) -> Result<Settings, String> {
    let path = settings_path(app)?;
    if !path.exists() {
        return Ok(Settings::default());
    }
    let text = fs::read_to_string(&path).map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn load_settings(app: tauri::AppHandle) -> Result<Settings, String> {
    read_settings(&app)
}

/// Internal settings write used by other modules (e.g. OAuth token storage).
pub fn write_settings(app: &tauri::AppHandle, settings: &Settings) -> Result<(), String> {
    let path = settings_path(app)?;
    let text = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    fs::write(&path, text).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_settings(app: tauri::AppHandle, settings: Settings) -> Result<(), String> {
    write_settings(&app, &settings)
}

// ---- JSON caches (holdings, AI ratings) ----
// Stored as opaque JSON: the shapes are owned by the frontend (HoldingsCache /
// RatingsCache in types.ts) and nothing in Rust depends on them. File names
// are fixed here — the frontend never chooses paths.

fn cache_path(app: &tauri::AppHandle, file: &str) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join(file))
}

fn load_cache(app: &tauri::AppHandle, file: &str) -> Result<Value, String> {
    let path = cache_path(app, file)?;
    if !path.exists() {
        return Ok(Value::Null);
    }
    let text = fs::read_to_string(&path).map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map_err(|e| e.to_string())
}

/// Persist a cache; null clears it (e.g. holdings on sign-out).
fn save_cache(app: &tauri::AppHandle, file: &str, cache: &Value) -> Result<(), String> {
    let path = cache_path(app, file)?;
    if cache.is_null() {
        if path.exists() {
            fs::remove_file(&path).map_err(|e| e.to_string())?;
        }
        return Ok(());
    }
    let text = serde_json::to_string_pretty(cache).map_err(|e| e.to_string())?;
    fs::write(&path, text).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn load_holdings_cache(app: tauri::AppHandle) -> Result<Value, String> {
    load_cache(&app, "holdings.json")
}

#[tauri::command]
pub fn save_holdings_cache(app: tauri::AppHandle, cache: Value) -> Result<(), String> {
    save_cache(&app, "holdings.json", &cache)
}

#[tauri::command]
pub fn load_ratings_cache(app: tauri::AppHandle) -> Result<Value, String> {
    load_cache(&app, "ratings.json")
}

#[tauri::command]
pub fn save_ratings_cache(app: tauri::AppHandle, cache: Value) -> Result<(), String> {
    save_cache(&app, "ratings.json", &cache)
}
