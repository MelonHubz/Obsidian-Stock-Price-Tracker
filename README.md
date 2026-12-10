# Stock Price Tracker for Obsidian

Live stock and crypto prices from Yahoo Finance, right in your notes. Type a ticker like `$TSLA` and press space to get a quote and a live chart, or add interactive charts and sparkline lists anywhere.

## 1. Quick quotes with an automatic chart

Type `$TSLA` and press **space**. The plugin adds:

1. a quote line with price, bid, ask, daily change and a timestamp, and
2. a live chart right underneath it.

Both refresh every minute while the note is open.

```
$TSLA
🟢 **TSLA**: $250.00 | Bid: $249.95 | Ask: $250.05 | +3.20 (+1.30%) | ⏰ 10:15:32 AM
(chart appears here)
```

### Get quote for this line

Put the cursor on a line with a `$TICKER`, press `Ctrl+P` and run **Get quote for this line**. It adds the quote, or refreshes it if one is already there.

Crypto shortcuts: `$BTC`, `$ETH`, `$DOGE`, `$ADA`, `$SOL`, `$XRP` map to their `-USD` pairs.

### Turn the automatic chart on or off

1. Open Obsidian **Settings** (the gear icon at the bottom left, or press `Ctrl+,`).
2. In the left list, under **Community plugins**, click **Stock Price Tracker**.
   (If you don't see it there, go to **Community plugins → Installed plugins** and click the gear icon next to Stock Price Tracker.)
3. Switch **Show chart under quotes** on or off.
   - **On** (default): typing `$TSLA` + space adds the quote line and a chart.
   - **Off**: typing `$TSLA` + space adds only the quote line.

The same settings page lets you change:

| Setting | What it does |
| --- | --- |
| Show chart under quotes | Adds a chart under each new quote (on by default) |
| Show pre-market and after-hours | Shows extended-hours trading in gray on 1D and 5D charts |
| Default chart range | The range new charts start on (1D, 5D, 1M, 3M, 6M, YTD, 1Y, 5Y, Max) |
| Default chart style | Area, Line or Candles |

Settings apply to quotes you type from then on. Charts already in your notes stay as they are. To remove one, delete its ` ```stock-chart ` block (the lines from the opening ` ``` ` to the closing ` ``` `).

## 2. Interactive charts

Charts are added automatically under quotes, but you can also place one anywhere, for any symbol, without a quote line. Press `Ctrl+P` and run **Insert stock chart**, or write the block yourself:

````
```stock-chart
symbol: AAPL
range: 1D
type: area
```
````

Pre-market and after-hours trading appears in gray (shaded background, gray line, gray volume), with an "After hours" or "Pre-market" price shown under the header. The chart shows the price, change over the selected range, volume bars, a dashed previous-close line on 1D, and a hover tooltip with date and prices. Click the range buttons (1D, 5D, 1M, 3M, 6M, YTD, 1Y, 5Y, Max) and the Line / Area / Candles buttons to switch views. Crypto also gets a 24H range. Charts refresh every minute.

| Option | Values | Default |
| --- | --- | --- |
| `symbol` | any Yahoo Finance symbol (`AAPL`, `BTC`, `^GSPC`, `VWRA.L`) | required |
| `range` | `24H`, `1D`, `5D`, `1M`, `3M`, `6M`, `YTD`, `1Y`, `5Y`, `Max` | `1D` |
| `type` | `line`, `area`, `candle` | `area` |
| `volume` | `true`, `false` | `true` |
| `extended` | `false` to hide pre-market and after-hours (shown in gray on 1D and 5D) | `true` |
| `height` | chart height, 120–500 | `220` |
| `ranges` | which range buttons to show, e.g. `1D, 1M, 1Y` | all |

## 3. Sparkline lists

Sparklines are **not** added automatically. They are a table of several symbols at once, so you add one when you want it. Press `Ctrl+P` and run **Insert stock sparkline list**, or write the block yourself:

````
```stock-sparkline
symbols: AAPL, MSFT, TSLA, BTC
range: 1D
```
````

Edit the `symbols` line to list the tickers you want (up to 25, separated by commas) and `range` to pick the period (`1D`, `5D`, `1M`, `3M`, `6M`, `YTD`, `1Y`, `5Y`, `Max`). Each row shows the price, the percent change for that range, and a small green or red trend line. Rows refresh every minute.

## Installation

### Community plugins
Search for **Stock Price Tracker** in **Settings → Community plugins**.

### Manual
1. Download `main.js`, `manifest.json` and `styles.css` from the [latest release](../../releases/latest).
2. Put them in `<your vault>/.obsidian/plugins/stock-price-tracker/`.
3. Restart Obsidian, then enable the plugin under **Settings → Community plugins**.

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
