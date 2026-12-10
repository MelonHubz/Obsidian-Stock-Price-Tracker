# Stock Price Tracker for Obsidian

Live stock and crypto prices from Yahoo Finance, right in your notes. Type a ticker for a quick quote line, or drop in an interactive chart or a sparkline list.

## 1. Quick quotes

Type `$TSLA` and press **space**. A line with price, bid, ask, daily change and a timestamp appears below, followed by a live chart. Both refresh every minute while the note is open. You can turn the auto-chart off or change its default range and style in the plugin settings.

```
$TSLA
🟢 **TSLA**: $250.00 | Bid: $249.95 | Ask: $250.05 | +3.20 (+1.30%) | ⏰ 10:15:32 AM
```

Crypto shortcuts: `$BTC`, `$ETH`, `$DOGE`, `$ADA`, `$SOL`, `$XRP` map to their `-USD` pairs.

## 2. Interactive charts

Use the command **Insert stock chart** (or write the block yourself):

````
```stock-chart
symbol: AAPL
range: 1D
type: area
```
````

Pre-market and after-hours trading appears in gray (shaded background, gray line, gray volume), with an "After hours" or "Pre-market" price shown under the header. The chart shows the price, change over the selected range, volume bars, a dashed previous-close line on 1D, and a hover tooltip with date and prices. Click the range buttons (1D, 5D, 1M, 3M, 6M, YTD, 1Y, 5Y, Max) and the Line / Area / Candles buttons to switch views. Crypto also gets a 24H range. 1D and 5D charts refresh every minute.

| Option | Values | Default |
| --- | --- | --- |
| `symbol` | any Yahoo Finance symbol (`AAPL`, `BTC`, `^GSPC`, `VWRA.L`) | required |
| `range` | `24H`, `1D`, `5D`, `1M`, `3M`, `6M`, `YTD`, `1Y`, `5Y`, `Max` | `1D` |
| `type` | `line`, `area`, `candle` | `area` |
| `volume` | `true`, `false` | `true` |
| `extended` | `false` to hide pre-market and after-hours (shown in gray on 1D and 5D) | `true` |
| `height` | chart height, 120–500 | `220` |
| `ranges` | which range buttons to show, e.g. `1D, 1M, 1Y` | all |

## 3. Sparkline list

Use **Insert stock sparkline list**, or:

````
```stock-sparkline
symbols: AAPL, MSFT, TSLA, BTC
range: 1D
```
````

Shows price, percent change for the range, and a small colored trend line for each symbol (up to 25).

## Installation

### Community plugins
Search for **Stock Price Tracker** in **Settings → Community plugins**.

### Manual
1. Download `main.js`, `manifest.json` and `styles.css` from the [latest release](../../releases/latest).
2. Put them in `<your vault>/.obsidian/plugins/stock-price-tracker/`.
3. Enable the plugin under **Settings → Community plugins**.

## Network use

This plugin sends requests to Yahoo Finance (`query1.finance.yahoo.com`) to fetch quotes and chart data. Only ticker symbols are sent. No note content, personal data or analytics are collected or transmitted. No API key or account is needed.

## Development

```bash
npm install
npm run dev      # watch mode
npm run build    # production build
```

## Disclaimer

Data comes from Yahoo Finance's unofficial public endpoint. It is undocumented and may change, rate-limit or stop working at any time. Quotes may be delayed. This plugin is for convenience only and is **not financial advice**.

## License

MIT
