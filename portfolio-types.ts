import { MarketSnapshot } from './market';

/**
 * A portfolio lives in a note as a ```stock-portfolio block, one transaction per line:
 *   2026-01-05 deposit 10000
 *   2026-01-06 buy AAPL 10 @ 150 fee 1
 *   2026-03-01 sell AAPL 5 @ 180
 *   2026-04-01 dividend AAPL 12.50
 *   2026-05-01 withdraw 500
 * The date is optional. Blank lines and lines starting with # are ignored.
 */
export type TxType = 'buy' | 'sell' | 'deposit' | 'withdraw' | 'dividend';

export interface Transaction {
	line: number; // 0-based line index inside the block's source
	date: string | null; // 'YYYY-MM-DD'
	type: TxType;
	symbol?: string; // uppercase ticker as written (buy, sell, dividend)
	shares?: number; // buy, sell
	price?: number; // per share (buy, sell)
	amount?: number; // deposit, withdraw, dividend
	fee?: number; // buy, sell (optional, default 0)
}

export interface ParseIssue {
	line: number;
	text: string;
	message: string; // plain English, e.g. 'Expected "buy TICKER SHARES @ PRICE"'
}

export interface ParsedPortfolio {
	transactions: Transaction[]; // in the order written
	issues: ParseIssue[];
}

/** One ticker's position from the transactions alone (average-cost method). */
export interface Holding {
	symbol: string;
	shares: number; // currently held
	avgCost: number; // per share, fees included
	costBasis: number; // shares * avgCost
	realized: number; // gains from sells so far (net of sell fees)
	dividends: number;
	firstDate: string | null;
}

export interface PortfolioState {
	holdings: Holding[]; // shares > 0, in order of first purchase
	closed: Holding[]; // fully sold, kept for their realized gains
	tracksCash: boolean; // true if there is any deposit or withdraw line
	cash: number; // deposits - withdrawals - buys + sells + dividends - fees (only meaningful if tracksCash)
	deposits: number;
	withdrawals: number;
	netDeposits: number; // deposits - withdrawals
	totalBought: number; // sum of buy costs incl. fees
	realized: number;
	dividends: number;
	fees: number;
	warnings: string[]; // e.g. 'Line 7: sells 20 AAPL but only 10 are held'
}

export interface PricedHolding extends Holding {
	name: string;
	currency?: string;
	price: number | null; // null if the quote couldn't be loaded
	value: number | null; // shares * price
	dayChange: number | null; // shares * change today
	dayChangePct: number | null;
	unrealized: number | null; // value - costBasis
	unrealizedPct: number | null;
	weight: number | null; // value / total value (cash included when tracksCash), 0..1
}

export interface PortfolioSummary {
	holdings: PricedHolding[]; // sorted by value, largest first (unpriced last)
	closed: Holding[];
	tracksCash: boolean;
	cash: number;
	cashWeight: number | null; // cash / total value
	investedValue: number; // sum of priced holdings' values
	totalValue: number; // investedValue + (tracksCash ? cash : 0)
	dayChange: number;
	dayChangePct: number; // vs yesterday's value of today's holdings
	unrealized: number;
	realized: number;
	dividends: number;
	fees: number;
	netDeposits: number;
	/** tracksCash: totalValue - netDeposits. Otherwise unrealized + realized + dividends. */
	totalReturn: number;
	/** tracksCash: totalReturn / netDeposits. Otherwise totalReturn / totalBought. As %. null if the base is 0. */
	totalReturnPct: number | null;
	missing: string[]; // symbols whose quotes couldn't be loaded
	warnings: string[];
}

export type QuoteMap = Map<string, MarketSnapshot>; // keyed by the ticker as written (Transaction.symbol)
