//! Settings persistence: a single JSON file in the OS app-data directory.

use serde::{Deserialize, Serialize};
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
}

impl Default for AgentSettings {
    fn default() -> Self {
        AgentSettings {
            anthropic_api_key: String::new(),
            model: "claude-opus-4-8".into(),
            max_order_usd: 100.0,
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
