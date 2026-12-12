# Stock Price Tracker for Obsidian

Live stock and crypto prices from Yahoo Finance, right in your notes. Type a ticker like `$TSLA` and press space to get a quote and a live chart, type `$WATCHLIST` for a watchlist of every ticker in the note, type `$TSLA $EARNINGS` to see how the stock moved after its last earnings reports, or add interactive charts and sparkline lists anywhere. Tickers are suggested as you type.

## Quick reference

**Type in a note**, then press **space**:

| You type | You get |
| --- | --- |
| `$TSLA` | A live quote line and chart under the ticker (see the settings to choose quote, chart or both) |
| `$` + a few letters, like `$app` | A list of matching tickers to pick from, foreign listings like `$RY.TO` included |
| `$WATCHLIST` | A watchlist of every ticker in the note |
| `$TSLA $EARNINGS` | How TSLA moved after each of its last 8 earnings reports |

**Commands** (press `Ctrl+P`, or `Cmd+P` on Mac, and type the name):

| Command | What it does |
| --- | --- |
| Get quote for this line | Adds or refreshes the quote for the `$TICKER` on the cursor's line (also turns `$WATCHLIST` or `$EARNINGS` on that line into its block) |
| Insert stock chart | Adds a chart block (for the selected ticker, or AAPL) |
| Insert stock sparkline list | Adds a sparkline list block |
| Insert stock watchlist | Adds a watchlist block |
| Insert earnings moves | Adds an earnings block (for the selected ticker, the `$TICKER` on the cursor's line, or AAPL) |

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

### Ticker suggestions

Type `$` and a few letters of a ticker or company name, like `$app` or `$royal`. A list of matching tickers pops up, for example **$AAPL** Apple Inc., **$APP** AppLovin, or **$RY.TO** Royal Bank of Canada on the Toronto exchange. Pick one with the arrow keys and **Enter** (or click it) to add it, with its quote and chart. Press **Esc** to close the list and keep what you typed.

Tickers from other exchanges work too, with Yahoo Finance's suffix: `$RY.TO` (Toronto), `$VWRA.L` (London), `$0700.HK` (Hong Kong). You can turn suggestions off with **Suggest tickers as you type** in the settings.

### Turn quotes or charts on or off

1. Open Obsidian **Settings** (the gear icon at the bottom left, or press `Ctrl+,`).
2. In the left list, under **Community plugins**, click **Stock Price Tracker**.
   (If you don't see it there, go to **Community plugins → Installed plugins** and click the gear icon next to Stock Price Tracker.)
3. Switch **Show quotes under tickers** and **Show chart under tickers** on or off. They work separately:

| Quotes | Chart | Typing `$TSLA` + space adds |
| --- | --- | --- |
| On | On | the quote line and a chart (default) |
| On | Off | only the quote line |
| Off | On | only a chart |
| Off | Off | nothing, so you can just type tickers, for example for a `$WATCHLIST` |

Both settings also apply right away to every note, old ones included: turning one off hides the quote lines or the charts already under your tickers. Nothing is deleted, and turning it back on shows them again. Charts you add yourself elsewhere (not directly under a ticker) always stay visible.

The same settings page lets you change:

| Setting | What it does |
| --- | --- |
| Show quotes under tickers | Adds a quote line under each `$TICKER` you type, and shows existing ones (on by default) |
| Show chart under tickers | Adds a chart under each `$TICKER` you type, and shows existing ones (on by default) |
| Suggest tickers as you type | Shows matching tickers when you type `$` and a few letters (on by default) |
| Show pre-market and after-hours | Shows extended-hours trading in gray on 1D and 5D charts, for all charts (on by default) |
| Default chart range | The range new charts start on (1D, 5D, 1M, 3M, 6M, YTD, 1Y, 5Y, Max) |
| Default chart style | Area, Line or Candles |

To remove a chart for good, delete its ` ```stock-chart ` block (the lines from the opening ` ``` ` to the closing ` ``` `).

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
| `extended` | `true` or `false` to show or hide pre-market and after-hours on this chart only (shown in gray on 1D and 5D) | the **Show pre-market and after-hours** setting |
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

## 4. Watchlist

Type `$WATCHLIST` and press **space** (upper or lower case both work). It becomes a watchlist of every ticker in the note: each `$TICKER` you've typed, plus the symbols in your chart, sparkline and earnings blocks. Add or remove a ticker in the note and the watchlist updates by itself. If you type `$WATCHLIST` on a ticker's line, the watchlist goes below that ticker's quote and chart. You can also press `Ctrl+P` and run **Insert stock watchlist**.

Each row shows:

| Column | What it shows |
| --- | --- |
| Last, Chg, % Chg | Current price and today's change (green up, red down) |
| Volume / Avg vol | Today's volume as a bar; the small marker is the 3-month average |
| Year / day range | 52-week low and high; the dot is the current price, the colored part is today's range |

Next to each name you'll see whether the market is **Open**, in **Pre-market**, **After hours** or **Closed**. Use the **Expanded/Condensed** switch for one line per ticker, and **Sort list** to sort by note order, symbol, % change, price or volume. Both choices are remembered. Rows refresh every minute.

To show a fixed list instead of the note's tickers, add a `symbols` line:

````
```stock-watchlist
symbols: AAPL, MSFT, BTC
```
````

## 5. Earnings moves

Type `$EARNINGS` after a ticker, like `$TSLA $EARNINGS`, and press **space** (or pick **$EARNINGS** from the suggestions). It becomes an earnings block below the ticker's quote and chart:

````
```stock-earnings
symbol: TSLA
```
````

It shows the company's last 8 earnings reports and how the stock moved after each:

| Column | What it shows |
| --- | --- |
| Reported | The date the results came out |
| Time | Before the market opened, during market hours, or after it closed |
| Gap | How the stock opened on its first trading day after the report, vs the close before it |
| Day move | How it closed that day, vs the same close |

Above the table you'll see the average move and gap, how many reports were followed by a rise or a fall, and the typical move in dollars at today's price. If the next earnings date is known, it's shown too.

Add `count: 4` (1 to 12) to show a different number of reports. You can also press `Ctrl+P` and run **Insert earnings moves**.

Earnings dates come from the company's SEC filings, so this works for companies listed in the US that file 8-K reports (most US stocks). Funds, crypto, foreign listings like `RY.TO`, and foreign companies that file 6-K reports instead (like `TSM`) show a message instead.

## Installation

### Community plugins
Search for **Stock Price Tracker** in **Settings → Community plugins**.

### Manual
1. Download `main.js`, `manifest.json` and `styles.css` from the [latest release](../../releases/latest).
2. Put them in `<your vault>/.obsidian/plugins/stock-price-tracker/`.
3. Restart Obsidian, then enable the plugin under **Settings → Community plugins**.

## Network use

This plugin sends requests to:

- **Yahoo Finance** (`query1.finance.yahoo.com`): quotes, chart data, and ticker suggestions (the letters you type after `$`).
- **SEC EDGAR** (`efts.sec.gov`, `data.sec.gov`): only for earnings blocks, to find the company's earnings report dates in its public filings.
- **Nasdaq** (`api.nasdaq.com`): only for earnings blocks, for the next expected earnings date.

Only ticker symbols (or the letters typed for a suggestion) are sent. No note content, personal data or analytics are collected or transmitted. No API key or account is needed.

## Development

```bash
npm install
npm run dev      # watch mode
npm run build    # production build
```

## Disclaimer

Price data comes from Yahoo Finance's unofficial public endpoint. It is undocumented and may change, rate-limit or stop working at any time. Earnings dates are worked out from SEC filings and may occasionally pick the wrong filing for a quarter. Quotes may be delayed. This plugin is for convenience only and is **not financial advice**.

## License

MIT
