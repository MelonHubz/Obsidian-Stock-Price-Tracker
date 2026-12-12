import {
	Holding,
	ParseIssue,
	ParsedPortfolio,
	PortfolioState,
	PortfolioSummary,
	PricedHolding,
	QuoteMap,
	Transaction,
	TxType,
} from './portfolio-types';

const EPSILON = 1e-9;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TICKER_RE = /^(?:[A-Z][A-Z0-9.-]{0,14}|\d+\.[A-Z]+)$/;
const NUMBER_RE = /^\$?(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d+)?$/;
const HEADER_RE = /^[A-Za-z][\w -]*:(?:\s|$)/;

const EXPECTED: Record<TxType, string> = {
	buy: 'Expected "buy TICKER SHARES @ PRICE" (optionally "fee FEE"), e.g. "buy AAPL 10 @ 150"',
	sell: 'Expected "sell TICKER SHARES @ PRICE" (optionally "fee FEE"), e.g. "sell AAPL 5 @ 180"',
	deposit: 'Expected "deposit AMOUNT", e.g. "deposit 10000"',
	withdraw: 'Expected "withdraw AMOUNT", e.g. "withdraw 500"',
	dividend: 'Expected "dividend TICKER AMOUNT", e.g. "dividend AAPL 12.50"',
};

const KEYWORDS: Record<string, TxType> = {
	buy: 'buy',
	sell: 'sell',
	deposit: 'deposit',
	withdraw: 'withdraw',
	withdrawal: 'withdraw',
	dividend: 'dividend',
	div: 'dividend',
};

function isValidDate(s: string): boolean {
	const m = DATE_RE.exec(s);
	if (!m) return false;
	const month = Number(m[2]);
	const day = Number(m[3]);
	return month >= 1 && month <= 12 && day >= 1 && day <= 31;
}

/** Parses "1,250.50" or "$1,250.50"; returns null if not a number. */
function parseNumber(token: string | undefined): number | null {
	if (token === undefined || token === '' || token === '$') return null;
	if (!NUMBER_RE.test(token)) return null;
	const n = Number(token.replace(/[$,]/g, ''));
	return Number.isFinite(n) ? n : null;
}

function parseTicker(token: string | undefined): string | null {
	if (token === undefined) return null;
	const t = token.toUpperCase();
	return TICKER_RE.test(t) ? t : null;
}

type LineResult = { tx: Omit<Transaction, 'line'> } | { error: string } | null;

function parseLine(raw: string): LineResult {
	const text = raw.trim();
	if (text === '' || text.startsWith('#') || text.startsWith('//')) return null;
	if (HEADER_RE.test(text)) return null;

	// Put spaces around '@' so "10@150" and "10 @150" tokenize the same as "10 @ 150".
	const tokens = text.replace(/@/g, ' @ ').split(/\s+/).filter((t) => t !== '');
	let date: string | null = null;
	if (tokens.length > 0 && DATE_RE.test(tokens[0])) {
		date = tokens.shift() ?? null;
	} else if (tokens.length > 0 && DATE_RE.test(tokens[tokens.length - 1])) {
		date = tokens.pop() ?? null;
	}
	if (date !== null && !isValidDate(date)) {
		return { error: `"${date}" is not a valid date; expected YYYY-MM-DD` };
	}

	const keyword = (tokens.shift() ?? '').toLowerCase();
	const type = KEYWORDS[keyword];
	if (type === undefined) {
		return {
			error:
				'Expected a transaction such as "buy AAPL 10 @ 150", "sell AAPL 5 @ 180", ' +
				'"deposit 10000", "withdraw 500" or "dividend AAPL 12.50"',
		};
	}
	const expected = EXPECTED[type];

	if (type === 'deposit' || type === 'withdraw') {
		if (tokens.length !== 1) return { error: expected };
		const amount = parseNumber(tokens[0]);
		if (amount === null) return { error: expected };
		if (amount <= 0) return { error: `The amount must be greater than 0. ${expected}` };
		return { tx: { date, type, amount } };
	}

	if (type === 'dividend') {
		if (tokens.length !== 2) return { error: expected };
		const symbol = parseTicker(tokens[0]);
		if (symbol === null) return { error: `"${tokens[0]}" is not a valid ticker. ${expected}` };
		const amount = parseNumber(tokens[1]);
		if (amount === null) return { error: expected };
		if (amount <= 0) return { error: `The amount must be greater than 0. ${expected}` };
		return { tx: { date, type, symbol, amount } };
	}

	// buy / sell: TICKER SHARES (@|at) PRICE [fee FEE]
	if (tokens.length !== 4 && tokens.length !== 6) return { error: expected };
	const symbol = parseTicker(tokens[0]);
	if (symbol === null) return { error: `"${tokens[0]}" is not a valid ticker. ${expected}` };
	const shares = parseNumber(tokens[1]);
	const sep = tokens[2].toLowerCase();
	const price = parseNumber(tokens[3]);
	if (shares === null || price === null || (sep !== '@' && sep !== 'at')) return { error: expected };
	let fee = 0;
	if (tokens.length === 6) {
		const feeWord = tokens[4].toLowerCase();
		const f = parseNumber(tokens[5]);
		if ((feeWord !== 'fee' && feeWord !== 'fees') || f === null) return { error: expected };
		fee = f;
	}
	if (shares <= 0) return { error: `The number of shares must be greater than 0. ${expected}` };
	if (price <= 0) return { error: `The price must be greater than 0. ${expected}` };
	if (fee < 0) return { error: `The fee can't be negative. ${expected}` };
	return { tx: { date, type, symbol, shares, price, fee } };
}

export function parsePortfolio(source: string): ParsedPortfolio {
	const transactions: Transaction[] = [];
	const issues: ParseIssue[] = [];
	const lines = source.split(/\r?\n/);
	lines.forEach((text, line) => {
		const result = parseLine(text);
		if (result === null) return;
		if ('error' in result) {
			issues.push({ line, text: text.trim(), message: result.error });
		} else {
			transactions.push({ line, ...result.tx });
		}
	});
	return { transactions, issues };
}

function newHolding(symbol: string): Holding {
	return { symbol, shares: 0, avgCost: 0, costBasis: 0, realized: 0, dividends: 0, firstDate: null };
}

function fmt(n: number): string {
	if (Number.isInteger(n)) return String(n);
	const s = String(n);
	if (!/e/i.test(s)) return s;
	return n.toFixed(12).replace(/0+$/, '').replace(/\.$/, '');
}

export function buildState(transactions: Transaction[]): PortfolioState {
	const positions = new Map<string, Holding>();
	const warnings: string[] = [];
	let cash = 0;
	let deposits = 0;
	let withdrawals = 0;
	let totalBought = 0;
	let fees = 0;
	let tracksCash = false;

	const get = (symbol: string): Holding => {
		let h = positions.get(symbol);
		if (!h) {
			h = newHolding(symbol);
			positions.set(symbol, h);
		}
		return h;
	};

	for (const tx of transactions) {
		const lineNo = tx.line + 1;
		switch (tx.type) {
			case 'buy': {
				if (!tx.symbol || !tx.shares || !tx.price) break;
				const fee = tx.fee ?? 0;
				const h = get(tx.symbol);
				if (h.shares === 0) h.firstDate = tx.date;
				const cost = tx.shares * tx.price + fee;
				h.shares += tx.shares;
				h.costBasis += cost;
				h.avgCost = h.costBasis / h.shares;
				cash -= cost;
				totalBought += cost;
				fees += fee;
				break;
			}
			case 'sell': {
				if (!tx.symbol || !tx.shares || !tx.price) break;
				const fee = tx.fee ?? 0;
				const h = get(tx.symbol);
				let n = tx.shares;
				if (n > h.shares + EPSILON) {
					warnings.push(
						`Line ${lineNo}: sells ${fmt(n)} ${tx.symbol} but only ${fmt(h.shares)} are held`
					);
					n = h.shares;
					if (n <= 0) break;
				}
				h.realized += n * (tx.price - h.avgCost) - fee;
				h.costBasis -= n * h.avgCost;
				h.shares -= n;
				cash += n * tx.price - fee;
				fees += fee;
				if (Math.abs(h.shares) < EPSILON) {
					h.shares = 0;
					h.costBasis = 0;
					h.avgCost = 0;
					h.firstDate = null;
				}
				break;
			}
			case 'dividend': {
				if (!tx.symbol || tx.amount === undefined) break;
				get(tx.symbol).dividends += tx.amount;
				cash += tx.amount;
				break;
			}
			case 'deposit': {
				const amount = tx.amount ?? 0;
				tracksCash = true;
				deposits += amount;
				cash += amount;
				break;
			}
			case 'withdraw': {
				const amount = tx.amount ?? 0;
				tracksCash = true;
				if (amount > cash + EPSILON) {
					warnings.push(
						`Line ${lineNo}: withdraws ${fmt(amount)} but only ${fmt(Math.max(cash, 0))} cash is available`
					);
				}
				withdrawals += amount;
				cash -= amount;
				break;
			}
		}
	}

	const holdings: Holding[] = [];
	const closed: Holding[] = [];
	let realized = 0;
	let dividends = 0;
	for (const h of positions.values()) {
		realized += h.realized;
		dividends += h.dividends;
		(h.shares > 0 ? holdings : closed).push(h);
	}

	return {
		holdings,
		closed,
		tracksCash,
		cash,
		deposits,
		withdrawals,
		netDeposits: deposits - withdrawals,
		totalBought,
		realized,
		dividends,
		fees,
		warnings,
	};
}

export function priceState(state: PortfolioState, quotes: QuoteMap): PortfolioSummary {
	const missing: string[] = [];
	const priced: PricedHolding[] = state.holdings.map((h) => {
		const snap = quotes.get(h.symbol);
		if (!snap) {
			missing.push(h.symbol);
			return {
				...h,
				name: h.symbol,
				price: null,
				value: null,
				dayChange: null,
				dayChangePct: null,
				unrealized: null,
				unrealizedPct: null,
				weight: null,
			};
		}
		const value = h.shares * snap.price;
		const unrealized = value - h.costBasis;
		return {
			...h,
			name: snap.name || h.symbol,
			currency: snap.currency,
			price: snap.price,
			value,
			dayChange: h.shares * snap.change,
			dayChangePct: snap.changePercent,
			unrealized,
			unrealizedPct: h.costBasis > 0 ? (unrealized / h.costBasis) * 100 : null,
			weight: null,
		};
	});

	let investedValue = 0;
	let dayChange = 0;
	let unrealized = 0;
	for (const p of priced) {
		investedValue += p.value ?? 0;
		dayChange += p.dayChange ?? 0;
		unrealized += p.unrealized ?? 0;
	}
	const totalValue = investedValue + (state.tracksCash ? state.cash : 0);
	for (const p of priced) {
		p.weight = p.value !== null && totalValue > 0 ? p.value / totalValue : null;
	}
	const cashWeight = state.tracksCash && totalValue > 0 ? state.cash / totalValue : null;

	const dayBase = investedValue - dayChange;
	const dayChangePct = dayBase !== 0 ? (dayChange / dayBase) * 100 : 0;

	let totalReturn: number;
	let totalReturnPct: number | null;
	if (state.tracksCash) {
		totalReturn = totalValue - state.netDeposits;
		totalReturnPct = state.netDeposits !== 0 ? (totalReturn / state.netDeposits) * 100 : null;
	} else {
		totalReturn = unrealized + state.realized + state.dividends;
		totalReturnPct = state.totalBought !== 0 ? (totalReturn / state.totalBought) * 100 : null;
	}

	priced.sort((a, b) => {
		if (a.value === null && b.value === null) return 0;
		if (a.value === null) return 1;
		if (b.value === null) return -1;
		return b.value - a.value;
	});

	return {
		holdings: priced,
		closed: state.closed,
		tracksCash: state.tracksCash,
		cash: state.cash,
		cashWeight,
		investedValue,
		totalValue,
		dayChange,
		dayChangePct,
		unrealized,
		realized: state.realized,
		dividends: state.dividends,
		fees: state.fees,
		netDeposits: state.netDeposits,
		totalReturn,
		totalReturnPct,
		missing,
		warnings: state.warnings,
	};
}

export function formatTransaction(tx: Omit<Transaction, 'line'>): string {
	const parts: string[] = [];
	if (tx.date) parts.push(tx.date);
	parts.push(tx.type);
	switch (tx.type) {
		case 'buy':
		case 'sell':
			parts.push(tx.symbol ?? '', fmt(tx.shares ?? 0), '@', fmt(tx.price ?? 0));
			if (tx.fee !== undefined && tx.fee > 0) parts.push('fee', fmt(tx.fee));
			break;
		case 'dividend':
			parts.push(tx.symbol ?? '', fmt(tx.amount ?? 0));
			break;
		case 'deposit':
		case 'withdraw':
			parts.push(fmt(tx.amount ?? 0));
			break;
	}
	return parts.join(' ');
}

export function today(): string {
	const d = new Date();
	const pad = (n: number): string => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
