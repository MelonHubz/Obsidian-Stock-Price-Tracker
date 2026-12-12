import type { AlertKind, AlertSpec, AlertsView, PriceAlert } from './alert-types';
import type { MarketSnapshot, QuoteProvider, SymbolResolver } from './market';

// ---------------------------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------------------------

const TICKER = '(?:[A-Z][A-Z0-9.\\-]{0,14}|\\d+\\.[A-Z]+)';
const NUM = '\\$?(?:\\d[\\d,]*(?:\\.\\d+)?|\\.\\d+)';
const HEAD_RE = new RegExp(`^\\$?(${TICKER})(?=\\s|[<>]|$)\\s*(.*)$`);
const PRICE_RE = new RegExp(`^(ABOVE|OVER|>=|>|BELOW|UNDER|<=|<)\\s*(${NUM})$`);
const MOVE_RE = new RegExp(`^(UP|DOWN)\\s*(${NUM})\\s*%?$`);
const VOLUME_RE = new RegExp(`^(?:VOLUME|VOL)(?:\\s*(${NUM})\\s*[X×]?)?$`);
const EARNINGS_RE = /^EARNINGS(?:\s*(\d+)\s*(?:D|DAY|DAYS)?)?$/;
const EXTREME_RES: RegExp[] = [
	/^(?:52\s*-?\s*W|52\s*-?\s*WK|52\s*-?\s*WEEKS?)\s*(HIGH|LOW)$/,
	/^(HIGH|LOW)\s*-?\s*52\s*(?:W|WK|WEEKS?)?$/,
	/^NEW\s+(?:52\s*-?\s*(?:W|WK|WEEKS?)\s+)?(HIGH|LOW)$/,
];

const EXAMPLES = 'Try "AAPL ABOVE 250", "AAPL DOWN 5%", "AAPL 52W HIGH", "AAPL VOLUME 2X" or "AAPL EARNINGS".';

function toNumber(raw: string): number {
	return parseFloat(raw.replace(/[$,]/g, ''));
}

/** Parses alert text like 'AAPL ABOVE 250'. Returns a plain-English error string if it can't. */
export function parseAlert(text: string): AlertSpec | string {
	const original = (text || '').trim().replace(/\s+/g, ' ');
	if (!original) return `Type an alert, e.g. "AAPL ABOVE 250". ${EXAMPLES}`;
	const norm = original.toUpperCase();
	const head = HEAD_RE.exec(norm);
	if (!head) return `Couldn't find a ticker in "${original}". ${EXAMPLES}`;
	const symbol = head[1];
	const rest = head[2].trim();
	const unreadable = `Couldn't read "${original}". ${EXAMPLES}`;
	if (!rest) return `What should "${symbol}" alert on? ${EXAMPLES.replace(/AAPL/g, symbol)}`;

	let m = PRICE_RE.exec(rest);
	if (m) {
		const value = toNumber(m[2]);
		if (!isFinite(value) || value <= 0) return `The price must be more than 0, e.g. "${symbol} ABOVE 250".`;
		const kind: AlertKind = /^(ABOVE|OVER|>)/.test(m[1]) ? 'above' : 'below';
		return { symbol, kind, value };
	}
	m = MOVE_RE.exec(rest);
	if (m) {
		const value = toNumber(m[2]);
		if (!isFinite(value) || value <= 0) return `The percentage must be more than 0, e.g. "${symbol} ${m[1]} 5%".`;
		return { symbol, kind: m[1] === 'UP' ? 'up' : 'down', value };
	}
	for (const re of EXTREME_RES) {
		m = re.exec(rest);
		if (m) return { symbol, kind: m[1] === 'HIGH' ? 'high52' : 'low52' };
	}
	m = VOLUME_RE.exec(rest);
	if (m) {
		const value = m[1] === undefined ? 2 : toNumber(m[1]);
		if (!isFinite(value) || value <= 0) return `The volume multiple must be more than 0, e.g. "${symbol} VOLUME 2X".`;
		return { symbol, kind: 'volume', value };
	}
	m = EARNINGS_RE.exec(rest);
	if (m) {
		const value = m[1] === undefined ? 1 : parseInt(m[1], 10);
		if (value < 0 || value > 30) return `Earnings alerts can be 0 to 30 days ahead, e.g. "${symbol} EARNINGS 3D".`;
		return { symbol, kind: 'earnings', value };
	}
	return unreadable;
}

// ---------------------------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------------------------

function money(value: number, currency?: string): string {
	try {
		return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency || 'USD' }).format(value);
	} catch {
		return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value);
	}
}

function num(value: number, maxDigits = 2): string {
	return new Intl.NumberFormat('en-US', { maximumFractionDigits: maxDigits }).format(value);
}

function compact(value: number): string {
	const abs = Math.abs(value);
	if (abs >= 1e12) return `${num(value / 1e12, 1)}T`;
	if (abs >= 1e9) return `${num(value / 1e9, 1)}B`;
	if (abs >= 1e6) return `${num(value / 1e6, 1)}M`;
	if (abs >= 1e3) return `${num(value / 1e3, 1)}K`;
	return num(value, 0);
}

function days(n: number): string {
	return `${n} ${n === 1 ? 'day' : 'days'}`;
}

/** Short description, e.g. 'AAPL above $250.00', 'AAPL up 5% today', 'AAPL earnings in 1 day'. */
export function describeAlert(spec: AlertSpec, currency?: string): string {
	const s = spec.symbol;
	const v = spec.value;
	switch (spec.kind) {
		case 'above':
			return `${s} above ${money(v ?? 0, currency)}`;
		case 'below':
			return `${s} below ${money(v ?? 0, currency)}`;
		case 'up':
			return `${s} up ${num(v ?? 0)}% today`;
		case 'down':
			return `${s} down ${num(v ?? 0)}% today`;
		case 'high52':
			return `${s} new 52-week high`;
		case 'low52':
			return `${s} new 52-week low`;
		case 'volume':
			return `${s} volume ${num(v ?? 2)}× average`;
		case 'earnings': {
			const d = v ?? 1;
			return d === 0 ? `${s} earnings today` : `${s} earnings in ${days(d)}`;
		}
	}
	return s;
}

// ---------------------------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------------------------

export interface Evaluation {
	triggered: boolean;
	message: string;
	price?: number;
}

const DAY_MS = 86400000;

/** Whole local days from `now`'s date to a 'YYYY-MM-DD' date (negative if in the past), or null. */
export function daysUntil(isoDate: string, now: number): number | null {
	const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate);
	if (!m) return null;
	const target = new Date(+m[1], +m[2] - 1, +m[3]).getTime();
	const n = new Date(now);
	const today = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
	return Math.round((target - today) / DAY_MS); // round absorbs DST shifts
}

function isLive(snap: MarketSnapshot, apiSymbol: string): boolean {
	if (/-USD$/i.test(apiSymbol) || /-USD$/i.test(snap.symbol)) return true;
	return snap.status === 'open' || snap.status === 'post';
}

const NO: Evaluation = { triggered: false, message: '' };

/** Pure check of one alert against a snapshot. `nextEarnings` is 'YYYY-MM-DD' or null. */
export function evaluateAlert(alert: PriceAlert, snap: MarketSnapshot, nextEarnings: string | null, now: number): Evaluation {
	const s = alert.symbol;
	const cur = snap.currency;
	const price = snap.price;
	const v = alert.value;
	switch (alert.kind) {
		case 'above':
			if (v === undefined || !(price >= v)) return NO;
			return { triggered: true, price, message: `${s} is ${money(price, cur)}, above your ${money(v, cur)} alert` };
		case 'below':
			if (v === undefined || !(price <= v)) return NO;
			return { triggered: true, price, message: `${s} is ${money(price, cur)}, below your ${money(v, cur)} alert` };
		case 'up':
			if (v === undefined || !isLive(snap, alert.apiSymbol) || !(snap.changePercent >= v)) return NO;
			return { triggered: true, price, message: `${s} is up ${num(snap.changePercent, 1)}% today (alert: ${num(v)}%)` };
		case 'down':
			if (v === undefined || !isLive(snap, alert.apiSymbol) || !(snap.changePercent <= -v)) return NO;
			return { triggered: true, price, message: `${s} is down ${num(Math.abs(snap.changePercent), 1)}% today (alert: ${num(v)}%)` };
		case 'high52': {
			const hi = snap.dayHigh ?? price;
			const yh = snap.yearHigh;
			if (yh === undefined || !(yh > 0) || !(hi >= yh)) return NO;
			return { triggered: true, price, message: `${s} hit a new 52-week high: ${money(hi, cur)}` };
		}
		case 'low52': {
			const lo = snap.dayLow ?? price;
			const yl = snap.yearLow;
			if (yl === undefined || !(yl > 0) || !(lo <= yl)) return NO;
			return { triggered: true, price, message: `${s} hit a new 52-week low: ${money(lo, cur)}` };
		}
		case 'volume': {
			const mult = v ?? 2;
			if (!(snap.status === 'open' || snap.status === 'post') || !(snap.avgVolume > 0)) return NO;
			if (!(snap.volume >= mult * snap.avgVolume)) return NO;
			const ratio = snap.volume / snap.avgVolume;
			return { triggered: true, price, message: `${s} volume ${compact(snap.volume)} is ${num(ratio, 1)}× its average` };
		}
		case 'earnings': {
			if (!nextEarnings) return NO;
			const d = daysUntil(nextEarnings, now);
			const limit = v ?? 1;
			if (d === null || d < 0 || d > limit) return NO;
			const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(nextEarnings);
			const label = m ? new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : nextEarnings;
			const when = d === 0 ? 'today' : d === 1 ? 'tomorrow' : `in ${days(d)}`;
			return { triggered: true, price, message: `${s} reports earnings ${when} (${label})` };
		}
	}
	return NO;
}

// ---------------------------------------------------------------------------------------------
// Manager
// ---------------------------------------------------------------------------------------------

export interface AlertManagerDeps {
	getQuote: QuoteProvider;
	resolveSymbol: SymbolResolver;
	getNextEarnings: (apiSymbol: string) => Promise<string | null>; // 'YYYY-MM-DD' or null
	load: () => PriceAlert[]; // saved alerts
	save: (alerts: PriceAlert[]) => Promise<void>;
	notify: (alert: PriceAlert, message: string) => void;
}

const EARNINGS_TTL = 6 * 60 * 60 * 1000;

function newId(): string {
	return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export class AlertManager implements AlertsView {
	private alerts: PriceAlert[];
	private listeners = new Set<() => void>();
	private earningsCache = new Map<string, { time: number; date: string | null }>();
	private running = false;

	constructor(private deps: AlertManagerDeps) {
		const loaded = deps.load();
		this.alerts = Array.isArray(loaded) ? loaded.map((a) => ({ ...a })) : [];
	}

	/** Starts checking every intervalMs; returns the interval id so the plugin can registerInterval it. */
	start(intervalMs: number): number {
		return window.setInterval(() => {
			void this.checkNow();
		}, intervalMs);
	}

	list(): PriceAlert[] {
		return this.alerts.map((a) => ({ ...a })).sort((a, b) => b.created - a.created);
	}

	describe(alert: AlertSpec): string {
		return describeAlert(alert);
	}

	async add(text: string, sourcePath?: string): Promise<PriceAlert | string> {
		const spec = parseAlert(text);
		if (typeof spec === 'string') return spec;
		const alert: PriceAlert = {
			...spec,
			id: newId(),
			apiSymbol: this.deps.resolveSymbol(spec.symbol),
			created: Date.now(),
			status: 'active',
		};
		if (sourcePath) alert.sourcePath = sourcePath;
		this.alerts.push(alert);
		await this.persist();
		this.emit();
		await this.checkAlerts([alert]);
		const current = this.alerts.find((a) => a.id === alert.id);
		return { ...(current ?? alert) };
	}

	async remove(id: string): Promise<void> {
		const before = this.alerts.length;
		this.alerts = this.alerts.filter((a) => a.id !== id);
		if (this.alerts.length === before) return;
		await this.persist();
		this.emit();
	}

	async rearm(id: string): Promise<void> {
		const alert = this.alerts.find((a) => a.id === id);
		if (!alert) return;
		alert.status = 'active';
		delete alert.triggeredAt;
		delete alert.triggeredPrice;
		delete alert.message;
		await this.persist();
		this.emit();
	}

	async checkNow(): Promise<void> {
		if (this.running) return;
		this.running = true;
		try {
			await this.checkAlerts(this.alerts.filter((a) => a.status === 'active'));
		} finally {
			this.running = false;
		}
	}

	onChange(callback: () => void): () => void {
		this.listeners.add(callback);
		return () => {
			this.listeners.delete(callback);
		};
	}

	private async checkAlerts(candidates: PriceAlert[]): Promise<void> {
		const groups = new Map<string, PriceAlert[]>();
		for (const a of candidates) {
			if (a.status !== 'active') continue;
			const list = groups.get(a.apiSymbol);
			if (list) list.push(a);
			else groups.set(a.apiSymbol, [a]);
		}
		if (groups.size === 0) return;

		let changed = false;
		await Promise.all(
			Array.from(groups.entries()).map(async ([apiSymbol, group]) => {
				try {
					const snap = await this.deps.getQuote(apiSymbol);
					const earnings = group.some((a) => a.kind === 'earnings') ? await this.nextEarnings(apiSymbol) : null;
					const now = Date.now();
					for (const a of group) {
						// It may have been removed or triggered while we waited for the quote.
						if (a.status !== 'active' || !this.alerts.includes(a)) continue;
						const result = evaluateAlert(a, snap, earnings, now);
						if (!result.triggered) continue;
						a.status = 'triggered';
						a.triggeredAt = now;
						a.triggeredPrice = result.price ?? snap.price;
						a.message = result.message;
						changed = true;
						try {
							this.deps.notify({ ...a }, result.message);
						} catch (e) {
							console.error('Stock Price Tracker: alert notification failed', e);
						}
					}
				} catch (e) {
					console.error(`Stock Price Tracker: couldn't check alerts for ${apiSymbol}`, e);
				}
			})
		);
		if (changed) {
			await this.persist();
			this.emit();
		}
	}

	private async nextEarnings(apiSymbol: string): Promise<string | null> {
		const now = Date.now();
		const hit = this.earningsCache.get(apiSymbol);
		if (hit && now - hit.time < EARNINGS_TTL) return hit.date;
		let date: string | null = null;
		try {
			date = await this.deps.getNextEarnings(apiSymbol);
		} catch (e) {
			console.error(`Stock Price Tracker: couldn't get the earnings date for ${apiSymbol}`, e);
		}
		this.earningsCache.set(apiSymbol, { time: now, date });
		return date;
	}

	private async persist(): Promise<void> {
		try {
			await this.deps.save(this.alerts.map((a) => ({ ...a })));
		} catch (e) {
			console.error('Stock Price Tracker: saving alerts failed', e);
		}
	}

	private emit(): void {
		for (const cb of Array.from(this.listeners)) {
			try {
				cb();
			} catch (e) {
				console.error('Stock Price Tracker: alert listener failed', e);
			}
		}
	}
}
