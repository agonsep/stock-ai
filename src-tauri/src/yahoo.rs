use serde::{Deserialize, Serialize};
use serde_json::Value;

const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(UA)
        .build()
        .map_err(|e| e.to_string())
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Quote {
    pub symbol: String,
    pub name: Option<String>,
    pub price: Option<f64>,
    pub prev_close: Option<f64>,
    pub currency: Option<String>,
    pub market_state: Option<String>,
    /// Intraday closes for the sparkline (nulls removed)
    pub sparkline: Vec<f64>,
}

#[derive(Debug, Serialize)]
pub struct Candle {
    pub time: i64,
    pub open: Option<f64>,
    pub high: Option<f64>,
    pub low: Option<f64>,
    pub close: Option<f64>,
    pub volume: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct History {
    pub symbol: String,
    pub prev_close: Option<f64>,
    pub candles: Vec<Candle>,
}

async fn fetch_chart(symbol: &str, range: &str, interval: &str) -> Result<Value, String> {
    let url = format!(
        "https://query1.finance.yahoo.com/v8/finance/chart/{}?range={}&interval={}&includePrePost=false",
        urlencoding::encode(symbol),
        range,
        interval
    );
    let resp = client()?
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("network error: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Yahoo returned HTTP {} for {symbol}", resp.status()));
    }
    let body: Value = resp.json().await.map_err(|e| e.to_string())?;
    if let Some(err) = body.pointer("/chart/error") {
        if !err.is_null() {
            let desc = err
                .pointer("/description")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown error");
            return Err(format!("{symbol}: {desc}"));
        }
    }
    body.pointer("/chart/result/0")
        .cloned()
        .ok_or_else(|| format!("{symbol}: empty chart result"))
}

fn f64_at(v: &Value, ptr: &str) -> Option<f64> {
    v.pointer(ptr).and_then(|x| x.as_f64())
}

async fn quote_for(symbol: String) -> Result<Quote, String> {
    let result = fetch_chart(&symbol, "1d", "5m").await?;
    let meta = result.pointer("/meta").cloned().unwrap_or(Value::Null);
    let sparkline: Vec<f64> = result
        .pointer("/indicators/quote/0/close")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(|x| x.as_f64()).collect())
        .unwrap_or_default();
    let name = meta
        .get("longName")
        .or_else(|| meta.get("shortName"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    Ok(Quote {
        symbol: meta
            .get("symbol")
            .and_then(|v| v.as_str())
            .unwrap_or(&symbol)
            .to_string(),
        name,
        price: f64_at(&meta, "/regularMarketPrice"),
        prev_close: f64_at(&meta, "/chartPreviousClose").or(f64_at(&meta, "/previousClose")),
        currency: meta.get("currency").and_then(|v| v.as_str()).map(String::from),
        market_state: meta
            .get("marketState")
            .and_then(|v| v.as_str())
            .map(String::from),
        sparkline,
    })
}

/// Fetch quotes for many symbols concurrently. Symbols that fail come back
/// with a null price so one bad ticker doesn't break the whole refresh.
#[tauri::command]
pub async fn get_quotes(symbols: Vec<String>) -> Result<Vec<Quote>, String> {
    let futures = symbols.into_iter().map(|s| async move {
        match quote_for(s.clone()).await {
            Ok(q) => q,
            Err(_) => Quote {
                symbol: s,
                name: None,
                price: None,
                prev_close: None,
                currency: None,
                market_state: None,
                sparkline: vec![],
            },
        }
    });
    Ok(futures::future::join_all(futures).await)
}

#[tauri::command]
pub async fn get_history(symbol: String, range: String, interval: String) -> Result<History, String> {
    let result = fetch_chart(&symbol, &range, &interval).await?;
    let timestamps: Vec<i64> = result
        .pointer("/timestamp")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(|x| x.as_i64()).collect())
        .unwrap_or_default();
    let q = result.pointer("/indicators/quote/0").cloned().unwrap_or(Value::Null);
    let series = |key: &str| -> Vec<Option<f64>> {
        q.get(key)
            .and_then(|v| v.as_array())
            .map(|arr| arr.iter().map(|x| x.as_f64()).collect())
            .unwrap_or_default()
    };
    let (open, high, low, close, volume) = (
        series("open"),
        series("high"),
        series("low"),
        series("close"),
        series("volume"),
    );
    let get = |v: &Vec<Option<f64>>, i: usize| v.get(i).copied().flatten();
    let candles = timestamps
        .iter()
        .enumerate()
        .map(|(i, t)| Candle {
            time: *t,
            open: get(&open, i),
            high: get(&high, i),
            low: get(&low, i),
            close: get(&close, i),
            volume: get(&volume, i),
        })
        .filter(|c| c.close.is_some())
        .collect();
    let meta = result.pointer("/meta").cloned().unwrap_or(Value::Null);
    Ok(History {
        symbol,
        prev_close: f64_at(&meta, "/chartPreviousClose").or(f64_at(&meta, "/previousClose")),
        candles,
    })
}

#[derive(Debug, Serialize)]
pub struct SearchResult {
    pub symbol: String,
    pub name: String,
    pub exchange: String,
    pub kind: String,
}

#[tauri::command]
pub async fn search_symbols(query: String) -> Result<Vec<SearchResult>, String> {
    let url = format!(
        "https://query1.finance.yahoo.com/v1/finance/search?q={}&quotesCount=8&newsCount=0",
        urlencoding::encode(&query)
    );
    let body: Value = client()?
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("network error: {e}"))?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    let results = body
        .pointer("/quotes")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|q| {
                    let symbol = q.get("symbol")?.as_str()?.to_string();
                    Some(SearchResult {
                        symbol,
                        name: q
                            .get("longname")
                            .or_else(|| q.get("shortname"))
                            .and_then(|v| v.as_str())
                            .unwrap_or_default()
                            .to_string(),
                        exchange: q
                            .get("exchDisp")
                            .and_then(|v| v.as_str())
                            .unwrap_or_default()
                            .to_string(),
                        kind: q
                            .get("quoteType")
                            .and_then(|v| v.as_str())
                            .unwrap_or_default()
                            .to_string(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(results)
}
