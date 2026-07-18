import { useEffect, useRef, useState } from "react";
import {
  AreaSeries,
  ColorType,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts";
import { changePct, fmtChange, fmtPrice, getHistory } from "../api";
import type { Quote } from "../types";

const RANGES: { label: string; range: string; interval: string; intraday: boolean }[] = [
  { label: "1D", range: "1d", interval: "5m", intraday: true },
  { label: "5D", range: "5d", interval: "15m", intraday: true },
  { label: "1M", range: "1mo", interval: "1d", intraday: false },
  { label: "6M", range: "6mo", interval: "1d", intraday: false },
  { label: "YTD", range: "ytd", interval: "1d", intraday: false },
  { label: "1Y", range: "1y", interval: "1d", intraday: false },
  { label: "5Y", range: "5y", interval: "1wk", intraday: false },
  { label: "Max", range: "max", interval: "1mo", intraday: false },
];

interface Props {
  symbol: string;
  quote?: Quote;
}

export default function DetailChart({ symbol, quote }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Area"> | null>(null);
  const [rangeIdx, setRangeIdx] = useState(0);
  const [error, setError] = useState<string | null>(null);

  // Create the chart once.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const style = getComputedStyle(document.documentElement);
    const chart = createChart(el, {
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: style.getPropertyValue("--text-muted").trim() || "#8b949e",
        fontSize: 11,
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: "rgba(139, 148, 158, 0.08)" },
        horzLines: { color: "rgba(139, 148, 158, 0.08)" },
      },
      rightPriceScale: { borderVisible: false },
      timeScale: { borderVisible: false },
      crosshair: {
        horzLine: { labelBackgroundColor: "#3d444d" },
        vertLine: { labelBackgroundColor: "#3d444d" },
      },
      autoSize: true,
    });
    chartRef.current = chart;
    return () => {
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, []);

  // (Re)load data when symbol or range changes.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    let cancelled = false;
    const { range, interval, intraday } = RANGES[rangeIdx];
    setError(null);

    getHistory(symbol, range, interval)
      .then((h) => {
        if (cancelled || !chartRef.current) return;
        const closes = h.candles
          .filter((c) => c.close != null)
          .map((c) => ({ time: c.time as UTCTimestamp, value: c.close as number }));
        const first = closes[0]?.value;
        const last = closes[closes.length - 1]?.value;
        const base = intraday ? h.prev_close ?? first : first;
        const up = last != null && base != null ? last >= base : true;
        const line = up ? "#26a69a" : "#ef5350";
        const fill = up ? "rgba(38, 166, 154, 0.25)" : "rgba(239, 83, 80, 0.25)";

        if (seriesRef.current) {
          chartRef.current.removeSeries(seriesRef.current);
          seriesRef.current = null;
        }
        const series = chartRef.current.addSeries(AreaSeries, {
          lineColor: line,
          topColor: fill,
          bottomColor: "rgba(0,0,0,0)",
          lineWidth: 2,
          priceLineVisible: false,
          lastValueVisible: true,
        });
        series.setData(closes);
        if (intraday && h.prev_close != null) {
          series.createPriceLine({
            price: h.prev_close,
            color: "#8b949e",
            lineWidth: 1,
            lineStyle: 3,
            axisLabelVisible: true,
            title: "prev close",
          });
        }
        seriesRef.current = series;
        chartRef.current.applyOptions({
          timeScale: { timeVisible: intraday, secondsVisible: false, borderVisible: false },
        });
        chartRef.current.timeScale().fitContent();
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      });

    return () => {
      cancelled = true;
    };
  }, [symbol, rangeIdx]);

  const pct = quote ? changePct(quote.price, quote.prev_close) : null;
  const abs =
    quote && quote.price != null && quote.prev_close != null
      ? quote.price - quote.prev_close
      : null;
  const dir = pct == null ? "" : pct >= 0 ? "up" : "down";

  return (
    <div className="detail">
      <div className="detail-header">
        <div>
          <div className="detail-symbol">
            {symbol}
            {quote?.market_state && (
              <span className="market-state">{quote.market_state}</span>
            )}
          </div>
          <div className="detail-name">{quote?.name ?? ""}</div>
        </div>
        <div className="detail-price">
          <div className="big-price">{fmtPrice(quote?.price, quote?.currency ?? "USD")}</div>
          <div className={`big-change ${dir}`}>
            {fmtChange(abs)} ({fmtChange(pct, "%")})
          </div>
        </div>
      </div>
      <div className="range-row" role="tablist">
        {RANGES.map((r, i) => (
          <button
            key={r.label}
            role="tab"
            aria-selected={i === rangeIdx}
            className={`range-btn ${i === rangeIdx ? "active" : ""}`}
            onClick={() => setRangeIdx(i)}
          >
            {r.label}
          </button>
        ))}
      </div>
      {error && <div className="error-banner">{error}</div>}
      <div ref={containerRef} className="chart-container" />
    </div>
  );
}
