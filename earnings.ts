import { MarkdownRenderChild, requestUrl, setIcon } from 'obsidian';

/* ---------------- types ---------------- */

export interface EarningsReport {
	reported: string; // filing date in New York time, 'YYYY-MM-DD'
	timeET: string; // 'HH:MM' New York time
	when: 'before' | 'during' | 'after'; // before 09:30, 09:30–16:00, at/after 16:00 ET
	reactionDate: string | null; // first trading day whose close comes after the report
	gap: number | null; // % : that day's open vs previous trading day's close
	move: number | null; // % : that day's close vs previous trading day's close
}

export interface EarningsData {
	symbol: string;
	name: string;
	reports: EarningsReport[]; // newest first, at most `count`
	next: { date: string; estimated: boolean } | null;
	price: number | null;
	currency: string | null;
}

interface SecSearchResponse {
	hits?: { hits?: { _id: string; _source?: { tickers?: string; entity?: string } }[] };
}

interface SecFilingColumns {
	form?: string[];
	items?: string[];
	acceptanceDateTime?: string[];
}

interface SecSubmissions {
	name?: string;
	filings?: { recent?: SecFilingColumns; files?: { name: string }[] };
}

interface YahooEarningsChart {
	chart: {
		result?: {
			meta: {
				gmtoffset?: number;
				longName?: string;
				shortName?: string;
				regularMarketPrice?: number;
				currency?: string;
			};
			timestamp?: number[];
			indicators?: { quote?: { open?: (number | null)[]; close?: (number | null)[] }[] };
		}[];
		error?: { description?: string } | null;
	};
}

interface NasdaqEarningsDate {
	data?: { reportText?: string } | null;
}

/* ---------------- constants & helpers ---------------- */

// SEC's firewall rejects (HTTP 403) any User-Agent containing "github", so the repo is named without the host.
const SEC_HEADERS = {
	'User-Agent': 'Obsidian Stock Price Tracker plugin (MelonHubz/Obsidian-Stock-Price-Tracker)',
	Accept: 'application/json',
};
const DAY_MS = 864e5;
const CACHE_TTL = 6 * 3600 * 1000;
const MINUS = '−';

const cache = new Map<string, { at: number; data: EarningsData }>();
const cacheKey = (apiSymbol: string, count: number) => `${apiSymbol.toUpperCase()}|${count}`;

class FriendlyError extends Error {}

function httpStatus(err: unknown): number | null {
	if (typeof err !== 'object' || err === null) return null;
	const s = (err as { status?: unknown }).status;
	return typeof s === 'number' ? s : null;
}

async function getJson<T>(url: string, headers: Record<string, string>, source: string): Promise<T> {
	try {
		const res = await requestUrl({ url, method: 'GET', headers });
		return res.json as T;
	} catch (err) {
		const status = httpStatus(err);
		if (status === 429 || status === 403) {
			throw new FriendlyError(`${source} refused the request (it may be rate-limiting). Try again in a minute.`);
		}
		if (status === 404) {
			throw new FriendlyError(`${source} has no data for this request.`);
		}
		if (status !== null) {
			throw new FriendlyError(`${source} returned an error (HTTP ${status}). Try again later.`);
		}
		throw new FriendlyError(`Couldn't reach ${source}. Check your internet connection.`);
	}
}

const etFormatter = new Intl.DateTimeFormat('en-US', {
	timeZone: 'America/New_York',
	year: 'numeric',
	month: '2-digit',
	day: '2-digit',
	hour: '2-digit',
	minute: '2-digit',
	hourCycle: 'h23',
});

function etParts(ms: number): { date: string; min: number } {
	const p: Record<string, string> = {};
	for (const part of etFormatter.formatToParts(new Date(ms))) p[part.type] = part.value;
	// Some engines report midnight as hour 24 even with h23.
	const hour = Number(p.hour) % 24;
	return { date: `${p.year}-${p.month}-${p.day}`, min: hour * 60 + Number(p.minute) };
}

const pad2 = (n: number) => String(n).padStart(2, '0');

function todayET(): string {
	return etParts(Date.now()).date;
}

/* ---------------- SEC ---------------- */

async function cikFor(symbol: string): Promise<{ cik: string; entity: string } | null> {
	const j = await getJson<SecSearchResponse>(
		`https://efts.sec.gov/LATEST/search-index?keysTyped=${encodeURIComponent(symbol)}`,
		SEC_HEADERS,
		'SEC EDGAR',
	);
	for (const h of j.hits?.hits ?? []) {
		const tickers = (h._source?.tickers ?? '').split(/,\s*/).map((t) => t.trim().toUpperCase());
		if (tickers.includes(symbol)) return { cik: h._id, entity: h._source?.entity ?? '' };
	}
	return null;
}

function earningsFilings(cols: SecFilingColumns | undefined): number[] {
	const out: number[] = [];
	if (!cols?.form || !cols.items || !cols.acceptanceDateTime) return out;
	for (let i = 0; i < cols.form.length; i++) {
		if (cols.form[i] === '8-K' && /(^|,)2\.02(,|$)/.test(cols.items[i] ?? '')) {
			const t = Date.parse(cols.acceptanceDateTime[i] ?? '');
			if (!isNaN(t)) out.push(t);
		}
	}
	return out;
}

async function reportTimes(cik: string, count: number): Promise<number[]> {
	const padded = String(cik).padStart(10, '0');
	const j = await getJson<SecSubmissions>(
		`https://data.sec.gov/submissions/CIK${padded}.json`,
		SEC_HEADERS,
		'SEC EDGAR',
	);
	let times = earningsFilings(j.filings?.recent);
	for (const f of j.filings?.files ?? []) {
		if (times.length >= count * 2 + 4) break;
		const older = await getJson<SecFilingColumns>(
			`https://data.sec.gov/submissions/${f.name}`,
			SEC_HEADERS,
			'SEC EDGAR',
		);
		times = times.concat(earningsFilings(older));
	}
	times.sort((a, b) => a - b);

	// Group filings < 45 days apart (one quarter); in each group keep the last
	// cluster of filings < 4 days apart and use its earliest filing.
	const groups: number[][] = [];
	for (const t of times) {
		const g = groups[groups.length - 1];
		if (g && t - g[g.length - 1] < 45 * DAY_MS) g.push(t);
		else groups.push([t]);
	}
	return groups.map((g) => {
		let k = g.length - 1;
		while (k > 0 && g[k] - g[k - 1] < 4 * DAY_MS) k--;
		return g[k];
	});
}

/* ---------------- Nasdaq ---------------- */

export async function nextEarnings(symbol: string): Promise<{ date: string; estimated: boolean } | null> {
	try {
		const res = await requestUrl({
			url: `https://api.nasdaq.com/api/analyst/${encodeURIComponent(symbol.replace(/-/g, '.'))}/earnings-date`,
			method: 'GET',
			headers: { Accept: 'application/json' },
		});
		const text = (res.json as NasdaqEarningsDate)?.data?.reportText ?? '';
		const m = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(text);
		if (!m) return null;
		const date = `${m[3]}-${pad2(Number(m[1]))}-${pad2(Number(m[2]))}`;
		if (date < todayET()) return null;
		return { date, estimated: /estimat/i.test(text) };
	} catch {
		return null;
	}
}

/* ---------------- loader ---------------- */

export async function loadEarnings(apiSymbol: string, count: number): Promise<EarningsData> {
	const symbol = apiSymbol.trim().toUpperCase();
	const n = Math.max(1, Math.floor(count) || 8);
	const key = cacheKey(symbol, n);
	const hit = cache.get(key);
	if (hit && Date.now() - hit.at < CACHE_TTL) return hit.data;

	if (!symbol || /[.^=]/.test(symbol) || symbol.endsWith('-USD')) {
		throw new Error(`Earnings history needs a US-listed company (SEC filings). ${apiSymbol} isn't one.`);
	}

	try {
		const company = await cikFor(symbol);
		if (!company) {
			throw new FriendlyError(
				`Earnings history needs a US-listed company (SEC filings). No SEC filer found for ${symbol}.`,
			);
		}

		const nextPromise = nextEarnings(symbol);
		const times = (await reportTimes(company.cik, n)).slice(-n);
		if (!times.length) {
			throw new FriendlyError(
				`No earnings reports found in SEC filings for ${symbol}. Foreign companies that file 6-K reports (like TSM) aren't covered.`,
			);
		}

		const p1 = Math.floor(times[0] / 1000) - 15 * 86400;
		const p2 = Math.floor(Date.now() / 1000);
		const chart = await getJson<YahooEarningsChart>(
			`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&period1=${p1}&period2=${p2}`,
			{ 'User-Agent': 'Mozilla/5.0' },
			'Yahoo Finance',
		);
		if (chart.chart.error) {
			throw new FriendlyError(`Yahoo Finance: ${chart.chart.error.description ?? 'no price data'}.`);
		}
		const result = chart.chart.result?.[0];
		if (!result) throw new FriendlyError(`Yahoo Finance returned no price history for ${symbol}.`);

		const off = result.meta.gmtoffset ?? 0;
		const q = result.indicators?.quote?.[0];
		const bars: { date: string; o: number; c: number }[] = [];
		(result.timestamp ?? []).forEach((t, i) => {
			const o = q?.open?.[i];
			const c = q?.close?.[i];
			if (o == null || c == null) return;
			bars.push({ date: new Date((t + off) * 1000).toISOString().slice(0, 10), o, c });
		});

		const reports: EarningsReport[] = times
			.slice()
			.reverse()
			.map((t) => {
				const et = etParts(t);
				const when: EarningsReport['when'] = et.min < 570 ? 'before' : et.min >= 960 ? 'after' : 'during';
				const idx = bars.findIndex((b) => (et.min < 960 ? b.date >= et.date : b.date > et.date));
				const base = {
					reported: et.date,
					timeET: `${pad2(Math.floor(et.min / 60))}:${pad2(et.min % 60)}`,
					when,
				};
				if (idx < 1) return { ...base, reactionDate: null, gap: null, move: null };
				const b = bars[idx];
				const prev = bars[idx - 1];
				return {
					...base,
					reactionDate: b.date,
					gap: (b.o / prev.c - 1) * 100,
					move: (b.c / prev.c - 1) * 100,
				};
			});

		const secName = company.entity.replace(/\s*\([^)]*\)\s*$/, '').trim();
		const data: EarningsData = {
			symbol,
			name: result.meta.longName ?? result.meta.shortName ?? secName,
			reports,
			next: await nextPromise,
			price: typeof result.meta.regularMarketPrice === 'number' ? result.meta.regularMarketPrice : null,
			currency: result.meta.currency ?? null,
		};
		cache.set(key, { at: Date.now(), data });
		return data;
	} catch (err) {
		if (err instanceof FriendlyError) throw new Error(err.message);
		console.error(`Stock Price Tracker: earnings for ${symbol} failed`, err);
		throw new Error(`Couldn't load earnings for ${symbol}. Try again later.`);
	}
}

/* ---------------- formatting ---------------- */

const dateFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

function fmtDate(ymd: string): string {
	const t = Date.parse(`${ymd}T00:00:00Z`);
	return isNaN(t) ? ymd : dateFmt.format(new Date(t));
}

function daysUntil(ymd: string): number {
	const a = Date.parse(`${todayET()}T00:00:00Z`);
	const b = Date.parse(`${ymd}T00:00:00Z`);
	return Math.round((b - a) / DAY_MS);
}

function fmtSigned(pct: number): string {
	const s = Math.abs(pct).toFixed(1);
	if (s === '0.0') return '0.0%';
	return `${pct < 0 ? MINUS : '+'}${s}%`;
}

function fmtMoney(value: number, currency: string | null): string {
	if (currency) {
		try {
			return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(value);
		} catch {
			/* fall through */
		}
	}
	return value.toFixed(2);
}

const WHEN_LABEL: Record<EarningsReport['when'], string> = {
	before: 'Before open',
	during: 'During market',
	after: 'After close',
};

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, x) => a + Math.abs(x), 0) / xs.length : null);

/* ---------------- block ---------------- */

export class StockEarningsBlock extends MarkdownRenderChild {
	private loadSeq = 0;

	constructor(
		containerEl: HTMLElement,
		private displaySymbol: string,
		private apiSymbol: string,
		private count: number,
	) {
		super(containerEl);
	}

	onload(): void {
		this.containerEl.addClass('stp-earnings');
		void this.fetchAndRender();
	}

	private async fetchAndRender(): Promise<void> {
		const seq = ++this.loadSeq;
		const root = this.containerEl;
		root.empty();
		root.createDiv({ cls: 'stp-earn-loading', text: `Loading earnings for ${this.displaySymbol}…` });
		try {
			const data = await loadEarnings(this.apiSymbol, this.count);
			if (seq !== this.loadSeq) return;
			root.empty();
			this.render(data);
		} catch (err) {
			if (seq !== this.loadSeq) return;
			root.empty();
			const msg = err instanceof Error ? err.message : String(err);
			const box = root.createDiv({ cls: 'stp-msg stp-earn-error' });
			box.createSpan({ text: msg });
			const retry = box.createEl('button', { cls: 'stp-earn-retry', text: 'Retry' });
			this.registerDomEvent(retry, 'click', () => {
				cache.delete(cacheKey(this.apiSymbol.trim(), Math.max(1, Math.floor(this.count) || 8)));
				void this.fetchAndRender();
			});
		}
	}

	private render(data: EarningsData): void {
		const root = this.containerEl;

		/* header */
		const head = root.createDiv({ cls: 'stp-earn-head' });
		const title = head.createDiv({ cls: 'stp-earn-title' });
		title.createSpan({ cls: 'stp-earn-symbol', text: this.displaySymbol });
		if (data.name) title.createSpan({ cls: 'stp-earn-name', text: data.name });
		if (data.next) {
			const d = daysUntil(data.next.date);
			const parts = [`Next earnings: ${fmtDate(data.next.date)}`];
			if (data.next.estimated) parts.push('estimate');
			parts.push(d <= 0 ? 'today' : d === 1 ? 'tomorrow' : `in ${d} days`);
			head.createDiv({ cls: 'stp-earn-next', text: parts.join(' · ') });
		}

		/* stats */
		const moves = data.reports.map((r) => r.move).filter((m): m is number => m !== null);
		const gaps = data.reports.map((r) => r.gap).filter((g): g is number => g !== null);
		const avgMove = mean(moves);
		const avgGap = mean(gaps);
		const stats = root.createDiv({ cls: 'stp-earn-stats' });
		const tile = (label: string, value: string) => {
			const t = stats.createDiv({ cls: 'stp-earn-stat' });
			t.createDiv({ cls: 'stp-earn-stat-label', text: label });
			t.createDiv({ cls: 'stp-earn-stat-value', text: value });
		};
		tile('Average move', avgMove === null ? '—' : `±${avgMove.toFixed(1)}%`);
		tile('Average gap', avgGap === null ? '—' : `±${avgGap.toFixed(1)}%`);
		tile(
			'Direction',
			`Up ${moves.filter((m) => m > 0).length} · Down ${moves.filter((m) => m < 0).length}`,
		);
		if (data.price !== null && avgMove !== null) {
			tile('Typical move today', `±${fmtMoney((data.price * avgMove) / 100, data.currency)}`);
		}

		/* table */
		const maxAbs = Math.max(0, ...moves.map((m) => Math.abs(m)));
		const wrap = root.createDiv({ cls: 'stp-earn-table-wrap' });
		const table = wrap.createEl('table', { cls: 'stp-earn-table' });
		const hr = table.createEl('thead').createEl('tr');
		hr.createEl('th', { text: 'Reported' });
		hr.createEl('th', { text: 'Time' });
		hr.createEl('th', { cls: 'stp-earn-num', text: 'Gap' });
		hr.createEl('th', { cls: 'stp-earn-num', text: 'Day move' });
		hr.createEl('th', { cls: 'stp-earn-bar-col', attr: { 'aria-label': 'Day move chart' } });
		const tbody = table.createEl('tbody');
		for (const r of data.reports) {
			const tr = tbody.createEl('tr');
			tr.createEl('td', {
				cls: 'stp-earn-date',
				text: fmtDate(r.reported),
				attr: r.reactionDate ? { title: `Reaction day: ${fmtDate(r.reactionDate)}` } : {},
			});
			tr.createEl('td', { cls: 'stp-earn-when', text: WHEN_LABEL[r.when], attr: { title: `${r.timeET} ET` } });
			this.pctCell(tr, r.gap);
			this.pctCell(tr, r.move);
			const barTd = tr.createEl('td', { cls: 'stp-earn-bar-col' });
			const track = barTd.createDiv({ cls: 'stp-earn-track' });
			if (r.move !== null && maxAbs > 0) {
				const up = r.move >= 0;
				const half = track.createDiv({ cls: `stp-earn-half ${up ? 'stp-earn-half-up' : 'stp-earn-half-down'}` });
				const bar = half.createDiv({ cls: `stp-earn-bar ${up ? 'stp-up' : 'stp-down'}` });
				const pct = Math.max(1, Math.round((Math.abs(r.move) / maxAbs) * 1000) / 10);
				bar.style.setProperty('--stp-earn-w', `${pct}%`);
			}
		}

		/* footer */
		const foot = root.createDiv({ cls: 'stp-earn-foot' });
		foot.createSpan({
			text:
				"Day move: close on the first trading day after the report vs the close before it. Gap: that day's open vs the same close. " +
				'Dates: SEC 8-K filings · next date: Nasdaq · prices: Yahoo Finance.',
		});
		const refresh = foot.createEl('button', {
			cls: 'clickable-icon stp-earn-refresh',
			attr: { 'aria-label': 'Refresh earnings' },
		});
		setIcon(refresh, 'refresh-cw');
		this.registerDomEvent(refresh, 'click', () => {
			for (const k of Array.from(cache.keys())) {
				if (k.startsWith(`${this.apiSymbol.trim().toUpperCase()}|`)) cache.delete(k);
			}
			void this.fetchAndRender();
		});
	}

	private pctCell(tr: HTMLElement, v: number | null): void {
		if (v === null) {
			tr.createEl('td', { cls: 'stp-earn-num stp-earn-na', text: '—' });
			return;
		}
		tr.createEl('td', {
			cls: `stp-earn-num stp-earn-pct ${v >= 0 ? 'stp-up' : 'stp-down'}`,
			text: fmtSigned(v),
		});
	}
}
