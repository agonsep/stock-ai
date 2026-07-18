mod alpaca;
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
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
