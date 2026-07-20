mod alpaca;
mod autopilot;
mod snaptrade;
mod storage;
mod yahoo;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            yahoo::get_quotes,
            yahoo::get_history,
            yahoo::search_symbols,
            storage::load_settings,
            storage::save_settings,
            storage::load_holdings_cache,
            storage::save_holdings_cache,
            storage::load_ratings_cache,
            storage::save_ratings_cache,
            snaptrade::snaptrade_register,
            snaptrade::snaptrade_login_url,
            snaptrade::snaptrade_accounts,
            snaptrade::snaptrade_holdings,
            snaptrade::snaptrade_oauth_start,
            snaptrade::snaptrade_oauth_poll,
            snaptrade::snaptrade_oauth_signout,
            alpaca::alpaca_account,
            alpaca::alpaca_positions,
            alpaca::alpaca_open_orders,
            alpaca::alpaca_submit_order,
            alpaca::alpaca_cancel_order,
            alpaca::alpaca_clock,
            alpaca::alpaca_news,
            autopilot::journal_read,
            autopilot::journal_append_cycle,
            autopilot::auto_status,
            autopilot::alpaca_submit_auto_order,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
