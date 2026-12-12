/** One symbol's latest market data, as the plugin's quote provider returns it. */
export interface MarketSnapshot {
	symbol: string; // the Yahoo symbol asked for, e.g. 'AAPL', 'BTC-USD', 'RY.TO'
	name: string;
	currency?: string; // e.g. 'USD', 'CAD'
	price: number;
	previousClose: number;
	change: number; // price - previousClose
	changePercent: number; // %
	volume: number; // today's volume
	avgVolume: number; // average daily volume, about 3 months
	dayHigh?: number;
	dayLow?: number;
	yearHigh?: number; // 52-week high
	yearLow?: number; // 52-week low
	status: 'open' | 'pre' | 'post' | 'closed';
	time: number; // when this snapshot was fetched, ms since epoch
}

/** Fetches a snapshot for a Yahoo symbol (cached about a minute by the plugin). Rejects on failure. */
export type QuoteProvider = (apiSymbol: string) => Promise<MarketSnapshot>;

/** Turns a ticker as written in a note into a Yahoo symbol: 'BTC' -> 'BTC-USD', 'AAPL' -> 'AAPL'. */
export type SymbolResolver = (symbol: string) => string;
