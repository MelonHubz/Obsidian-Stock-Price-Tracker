# Stock Price Tracker for Obsidian

Type a ticker like `$TSLA` in any note, press **space**, and the plugin inserts a line with the current price, bid, ask, daily change and a timestamp from Yahoo Finance.

```
$TSLA
🟢 **TSLA**: $250.00 | Bid: $249.95 | Ask: $250.05 | +3.20 (+1.30%) | ⏰ 10:15:32 AM
```

## Features

- Type `$SYMBOL` + space to fetch a quote (1–10 characters, A–Z and `-`)
- Prices auto-refresh every minute for the note you have open
- Quotes refresh when you open a note
- Crypto shortcuts: `$BTC`, `$ETH`, `$DOGE`, `$ADA`, `$SOL`, `$XRP` map to their `-USD` pairs
- 🟢 / 🔴 shows whether the price is up or down versus the previous close
- No API key or account required

## Usage

1. Type `$AAPL` and press space.
2. A quote line appears directly below.
3. Leave the note open and the line updates automatically.

## Installation

### Manual
1. Download `main.js` and `manifest.json` from the [latest release](../../releases/latest).
2. Create the folder `<your vault>/.obsidian/plugins/stock-price-tracker/`.
3. Put both files in that folder.
4. In Obsidian: **Settings → Community plugins**, reload, and enable *Stock Price Tracker*.

### BRAT
Add this repository's URL in the [BRAT](https://github.com/TfTHacker/obsidian42-brat) plugin.

## Development

```bash
npm install
npm run dev      # watch mode
npm run build    # production build
```

## Disclaimer

Data comes from Yahoo Finance's unofficial public endpoint. It is undocumented and may change, rate-limit or stop working at any time. Quotes may be delayed. This plugin is for convenience only and is **not financial advice**.

## Network use

This plugin sends requests to Yahoo Finance (query1.finance.yahoo.com) to fetch quotes. Only ticker symbols are sent. No note content, personal data or analytics are collected or transmitted.

## License

MIT
